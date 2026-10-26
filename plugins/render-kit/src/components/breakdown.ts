/**
 * 拆解收拢图解：概念大字弹出 → 拆成 N 张卡片沿贝塞尔弧线飞到各自位置并回弹落定 → 卡片沿弧线收拢进结论面板。
 * 三个阶段的边界由 splitAt / foldAt（窗口比例）定，逐卡错峰；窗口放不下直接报错，不加速、不补项。
 * 玩法与动作数学改编自 adu-motion-video（MIT）的「概念 → 分解 → 收拢」，声明见 ../../THIRD-PARTY-NOTICES.md。
 */
import { bezier, out5, settle, smooth5, spring, type Point } from '../easing'
import { clamp, h, num, place, progress, px, textPaint, type VNode } from '../html'
import { mergeParams } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

export interface BreakdownParams {
  /** 概念大字（如「蒸馏」） */
  concept: string
  /** 拆出的部分（2–5 个；不补项） */
  parts: string[]
  /** 结论面板主文字 */
  conclusion: string
  /** 结论面板下方小注 */
  note: string
  /** 开始拆解的位置（占窗口比例） */
  splitAt: number
  /** 开始收拢的位置（占窗口比例） */
  foldAt: number
  /** 概念字号（按 1080 宽） */
  conceptSize: number
  /** 卡片文字字号 */
  fontSize: number
  /** 卡片最大高度 */
  cardHeight: number
  color: string
  accent: string
  card: string
}

const DEFAULTS: BreakdownParams = {
  concept: '',
  parts: [],
  conclusion: '',
  note: '',
  splitAt: 0.3,
  foldAt: 0.7,
  conceptSize: 190,
  fontSize: 54,
  cardHeight: 230,
  color: '#ffffff',
  accent: '#ffd84a',
  card: 'rgba(17,17,17,0.82)',
}

/** 各阶段帧数 */
const CONCEPT_IN = 12
const CONCEPT_OUT = 8
const FLY = 18
const FLY_GAP = 4
const FOLD = 14
const FOLD_GAP = 2
const PANEL = 18
const FADE = 4

export interface BreakdownSchedule {
  split: number
  fold: number
  concept: [number, number]
  conceptOut: [number, number]
  /** 每张卡飞出落位 [起, 止) */
  fly: [number, number][]
  /** 每张卡收拢 [起, 止) */
  fold_: [number, number][]
  panel: [number, number]
}

export class BreakdownError extends Error {}

/** 排期（纯函数）：校验三个阶段都放得下 */
export function breakdownSchedule(n: number, window: [number, number], splitAt: number, foldAt: number): BreakdownSchedule {
  const [s, e] = window
  const total = e - s
  if (!(splitAt > 0 && splitAt < foldAt && foldAt < 1)) throw new BreakdownError(`splitAt（${splitAt}）与 foldAt（${foldAt}）必须满足 0 < splitAt < foldAt < 1`)
  const split = s + Math.round(total * splitAt)
  const fold = s + Math.round(total * foldAt)
  if (split - s < CONCEPT_IN / 2) throw new BreakdownError(`概念阶段只有 ${split - s} 帧，至少需要 ${Math.ceil(CONCEPT_IN / 2)} 帧，请延长窗口或调大 splitAt`)
  const flyNeed = (n - 1) * FLY_GAP + FLY
  if (fold - split < flyNeed) throw new BreakdownError(`拆解阶段只有 ${fold - split} 帧，${n} 张卡需要 ${flyNeed} 帧，请延长窗口或拉开 splitAt / foldAt`)
  const foldNeed = (n - 1) * FOLD_GAP + FOLD + 8
  if (e - fold < foldNeed) throw new BreakdownError(`收拢阶段只有 ${e - fold} 帧，需要 ${foldNeed} 帧，请延长窗口或调小 foldAt`)
  return {
    split,
    fold,
    concept: [s, s + CONCEPT_IN],
    conceptOut: [split, split + CONCEPT_OUT],
    fly: Array.from({ length: n }, (_, i): [number, number] => [split + i * FLY_GAP, split + i * FLY_GAP + FLY]),
    fold_: Array.from({ length: n }, (_, i): [number, number] => [fold + i * FOLD_GAP, fold + i * FOLD_GAP + FOLD]),
    panel: [fold + 6, fold + 6 + PANEL],
  }
}

function normalize(input: unknown, _stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.parts = p.parts.map(String).filter((x) => x.trim())
  if (!p.concept.trim()) errors.push('拆解图没有概念文字')
  if (!p.conclusion.trim()) errors.push('拆解图没有结论文字')
  if (p.parts.length < 2) errors.push('拆解图至少要 2 个部分（不会替你补项）')
  else if (p.parts.length > 5) errors.push(`拆解图最多 5 个部分，现在有 ${p.parts.length} 个，请拆成两段`)
  for (const t of p.parts) if ([...t].length > 8) warnings.push(`部分「${t}」超过 8 个字，卡片里可能放不下，建议缩短`)
  if ([...p.concept].length > 5) warnings.push(`概念「${p.concept}」超过 5 个字，可能超出画面，建议调小 conceptSize`)
  if (!errors.length) {
    try { breakdownSchedule(p.parts.length, window, p.splitAt, p.foldAt) } catch (e: any) { errors.push(String(e.message)) }
  }
  return { params: p, errors, warnings }
}

/** 卡片落位（中心点）与尺寸：最多 3 列，超出折第二行 */
export function cardSlots(n: number, stage: Stage, cardHeight: number): { slots: Point[]; w: number; hgt: number } {
  const W = stage.width
  const H = stage.height
  const u = stage.u
  const gap = 24 * u
  const cols = n <= 3 ? n : Math.ceil(n / 2)
  const rows = Math.ceil(n / cols)
  const areaW = 0.88 * W
  const regionH = 0.3 * H
  const w = (areaW - gap * (cols - 1)) / cols
  const hgt = Math.min(cardHeight * u, (regionH - gap * (rows - 1)) / rows)
  const top = 0.4 * H + (regionH - (rows * hgt + gap * (rows - 1))) / 2
  const slots: Point[] = []
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols)
    const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols
    const c = i - r * cols
    const rowW = inRow * w + (inRow - 1) * gap
    slots.push([(W - rowW) / 2 + c * (w + gap) + w / 2, top + r * (hgt + gap) + hgt / 2])
  }
  return { slots, w, hgt }
}

/** 卡片文字字号：不超过设定值，且保证最长的字一行放得下、序号 + 文字放得进卡片高度（横屏 5 张两行时卡片很扁） */
export function cardFontSize(parts: string[], w: number, hgt: number, base: number, u: number): number {
  const longest = Math.max(2, ...parts.map((t) => [...t].length))
  return Math.min(base, (w - 40 * u) / longest, hgt / 2.2)
}

function renderFrame(p: BreakdownParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s, endFrame: e, stage } = ctx
  const u = stage.u
  const n = p.parts.length
  const sch = breakdownSchedule(n, [s, e], p.splitAt, p.foldAt)
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const parts: VNode[] = []
  const origin: Point = [stage.width / 2, 0.24 * stage.height]
  const panelC: Point = [stage.width / 2, 0.8 * stage.height]

  // 概念大字（带错位的浅色影子）：弹出，拆解时淡掉
  const cq = spring(progress(t, sch.concept[0], sch.concept[1]))
  const cOut = smooth5(progress(t, sch.conceptOut[0], sch.conceptOut[1]))
  const cOp = clamp(progress(t, sch.concept[0], sch.concept[0] + 3) * (1 - cOut), 0, 1)
  if (cOp > 0) {
    const word = (dx: number, dy: number, color: string, stroke: boolean) => h('div', {
      ...place({ x: 0.5, y: 0.24, anchor: 'center' }, stage, `translate(${px(dx * u)}, ${px((dy + 60 * (1 - cq)) * u)}) scale(${num(0.9 + 0.1 * cq)})`),
      whiteSpace: 'nowrap', fontSize: px(p.conceptSize * u), lineHeight: 1.1, opacity: num(cOp),
    }, h('span', textPaint({ color, ...(stroke ? { stroke: 10, strokeColor: '#111111', shadow: 16 } : {}) }, u), p.concept))
    parts.push(word(14, 12, 'rgba(255,216,74,0.35)', false), word(0, 0, p.accent, true))
  }

  // 卡片：飞出（出弧线 + 回弹） → 停留 → 收拢（进弧线 + 缩小淡出）
  const { slots, w, hgt } = cardSlots(n, stage, p.cardHeight)
  const fs = cardFontSize(p.parts, w, hgt, p.fontSize * u, u)
  p.parts.forEach((label, i) => {
    const fk = progress(t, sch.fly[i][0], sch.fly[i][1])
    if (fk <= 0) return
    const slot = slots[i]
    const ok = progress(t, sch.fold_[i][0], sch.fold_[i][1])
    let pos: Point
    let scale: number
    let opacity: number
    if (ok <= 0) {
      const c1: Point = [origin[0] + (slot[0] - origin[0]) * 0.1, origin[1] + (slot[1] - origin[1]) * 0.55]
      const c2: Point = [slot[0], slot[1] - (slot[1] - origin[1]) * 0.15]
      pos = bezier(origin, c1, c2, slot, out5(fk))
      scale = 0.5 + 0.5 * spring(fk)
      opacity = clamp(fk * 5, 0, 1)
    } else {
      const k = smooth5(ok)
      pos = bezier(slot, [slot[0], slot[1] - 40 * u], [panelC[0] + (slot[0] - panelC[0]) * 0.3, panelC[1] - 140 * u], panelC, k)
      scale = 1 - 0.45 * k
      opacity = 1 - clamp((ok - 0.55) / 0.45, 0, 1)
    }
    if (opacity < 0.002) return
    parts.push(h('div', {
      position: 'absolute', left: px(pos[0] - w / 2), top: px(pos[1] - hgt / 2), width: px(w), height: px(hgt), opacity: num(opacity), transform: `scale(${num(Math.max(0, scale))})`,
      background: p.card, border: `${px(4 * u)} solid ${p.accent}`, borderRadius: px(28 * u), display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: px(8 * u),
    }, [
      h('div', { fontSize: px(fs * 0.5), lineHeight: 1 }, h('span', textPaint({ color: p.accent }, u), `0${i + 1}`)),
      h('div', { fontSize: px(fs), lineHeight: 1.15, whiteSpace: 'nowrap' }, h('span', textPaint({ color: p.color, stroke: 4, strokeColor: '#111111' }, u), label)),
    ]))
  })

  // 结论面板：从下方回弹升起
  const pq = progress(t, sch.panel[0], sch.panel[1])
  if (pq > 0) {
    const q = settle(pq)
    parts.push(h('div', {
      ...place({ x: 0.5, y: 0.8, width: 0.88, anchor: 'center' }, stage, `translateY(${px(90 * u * (1 - q))})`),
      opacity: num(clamp(pq * 4, 0, 1)), background: p.card, border: `${px(5 * u)} solid ${p.accent}`, borderRadius: px(32 * u), padding: `${px(30 * u)} ${px(36 * u)}`,
      textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: px(10 * u),
    }, [
      h('div', { fontSize: px(p.fontSize * 1.25 * u), lineHeight: 1.15 }, h('span', textPaint({ color: p.accent, stroke: 5, strokeColor: '#111111' }, u), p.conclusion)),
      p.note ? h('div', { fontSize: px(p.fontSize * 0.5 * u), lineHeight: 1.2 }, h('span', textPaint({ color: p.color }, u), p.note)) : null,
    ]))
  }
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, parts)
}

export const breakdown: Component<BreakdownParams> = {
  id: 'breakdown',
  label: '拆解收拢图解',
  doc: {
    concept: { desc: '概念大字（5 字内）' },
    parts: { desc: '拆出的部分，2–5 个，每个 8 字内；不够不补、多了报错' },
    conclusion: { desc: '结论面板主文字' },
    note: { desc: '结论小注（可空）' },
    splitAt: { desc: '开始拆解的位置（窗口比例 0–1）' },
    foldAt: { desc: '开始收拢的位置（窗口比例，要晚于 splitAt）' },
    conceptSize: { desc: '概念字号（按 1080 宽）' },
    cardHeight: { desc: '卡片最大高度（按 1080 宽）' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
