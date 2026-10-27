/**
 * 复刻防跑偏：clone.voice / clone.build 的输入关口。
 * - 模板优先用 clone.template 生成的 template.json（路径 / taskId）；内联模板照样能跑，但要标出来并进警告；
 * - loadTemplate 的校验提示（别名归一等）不丢，进警告；0 个事件的降级模板保留并提示可传 events；
 * - 文案要来自 clone.script（kind: "clone.script"），老板自己给的口播原文要显式 userScript: true；
 * - 要换新文案时，和参考片原文（近）一样的文案直接拒绝（SCRIPT_SIMILARITY_LIMIT）。
 * 这些错误都发生在调用付费接口之前，消息里带 PREFLIGHT_NOTE，办公室据此知道这次失败没有扣费、可以让员工改输入再试。
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { outsideWorkspace, type PluginContext } from '@toolbox/plugin-sdk'
import { DEFAULT_FPS, TEMPLATE_FILE, TemplateError, validateTemplate, type Template } from './template'
import { normalizeScript, parseSlotScript, type TargetScript } from './resolve'
import { charRange } from './generate'

/** 与 packages/office 的 PREFLIGHT_MARK 一致：失败消息里带它 = 没调用付费接口 */
export const PREFLIGHT_NOTE = '（未调用付费接口）'

export class PreflightError extends Error {
  constructor(message: string) {
    super(message.includes(PREFLIGHT_NOTE) ? message : `${message}${PREFLIGHT_NOTE}`)
  }
}

/** 文案与参考片原文的相似度达到这个值就算「没改写」（LCS 字符相似度，见 textSimilarity） */
export const SCRIPT_SIMILARITY_LIMIT = 0.8

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')
const isInlineText = (v: string) => v.trim().startsWith('{') || v.trim().startsWith('[')
type GuardContext = Pick<PluginContext, 'dataDir' | 'workspace'>

function inputPath(path: string, what: string, ctx: GuardContext) {
  if (isAbsolute(path)) return path
  if (!ctx.workspace) throw new PreflightError(`${what}用了相对路径，但本次调用没有任务工作区：请传绝对路径，或在任务工作区里运行`)
  const outside = outsideWorkspace(path, ctx.workspace)
  if (outside) throw new PreflightError(`${what}路径越界：${outside}`)
  return resolve(ctx.workspace, path)
}

async function readJson(value: unknown, what: string, ctx: GuardContext) {
  if (typeof value !== 'string') return value
  const text = value.trim()
  const path = isInlineText(text) ? undefined : inputPath(text, what, ctx)
  try {
    return JSON.parse(path === undefined ? text : await readFile(path, 'utf8'))
  } catch (e: any) {
    throw new PreflightError(`读不了${what}（${text.slice(0, 120)}）：${String(e?.message ?? e).slice(0, 160)}`)
  }
}

export type TemplateOrigin = 'file' | 'task' | 'inline'
export type EventsOrigin = 'template' | 'agent'

export interface TemplateInputs {
  template?: unknown
  /** clone.template 用的 taskId：不给 template 时读 dataDir/assets/<taskId>/template.json */
  taskId?: string
  /** clone.build 直接排的动效：有模板时追加在模板事件之后 */
  events?: unknown[]
}

export interface LoadedTemplate {
  template: Template
  /** 原样快照用；追加 events 后为合并后的对象 */
  raw: unknown
  origin: TemplateOrigin
  eventsOrigin: EventsOrigin
  path?: string
  warnings: string[]
}

export type LoadedBuildTemplate = Omit<LoadedTemplate, 'origin'> & { origin?: TemplateOrigin }

/** 取模板：路径 / taskId 优先；内联模板标出来；校验提示进警告；直接 events 追加后一起校验 */
export async function loadTemplateInput(i: TemplateInputs, ctx: GuardContext): Promise<LoadedTemplate> {
  const warnings: string[] = []
  let raw: unknown
  let origin: TemplateOrigin
  let path: string | undefined
  if (i.events !== undefined && !Array.isArray(i.events)) throw new PreflightError('events 要是数组，每项是与模板事件同形的动效事件')
  const additions = i.events ?? []
  const taskId = safeId(i.taskId)
  if (i.template === undefined || i.template === null || i.template === '') {
    if (!taskId) throw new PreflightError('缺模板：请传 clone.template 返回的 template.json 路径（template），或同一个 taskId')
    path = join(ctx.dataDir, 'assets', taskId, TEMPLATE_FILE)
    if (!existsSync(path)) throw new PreflightError(`找不到 ${taskId}/${TEMPLATE_FILE}：请先用 clone.template（同一个 taskId）生成模板`)
    raw = await readJson(path, '复刻模板', ctx)
    origin = 'task'
  } else if (typeof i.template === 'string' && !isInlineText(i.template)) {
    path = inputPath(i.template.trim(), '复刻模板', ctx)
    raw = await readJson(path, '复刻模板', ctx)
    origin = 'file'
  } else {
    raw = await readJson(i.template, '复刻模板', ctx)
    origin = 'inline'
    warnings.push('模板是内联传入的，不是 clone.template 生成的 template.json：动效可能没对上参考片，请优先传 template.json 路径或 taskId')
  }
  if (additions.length && raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const base = raw as { events?: unknown }
    raw = { ...base, events: [...(Array.isArray(base.events) ? base.events : []), ...additions] }
  }
  const r = validateTemplate(raw)
  if (r.errors.length) throw new PreflightError(new TemplateError(r.errors).message)
  for (const n of r.notes) warnings.push(`模板校验提示：${n}`)
  if (!r.template.events.length) {
    warnings.push('模板没有任何事件（0 个）：出片只会有字幕、没有参考片的动效。要动效请用 clone.build 的 events 直接排，或用 clone.read（depth: "full"、force: true）重新读片后跑 clone.template')
  }
  return { template: r.template, raw, origin, eventsOrigin: additions.length ? 'agent' : 'template', ...(path ? { path } : {}), warnings }
}

/** 无模板时从目标脚本推导槽位骨架，直接 events 仍走 validateTemplate 与 resolveTemplate */
export function templateFromScriptEvents(script: TargetScript, events: unknown[]): LoadedBuildTemplate {
  const raw = {
    schemaVersion: 1,
    fps: DEFAULT_FPS,
    slots: normalizeScript(script).map(({ id, text }) => {
      const length = [...parseSlotScript(id, text).units.map((u) => u.show).join('')].length
      return { id, name: id, purpose: '', chars: charRange(length) }
    }),
    marks: [],
    events,
  }
  const r = validateTemplate(raw)
  if (r.errors.length) throw new PreflightError(new TemplateError(r.errors).message)
  return { template: r.template, raw, eventsOrigin: 'agent', warnings: r.notes.map((n) => `模板校验提示：${n}`) }
}

export type ScriptOrigin = 'clone.script' | 'user'

export interface ScriptInputs {
  script: unknown
  /** 老板明确给了自己的口播原文（或明确要沿用原片文案）：不要求来自 clone.script，也不做「和原片太像」的检查 */
  userScript?: boolean
  taskId?: string
}

export interface LoadedScript {
  script: TargetScript
  origin: ScriptOrigin
  path?: string
  similarity?: number
  warnings: string[]
}

/** 去掉标记、取口播侧，只留字母数字（中文按字） */
export function scriptPlainText(script: TargetScript): string {
  return normalizeScript(script)
    .map((s) => parseSlotScript(s.id, s.text).units.map((u) => u.say || u.show).join(''))
    .join('')
}

const plain = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/**
 * 字符级相似度：2 × LCS / (|a| + |b|)，只看字母数字（忽略标点、空白、大小写）。
 * 改写过的同题文案一般在 0.2–0.5；照抄原文只改标点在 0.95 以上。
 */
export function textSimilarity(a: string, b: string): number {
  const x = [...plain(a)].slice(0, 3000)
  const y = [...plain(b)].slice(0, 3000)
  if (!x.length || !y.length) return 0
  let prev = new Uint16Array(y.length + 1)
  let cur = new Uint16Array(y.length + 1)
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    ;[prev, cur] = [cur, prev]
    cur.fill(0)
  }
  return (2 * prev[y.length]) / (x.length + y.length)
}

/** 参考片原文：模板各槽位的 sourceText，以及 taskId 目录里 structure.json 的逐字转写 */
export async function referenceTexts(template: Template, ctx: Pick<PluginContext, 'dataDir'>, taskId?: string): Promise<string[]> {
  const out: string[] = []
  const fromSlots = template.slots.map((s) => s.sourceText ?? '').join('')
  if (plain(fromSlots)) out.push(fromSlots)
  const id = safeId(taskId)
  if (id) {
    try {
      const s = JSON.parse(await readFile(join(ctx.dataDir, 'assets', id, 'structure.json'), 'utf8'))
      const words: { text?: string }[] = s?.speech?.words ?? []
      const text = words.map((w) => w.text ?? '').join('')
      if (plain(text)) out.push(text)
    } catch { /* 没有取证产物就只用模板里的原文 */ }
  }
  return out
}

/** 取文案：要来自 clone.script（或显式 userScript）；要换新文案时不能和参考片原文（近）一样 */
export async function loadScriptInput(i: ScriptInputs, template: Template | undefined, ctx: GuardContext): Promise<LoadedScript> {
  const warnings: string[] = []
  const path = typeof i.script === 'string' && !isInlineText(i.script) ? inputPath(i.script.trim(), '改写文案', ctx) : undefined
  const value = await readJson(path ?? i.script, '改写文案', ctx) as TargetScript & { kind?: string }
  if (!value || typeof value !== 'object') throw new PreflightError('文案要是 clone.script 的 script.json 路径或对象')
  if (!normalizeScript(value).length) throw new PreflightError('文案里没有任何槽位')
  if (i.userScript) {
    warnings.push('文案由老板提供（userScript: true），没有经过 clone.script 改写，也没有和原片比对')
    return { script: value, origin: 'user', ...(path ? { path } : {}), warnings }
  }
  if ((value as any).kind !== 'clone.script') {
    throw new PreflightError('文案不是 clone.script 生成的（缺 kind: "clone.script"）：复刻要换新文案时，请先用 clone.script 按模板逐槽改写，再把它返回的 path 传给 script；老板明确给了自己的口播原文时才传 userScript: true')
  }
  const mine = scriptPlainText(value)
  let similarity = 0
  if (template) for (const ref of await referenceTexts(template, ctx, i.taskId)) similarity = Math.max(similarity, textSimilarity(mine, ref))
  if (similarity >= SCRIPT_SIMILARITY_LIMIT) {
    throw new PreflightError(`文案和参考片原文几乎一样（相似度 ${Math.round(similarity * 100)}%，上限 ${Math.round(SCRIPT_SIMILARITY_LIMIT * 100)}%）：这不是复刻要的新文案。请用 clone.script 按模板和老板的产品资料重新改写；老板明确要沿用原文时传 userScript: true`)
  }
  return { script: value, origin: 'clone.script', ...(path ? { path } : {}), similarity: +similarity.toFixed(3), warnings }
}
