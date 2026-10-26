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
  /** 结论面板底（不透明，收拢时不透出卡片） */
  panel: string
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
  card: 'linear-gradient(160deg, rgba(36,42,66,0.96), rgba(15,18,32,0.96))',
  panel: 'linear-gradient(160deg, #272e4d, #10121f)',
}

/** 各阶段帧数 */
const CONCEPT_IN = 12
const CONCEPT_OUT = 12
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

/** 卡片落位（中心点）与尺寸：竖屏单列纵排（整行宽卡片），横屏最多 3 列、超出折第二行 */
export function cardSlots(n: number, stage: Stage, cardHeight: number): { slots: Point[]; w: number; hgt: number; list: boolean } {
  const W = stage.width
  const H = stage.height
  const u = stage.u
  const gap = 24 * u
  const list = H >= W
  const cols = list ? 1 : n <= 3 ? n : Math.ceil(n / 2)
  const rows = Math.ceil(n / cols)
  const areaW = 0.88 * W
  const regionH = (list ? 0.42 : 0.43) * H
  const w = (areaW - gap * (cols - 1)) / cols
  const hgt = Math.min((list ? Math.min(cardHeight, 220) : cardHeight) * u, (regionH - gap * (rows - 1)) / rows)
  const top = (list ? 0.3 : 0.27) * H + (regionH - (rows * hgt + gap * (rows - 1))) / 2
  const slots: Point[] = []
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols)
    const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols
    const c = i - r * cols
    const rowW = inRow * w + (inRow - 1) * gap
    slots.push([(W - rowW) / 2 + c * (w + gap) + w / 2, top + r * (hgt + gap) + hgt / 2])
  }
  return { slots, w, hgt, list }
}

/** 卡片文字字号：不超过设定值，且保证最长的字一行放得下、序号 + 文字放得进卡片高度（横屏 5 张两行时卡片很扁） */
export function cardFontSize(parts: string[], w: number, hgt: number, base: number, u: number): number {
  const longest = Math.max(2, ...parts.map((t) => [...t].length))
  return Math.min(base, (w - 40 * u) / longest, hgt / 2.2)
}

function renderFrame(p: BreakdownParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s, endFrame: e, stage } = ctx
  const u = stage.u
  const W = stage.width
  const H = stage.height
  const n = p.parts.length
  const sch = breakdownSchedule(n, [s, e], p.splitAt, p.foldAt)
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const parts: VNode[] = []
  const land = W > H
  // 概念字：先在画面中上部大字弹出，拆解时缩成顶部标题并一直留着（卡片从它那里飞出，画面不留空）
  const bigY = land ? 0.4 : 0.38
  const headY = land ? 0.13 : 0.15
  const headScale = land ? 0.4 : 0.5
  const origin: Point = [W / 2, headY * H]
  const panelPu = Math.min(u, 1.4)
  const panelC: Point = [W / 2, (land ? 0.58 : 0.52) * H]

  const cq = spring(progress(t, sch.concept[0], sch.concept[1]))
  const cOut = smooth5(progress(t, sch.conceptOut[0], sch.conceptOut[1]))
  const cOp = clamp(progress(t, sch.concept[0], sch.concept[0] + 3), 0, 1)
  if (cOp > 0) {
    const cy = bigY + (headY - bigY) * cOut
    const sc = (0.9 + 0.1 * cq) * (1 - (1 - headScale) * cOut)
    // 柔光：给大字一点景深
    parts.push(h('div', { ...place({ x: 0.5, y: cy, anchor: 'center' }, stage), width: px(1000 * u * (1 - 0.45 * cOut)), height: px(1000 * u * (1 - 0.45 * cOut)), borderRadius: '50%', background: 'radial-gradient(circle, rgba(255,216,74,0.14), rgba(255,216,74,0) 62%)', opacity: num(cOp) }))
    const word = (dx: number, dy: number, color: string, stroke: boolean) => h('div', {
      ...place({ x: 0.5, y: cy, anchor: 'center' }, stage, `translate(${px(dx * u)}, ${px((dy + 60 * (1 - cq)) * u)}) scale(${num(sc)})`),
      whiteSpace: 'nowrap', fontSize: px(p.conceptSize * u), lineHeight: 1.1, opacity: num(cOp),
    }, h('span', textPaint({ color, ...(stroke ? { stroke: 10, strokeColor: '#111111', shadow: 16 } : {}) }, u), p.concept))
    parts.push(word(14, 12, 'rgba(255,216,74,0.35)', false), word(0, 0, p.accent, true))
    if (cOut > 0) {
      const barY = headY * H + p.conceptSize * u * headScale * 0.6 + 24 * u
      parts.push(h('div', { ...place({ x: 0.5, y: barY / H, anchor: 'center' }, stage), width: px(180 * u * cOut), height: px(8 * u), borderRadius: px(4 * u), background: p.accent, opacity: num(cOut) }))
    }
  }

  // 卡片：飞出（出弧线 + 回弹） → 停留 → 收拢（进弧线 + 缩小淡出）
  const { slots, w, hgt, list } = cardSlots(n, stage, p.cardHeight)
  const fs = cardFontSize(p.parts, w, hgt, p.fontSize * u * (list ? 1.2 : 1), u)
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
    const num01 = String(i + 1).padStart(2, '0')
    const pill = (size: number) => h('div', { fontSize: px(size), lineHeight: 1, padding: `${px(size * 0.22)} ${px(size * 0.55)}`, borderRadius: px(size), background: p.accent }, h('span', textPaint({ color: '#111111' }, u), num01))
    const text = h('div', { fontSize: px(fs), lineHeight: 1.15, whiteSpace: 'nowrap' }, h('span', textPaint({ color: p.color, stroke: 3, strokeColor: '#111111', shadow: 8 }, u), label))
    parts.push(h('div', {
      position: 'absolute', left: px(pos[0] - w / 2), top: px(pos[1] - hgt / 2), width: px(w), height: px(hgt), opacity: num(opacity), transform: `scale(${num(Math.max(0, scale))})`,
      background: p.card, border: `${px(3 * u)} solid ${p.accent}`, borderRadius: px(32 * u), boxSizing: 'border-box', boxShadow: `0 ${px(14 * u)} ${px(36 * u)} rgba(0,0,0,0.38), inset 0 ${px(2 * u)} 0 rgba(255,255,255,0.08)`,
      display: 'flex', flexDirection: list ? 'row' : 'column', alignItems: 'center', justifyContent: 'center', gap: px((list ? 30 : 12) * u),
    }, [pill(fs * (list ? 0.5 : 0.46)), text]))
  })

  // 结论面板：不透明，从下方回弹升起（卡片收拢到它后面）
  const pq = progress(t, sch.panel[0], sch.panel[1])
  if (pq > 0) {
    const q = settle(pq)
    parts.push(h('div', {
      ...place({ x: 0.5, y: panelC[1] / H, width: land ? 0.68 : 0.88, anchor: 'center' }, stage, `translateY(${px(90 * u * (1 - q))})`),
      opacity: num(clamp(pq * 10, 0, 1)), background: p.panel, border: `${px(4 * u)} solid ${p.accent}`, borderRadius: px(36 * panelPu), padding: `${px(28 * panelPu)} ${px(40 * panelPu)}`, boxSizing: 'border-box',
      boxShadow: `0 ${px(18 * u)} ${px(44 * u)} rgba(0,0,0,0.45), inset 0 ${px(2 * u)} 0 rgba(255,255,255,0.1)`,
      textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: px(12 * panelPu),
    }, [
      h('div', { fontSize: px(p.fontSize * 1.25 * panelPu), lineHeight: 1.15 }, h('span', textPaint({ color: p.accent, stroke: 4, strokeColor: '#111111' }, u), p.conclusion)),
      p.note ? h('div', { width: px(80 * panelPu), height: px(4 * panelPu), borderRadius: px(2 * panelPu), background: p.accent, opacity: 0.5 }) : null,
      p.note ? h('div', { fontSize: px(p.fontSize * 0.52 * panelPu), lineHeight: 1.2 }, h('span', textPaint({ color: p.color, shadow: 6 }, u), p.note)) : null,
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
