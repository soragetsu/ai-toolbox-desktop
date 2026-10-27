/**
 * 由 L1 产物（structure.json + analysis.json + timeline.json）自动生成 template.json；没有读片结果时用格式库的默认槽位。
 * 只做机械转换，不调模型：
 * - 槽位 = analysis.arc 的阶段（按源时间首尾相接，词按起点归入槽位）；
 * - 标记 = 钩子（hook）、揭晓（reveal，analysis.payoff）、号召（cta）+ 每个挂在词上的事件所在的词；
 *   每个标记记下它在原槽位里的字数比例（新脚本漏标时兜底用）和参考词（证据）；
 * - 事件 = timeline 的 enter / change / hold（exit 并入同系统上一个事件的 until），外加没被事件覆盖的大字 / 贴纸；
 *   锚点 = (槽位, 标记, 边, 源片里事件相对锚词的偏移)。参考片秒数只写进 events[].source。
 */
import type { SpeechWord, Structure } from '@toolbox/plugin-analyze'
import { lexicalUnits } from '@toolbox/plugin-analyze'
import { FORMATS, formatOf, type FormatDef } from './formats'
import { MAX_OFFSET_MS, DEFAULT_FPS, estimateMs, loadTemplate, type Edge, type Template, type TemplateAnchor, type TemplateEvent, type TemplateMark, type TemplateSlot } from './template'
import type { Analysis, Timeline } from './types'

export const TEMPLATE_GENERATOR = 'clone.template@1'

/** 读片里一个可迁移事件都没有（timeline 0 事件、也没有画面大字 / 贴纸） */
export class ZeroEventsError extends Error {
  constructor(depth?: string) {
    super(`读片结果里没有任何可迁移的事件（timeline 0 个事件，也没有画面大字 / 贴纸），生成的模板会是空的、出片只有字幕没有动效。${depth === 'quick' ? '这次是快速粗读（depth: quick），' : ''}请用 clone.read 传同一个 taskId、depth: "full"、force: true 完整读片后再跑 clone.template；参考片确实没有任何动效时，可以只给 format 用格式库的默认模板起稿`)
  }
}

/** analysis.systems[].kind → L4 组件 */
const COMPONENT_OF: Record<string, string> = {
  caption: 'caption', headline: 'headline', sticker: 'sticker', graphic: 'graphic', ranking: 'ranking', transition: 'transition', chart: 'stat', broll: 'broll', sfx: 'sfx', music: 'music', person: 'person', other: 'other',
  // 小动效 / 片内界面没有固定模板：记成自定义层，由剪辑师写 HTML/JS（render-kit custom，params.dir 指向工作区目录）
  motion: 'custom', 'overlay-ui': 'custom',
}

const charsOf = (text: string) => lexicalUnits(text).reduce((n, u) => n + u.weight, 0)
const weightOf = (w: Pick<SpeechWord, 'text'>) => Math.max(1, lexicalUnits(w.text).reduce((n, u) => n + u.weight, 0))
const roundTo = (v: number, step: number) => Math.round(v / step) * step

/** 字数范围：参考字数的 80%–125%（至少差 2 个字） */
export function charRange(n: number): [number, number] {
  if (n <= 0) return [0, 0]
  const lo = Math.max(1, Math.round(n * 0.8))
  return [lo, Math.max(lo + 2, Math.round(n * 1.25))]
}

/** 只用格式库生成（还没读片，或老板想照某种格式从零写） */
export function templateFromFormat(formatId: string, now = new Date()): Template {
  const f = formatOf(formatId)
  if (!f) throw new Error(`不认识的格式「${formatId}」，可选：${FORMATS.map((x) => `${x.id}（${x.name}）`).join('、')}`)
  return loadTemplate({
    schemaVersion: 1,
    kind: 'clone.template',
    format: { id: f.id, name: f.name, def: f.def },
    fps: DEFAULT_FPS,
    slots: f.defaults.slots.map((x) => ({ ...x, estimateMs: estimateMs(x.chars) })),
    marks: f.defaults.marks.map((m) => ({ ...m, required: m.required !== false })),
    events: f.defaults.events.map((e, k) => ({ id: `e${k + 1}`, track: e.system, ...e })),
    transferable: [],
    notTransferable: [],
    meta: { from: 'format', generator: TEMPLATE_GENERATOR, createdAt: now.toISOString() },
  })
}

export interface GenerateInput {
  structure: Structure
  analysis: Analysis
  timeline: Timeline
  /** 覆盖读片判断的格式 */
  formatId?: string
  /** 写进 template.source 的相对路径 */
  files?: { structure?: string; analysis?: string; timeline?: string }
  now?: Date
}

export function templateFromAnalysis(i: GenerateInput): { template: Template; warnings: string[] } {
  const { structure: s, analysis: a, timeline: tl } = i
  const warnings: string[] = []
  const fmt: FormatDef | undefined = formatOf(i.formatId ?? a.format?.id ?? '')
  if (!fmt) warnings.push(`读片格式「${i.formatId ?? a.format?.id ?? ''}」不在格式库里，按自定义处理`)
  const words = [...(s.speech?.words ?? [])].sort((x, y) => x.startMs - y.startMs)
  const wordIndex = new Map(words.map((w, k) => [w.id, k]))
  const D = s.source.durationMs
  const fps = s.source.fps > 0 && s.source.fps <= 120 ? Math.round(s.source.fps * 1000) / 1000 : DEFAULT_FPS

  // 槽位：arc 阶段按起点排序后首尾相接
  let arc = [...(a.arc ?? [])].filter((p) => Number.isFinite(p.startMs)).sort((x, y) => x.startMs - y.startMs)
  if (!arc.length) {
    if (fmt && !words.length) return { template: templateFromFormat(fmt.id, i.now), warnings: [...warnings, '读片没有分段也没有口播，用了格式库的默认槽位'] }
    arc = [{ phase: '全片', words: [], startMs: 0, endMs: D }]
    warnings.push('读片没有分段，整条片作为一个槽位')
  }
  const bounds = arc.map((p, k) => ({ phase: p.phase, startMs: k === 0 ? 0 : p.startMs, endMs: k === arc.length - 1 ? Math.max(D, p.endMs) : arc[k + 1].startMs }))
  const slotOfMs = (ms: number) => {
    const k = bounds.findIndex((b) => ms < b.endMs)
    return k < 0 ? bounds.length - 1 : k
  }
  const slotWords: SpeechWord[][] = bounds.map(() => [])
  for (const w of words) slotWords[slotOfMs(w.startMs)].push(w)
  const usedIds = new Set<string>()
  const slots: TemplateSlot[] = bounds.map((b, k) => {
    const def = fmt?.defaults.slots[Math.min(k, fmt.defaults.slots.length - 1)]
    let id = `s${k + 1}`
    // 槽位 id 尽量用格式库的语义 id（hook / reveal…）便于手改；只在数量对得上时用
    if (fmt && bounds.length === fmt.defaults.slots.length && def && !usedIds.has(def.id)) id = def.id
    usedIds.add(id)
    const text = slotWords[k].map((w) => w.text).join('')
    const n = charsOf(text)
    const chars = n ? charRange(n) : def?.chars ?? [0, 0]
    return {
      id, name: b.phase || def?.name || id,
      purpose: def && bounds.length === fmt!.defaults.slots.length ? def.purpose : `对应参考片「${b.phase}」这一段`,
      chars, ...(text ? { sourceText: text } : {}), sourceMs: Math.max(0, Math.round(b.endMs - b.startMs)), estimateMs: estimateMs(chars),
    }
  })

  // 标记
  const marks: TemplateMark[] = []
  const markOfWord = new Map<string, string>()
  const markEndOfWord = new Map<string, string>()
  const ratioOf = (w: SpeechWord, edge: Edge) => {
    const k = slotOfMs(w.startMs)
    const list = slotWords[k]
    const total = list.reduce((n, x) => n + weightOf(x), 0) || 1
    let acc = 0
    for (const x of list) {
      if (x.id === w.id) return +((acc + (edge === 'end' ? weightOf(x) : 0)) / total).toFixed(3)
      acc += weightOf(x)
    }
    return 0
  }
  const context = (w: SpeechWord) => {
    const k = wordIndex.get(w.id)!
    return words.slice(Math.max(0, k - 4), k).map((x) => x.text).join('') + `[${w.text}]` + words.slice(k + 1, k + 5).map((x) => x.text).join('')
  }
  const addMark = (name: string, ids: string[], meaning: string, required = true): string | undefined => {
    const ws = ids.map((id) => words[wordIndex.get(id) ?? -1]).filter(Boolean) as SpeechWord[]
    if (!ws.length) return undefined
    const first = ws[0]
    const last = ws[ws.length - 1]
    const cue = slots[slotOfMs(first.startMs)].id
    const range = last.id !== first.id && slotOfMs(last.startMs) === slotOfMs(first.startMs)
    marks.push({
      name, cue, meaning, ratio: ratioOf(first, 'start'), ...(range ? { ratioEnd: ratioOf(last, 'end') } : {}), required,
      sourceWord: { id: first.id, text: range ? words.slice(wordIndex.get(first.id)!, wordIndex.get(last.id)! + 1).map((x) => x.text).join('') : first.text, context: context(first) },
    })
    if (!markOfWord.has(first.id)) markOfWord.set(first.id, name)
    if (!markEndOfWord.has(last.id) && (range || last.id === first.id)) markEndOfWord.set(last.id, name)
    return name
  }
  if (a.hook?.words?.length) addMark('hook', a.hook.words, `开场钩子：${a.hook.mechanism.join('、') || a.hook.visual || '让人停下'}`)
  if (a.payoff?.words?.length) addMark('reveal', a.payoff.words, `揭晓 / 压轴：${a.payoff.mechanism}`)
  if (a.cta?.words?.length) addMark('cta', a.cta.words, `结尾号召：${a.cta.text}`)

  /** 事件挂的词 → 标记名（同一个词共用一个标记） */
  let auto = 0
  const markFor = (w: SpeechWord, edge: Edge, serves: string) => {
    // 区间标记的起边只给首字、止边只给末字复用
    const hit = edge === 'start' ? markOfWord.get(w.id) : markEndOfWord.get(w.id)
    if (hit) return hit
    let name = `m${++auto}`
    while (marks.some((m) => m.name === name)) name = `m${++auto}`
    return addMark(name, [w.id], serves || `参考片在「${w.text}」上的变化`)!
  }
  /** 源片时间 → 时间锚（跟画面 / 动作走的事件）：用不强制的比例标记 */
  const timeMark = (ms: number, serves: string) => {
    const k = slotOfMs(ms)
    const b = bounds[k]
    const ratio = +Math.max(0, Math.min(1, (ms - b.startMs) / Math.max(1, b.endMs - b.startMs))).toFixed(3)
    let name = `m${++auto}`
    while (marks.some((m) => m.name === name)) name = `m${++auto}`
    marks.push({ name, cue: slots[k].id, meaning: serves || '跟画面 / 动作走的时刻', ratio, required: false })
    return name
  }
  const wordAt = (ms: number) => words.find((w) => w.startMs <= ms && ms < w.endMs) ?? words.find((w) => w.startMs > ms && w.startMs - ms <= 300)
  const clampOffset = (v: number) => {
    const o = roundTo(v, 10)
    return Math.abs(o) > MAX_OFFSET_MS ? 0 : o
  }

  const anchorFor = (word: SpeechWord | undefined, edge: Edge, ms: number, serves: string): TemplateAnchor => {
    if (word) {
      const name = markFor(word, edge, serves)
      const m = marks.find((x) => x.name === name)!
      const base = edge === 'start' ? word.startMs : word.endMs
      return { cue: m.cue, word: name, edge, offsetMs: clampOffset(ms - base) }
    }
    const name = timeMark(ms, serves)
    return { cue: marks.find((x) => x.name === name)!.cue, word: name, edge: 'start', offsetMs: 0 }
  }

  const systemKind = new Map((a.systems ?? []).map((x) => [x.id, x.kind]))
  const events: TemplateEvent[] = []
  const lastOf = new Map<string, TemplateEvent>()
  const all = tl.sections.flatMap((sec) => sec.events).sort((x, y) => x.atMs - y.atMs)
  for (const e of all) {
    const kind = systemKind.get(e.system) ?? (COMPONENT_OF[e.system] ? e.system : 'other')
    const component = COMPONENT_OF[kind] ?? 'other'
    if (!COMPONENT_OF[kind] && kind !== 'other') warnings.push(`系统种类「${kind}」不认识，事件 ${e.system} 按 other 处理（动画层不会渲染）`)
    const customNote = `系统种类「${kind}」已识别，模板里记成 component "custom"：需要写自定义层（render.templates 看契约和示例，render.preview 预览），再把事件 params.dir 指向工作区里的目录；不写就不会出现在成片里`
    if (component === 'custom' && !warnings.includes(customNote)) warnings.push(customNote)
    const anchored = 'word' in e.anchor ? words[wordIndex.get(e.anchor.word) ?? -1] : undefined
    const edge: Edge = 'edge' in e.anchor && e.anchor.edge === 'end' ? 'end' : 'start'
    if (e.kind === 'exit') {
      const prev = lastOf.get(e.system)
      if (prev && !prev.until) prev.until = anchorFor(anchored ?? nearestEnd(words, e.atMs), anchored ? edge : 'end', e.atMs, e.serves)
      continue
    }
    const at = anchorFor(anchored, edge, e.atMs, e.serves)
    let until: TemplateAnchor | undefined
    if (e.untilMs !== undefined) {
      const w = nearestEnd(words, e.untilMs)
      const slotEnd = bounds[slotOfMs(e.atMs)].endMs
      if (w && Math.abs(w.endMs - e.untilMs) <= 600) until = anchorFor(w, 'end', e.untilMs, `${e.serves}（结束）`)
      else if (Math.abs(e.untilMs - slotEnd) <= 600) until = { cue: at.cue, word: null, edge: 'end', offsetMs: 0 }
    }
    const ev: TemplateEvent = {
      id: `e${events.length + 1}`, system: e.system, track: e.system, kind: e.kind, component, at, ...(until ? { until } : {}),
      ...(e.detail?.text ? { text: e.detail.text } : {}),
      ...(Object.keys(e.detail ?? {}).some((k) => k !== 'text') ? { style: { ...(e.detail.position ? { position: e.detail.position } : {}), ...(e.detail.sizeTier ? { sizeTier: e.detail.sizeTier } : {}), ...(e.detail.color ? { color: e.detail.color } : {}), ...(e.detail.motion ? { motion: e.detail.motion } : {}) } } : {}),
      serves: e.serves,
      source: { atMs: e.atMs, ...(e.untilMs !== undefined ? { untilMs: e.untilMs } : {}), evidence: e.evidence, ...(anchored ? { word: anchored.id } : {}) },
    }
    events.push(ev)
    lastOf.set(e.system, ev)
  }

  // 没被事件覆盖的大字 / 贴纸
  for (const o of tl.sections.flatMap((sec) => sec.onScreenText)) {
    if (o.role !== 'headline' && o.role !== 'sticker') continue
    const covered = events.some((e) => (e.component === o.role || e.component === 'headline') && e.source?.atMs !== undefined && Math.abs(e.source.atMs - o.startMs) <= 400)
    if (covered) continue
    const w = wordAt(o.startMs)
    const at = anchorFor(w, 'start', o.startMs, `画面${o.role === 'headline' ? '大字' : '贴纸'}「${o.text}」`)
    let until: TemplateAnchor | undefined
    if (o.endMs !== undefined) {
      const u = nearestEnd(words, o.endMs)
      if (u && Math.abs(u.endMs - o.endMs) <= 600) until = anchorFor(u, 'end', o.endMs, `「${o.text}」消失`)
    }
    const track = `text-${o.role}`
    events.push({
      id: `e${events.length + 1}`, system: track, track, kind: 'enter', component: o.role, at, ...(until ? { until } : {}), text: o.text,
      style: { ...(o.style.sizeTier ? { sizeTier: o.style.sizeTier } : {}), ...(o.style.color ? { color: o.style.color } : {}), ...(o.style.stroke !== undefined ? { stroke: o.style.stroke } : {}), ...(o.box ? { box: o.box } : {}) },
      serves: `画面文字「${o.text}」`,
      source: { atMs: o.startMs, ...(o.endMs !== undefined ? { untilMs: o.endMs } : {}), evidence: o.evidence },
    })
  }

  // 0 事件：不再拦死。模板只是加速器，复刻允许「照读片结果自己排动效」（clone.build 的 events）。
  // 这里产出降级模板并明确告诉智能体：出片只有字幕 + 配音。
  if (!events.length) {
    warnings.push('读片没有抽出任何可迁移的动效事件（画面大字 / 贴纸 / 转场都没通过核对）：这是【降级模板】，出片只有字幕 + 配音，没有参考片的动效。要动效请用 clone.build 的 events 自己排，或用 clone.read（depth: "full"、force: true）重新读片后再跑 clone.template')
  }
  if (s.speech?.wordLevel === 'approx') warnings.push('参考片的逐字时间是插值的（approx），锚词可能偏一两个字，请核对标记的参考词')
  if (!words.length) warnings.push('参考片没有逐字转写，事件都只能按槽位比例放（不强制标记）')

  const template = loadTemplate({
    schemaVersion: 1,
    kind: 'clone.template',
    format: fmt ? { id: fmt.id, name: fmt.name, def: fmt.def } : { id: a.format?.id || 'custom', name: '自定义', def: a.format?.def ?? '' },
    fps,
    slots,
    marks,
    events,
    transferable: a.transferable ?? [],
    notTransferable: a.notTransferable ?? [],
    source: { ...(i.files ?? {}), durationMs: D, ...(s.speech?.language ? { language: s.speech.language } : {}) },
    meta: { from: 'analysis', generator: TEMPLATE_GENERATOR, createdAt: (i.now ?? new Date()).toISOString(), ...(warnings.length ? { warnings } : {}) },
  })
  return { template, warnings }
}

function nearestEnd(words: SpeechWord[], ms: number): SpeechWord | undefined {
  let best: SpeechWord | undefined
  for (const w of words) if (!best || Math.abs(w.endMs - ms) < Math.abs(best.endMs - ms)) best = w
  return best
}
