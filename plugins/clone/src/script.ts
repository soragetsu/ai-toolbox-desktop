import { existsSync, readFileSync } from 'node:fs'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { lexicalUnits } from '@toolbox/plugin-analyze'
import type { LlmCallRequest, PluginContext, ToolQuote } from '@toolbox/plugin-sdk'
import { quoteCalls } from '@toolbox/plugin-sdk'
import { extractJson } from './schema'
import { loadTemplate, marksForScript, type Template, type TemplateSlot } from './template'
import { parseSlotScript, type TargetScript } from './resolve'
import { renderPrompt, TALK_HEAD } from './prompts/index'
import type { Analysis } from './types'

export const SCRIPT_PROMPT_VERSION = 'clone.script@2'

/** 单槽改写的输出预算下限 / 上限（token） */
export const SCRIPT_MIN_TOKENS = 2048
export const SCRIPT_MAX_TOKENS = 8192

/**
 * 单槽输出预算：按槽位字数上限估输出（口播 + 显示 / 口播双写 + JSON 外壳 + 标记），
 * 再给推理模型留思考余量；重试（正文前撞长度上限）时思考余量翻倍，最多到 SCRIPT_MAX_TOKENS。
 */
export function scriptBudget(slot: Pick<TemplateSlot, 'chars'>, o: { attempt?: number } = {}): number {
  const attempt = Math.max(0, Math.min(3, Math.floor(o.attempt ?? 0)))
  const chars = Math.max(1, slot.chars[1])
  const estimatedChars = Math.ceil(chars * 2.2) + 80
  const base = Math.ceil(estimatedChars * 1.6) + 600
  const headroom = 2000 * 2 ** attempt
  return Math.min(SCRIPT_MAX_TOKENS, Math.max(SCRIPT_MIN_TOKENS, base + headroom))
}

/** 模型在正文前撞到输出长度上限（推理模型的思考也计入 max_tokens） */
export function isLengthLimitError(message: string) {
  return /长度上限|max[_\s]?tokens?|finish[_\s]?reason.*length|length limit|truncat/i.test(message)
}

export interface ProductFacts {
  name: string
  facts: string[]
  audience?: string
  tone?: string
  extra?: string
}

export interface ScriptInput {
  taskId?: string
  project?: string
  template?: unknown
  analysis?: unknown
  product: ProductFacts
  /** 镜头描述的轴取值（composition / camera / performance），缺省走口播镜头模板默认值；只在给了才写进提示词 */
  axes?: Record<string, string>
}

export interface CloneScript {
  schemaVersion: 1
  kind: 'clone.script'
  slots: { id: string; text: string }[]
  language?: string
  product: ProductFacts
  hookMechanism: string[]
  meta: { generator: string; createdAt: string; provider?: string; model?: string; calls: number }
}

export interface ScriptResult {
  path: string
  script: TargetScript
  slots: { id: string; text: string; chars: number; estimateMs: number }[]
  calls: number
  provider?: string
  model?: string
  warnings: string[]
}

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')
const plainText = (v: unknown) => typeof v === 'string' ? v.trim() : ''

async function jsonInput(v: unknown, what: string): Promise<any> {
  if (typeof v !== 'string') return v
  const text = v.trim()
  if (text.startsWith('{')) return JSON.parse(text)
  try {
    return JSON.parse(await readFile(text, 'utf8'))
  } catch (e: any) {
    throw new Error(`读不了${what}（${text}）：${String(e?.message ?? e).slice(0, 160)}`)
  }
}

export function validateProduct(input: ProductFacts): ProductFacts {
  const name = plainText(input?.name).slice(0, 100)
  const facts = (Array.isArray(input?.facts) ? input.facts : []).map((x) => plainText(x).slice(0, 500)).filter(Boolean).slice(0, 30)
  if (!name) throw new Error('请填写产品名称')
  if (!facts.length) throw new Error('请至少提供一条真实产品事实；文案不能凭空编造卖点或数据')
  return {
    name, facts,
    ...(plainText(input.audience) ? { audience: plainText(input.audience).slice(0, 200) } : {}),
    ...(plainText(input.tone) ? { tone: plainText(input.tone).slice(0, 100) } : {}),
    ...(plainText(input.extra) ? { extra: plainText(input.extra).slice(0, 500) } : {}),
  }
}

function locate(i: ScriptInput, dataDir: string) {
  const taskId = safeId(i.taskId)
  const project = safeId(i.project) || taskId || 'default'
  const dir = taskId ? join(dataDir, 'assets', taskId) : join(dataDir, 'clone', project)
  return { taskId, project, dir, templatePath: typeof i.template === 'string' ? i.template : join(dir, 'template.json') }
}

export async function scriptContext(i: ScriptInput, ctx: PluginContext) {
  const loc = locate(i, ctx.dataDir)
  const template = loadTemplate(await jsonInput(i.template ?? loc.templatePath, '复刻模板'))
  let analysis: Analysis | undefined
  const analysisInput = i.analysis ?? (existsSync(join(loc.dir, 'analysis.json')) ? join(loc.dir, 'analysis.json') : undefined)
  if (analysisInput) analysis = await jsonInput(analysisInput, '读片分析')
  return { ...loc, template, analysis }
}

export function slotCharCount(text: string) {
  const parsed = parseSlotScript('slot', text)
  return parsed.units.reduce((n, u) => n + lexicalUnits(u.show).reduce((m, x) => m + x.weight, 0), 0)
}

function numberTokens(text: string) {
  return String(text).normalize('NFKC').match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?/g) ?? []
}

export function unsupportedNumbers(text: string, product: ProductFacts) {
  const allowed = new Set(numberTokens(JSON.stringify(product)))
  return [...new Set(numberTokens(text).filter((x) => !allowed.has(x)))]
}

export function checkSlotScript(slot: TemplateSlot, template: Template, text: string, product: ProductFacts) {
  const errors: string[] = []
  const chars = slotCharCount(text)
  if (chars < slot.chars[0] || chars > slot.chars[1]) errors.push(`槽位 ${slot.id} 字数 ${chars}，要求 ${slot.chars[0]}–${slot.chars[1]}（不含标点）`)
  const parsed = parseSlotScript(slot.id, text)
  for (const mark of template.marks.filter((m) => m.cue === slot.id && m.required)) {
    const openings = [...text.matchAll(new RegExp(`\\{${mark.name}\\}`, 'g'))].length
    if (openings !== 1 || !parsed.marks.has(mark.name)) errors.push(`必放标记 {${mark.name}} 必须恰好出现一次，并附着在有内容的词上`)
    if (mark.ratioEnd !== undefined && !text.includes(`{/${mark.name}}`)) errors.push(`区间标记 {${mark.name}}…{/${mark.name}} 没有闭合`)
  }
  const numbers = unsupportedNumbers(text, product)
  if (numbers.length) errors.push(`出现产品资料里没有的数据：${numbers.join('、')}；不得编造数字，请删除`)
  if (parsed.warnings.length) errors.push(...parsed.warnings)
  return { errors, chars }
}

function prompt(slot: TemplateSlot, template: Template, analysis: Analysis | undefined, product: ProductFacts, axes?: Record<string, string>) {
  const marks = marksForScript(template).filter((m) => m.cue === slot.id)
  return [
    `现在只改写槽位 ${slot.id}「${slot.name}」。`,
    `槽位作用：${slot.purpose || '按参考结构改写'}`,
    `字数：${slot.chars[0]}–${slot.chars[1]}，不含标点。语气：${product.tone || '自然、短句、有口语感'}。`,
    slot.sourceText ? `参考片原文（只能借鉴结构，不能沿用其中产品事实）：${slot.sourceText}` : '',
    `必须保留的钩子机制：${analysis?.hook.mechanism.join('、') || template.transferable.join('、') || '沿用槽位作用，不自行加新机制'}`,
    `目标观众：${product.audience || '未指定'}`,
    `老板的产品事实（唯一事实来源）：${JSON.stringify(product)}`,
    product.extra ? `补充要求：${product.extra}` : '',
    axes ? `镜头描述（固定模板，写口播时按这个画面节奏来，不要复述）：
${renderPrompt(TALK_HEAD, axes, { skipSlots: true })}` : '',
    `语义标记：${JSON.stringify(marks)}。必放标记用 {名称} 放在对应意思的词前；range=true 时用 {名称}相关词{/名称}。不要把标记说明念出来。`,
    '显示与口播不同可写 [显示|口播]，例如 [¥19.9|十九块九]；只有产品资料明确给出这个价格时才可用。',
    '禁止编造销量、效果、排名、价格、折扣、资质、承诺或任何资料外数字。资料没有的功能不要写。',
    '只输出 JSON：{"text":"这一槽的最终口播，含必要标记"}，不要输出其他字段或解释。',
  ].filter(Boolean).join('\n\n')
}

async function askLlm(ctx: PluginContext, req: LlmCallRequest) {
  if (ctx.llm) return ctx.llm('editor', req)
  const r = await ctx.cloud('/v1/llm/chat', { messages: req.messages, temperature: req.temperature, max_tokens: req.maxTokens })
  return { content: String(r?.choices?.[0]?.message?.content ?? ''), provider: '官方云端', model: String(r?.model ?? 'deepseek') }
}

export async function writeScript(i: ScriptInput, ctx: PluginContext): Promise<ScriptResult> {
  const product = validateProduct(i.product)
  const { dir, template, analysis } = await scriptContext(i, ctx)
  const slots: CloneScript['slots'] = []
  const summaries: ScriptResult['slots'] = []
  const warnings: string[] = []
  let calls = 0
  let provider: string | undefined
  let model: string | undefined
  for (const [index, slot] of template.slots.entries()) {
    const messages: LlmCallRequest['messages'] = [
      { role: 'system', content: '你是短视频文案员工。逐槽改写，只使用老板提供的产品事实；保留参考结构的表达机制和全部指定语义标记。只输出 JSON，不要写思考过程或解释。' },
      { role: 'user', content: prompt(slot, template, analysis, product, i.axes) },
    ]
    let lastErrors: string[] = []
    let accepted = ''
    let budget = scriptBudget(slot)
    for (let attempt = 0; attempt < 2; attempt++) {
      calls++
      ctx.progress(`clone-script-${safeId(i.project) || safeId(i.taskId) || 'default'}`, (index + attempt * 0.25) / template.slots.length, `改写槽位 ${index + 1}/${template.slots.length}：${slot.name}`)
      try {
        const r = await askLlm(ctx, { messages, temperature: 0.5, maxTokens: budget })
        provider = r.provider
        model = r.model
        const body = extractJson(r.content) as any
        const text = plainText(body?.text)
        if (!text) throw new Error('JSON 缺 text')
        const check = checkSlotScript(slot, template, text, product)
        if (check.errors.length) {
          lastErrors = check.errors
        } else {
          accepted = text
          summaries.push({ id: slot.id, text, chars: check.chars, estimateMs: slot.estimateMs ?? 0 })
          break
        }
      } catch (e: any) {
        lastErrors = [String(e?.message ?? e)]
      }
      if (attempt === 0) {
        if (lastErrors.some(isLengthLimitError)) {
          // 正文前就撞长度上限：下一轮把思考余量翻倍，并要求直接给更短的 JSON（两次不会同样失败）
          const prev = budget
          budget = scriptBudget(slot, { attempt: 1 })
          messages.push({ role: 'user', content: `上一次在正文前就撞到输出长度上限（maxTokens=${prev}）。这次不要写任何思考过程，直接输出 {"text":"…"}；口播压到 ${slot.chars[0]}–${slot.chars[1]} 字（不含标点）。` })
        } else {
          messages.push({ role: 'user', content: `上一稿未通过：${lastErrors.join('；')}。请完整重写了一槽，仍只输出 {"text":"…"}。` })
        }
      }
    }
    if (!accepted) {
      const tail = lastErrors.join('；')
      if (lastErrors.some(isLengthLimitError)) {
        throw new Error(`槽位 ${slot.id}「${slot.name}」改写两次都在输出正文前撞到长度上限（最近一次 maxTokens=${budget}）：推理模型的思考占满了输出长度。下一步：把该槽字数压到 ${slot.chars[0]}–${slot.chars[1]} 字以内重跑；在 设置 → 模型 换非推理模型，或调大该提供方的「最大输出长度」（留空则按槽位字数自适应）。原始错误：${tail}`)
      }
      throw new Error(`槽位 ${slot.id} 改写两次仍不合格：${tail}`)
    }
    slots.push({ id: slot.id, text: accepted })
  }
  const script: CloneScript = {
    schemaVersion: 1, kind: 'clone.script', slots, language: 'zh', product,
    hookMechanism: analysis?.hook.mechanism ?? [],
    meta: { generator: SCRIPT_PROMPT_VERSION, createdAt: new Date().toISOString(), ...(provider ? { provider } : {}), ...(model ? { model } : {}), calls },
  }
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'script.json')
  await writeFile(path, JSON.stringify(script, null, 2), 'utf8')
  ctx.progress(`clone-script-${safeId(i.project) || safeId(i.taskId) || 'default'}`, 1, `文案完成：${slots.length} 个槽位`)
  return { path, script: { kind: 'clone.script', slots }, slots: summaries, calls, ...(provider ? { provider } : {}), ...(model ? { model } : {}), warnings }
}

export function scriptEstimate(i: Partial<ScriptInput>, route: 'cloud' | 'own' | 'local'): ToolQuote {
  let count = 1
  const t: any = i.template
  if (t && typeof t === 'object' && Array.isArray(t.slots)) count = t.slots.length
  else if (typeof t === 'string') {
    try { count = loadTemplate(JSON.parse(t.trim().startsWith('{') ? t : readFileSync(resolve(t), 'utf8'))).slots.length } catch { count = 1 }
  }
  return quoteCalls('clone.script', route, Math.max(1, count), `${Math.max(1, count)} 个槽位 × 每槽 1 次改写（校验重试另计）`)
}

export function scriptDir(input: ScriptInput, dataDir: string) {
  return locate(input, dataDir).dir
}

export async function readScript(path: string): Promise<CloneScript> {
  const value = JSON.parse(await readFile(path, 'utf8')) as CloneScript
  if (!Array.isArray(value.slots)) throw new Error(`script.json 缺 slots：${path}`)
  return value
}

export function scriptPathOf(value: unknown, fallbackDir: string) {
  return typeof value === 'string' ? resolve(value) : join(fallbackDir, 'script.json')
}

export async function saveScriptSnapshot(script: TargetScript, path: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(script, null, 2), 'utf8')
}
