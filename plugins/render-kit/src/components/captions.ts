/**
 * 逐词高亮字幕（SPEC Q4 / Q12）。
 * - 时间：单元时间来自对齐（ResolvedTimeline.units），提前 / 拖尾只放大可见包络，从不改单元时间；
 * - 交接 cut：同一说话人前一块最多留到下一块开口（不短于自己念完）；按说话人分开算；
 * - 当前词独占：激活止点 = min(自身止点, 下一个单元起点)；
 * - 中文：每行最多 N 个单元、最多几行，超出报错（不自动缩字号）；禁合成粗体，要粗用描边。
 */
import { clamp, ease, h, num, pct, place, progress, px, textPaint, type Child, type Placement, type Style, type VNode } from '../html'
import { isNum, mergeParams, oneOf } from '../params'
import type { Box, Component, FrameCtx, Stage } from '../types'

export interface CaptionUnit {
  text: string
  startFrame: number
  /** 不含；= startFrame 表示只显示不说 */
  endFrame: number
  role?: string
  /** 前面有作者写的空格 */
  space?: boolean
}

export interface CaptionPaint {
  fontSize: number
  color: string
  stroke: number
  strokeColor: string
  shadow: number
  shadowColor: string
  activeColor: string
  activeStrokeColor: string
  box: { enabled: boolean; color: string; padX: number; padY: number; radius: number }
}

export interface CaptionParams {
  units: CaptionUnit[]
  /** 显式切块（单元序号闭区间）；不给就按标点 / 槽位 / 每块上限自动切 */
  cues: { units: [number, number]; role?: string }[] | null
  /** 字幕只在这些窗口里出现（来自模板的 caption 事件）；null = 全片 */
  windows: [number, number][] | null
  placement: Placement
  layout: { align: 'center' | 'left' | 'right'; wrap: 'word' | 'char'; maxUnitsPerLine: number; maxLines: number; lineHeight: number; autospace: boolean; spacingTrim: 'normal' | 'space-all' | 'space-first' | 'trim-start' }
  paint: CaptionPaint
  motion: {
    cueIn: 'pop' | 'fade' | 'none'
    cueInFrames: number
    cueOut: 'fade' | 'none'
    cueOutFrames: number
    unitReveal: 'all' | 'onStart' | 'typewriter'
    highlight: 'off' | 'current' | 'trail'
    highlightTransition: 'step' | 'wipe'
    activePop: number
    activePopFrames: number
  }
  timing: { leadFrames: number; tailFrames: number; handoff: 'cut' | 'overlap' }
  /** 样式规则（说话人着色 / 某一句换样式）：按顺序叠加，后面的覆盖前面的 */
  styleRules: { style: Partial<CaptionPaint>; role?: string; window?: [number, number] }[]
  /** 跟随人物（接口先留，SPEC Q4）：每个角色每帧一个归一化框或 null，帧数必须等于全片帧数 */
  regions: Record<string, (Box | null)[]> | null
}

const DEFAULTS: CaptionParams = {
  units: [],
  cues: null,
  windows: null,
  placement: { x: 0.5, y: 0.8, width: 0.86, anchor: 'center' },
  layout: { align: 'center', wrap: 'char', maxUnitsPerLine: 12, maxLines: 2, lineHeight: 1.25, autospace: false, spacingTrim: 'normal' },
  paint: {
    fontSize: 72, color: '#ffffff', stroke: 7, strokeColor: '#111111', shadow: 10, shadowColor: 'rgba(0,0,0,0.45)',
    activeColor: '#ffd84a', activeStrokeColor: '#111111',
    box: { enabled: false, color: 'rgba(0,0,0,0.55)', padX: 24, padY: 10, radius: 14 },
  },
  motion: { cueIn: 'pop', cueInFrames: 5, cueOut: 'none', cueOutFrames: 3, unitReveal: 'all', highlight: 'current', highlightTransition: 'step', activePop: 1.12, activePopFrames: 4 },
  timing: { leadFrames: 2, tailFrames: 6, handoff: 'cut' },
  styleRules: [],
  regions: null,
}

export interface ScheduledCue {
  id: string
  role: string
  /** 单元序号闭区间 */
  units: [number, number]
  /** 念白 [起, 止) */
  timed: [number, number]
  /** 可见 [起, 止) */
  visible: [number, number]
}

const STRONG = /[。！？!?；;…]$/
const WEAK = /[，,、：:]$/

/** 自动切块：槽位 / 说话人边界、句末标点必断；逗号在块里已有 ≥ 6 个单元时断；单块上限 = 每行 × 行数 */
export function buildCues(units: CaptionUnit[], o: { maxUnits: number; breaks?: number[] }): { units: [number, number]; role?: string }[] {
  const cues: { units: [number, number]; role?: string }[] = []
  const hard = new Set(o.breaks ?? [])
  let from = 0
  for (let i = 0; i < units.length; i++) {
    const n = i - from + 1
    const next = units[i + 1]
    const end = !next || hard.has(i + 1) || (next.role ?? '') !== (units[i].role ?? '') || STRONG.test(units[i].text) || (WEAK.test(units[i].text) && n >= 6) || n >= o.maxUnits
    if (end) {
      cues.push({ units: [from, i], ...(units[i].role ? { role: units[i].role } : {}) })
      from = i + 1
    }
  }
  return cues
}

/** 字幕排期（纯函数）：念白时间、可见包络、按说话人 cut 交接；不满足包络规则直接抛错 */
export function scheduleCaptions(units: CaptionUnit[], cues: { units: [number, number]; role?: string }[], timing: CaptionParams['timing'], totalFrames: number): ScheduledCue[] {
  const out: ScheduledCue[] = cues.map((c, k) => {
    const us = units.slice(c.units[0], c.units[1] + 1)
    const spoken = us.filter((u) => u.endFrame > u.startFrame)
    const s = spoken.length ? Math.min(...spoken.map((u) => u.startFrame)) : us[0]?.startFrame ?? 0
    const e = spoken.length ? Math.max(...spoken.map((u) => u.endFrame)) : s + 1
    return {
      id: `c${k + 1}`, role: c.role ?? us[0]?.role ?? 'default', units: c.units, timed: [s, e],
      visible: [Math.max(0, s - Math.max(0, timing.leadFrames)), Math.min(Math.max(totalFrames, e), e + Math.max(0, timing.tailFrames))],
    }
  })
  if (timing.handoff === 'cut') {
    const byRole = new Map<string, ScheduledCue[]>()
    for (const c of out) byRole.set(c.role, [...(byRole.get(c.role) ?? []), c])
    for (const list of byRole.values()) {
      list.sort((a, b) => a.timed[0] - b.timed[0])
      for (let k = 0; k + 1 < list.length; k++) {
        const a = list[k]
        const b = list[k + 1]
        a.visible[1] = Math.max(a.timed[1], Math.min(a.visible[1], b.timed[0]))
        b.visible[0] = Math.max(b.visible[0], a.visible[1])
      }
    }
  }
  for (const c of out) {
    if (!(c.visible[0] <= c.timed[0] && c.visible[1] >= c.timed[1] && c.visible[1] > c.visible[0])) {
      throw new Error(`字幕块 ${c.id} 的可见区间 [${c.visible}] 包不住念白 [${c.timed}]（同一说话人的两句念白重叠了），请改切块`)
    }
  }
  return out
}

/** 当前词独占：激活止点 = min(自身止点, 下一个单元起点) */
export function activeEnd(units: CaptionUnit[], i: number) {
  const next = units.slice(i + 1).find((u) => u.endFrame > u.startFrame)
  return Math.max(units[i].startFrame + (units[i].endFrame > units[i].startFrame ? 1 : 0), next ? Math.min(units[i].endFrame, next.startFrame) : units[i].endFrame)
}

/** 结构化折行：每行最多 N 个单元 */
export function splitLines(from: number, to: number, perLine: number): [number, number][] {
  const lines: [number, number][] = []
  for (let a = from; a <= to; a += perLine) lines.push([a, Math.min(to, a + perLine - 1)])
  return lines
}

interface Prepared extends CaptionParams { schedule: ScheduledCue[] }

const graphemes = (s: string) => {
  const seg = (Intl as any).Segmenter ? new (Intl as any).Segmenter('zh', { granularity: 'grapheme' }) : null
  return seg ? [...seg.segment(s)].map((x: any) => x.segment as string) : [...s]
}

function normalize(input: unknown, stage: Stage) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings) as Prepared
  p.layout.align = oneOf(p.layout.align, ['center', 'left', 'right'] as const, 'center', 'layout.align', warnings)
  p.layout.wrap = oneOf(p.layout.wrap, ['word', 'char'] as const, 'char', 'layout.wrap', warnings)
  p.motion.cueIn = oneOf(p.motion.cueIn, ['pop', 'fade', 'none'] as const, 'pop', 'motion.cueIn', warnings)
  p.motion.cueOut = oneOf(p.motion.cueOut, ['fade', 'none'] as const, 'none', 'motion.cueOut', warnings)
  p.motion.unitReveal = oneOf(p.motion.unitReveal, ['all', 'onStart', 'typewriter'] as const, 'all', 'motion.unitReveal', warnings)
  p.motion.highlight = oneOf(p.motion.highlight, ['off', 'current', 'trail'] as const, 'current', 'motion.highlight', warnings)
  p.motion.highlightTransition = oneOf(p.motion.highlightTransition, ['step', 'wipe'] as const, 'step', 'motion.highlightTransition', warnings)
  p.timing.handoff = oneOf(p.timing.handoff, ['cut', 'overlap'] as const, 'cut', 'timing.handoff', warnings)
  p.layout.maxUnitsPerLine = Math.max(1, Math.round(p.layout.maxUnitsPerLine))
  p.layout.maxLines = Math.max(1, Math.round(p.layout.maxLines))
  const units = (Array.isArray(p.units) ? p.units : []).filter((u) => u && typeof u.text === 'string' && isNum(u.startFrame) && isNum(u.endFrame))
  p.units = units.map((u) => ({ ...u, startFrame: Math.round(u.startFrame), endFrame: Math.max(Math.round(u.startFrame), Math.round(u.endFrame)) }))
  for (let i = 1; i < p.units.length; i++) if (p.units[i].startFrame < p.units[i - 1].startFrame) errors.push(`字幕单元 ${i}「${p.units[i].text}」的起点早于前一个，时间线不单调`)
  const max = p.layout.maxUnitsPerLine * p.layout.maxLines
  const cues = Array.isArray(p.cues) && p.cues.length ? p.cues : buildCues(p.units, { maxUnits: max })
  for (const [k, c] of cues.entries()) {
    const [a, b] = c.units ?? [-1, -1]
    if (!(Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= a && b < p.units.length)) { errors.push(`字幕块 ${k + 1} 的单元区间 [${c.units}] 不合法`); continue }
    if (b - a + 1 > max) errors.push(`字幕块 ${k + 1}「${p.units.slice(a, b + 1).map((u) => u.text).join('')}」有 ${b - a + 1} 个单元，超过每行 ${p.layout.maxUnitsPerLine} × ${p.layout.maxLines} 行，请改切块（不自动缩字号）`)
  }
  if (p.regions) {
    for (const [role, seq] of Object.entries(p.regions)) {
      if (!Array.isArray(seq) || seq.length !== stage.totalFrames) errors.push(`跟随区域 ${role} 有 ${Array.isArray(seq) ? seq.length : 0} 帧，必须等于全片 ${stage.totalFrames} 帧`)
    }
  }
  if (!errors.length) {
    try {
      p.schedule = scheduleCaptions(p.units, cues, p.timing, stage.totalFrames)
    } catch (e: any) {
      errors.push(String(e?.message ?? e))
    }
  }
  p.schedule ??= []
  return { params: p, errors, warnings }
}

function paintAt(p: Prepared, role: string, frame: number): CaptionPaint {
  let paint = p.paint
  for (const r of p.styleRules ?? []) {
    if (r.role && r.role !== role) continue
    if (r.window && !(r.window[0] <= frame && frame < r.window[1])) continue
    paint = { ...paint, ...r.style, box: { ...paint.box, ...(r.style?.box ?? {}) } }
  }
  return paint
}

const inWindows = (w: [number, number][] | null, f: number) => !w || w.some(([a, b]) => a <= f && f < b)

function renderFrame(p: Prepared, _tMs: number, ctx: FrameCtx): VNode | null {
  const f = ctx.frame
  if (!inWindows(p.windows, f)) return null
  const { stage } = ctx
  const u = stage.u
  const cues: VNode[] = []
  for (const c of p.schedule) {
    if (!(c.visible[0] <= f && f < c.visible[1])) continue
    let placement = p.placement
    const region = p.regions?.[c.role]
    if (region) {
      const b = region[f]
      if (!b) continue // 这一帧没有人物框：字幕透明
      placement = { ...placement, x: b[0] + b[2] / 2, y: b[1], anchor: 'bottom' }
    }
    const paint = paintAt(p, c.role, f)
    // 整块入场 / 出场
    let scale = 1
    let opacity = 1
    const inT = progress(f, c.visible[0], c.visible[0] + Math.max(1, p.motion.cueInFrames))
    if (p.motion.cueIn === 'pop') { scale = 0.72 + 0.28 * ease.outBack(inT); opacity = clamp(inT * 2, 0, 1) }
    else if (p.motion.cueIn === 'fade') opacity = inT
    if (p.motion.cueOut === 'fade') opacity *= 1 - progress(f, c.visible[1] - Math.max(1, p.motion.cueOutFrames), c.visible[1])
    const lines = splitLines(c.units[0], c.units[1], p.layout.maxUnitsPerLine).map(([a, b]) => {
      const spans: Child[] = []
      for (let i = a; i <= b; i++) spans.push(unitSpan(p, paint, i, i === a, f, u))
      return h('div', { wordBreak: p.layout.wrap === 'char' ? 'break-all' : 'keep-all' }, spans)
    })
    const style: Style = {
      ...place(placement, stage, `scale(${num(scale)})`),
      opacity: num(opacity),
      textAlign: p.layout.align,
      fontSize: px(paint.fontSize * u),
      lineHeight: num(p.layout.lineHeight),
      textAutospace: p.layout.autospace ? 'normal' : 'no-autospace',
      textSpacingTrim: p.layout.spacingTrim,
      ...(paint.box.enabled ? { background: paint.box.color, padding: `${px(paint.box.padY * u)} ${px(paint.box.padX * u)}`, borderRadius: px(paint.box.radius * u) } : {}),
    }
    cues.push(h('div', style, lines, { 'data-cue': c.id }))
  }
  return cues.length ? h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' }, cues) : null
}

function unitSpan(p: Prepared, paint: CaptionPaint, i: number, lineStart: boolean, f: number, u: number): Child {
  const unit = p.units[i]
  const s = unit.startFrame
  const spoken = unit.endFrame > s
  const aEnd = activeEnd(p.units, i)
  // 出现方式
  let text = unit.text
  if (p.motion.unitReveal !== 'all' && spoken) {
    if (f < s) text = ''
    else if (p.motion.unitReveal === 'typewriter') {
      const g = graphemes(unit.text)
      const n = Math.min(g.length, Math.floor(((f - s + 1) / Math.max(1, unit.endFrame - s)) * g.length + 1e-9))
      text = g.slice(0, Math.max(1, n)).join('')
    }
  }
  const lead = unit.space && !lineStart ? ' ' : ''
  if (!text) return lead ? h('span', { visibility: 'hidden' }, lead + unit.text) : h('span', { visibility: 'hidden' }, unit.text)
  // 高亮状态
  const current = spoken && s <= f && f < aEnd
  const lit = p.motion.highlight === 'current' ? current : p.motion.highlight === 'trail' ? spoken && f >= s : false
  const base = textPaint({ color: paint.color, stroke: paint.stroke, strokeColor: paint.strokeColor, shadow: paint.shadow, shadowColor: paint.shadowColor }, u)
  const hot = textPaint({ color: paint.activeColor, stroke: paint.stroke, strokeColor: paint.activeStrokeColor }, u)
  let scale = 1
  if (current && p.motion.activePop > 1) scale = 1 + (p.motion.activePop - 1) * (1 - ease.outCubic(progress(f, s, s + Math.max(1, p.motion.activePopFrames))))
  const wrap: Style = { display: 'inline-block', position: 'relative', whiteSpace: 'pre', ...(scale !== 1 ? { transform: `scale(${num(scale)})` } : {}) }
  if (!lit) return h('span', { ...wrap, ...base }, lead + text)
  if (p.motion.highlightTransition === 'step' || !(f < aEnd)) return h('span', { ...wrap, ...base, ...hot }, lead + text)
  // 擦除：高亮层按该词时长从左往右裁切显示
  const k = progress(f + 1, s, aEnd)
  return h('span', { ...wrap, ...base }, [
    lead + text,
    h('span', { position: 'absolute', left: 0, top: 0, whiteSpace: 'pre', clipPath: `inset(0 ${pct((1 - k) * 100)} 0 0)`, ...hot, textShadow: 'none' }, lead + text),
  ])
}

export const captions: Component<Prepared> = {
  id: 'captions',
  label: '逐词高亮字幕',
  doc: {
    units: { desc: '显示单元（字 / 词）及其起止帧，来自 ResolvedTimeline.units' },
    cues: { desc: '显式切块（单元序号闭区间 + 说话人）；不给就按标点 / 每块上限自动切' },
    windows: { desc: '字幕只在这些帧窗口里出现（模板的 caption 事件）' },
    placement: { desc: '位置：x / y / width 为相对画面 0–1，anchor 为锚点' },
    layout: { desc: '对齐、折行（按字 / 按词）、每行最多单元数（默认 12）、最多行数（默认 2）、中西文间距、标点挤压' },
    paint: { desc: '字号（按 1080 宽）、填充、描边、阴影、当前词颜色、底框' },
    motion: { desc: '整块入场（pop / fade）、单元出现（all / onStart / typewriter）、高亮（off / current / trail）、过渡（step / wipe）、当前词弹跳' },
    timing: { desc: '提前 / 拖尾帧数、交接（cut / overlap）' },
    styleRules: { desc: '样式规则：[{style, role?, window?}] 按顺序叠加（说话人着色 / 某句换样式）' },
    regions: { desc: '跟随人物（预留）：{角色: 每帧 [x,y,w,h] 或 null}，帧数必须等于全片' },
  },
  defaults: DEFAULTS as Prepared,
  normalize,
  renderFrame,
}
