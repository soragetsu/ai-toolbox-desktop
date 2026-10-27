/**
 * 模板 + 新脚本 + 新配音的词级时间 → 目标时间线（整数帧）。
 *
 * SPEC Q3：不存在「参考片时间 → 目标时间」的映射；目标时间只来自新配音的对齐。下面五条是我们的解析规则（RESOLVE_RULES），
 * 第 2 条是 SPEC 保留的唯一兜底；SPEC 没写的（持续、同轨冲突、越界）按方案的蓝图思路自定，并由性质测试兜底：
 * 单调、不越界、同轨不重叠、每个事件至少 1 帧。
 *
 * 新脚本的写法（L3 产出，老板也能手改）：
 *   {name}词     — 标记落在后一个显示单元上（区间：{name}几个词{/name}）
 *   [¥19.9|十九块九] — 显示 / 口播双写：一个显示单元，字幕用左边、配音与对齐用右边（右边留空 = 只显示不说）
 */
import { alignUnits, joinUnits, lexicalUnits, type LexUnit, type TimedWord } from '@toolbox/plugin-analyze'
import { loadTemplate, type Template, type TemplateAnchor } from './template'

export const RESOLVE_RULES = [
  '词锚：锚点时间 = 新脚本里同名标记所在显示单元的边界（由新配音对齐得出），参考片的秒数不进入目标',
  '丢标兜底：新脚本里没有某个标记时，按它在原槽位的字数比例放到新槽位的对应单元上，标 approx 并提示',
  '派生偏移：offsetMs 在词边界解析之后再加；起点向下、止点向上落到整数帧，夹在全片 [0, 总帧数] 内',
  '持续：有 until 用 until；没有就到所在槽位结束或同轨下一个事件开始（取早者）；每个事件至少 1 帧',
  '同轨不重叠：同一 track 按起点排序，后一个开始即截断前一个；同帧起点顺延一帧，放不下的丢弃并提示',
] as const

// ---------- 新脚本 ----------

export interface ScriptUnit {
  /** 屏幕上显示的字（字幕用） */
  show: string
  /** 实际读出来的字（配音 / 对齐用；空 = 只显示不说） */
  say: string
  /** 口播侧的词（对齐单位） */
  sayUnits: LexUnit[]
  space?: boolean
}

export interface ParsedSlot {
  id: string
  units: ScriptUnit[]
  /** 标记 → 单元区间 [首, 末]（含） */
  marks: Map<string, [number, number]>
  warnings: string[]
}

export type TargetScript = { slots: { id: string; text: string }[]; language?: string; kind?: string } | Record<string, string>

const TOKEN = /\{(\/?)([\w-]{1,40})\}|\[([^\[\]|]*)\|([^\[\]]*)\]/g

/** 解析一个槽位的脚本文字 */
export function parseSlotScript(id: string, text: string): ParsedSlot {
  const units: ScriptUnit[] = []
  const marks = new Map<string, [number, number]>()
  const open = new Map<string, number>()
  const seen = new Set<string>()
  const warnings: string[] = []
  /** 已出现、还没等到后一个单元的 {name} */
  let pending: string[] = []
  const push = (u: ScriptUnit) => {
    units.push(u)
    for (const name of pending) open.set(name, units.length - 1)
    pending = []
  }
  const plain = (chunk: string) => {
    if (!chunk) return
    const lex = lexicalUnits(chunk)
    if (!lex.length) {
      if (/\S/.test(chunk) && units.length) units[units.length - 1].show += chunk.trim() // 只有标点：附着前一个单元
      return
    }
    const lead = /^\s/.test(chunk) && units.length > 0
    lex.forEach((u, k) => push({ show: u.text, say: u.text, sayUnits: [u], ...(u.space || (k === 0 && lead) ? { space: true } : {}) }))
  }
  let last = 0
  for (const m of String(text ?? '').matchAll(TOKEN)) {
    plain(text.slice(last, m.index))
    last = m.index! + m[0].length
    if (m[2] !== undefined) {
      const name = m[2]
      if (m[1]) {
        if (open.has(name)) {
          if (!marks.has(name)) marks.set(name, [open.get(name)!, Math.max(open.get(name)!, units.length - 1)])
          open.delete(name)
        } else if (!pending.includes(name)) warnings.push(`槽位 ${id}：{/${name}} 前面没有 {${name}}`)
        continue
      }
      if (seen.has(name)) { warnings.push(`槽位 ${id}：标记 {${name}} 出现了不止一次，只用第一次`); continue }
      seen.add(name)
      pending.push(name)
      continue
    }
    const show = m[3].trim()
    const say = m[4].trim()
    push({ show, say, sayUnits: say ? lexicalUnits(say) : [], ...(units.length && /\s$/.test(text.slice(0, m.index)) ? { space: true } : {}) })
  }
  plain(text.slice(last))
  // 结尾的 {name} 后面没有字：落到最后一个单元；没闭合的 {name} = 时刻标记，只占后一个单元
  for (const name of pending) if (units.length) marks.set(name, [units.length - 1, units.length - 1])
  for (const [name, from] of open) if (!marks.has(name)) marks.set(name, [from, from])
  if (!units.length) for (const name of seen) warnings.push(`槽位 ${id} 没有字，标记 {${name}} 落在槽位起点`)
  return { id, units, marks, warnings }
}

export function normalizeScript(script: TargetScript): { id: string; text: string }[] {
  if (Array.isArray((script as any)?.slots)) return (script as any).slots.map((x: any) => ({ id: String(x?.id ?? ''), text: String(x?.text ?? '') }))
  return Object.entries(script ?? {}).filter(([k]) => k !== 'language' && k !== 'kind').map(([id, text]) => ({ id, text: String(text ?? '') }))
}

/** 字幕文字（显示侧，去掉标记） */
export const scriptShowText = (p: ParsedSlot) => joinUnits(p.units.map((u) => ({ text: u.show, space: u.space })))

// ---------- 解析 ----------

/** 每个槽位一段配音：局部时间（从 0 起）的词级时间 + 这段音频的时长 */
export type SlotVoice = { durationMs?: number; words: TimedWord[] }

export interface ResolveOptions {
  /** 覆盖模板 fps */
  fps?: number
}

export interface ResolvedUnit { slot: string; index: number; show: string; say: string; startFrame: number; endFrame: number; approx: boolean }
export interface ResolvedMark { name: string; slot: string; units: [number, number] | null; startFrame: number; endFrame: number; approx: boolean; found: boolean }
export interface ResolvedEvent {
  id: string
  system: string
  track: string
  kind: string
  component: string
  startFrame: number
  /** 不含 */
  endFrame: number
  startMs: number
  endMs: number
  /** 时间来自兜底（标记丢失 / 单元序号越界 / 同帧顺延） */
  approx: boolean
  /** 起点落在哪个显示单元（便于核对「揭晓点在哪个词上」） */
  word?: { slot: string; index: number; show: string }
  text?: string
  style?: Record<string, unknown>
  /** 模板事件的动画层组件参数 */
  params?: Record<string, unknown>
  serves: string
}
export interface ResolvedTimeline {
  fps: number
  totalFrames: number
  durationMs: number
  slots: { id: string; startFrame: number; endFrame: number; text: string }[]
  units: ResolvedUnit[]
  marks: Record<string, ResolvedMark>
  events: ResolvedEvent[]
  warnings: string[]
}

/**
 * 解析：模板（对象或手改的 JSON 文本）+ 新脚本 + 每槽配音 → 目标时间线。
 * 槽位按模板顺序首尾相接，槽位帧数 = ceil(配音时长 / 帧长)；段首段尾的静音属于该段（SPEC Q3 §6）。
 */
export function resolveTemplate(templateInput: Template | unknown, script: TargetScript, voice: Record<string, SlotVoice>, o: ResolveOptions = {}): ResolvedTimeline {
  const t = loadTemplate(templateInput)
  const fps = o.fps && o.fps > 0 ? o.fps : t.fps
  const frameMs = 1000 / fps
  const warnings: string[] = []
  const texts = new Map(normalizeScript(script).map((x) => [x.id, x.text]))
  for (const id of texts.keys()) if (!t.slots.some((x) => x.id === id)) warnings.push(`新脚本里的槽位 ${id} 模板里没有，已忽略`)

  // 1. 每个槽位：解析脚本 → 口播词对齐到配音 → 显示单元的局部帧
  const slots: ResolvedTimeline['slots'] = []
  const units: ResolvedUnit[] = []
  const parsed = new Map<string, ParsedSlot>()
  const slotUnits = new Map<string, ResolvedUnit[]>()
  let cursor = 0
  for (const slot of t.slots) {
    const text = texts.get(slot.id)
    if (text === undefined) warnings.push(`新脚本缺槽位 ${slot.id}（${slot.name}），按 0 帧处理`)
    const p = parseSlotScript(slot.id, text ?? '')
    warnings.push(...p.warnings)
    parsed.set(slot.id, p)
    const v = voice?.[slot.id]
    const words = (v?.words ?? []).filter((w) => Number.isFinite(w.startMs) && Number.isFinite(w.endMs))
    const lastEnd = words.reduce((m, w) => Math.max(m, w.endMs), 0)
    const durMs = Math.max(lastEnd, Number.isFinite(v?.durationMs) ? Number(v!.durationMs) : 0)
    if (p.units.some((u) => u.sayUnits.length) && !words.length) warnings.push(`槽位 ${slot.id} 没有配音的词级时间，单元时间按字数在槽内均分（approx）`)
    let frames = Math.ceil(durMs / frameMs - 1e-9)
    const sayCount = p.units.reduce((n, u) => n + u.sayUnits.length, 0)
    if (sayCount && frames < sayCount) frames = sayCount // 每个口播词至少 1 帧
    const tokens = p.units.flatMap((u) => u.sayUnits)
    const aligned = tokens.length ? alignUnits(tokens, words, { startMs: 0, endMs: frames * frameMs, frameMs }).units : []
    const local: ResolvedUnit[] = []
    let k = 0
    let prevEnd = 0
    for (const [index, u] of p.units.entries()) {
      if (!u.sayUnits.length) {
        local.push({ slot: slot.id, index, show: u.show, say: u.say, startFrame: cursor + prevEnd, endFrame: cursor + prevEnd, approx: true })
        continue
      }
      const a = aligned.slice(k, k + u.sayUnits.length)
      k += u.sayUnits.length
      const s = Math.round(a[0].startMs / frameMs)
      const e = Math.max(s + 1, Math.round(a[a.length - 1].endMs / frameMs))
      prevEnd = e
      local.push({ slot: slot.id, index, show: u.show, say: u.say, startFrame: cursor + s, endFrame: cursor + e, approx: a.some((x) => x.approx) || !words.length })
    }
    units.push(...local)
    slotUnits.set(slot.id, local)
    slots.push({ id: slot.id, startFrame: cursor, endFrame: cursor + frames, text: scriptShowText(p) })
    cursor += frames
  }
  const total = cursor
  const slotOf = (id: string) => slots.find((x) => x.id === id)!

  // 2. 标记：词锚（规则 1）或按字数比例兜底（规则 2）
  const marks: Record<string, ResolvedMark> = {}
  for (const m of t.marks) {
    let hit: { slot: string; span: [number, number] } | undefined
    const home = parsed.get(m.cue)
    if (home?.marks.has(m.name) && home.units.length) hit = { slot: m.cue, span: home.marks.get(m.name)! }
    else for (const [id, p] of parsed) if (p.marks.has(m.name) && p.units.length) { hit = { slot: id, span: p.marks.get(m.name)! }; break }
    if (hit) {
      const us = slotUnits.get(hit.slot)!
      const a = us[Math.min(hit.span[0], us.length - 1)]
      const b = us[Math.min(hit.span[1], us.length - 1)]
      marks[m.name] = { name: m.name, slot: hit.slot, units: hit.span, startFrame: a.startFrame, endFrame: Math.max(a.startFrame, b.endFrame), approx: a.approx || b.approx, found: true }
      if (hit.slot !== m.cue) warnings.push(`标记 {${m.name}} 被放到了槽位 ${hit.slot}（模板里在 ${m.cue}），按新位置解析`)
      continue
    }
    const us = slotUnits.get(m.cue) ?? []
    const sl = slotOf(m.cue)
    if (m.required) warnings.push(`新脚本没放标记 {${m.name}}（${m.meaning || '无说明'}），已按原槽位 ${Math.round(m.ratio * 100)}% 处兜底，请核对`)
    if (!us.length) {
      marks[m.name] = { name: m.name, slot: m.cue, units: null, startFrame: sl.startFrame, endFrame: sl.startFrame, approx: true, found: false }
      continue
    }
    const i0 = unitAtRatio(parsed.get(m.cue)!, m.ratio)
    const i1 = m.ratioEnd !== undefined ? Math.max(i0, unitAtRatio(parsed.get(m.cue)!, m.ratioEnd, true)) : i0
    marks[m.name] = { name: m.name, slot: m.cue, units: [i0, i1], startFrame: us[i0].startFrame, endFrame: Math.max(us[i0].startFrame, us[i1].endFrame), approx: true, found: false }
  }

  // 3. 锚点 → 帧（规则 3）
  const point = (a: TemplateAnchor, role: 'at' | 'until', id: string): { frame: number; approx: boolean; slot: string } => {
    const sl = slotOf(a.cue)
    let base: number
    let approx = false
    let slot = a.cue
    if (a.text) {
      const us = slotUnits.get(a.cue) ?? []
      const span = findTextUnits(us, a.text)
      if (!span) {
        warnings.push(`事件 ${id}.${role} 的文字锚「${a.text}」在新文案槽位 ${a.cue} 里找不到，已按槽位起点放（approx），请核对文案或模板`)
        base = sl.startFrame
        approx = true
      } else {
        const u = a.edge === 'start' ? us[span[0]] : us[span[1]]
        base = a.edge === 'start' ? u.startFrame : u.endFrame
        approx = u.approx
      }
    } else if (a.word === null) base = a.edge === 'start' ? sl.startFrame : sl.endFrame
    else if (typeof a.word === 'number') {
      const us = slotUnits.get(a.cue) ?? []
      if (!us.length) { base = sl.startFrame; approx = true }
      else {
        if (a.word >= us.length) { warnings.push(`事件 ${id}.${role} 的单元序号 ${a.word} 超出槽位 ${a.cue}（共 ${us.length} 个），按最后一个`); approx = true }
        const u = us[Math.min(a.word, us.length - 1)]
        base = a.edge === 'start' ? u.startFrame : u.endFrame
        approx = approx || u.approx
      }
    } else {
      const m = marks[a.word]
      base = a.edge === 'start' ? m.startFrame : m.endFrame
      approx = m.approx || !m.found
      slot = m.slot
    }
    const f = base + Math.round(a.offsetMs / frameMs)
    return { frame: Math.max(0, Math.min(total, f)), approx, slot }
  }

  type Draft = ResolvedEvent & { order: number; slotEnd: number; hasUntil: boolean }
  const drafts: Draft[] = t.events.map((e, order) => {
    const a = point(e.at, 'at', e.id)
    const u = e.until ? point(e.until, 'until', e.id) : undefined
    const startFrame = Math.min(a.frame, Math.max(0, total - 1))
    return {
      id: e.id, system: e.system, track: e.track, kind: e.kind, component: e.component,
      startFrame, endFrame: u ? u.frame : -1, startMs: 0, endMs: 0, approx: a.approx || !!u?.approx,
      ...(e.text ? { text: e.text } : {}), ...(e.style ? { style: e.style as Record<string, unknown> } : {}), ...(e.params ? { params: e.params } : {}), serves: e.serves,
      order, slotEnd: slotOf(a.slot).endFrame, hasUntil: !!u,
    }
  })

  // 4. 持续 + 5. 同轨不重叠
  const events: ResolvedEvent[] = []
  const tracks = new Map<string, Draft[]>()
  for (const d of drafts) tracks.set(d.track, [...(tracks.get(d.track) ?? []), d])
  for (const [track, list] of tracks) {
    list.sort((x, y) => x.startFrame - y.startFrame || x.order - y.order)
    // 起点严格递增：同帧的顺延一帧
    for (let k = 1; k < list.length; k++) {
      if (list[k].startFrame <= list[k - 1].startFrame) {
        warnings.push(`轨道 ${track} 的事件 ${list[k].id} 与 ${list[k - 1].id} 起点撞在同一帧，已顺延 1 帧（approx）：多半是锚点没落到各自的词上，请核对模板锚点`)
        list[k].startFrame = list[k - 1].startFrame + 1
        list[k].approx = true
      }
    }
    for (let k = 0; k < list.length; k++) {
      const d = list[k]
      const next = list[k + 1]
      // 持续：until，或槽位结束（起点已越过槽位时到下一个事件 / 片尾）；都不晚于同轨下一个开始（cut）
      let end = d.hasUntil ? d.endFrame : d.slotEnd > d.startFrame ? d.slotEnd : (next?.startFrame ?? total)
      if (next) end = Math.min(end, next.startFrame)
      d.endFrame = Math.min(total, Math.max(d.startFrame + 1, end))
      if (d.endFrame - d.startFrame === 1 && d.startFrame < total && !ONE_FRAME_OK.has(d.component)) {
        warnings.push(`事件 ${d.id}（${d.component}）只有 1 帧，画面上几乎看不见：多半是同轨下一个事件紧贴着开始或 until 锚错了，请核对模板锚点`)
      }
    }
    const kept = list.filter((d) => {
      if (d.startFrame < total && d.endFrame > d.startFrame) return true
      warnings.push(`轨道 ${track} 的事件 ${d.id} 放不下（片长 ${total} 帧），已丢弃`)
      return false
    })
    for (const d of kept) {
      const { order: _o, slotEnd: _s, hasUntil: _h, ...rest } = d
      const w = units.find((u) => u.startFrame <= d.startFrame && d.startFrame < u.endFrame) ?? units.find((u) => u.startFrame >= d.startFrame)
      events.push({ ...rest, startMs: Math.round(d.startFrame * frameMs), endMs: Math.round(d.endFrame * frameMs), ...(w ? { word: { slot: w.slot, index: w.index, show: w.show } } : {}) })
    }
  }
  events.sort((x, y) => x.startFrame - y.startFrame || x.track.localeCompare(y.track))
  return { fps, totalFrames: total, durationMs: Math.round(total * frameMs), slots, units, marks, events, warnings: [...new Set(warnings)] }
}

/** 音效这类瞬时事件 1 帧是正常的，不提示 */
const ONE_FRAME_OK = new Set(['sfx', 'music'])

const textKey = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** 文字锚：在槽位的显示单元里找第一次出现 text 的位置（忽略空白与标点、大小写），返回 [首单元, 末单元] */
export function findTextUnits(units: Pick<ResolvedUnit, 'show' | 'say'>[], text: string): [number, number] | null {
  const needle = textKey(text)
  if (!needle) return null
  for (const side of ['show', 'say'] as const) {
    let hay = ''
    const owner: number[] = []
    units.forEach((u, k) => {
      const t = textKey(u[side])
      hay += t
      for (let n = 0; n < t.length; n++) owner.push(k)
    })
    const at = hay.indexOf(needle)
    if (at >= 0) return [owner[at], owner[at + needle.length - 1]]
  }
  return null
}

/** 按字数权重在槽位里找相对位置对应的显示单元（end = 区间结束：取包含该位置的单元） */
function unitAtRatio(p: ParsedSlot, ratio: number, end = false): number {
  const w = p.units.map((u) => Math.max(1, u.sayUnits.reduce((n, x) => n + x.weight, 0)))
  const total = w.reduce((a, b) => a + b, 0)
  const target = ratio * total
  let acc = 0
  for (let i = 0; i < w.length; i++) {
    if (end ? acc + w[i] >= target - 1e-9 : acc + w[i] > target + 1e-9) return i
    acc += w[i]
  }
  return w.length - 1
}

