/**
 * L2 模板 template.json（CLONE-PLAN §4.3；行为以 docs/clone/SPEC-HYPIT-BEHAVIOR.md Q2 / Q3 为准）。
 * - template.json 是唯一真源：老板 / 导演手改后直接能跑（validateTemplate 归一化 + 中文报错）。
 * - 槽位 = 目标脚本的段；标记 = 零宽语义锚点（「揭晓第一名的名字」），由新脚本里的同名标记落到具体的词上；
 * - 事件挂在四元组锚点 (cue, word, edge, offsetMs) 上：cue = 槽位 id，word = 标记名 | 槽内单元序号 | null（槽位边界），
 *   edge = start | end，offsetMs = 解析出词边界之后再加的派生偏移（不写进标记本身，SPEC Q2）。
 * - 参考片的秒数只放在 events[].source 里作证据，不参与目标时间（SPEC Q3）。
 */

/**
 * 动画层认识的 component 名（render-kit 的 13 个组件 id + compare + 别名）。clone 不能 import render-kit（render-kit 依赖 clone），
 * 所以这里放一份；render-kit 测试校验两边一致（LAYER_COMPONENT_HINTS === TEMPLATE_COMPONENT 的键）。
 */
export const LAYER_COMPONENT_HINTS = [
  'captions', 'headline', 'ranking', 'sticker', 'progress', 'transition', 'steps', 'breakdown', 'balance', 'points', 'chat', 'stat', 'quote', 'compare',
  'caption', 'graphic', 'chart', 'list', 'flow', 'dialog',
  // 自定义层（智能体写的 HTML/JS，render-kit 的 CUSTOM_COMPONENTS）：事件 params.dir 指向任务工作区里的目录
  'custom', 'motion', 'overlay-ui',
] as const
/** 不属于动画层的合法组件名（素材 / 音乐 / 音效 / 人物 / 其他） */
export const NON_LAYER_COMPONENTS = ['broll', 'music', 'sfx', 'person', 'other'] as const
/** 模板 style 认识的取值（其余值会被动画层忽略，所以校验时给提示） */
export const STYLE_KEYS = ['position', 'sizeTier', 'color', 'motion', 'box', 'stroke'] as const

export const TEMPLATE_SCHEMA_VERSION = 1
export const TEMPLATE_FILE = 'template.json'
export const DEFAULT_FPS = 30
/** 估时口径（SPEC Q3「我们怎么做」）：只用于报价和 TTS 分段，不产生锚点 */
export const CHARS_PER_SECOND = 4.5
/** 从参考片继承的派生偏移上限（再大说明锚词找错了） */
export const MAX_OFFSET_MS = 1500

export type Edge = 'start' | 'end'

/** 四元组锚点 */
export interface TemplateAnchor {
  /** 槽位 id */
  cue: string
  /** 标记名（推荐）/ 槽内显示单元序号（从 0 起，手改用）/ null = 槽位本身的边界 */
  word: string | number | null
  edge: Edge
  /** 派生偏移（毫秒，可负）：落到帧时四舍五入 */
  offsetMs: number
  /** 文字锚（与 word 二选一）：落在新文案该槽位里第一次出现这段字的位置（start = 首字起点，end = 末字终点） */
  text?: string
}

export interface TemplateSlot {
  id: string
  name: string
  /** 这一槽在片子里干什么（给文案改写看） */
  purpose: string
  /** 改写字数范围 [最少, 最多]（不含标点） */
  chars: [number, number]
  /** 参考片这一槽说的话（只作参考） */
  sourceText?: string
  /** 参考片这一槽的时长（只作证据） */
  sourceMs?: number
  /** 按字数估的时长（报价 / TTS 分段用，不产生锚点） */
  estimateMs?: number
}

export interface TemplateMark {
  /** 新脚本里用 {name} 标出（区间用 {name}…{/name}） */
  name: string
  /** 所在槽位 */
  cue: string
  /** 这个标记代表什么意思（文案改写时据此放标记） */
  meaning: string
  /** 在原槽位里的相对位置（按字数权重 0–1）：新脚本漏了这个标记时的兜底（SPEC Q3） */
  ratio: number
  /** 区间标记的结束位置（同上） */
  ratioEnd?: number
  /** 新脚本必须放置（缺了 L3 校验失败重试）；false = 跟画面 / 动作走的时刻，没放就按比例 */
  required: boolean
  /** 参考片里落在哪个词（证据） */
  sourceWord?: { id: string; text: string; context?: string }
}

export interface TemplateEvent {
  id: string
  /** 系统 id（analysis.systems[].id 或组件名） */
  system: string
  /** 同轨事件不重叠（默认 = system） */
  track: string
  /** 进入 / 变化 / 停留 */
  kind: string
  /** L4 组件：caption | headline | sticker | ranking | graphic | broll | sfx | music | person | transition | other */
  component: string
  at: TemplateAnchor
  /** 结束锚点；缺省 = 同轨下一个事件开始，或所在槽位结束 */
  until?: TemplateAnchor
  /** 参考片上的文字（L3 按新文案改写） */
  text?: string
  style?: { position?: string; sizeTier?: string; color?: string; motion?: string; box?: [number, number, number, number]; stroke?: boolean }
  /** 动画层组件参数（整场组件 steps / breakdown / balance / points / chat / stat / quote / compare 的文字都从这里取；见 render.layer 的组件说明） */
  params?: Record<string, unknown>
  /** 服务哪句话 / 什么作用 */
  serves: string
  /** 参考片证据（源片时间只作证据） */
  source?: { atMs?: number; untilMs?: number; evidence?: string[]; word?: string }
}

export interface Template {
  schemaVersion: 1
  kind: 'clone.template'
  format: { id: string; name: string; def: string }
  fps: number
  slots: TemplateSlot[]
  marks: TemplateMark[]
  events: TemplateEvent[]
  transferable: string[]
  notTransferable: string[]
  source?: { dir?: string; structure?: string; analysis?: string; timeline?: string; durationMs?: number; language?: string }
  meta: { from: 'analysis' | 'format'; generator: string; createdAt: string; warnings?: string[] }
}

export class TemplateError extends Error {
  constructor(readonly errors: string[]) {
    super(`模板不能用：${errors.slice(0, 6).join('；')}${errors.length > 6 ? `（另有 ${errors.length - 6} 处）` : ''}`)
  }
}

const ID = /^[\w-]{1,40}$/
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const PARAMS_MAX_DEPTH = 4
const PARAMS_MAX_BYTES = 8000
/** params 的深度 / 序列化大小是否超限 */
function paramsTooBig(v: unknown): string {
  const depth = (x: unknown, d: number): number => (x && typeof x === 'object' ? Math.max(d, ...Object.values(x as object).map((y) => depth(y, d + 1))) : d)
  if (depth(v, 1) > PARAMS_MAX_DEPTH) return `嵌套超过 ${PARAMS_MAX_DEPTH} 层`
  let n = 0
  try { n = JSON.stringify(v).length } catch { return '无法序列化' }
  return n > PARAMS_MAX_BYTES ? `序列化后 ${n} 字符，超过 ${PARAMS_MAX_BYTES}` : ''
}
const s = (v: unknown, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** 槽位引用的别名（模型常写 slot / slotId / segment）：按顺序取第一个非空值，归一到 cue */
const CUE_FIELDS = ['cue', 'slot', 'slotId', 'segment'] as const

function cueOf(x: any): { cue: string; field: (typeof CUE_FIELDS)[number] } {
  for (const field of CUE_FIELDS) {
    const cue = s(x?.[field], 40)
    if (cue) return { cue, field }
  }
  return { cue: '', field: 'cue' }
}

/** 报错里带可用槽位 id 与最小正确示例（不静默猜语义，模型据此改一版就能过） */
function slotRefError(where: string, got: unknown, slotIds: string[], sample: string) {
  const value = got === undefined || got === null ? '' : typeof got === 'string' ? got.trim() : String(got)
  const list = slotIds.length ? slotIds.join('、') : '（模板里还没有可用槽位）'
  return `${where} 的槽位「${value}」不存在：可用槽位 id 是 ${list}；槽位要写在 "cue" 字段里，例如 ${sample}`
}

const markSample = (slotId: string, name: string) => `{"name":"${name}","cue":"${slotId}","meaning":"…","ratio":0.5}`
const eventSample = (slotId: string) => `{"id":"e1","system":"sticker","component":"sticker","at":{"cue":"${slotId}","word":null,"edge":"start"},"serves":"说明这个事件服务哪句话"}`

/** 锚点认识的字段；其余字段不静默忽略，直接报错 */
export const ANCHOR_FIELDS = [...CUE_FIELDS, 'word', 'wordIndex', 'edge', 'offsetMs', 'frame', 'ms', 'text'] as const

/**
 * 校验并归一化（手改的 JSON 直接能跑）：缺省字段补默认值、数值夹到合法范围；结构性错误（引用不存在的槽位 / 标记、id 重复）报中文错误。
 */
export function validateTemplate(input: unknown): { template: Template; errors: string[]; notes: string[] } {
  const errors: string[] = []
  const notes: string[] = []
  const t: any = typeof input === 'string' ? safeParse(input, errors) : input
  if (!t || typeof t !== 'object') return { template: t as Template, errors: errors.length ? errors : ['模板不是 JSON 对象'], notes }
  if (t.schemaVersion !== undefined && t.schemaVersion !== 1) errors.push(`不认识的 schemaVersion：${t.schemaVersion}`)

  const fps = isNum(t.fps) && t.fps > 0 && t.fps <= 120 ? t.fps : DEFAULT_FPS
  if (t.fps !== undefined && fps !== t.fps) notes.push(`fps 不合法，按 ${DEFAULT_FPS}`)

  const slots: TemplateSlot[] = []
  if (!Array.isArray(t.slots) || !t.slots.length) errors.push('slots 至少要有一个槽位')
  for (const [k, x] of (Array.isArray(t.slots) ? t.slots : []).entries()) {
    const id = s(x?.id, 40)
    if (!ID.test(id)) { errors.push(`slots[${k}].id「${x?.id ?? ''}」只能用字母、数字、- 和 _`); continue }
    if (slots.some((y) => y.id === id)) { errors.push(`槽位 id 重复：${id}`); continue }
    let chars: [number, number] = [0, 0]
    if (Array.isArray(x.chars) && x.chars.length === 2 && x.chars.every(isNum)) {
      const lo = Math.max(0, Math.round(Math.min(x.chars[0], x.chars[1])))
      chars = [lo, Math.max(lo, Math.round(Math.max(x.chars[0], x.chars[1])))]
    } else if (x.chars === undefined) errors.push(`槽位 ${id} 请先补 chars: [最少, 最多]`)
    else errors.push(`槽位 ${id} 的 chars 要写成 [最少, 最多]`)
    slots.push({
      id, name: s(x.name, 40) || id, purpose: s(x.purpose), chars,
      ...(s(x.sourceText, 2000) ? { sourceText: s(x.sourceText, 2000) } : {}),
      ...(isNum(x.sourceMs) ? { sourceMs: Math.max(0, Math.round(x.sourceMs)) } : {}),
      estimateMs: isNum(x.estimateMs) ? Math.max(0, Math.round(x.estimateMs)) : estimateMs(chars),
    })
  }
  const slotIdList = slots.map((x) => x.id)
  const slotIds = new Set(slotIdList)

  const marks: TemplateMark[] = []
  for (const [k, x] of (Array.isArray(t.marks) ? t.marks : []).entries()) {
    const name = s(x?.name, 40)
    if (!ID.test(name)) { errors.push(`marks[${k}].name「${x?.name ?? ''}」只能用字母、数字、- 和 _`); continue }
    if (marks.some((y) => y.name === name)) { errors.push(`标记重名：${name}`); continue }
    const { cue, field } = cueOf(x)
    if (!slotIds.has(cue)) {
      errors.push(slotRefError(`标记 ${name}`, x?.[field] ?? x?.cue, slotIdList, markSample(slotIdList[0] ?? '<槽位 id>', name)))
      continue
    }
    if (field !== 'cue') notes.push(`标记 ${name} 的槽位写在 ${field}，已按 cue 处理`)
    const ratio = clamp01(isNum(x.ratio) ? x.ratio : 0)
    const ratioEnd = isNum(x.ratioEnd) ? Math.max(ratio, clamp01(x.ratioEnd)) : undefined
    marks.push({
      name, cue, meaning: s(x.meaning), ratio, ...(ratioEnd !== undefined ? { ratioEnd } : {}), required: x.required !== false,
      ...(x.sourceWord && typeof x.sourceWord === 'object' ? { sourceWord: { id: s(x.sourceWord.id, 40), text: s(x.sourceWord.text, 40), ...(s(x.sourceWord.context, 200) ? { context: s(x.sourceWord.context, 200) } : {}) } } : {}),
    })
  }
  const markNames = new Set(marks.map((x) => x.name))

  const anchor = (a: any, where: string): TemplateAnchor | undefined => {
    const sample = `完整 events[0] 示例：${eventSample(slotIdList[0] ?? '<槽位 id>')}`
    if (!a || typeof a !== 'object') { errors.push(`${where} 缺锚点；${sample}`); return undefined }
    const { cue, field } = cueOf(a)
    if (!slotIds.has(cue)) {
      errors.push(slotRefError(where, a?.[field] ?? a?.cue, slotIdList, sample))
      return undefined
    }
    if (field !== 'cue') notes.push(`${where} 的槽位写在 ${field}，已按 cue 处理`)
    const unknown = Object.keys(a).filter((k) => !(ANCHOR_FIELDS as readonly string[]).includes(k))
    if (unknown.length) {
      errors.push(`${where} 有不认识的字段 ${unknown.join('、')}：锚点只认 cue / word / wordIndex / edge / offsetMs / frame / ms / text（text = 落在新文案该槽位里第一次出现这段字的位置）；${sample}`)
      return undefined
    }
    const wordField = a.word !== undefined && a.word !== null && a.word !== '' ? 'word' : a.wordIndex !== undefined && a.wordIndex !== null && a.wordIndex !== '' ? 'wordIndex' : 'word'
    const wordValue = a[wordField]
    if (wordField === 'wordIndex') notes.push(`${where} 的词序号写在 wordIndex，已按 word 处理`)
    let text: string | undefined
    if (a.text !== undefined && a.text !== null) {
      text = typeof a.text === 'string' ? a.text.trim().slice(0, 80) : ''
      if (!text) { errors.push(`${where} 的 text 要是非空字符串（新文案里的一段字）；${sample}`); return undefined }
      if (wordValue !== undefined && wordValue !== null && wordValue !== '') { errors.push(`${where} 的 word 和 text 只能二选一；${sample}`); return undefined }
    }
    let word: TemplateAnchor['word'] = null
    if (typeof wordValue === 'string' && wordValue.trim()) {
      word = wordValue.trim()
      if (!markNames.has(word as string)) { errors.push(`${where} 引用的标记「${word}」不存在；${sample}`); return undefined }
    } else if (isNum(wordValue)) {
      if (wordValue < 0 || !Number.isInteger(wordValue)) { errors.push(`${where} 的 word 序号要是 ≥ 0 的整数；${sample}`); return undefined }
      word = wordValue
    } else if (wordValue !== undefined && wordValue !== null && wordValue !== '') { errors.push(`${where} 的 word 只能是标记名、单元序号或 null；${sample}`); return undefined }
    const edge: Edge = a.edge === 'end' ? 'end' : 'start'
    if (a.edge !== undefined && a.edge !== 'start' && a.edge !== 'end') errors.push(`${where} 的 edge 只能是 start / end；${sample}`)
    const offsetField = ['offsetMs', 'frame', 'ms'].find((f) => a[f] !== undefined && a[f] !== null && a[f] !== '') ?? 'offsetMs'
    const offsetValue = a[offsetField]
    if (offsetField === 'frame') notes.push(`${where} 的帧偏移写在 frame，已按 ${fps} fps 换算成 offsetMs`)
    if (offsetField === 'ms') notes.push(`${where} 的毫秒偏移写在 ms，已按 offsetMs 处理`)
    const offsetMs = isNum(offsetValue) ? Math.round(offsetField === 'frame' ? offsetValue * 1000 / fps : offsetValue) : 0
    if (offsetValue !== undefined && !isNum(offsetValue)) errors.push(`${where} 的 ${offsetField} 要是数字（${offsetField === 'frame' ? '帧' : '毫秒'}）；${sample}`)
    return { cue, word, edge, offsetMs, ...(text ? { text } : {}) }
  }

  const events: TemplateEvent[] = []
  for (const [k, x] of (Array.isArray(t.events) ? t.events : []).entries()) {
    const id = s(x?.id, 40) || `e${k + 1}`
    if (!ID.test(id)) { errors.push(`events[${k}].id「${id}」只能用字母、数字、- 和 _`); continue }
    if (events.some((y) => y.id === id)) { errors.push(`事件 id 重复：${id}`); continue }
    const at = anchor(x.at, `事件 ${id}.at`)
    if (!at) continue
    const until = x.until === undefined || x.until === null ? undefined : anchor(x.until, `事件 ${id}.until`)
    if (x.until && !until) continue
    const system = s(x.system, 40) || s(x.component, 40) || 'other'
    const comp = s(x.component, 40) || 'other'
    if (!(LAYER_COMPONENT_HINTS as readonly string[]).includes(comp) && !(NON_LAYER_COMPONENTS as readonly string[]).includes(comp)) {
      const near = LAYER_COMPONENT_HINTS.filter((c) => editDistance(c, comp.toLowerCase()) <= 2)
      notes.push(`事件 ${id} 的 component「${comp}」动画层不认识${near.length ? `，是不是想写 ${near.join(' / ')}` : ''}；可用：${LAYER_COMPONENT_HINTS.join('、')}；是素材 / 音乐 / 人物就写 ${NON_LAYER_COMPONENTS.join(' / ')}`)
    }
    if (x.style && typeof x.style === 'object') {
      const bad = Object.keys(x.style).filter((k) => !(STYLE_KEYS as readonly string[]).includes(k))
      if (bad.length) notes.push(`事件 ${id} 的 style 里有不认识的字段 ${bad.join('、')}，动画层会忽略；可用：${STYLE_KEYS.join('、')}`)
    }
    if (['custom', 'motion', 'overlay-ui'].includes(comp) && !(x.params && typeof x.params === 'object' && typeof x.params.dir === 'string' && x.params.dir.trim()))
      notes.push(`事件 ${id} 的 component「${comp}」是自定义层，还没有 params.dir：在任务工作区写好自定义层目录（render.templates 看契约，render.preview 预览）后填上 params.dir，否则这个事件不会出现在成片里`)
    if (x.params !== undefined && (!x.params || typeof x.params !== 'object' || Array.isArray(x.params))) notes.push(`事件 ${id} 的 params 要是对象，已忽略`)
    const okParams = x.params && typeof x.params === 'object' && !Array.isArray(x.params)
    const big = okParams ? paramsTooBig(x.params) : ''
    if (big) notes.push(`事件 ${id} 的 params ${big}，已忽略`)
    events.push({
      id, system, track: s(x.track, 40) || system, kind: s(x.kind, 20) || 'enter', component: s(x.component, 40) || 'other',
      at, ...(until ? { until } : {}),
      ...(s(x.text, 400) ? { text: s(x.text, 400) } : {}),
      ...(x.style && typeof x.style === 'object' ? { style: x.style } : {}),
      ...(okParams && !big ? { params: x.params } : {}),
      serves: s(x.serves),
      ...(x.source && typeof x.source === 'object' ? { source: x.source } : {}),
    })
  }

  const fmt = t.format && typeof t.format === 'object' ? t.format : {}
  const template: Template = {
    schemaVersion: 1,
    kind: 'clone.template',
    format: { id: s(fmt.id, 40) || 'custom', name: s(fmt.name, 40) || '自定义', def: s(fmt.def) },
    fps,
    slots,
    marks,
    events,
    transferable: strList(t.transferable),
    notTransferable: strList(t.notTransferable),
    ...(t.source && typeof t.source === 'object' ? { source: t.source } : {}),
    meta: {
      from: t.meta?.from === 'format' ? 'format' : 'analysis',
      generator: s(t.meta?.generator, 40) || 'hand',
      createdAt: s(t.meta?.createdAt, 40) || new Date(0).toISOString(),
      ...(Array.isArray(t.meta?.warnings) ? { warnings: strList(t.meta.warnings) } : {}),
    },
  }
  return { template, errors, notes }
}

/** 校验不过直接抛中文错误 */
export function loadTemplate(input: unknown): Template {
  const r = validateTemplate(input)
  if (r.errors.length) throw new TemplateError(r.errors)
  return r.template
}

export const estimateMs = (chars: [number, number]) => Math.round((((chars[0] + chars[1]) / 2) / CHARS_PER_SECOND) * 1000)

/** 给文案（L3）看的放标记清单 */
export function marksForScript(t: Template): { name: string; cue: string; meaning: string; range: boolean; required: boolean }[] {
  return t.marks.map((m) => ({ name: m.name, cue: m.cue, meaning: m.meaning, range: m.ratioEnd !== undefined, required: m.required }))
}

function safeParse(text: string, errors: string[]) {
  try {
    return JSON.parse(text)
  } catch (e: any) {
    errors.push(`template.json 不是合法 JSON：${String(e?.message ?? e).slice(0, 120)}`)
    return null
  }
}
export function editDistance(a: string, b: string): number {
  const m = [...a]
  const n = [...b]
  let prev = Array.from({ length: n.length + 1 }, (_, j) => j)
  for (let i = 1; i <= m.length; i++) {
    const cur = [i]
    for (let j = 1; j <= n.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (m[i - 1] === n[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[n.length]
}
const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const strList = (v: unknown) => (Array.isArray(v) ? v.map((x) => s(x, 200)).filter(Boolean) : [])
