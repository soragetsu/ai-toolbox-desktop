/**
 * 天平对比图解：标题 → 天平立起、两只托盘依次落下 → 横梁倾斜（过冲回摆后落定，偏向更重的一边）→ 结论面板升起。
 * 三个阶段的边界由 tiltAt / verdictAt（窗口比例）定；窗口放不下直接报错，不加速、不补项。
 * 玩法与动作数学改编自 adu-motion-video（MIT）的 paper-balance「天平先倾斜再回稳」，声明见 ../../THIRD-PARTY-NOTICES.md。
 * 尺寸按 1080 短边 s 缩放（竖屏 s = u，横屏 s = 画面高 / 1080），所以横竖屏版式都不超出画面。
 */
import { out5, settle, smooth5, spring, vis } from '../easing'
import { clamp, h, num, place, progress, px, textPaint, type VNode } from '../html'
import { mergeParams, oneOf } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

export interface BalanceParams {
  /** 标题（可空），如「买还是租」 */
  title: string
  /** 左托盘主文字（建议 8 字内） */
  left: string
  /** 左托盘小注（可空） */
  leftNote: string
  right: string
  rightNote: string
  /** 哪边更重 / 更胜一筹；even = 打平（横梁晃几下回到水平） */
  win: 'left' | 'right' | 'even'
  /** 胜出一侧托盘上方的小标签；空 = 不出 */
  tag: string
  /** 结论面板主文字（可空 = 不出面板） */
  verdict: string
  /** 结论面板下方小注 */
  note: string
  /** 开始倾斜的位置（占窗口比例） */
  tiltAt: number
  /** 结论面板升起的位置（占窗口比例） */
  verdictAt: number
  /** 横梁最大倾角（度） */
  maxAngle: number
  fontSize: number
  color: string
  accent: string
  /** 托盘底 */
  card: string
  /** 结论面板底（不透明） */
  panel: string
}

const DEFAULTS: BalanceParams = {
  title: '',
  left: '',
  leftNote: '',
  right: '',
  rightNote: '',
  win: 'right',
  tag: '更胜一筹',
  verdict: '',
  note: '',
  tiltAt: 0.35,
  verdictAt: 0.7,
  maxAngle: 11,
  fontSize: 64,
  color: '#ffffff',
  accent: '#ffd84a',
  card: 'linear-gradient(160deg, rgba(40,47,74,0.97), rgba(16,19,34,0.97))',
  panel: 'linear-gradient(160deg, #272e4d, #10121f)',
}

/** 各阶段帧数 */
const BUILD = 14
const DROP = 22
const DROP_GAP = 5
const TILT = 42
const PANEL = 18
const HOLD = 12
const FADE = 4

export interface BalanceSchedule {
  build: [number, number]
  drop: [number, number][]
  tilt: [number, number]
  panel: [number, number] | null
}

export class BalanceError extends Error {}

/** 排期（纯函数）：校验「立起 + 落盘 / 倾斜 / 结论」都放得下 */
export function balanceSchedule(window: [number, number], tiltAt: number, verdictAt: number, hasVerdict: boolean): BalanceSchedule {
  const [s, e] = window
  const total = e - s
  if (!(tiltAt > 0 && tiltAt < verdictAt && verdictAt < 1)) throw new BalanceError(`tiltAt（${tiltAt}）与 verdictAt（${verdictAt}）必须满足 0 < tiltAt < verdictAt < 1`)
  const tilt0 = s + Math.round(total * tiltAt)
  const verdict0 = s + Math.round(total * verdictAt)
  const buildNeed = 4 + DROP_GAP + DROP
  if (tilt0 - s < buildNeed) throw new BalanceError(`立起与落盘阶段只有 ${tilt0 - s} 帧，需要 ${buildNeed} 帧，请延长窗口或调大 tiltAt`)
  if (verdict0 - tilt0 < TILT) throw new BalanceError(`倾斜阶段只有 ${verdict0 - tilt0} 帧，需要 ${TILT} 帧，请延长窗口或拉开 tiltAt / verdictAt`)
  const tail = hasVerdict ? PANEL + HOLD : HOLD
  if (e - verdict0 < tail) throw new BalanceError(`结论阶段只有 ${e - verdict0} 帧，需要 ${tail} 帧，请延长窗口或调小 verdictAt`)
  return {
    build: [s, s + BUILD],
    drop: [0, 1].map((i): [number, number] => [s + 4 + i * DROP_GAP, s + 4 + i * DROP_GAP + DROP]),
    tilt: [tilt0, tilt0 + TILT],
    panel: hasVerdict ? [verdict0, verdict0 + PANEL] : null,
  }
}

/** 横梁倾角（度，正 = 右端下沉）：tilt 进度 k ∈ [0,1]。偏向一侧时过冲回摆后落在 ±maxAngle；打平时晃几下衰减回 0 */
export function beamAngle(win: BalanceParams['win'], k: number, maxAngle: number): number {
  if (k <= 0) return 0
  if (win === 'even') return maxAngle * 0.55 * Math.sin(k * Math.PI * 5) * (1 - smooth5(k)) ** 1.4
  return (win === 'right' ? 1 : -1) * maxAngle * settle(k)
}

export interface BalanceLayout {
  s: number
  land: boolean
  pivot: [number, number]
  /** 横梁半长（支点到端点的距离） */
  half: number
  panW: number
  panH: number
  rope: number
  /** 底座顶（立柱落点） */
  baseY: number
  /** 结论面板中心 y 与宽 */
  verdictY: number
  verdictW: number
  titleY: number
}

export function balanceLayout(stage: Stage): BalanceLayout {
  const W = stage.width
  const H = stage.height
  const land = W > H
  const s = Math.min(W, H) / 1080
  const panW = (land ? 0.27 * W : 0.4 * W)
  const half = land ? 0.2 * W : W / 2 - panW / 2 - 0.04 * W
  const rope = (land ? 100 : 150) * s
  const panH = (land ? 250 : 320) * s
  const pivot: [number, number] = [W / 2, (land ? 0.29 : 0.3) * H]
  const baseY = land ? 0.725 * H : 0.62 * H
  return { s, land, pivot, half, panW, panH, rope, baseY, verdictY: (land ? 0.89 : 0.79) * H, verdictW: land ? 0.5 * W : 0.88 * W, titleY: (land ? 0.09 : 0.13) * H }
}

function normalize(input: unknown, _stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.win = oneOf(p.win, ['left', 'right', 'even'] as const, 'right', 'win', warnings)
  p.maxAngle = clamp(p.maxAngle, 4, 18)
  if (!p.left.trim() || !p.right.trim()) errors.push('天平对比需要左右两边的文字（不会替你补）')
  for (const t of [p.left, p.right]) if ([...t].length > 8) warnings.push(`托盘文字「${t}」超过 8 个字，字号会自动缩小，建议缩短`)
  for (const t of [p.leftNote, p.rightNote]) if ([...t].length > 12) warnings.push(`托盘小注「${t}」超过 12 个字，字号会自动缩小，建议缩短`)
  if ([...p.verdict].length > 14) warnings.push(`结论「${p.verdict}」超过 14 个字，字号会自动缩小，建议缩短`)
  if (!errors.length) {
    try { balanceSchedule(window, p.tiltAt, p.verdictAt, !!p.verdict.trim()) } catch (e: any) { errors.push(String(e.message)) }
  }
  return { params: p, errors, warnings }
}

/** 一行文字在给定宽度内放得下的字号（不超过 base；CJK 按每字约 1 个字号宽估算） */
export function fitFont(text: string, width: number, base: number, min: number): number {
  const n = Math.max(2, [...text].length)
  return Math.max(min, Math.min(base, width / (n * 1.04)))
}

function renderFrame(p: BalanceParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s0, endFrame: e, stage } = ctx
  const sch = balanceSchedule([s0, e], p.tiltAt, p.verdictAt, !!p.verdict.trim())
  const L = balanceLayout(stage)
  const s = L.s
  const W = stage.width
  const H = stage.height
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const [px0, py0] = L.pivot
  const bq = out5(progress(t, sch.build[0], sch.build[1]))
  const theta = beamAngle(p.win, progress(t, sch.tilt[0], sch.tilt[1]), p.maxAngle)
  const rad = (theta * Math.PI) / 180
  const dir: [number, number] = [Math.cos(rad), Math.sin(rad)]
  const ends: [number, number][] = [[px0 - L.half * dir[0], py0 - L.half * dir[1]], [px0 + L.half * dir[0], py0 + L.half * dir[1]]]
  const parts: VNode[] = []
  const svgAttrs = { viewBox: `0 0 ${W} ${H}`, xmlns: 'http://www.w3.org/2000/svg' }
  const svgBox = { position: 'absolute', left: 0, top: 0, width: px(W), height: px(H), overflow: 'visible' } as const

  // 标题
  if (p.title) {
    const tk = vis(t, s0, null, 6)
    const fs = fitFont(p.title, 0.86 * W, p.fontSize * 1.35 * s, 40 * s)
    parts.push(h('div', { ...place({ x: 0.5, y: L.titleY / H, anchor: 'center' }, stage), whiteSpace: 'nowrap', fontSize: px(fs), lineHeight: 1.1, opacity: num(tk) },
      h('span', textPaint({ color: p.accent, stroke: 5 * 0.8, strokeColor: '#111111', shadow: 14 }, s), p.title)))
    parts.push(h('div', { ...place({ x: 0.5, y: (L.titleY + fs * 0.78) / H, anchor: 'center' }, stage), width: px(160 * s * tk), height: px(7 * s), borderRadius: px(4 * s), background: p.accent, opacity: num(tk * 0.9) }))
  }

  // 底座 + 立柱（随立起从下往上长出）
  const postTop = py0
  const postH = (L.baseY - postTop) * bq
  parts.push(h('div', {
    position: 'absolute', left: px(px0 - 15 * s), top: px(L.baseY - postH), width: px(30 * s), height: px(postH), borderRadius: px(15 * s),
    background: 'linear-gradient(90deg, #aab4d4, #e6ebfa 45%, #7d88ad)', boxShadow: `0 ${px(8 * s)} ${px(20 * s)} rgba(0,0,0,0.4)`,
  }))
  parts.push(h('div', {
    ...place({ x: 0.5, y: L.baseY / H, width: (L.land ? 0.3 : 0.56), anchor: 'top' }, stage),
    height: px(34 * s), borderRadius: px(17 * s), background: 'linear-gradient(180deg, #e9eefc, #8791b8)', boxShadow: `0 ${px(14 * s)} ${px(30 * s)} rgba(0,0,0,0.45), inset 0 ${px(2 * s)} 0 rgba(255,255,255,0.7)`, opacity: num(bq), transform: `translate(-50%, 0) scaleX(${num(0.4 + 0.6 * bq)})`,
  }))

  // 托盘落位（含绳子、托盘本体）
  const ropes: VNode[] = []
  const pans: VNode[] = []
  const sides = [
    { label: p.left, note: p.leftNote, won: p.win === 'left' },
    { label: p.right, note: p.rightNote, won: p.win === 'right' },
  ]
  const innerW = L.panW - 56 * s
  const labelFs = Math.min(fitFont(p.left, innerW, p.fontSize * s * (L.land ? 1 : 1.1), 28 * s), fitFont(p.right, innerW, p.fontSize * s * (L.land ? 1 : 1.1), 28 * s))
  const noteFs = Math.min(labelFs * 0.55, fitFont(p.leftNote, innerW, 99 * s, 20 * s), fitFont(p.rightNote, innerW, 99 * s, 20 * s))
  const settled = progress(t, sch.tilt[0] + 20, sch.tilt[1]) // 倾斜过半后强调胜方
  sides.forEach((side, i) => {
    const dk = progress(t, sch.drop[i][0], sch.drop[i][1])
    if (dk <= 0) return
    const q = settle(dk)
    const [ex, ey] = ends[i]
    const topY = ey + L.rope - (1 - q) * 170 * s
    const op = clamp(dk * 5, 0, 1)
    const dim = p.win === 'even' ? 1 : side.won ? 1 : 1 - 0.28 * smooth5(settled)
    const glow = side.won && p.win !== 'even' ? smooth5(settled) : 0
    const cx = ex
    const inset = L.panW * 0.34
    for (const dx of [-inset, inset]) {
      ropes.push(h('line', undefined, [], { x1: num(ex), y1: num(ey), x2: num(cx + dx), y2: num(topY + 6 * s), stroke: 'rgba(214,222,247,0.78)', 'stroke-width': num(4 * s), 'stroke-linecap': 'round', opacity: num(op) }))
    }
    pans.push(h('div', {
      position: 'absolute', left: px(cx - L.panW / 2), top: px(topY), width: px(L.panW), height: px(L.panH), opacity: num(op * dim), boxSizing: 'border-box',
      background: p.card, borderRadius: px(36 * s), border: `${px(3.5 * s)} solid ${glow > 0 ? p.accent : 'rgba(255,255,255,0.2)'}`,
      boxShadow: `0 ${px(16 * s)} ${px(36 * s)} rgba(0,0,0,0.4), inset 0 ${px(2 * s)} 0 rgba(255,255,255,0.09)${glow > 0 ? `, 0 0 ${px(46 * s * glow)} rgba(255,216,74,${num(0.42 * glow)})` : ''}`,
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: px(14 * s), padding: `0 ${px(28 * s)}`,
    }, [
      h('div', { fontSize: px(labelFs), lineHeight: 1.15, whiteSpace: 'nowrap' }, h('span', textPaint({ color: glow > 0 ? p.accent : p.color, stroke: 4, strokeColor: '#111111', shadow: 8 }, s), side.label)),
      side.note ? h('div', { width: px(64 * s), height: px(4 * s), borderRadius: px(2 * s), background: p.accent, opacity: 0.5 }) : null,
      side.note ? h('div', { fontSize: px(noteFs), lineHeight: 1.2, whiteSpace: 'nowrap' }, h('span', textPaint({ color: 'rgba(226,232,255,0.92)', shadow: 6 }, s), side.note)) : null,
    ]))
    // 胜方小标签：骑在托盘上沿
    if (glow > 0 && p.tag) {
      const tg = spring(progress(t, sch.tilt[0] + 24, sch.tilt[0] + 38))
      pans.push(h('div', {
        position: 'absolute', left: px(cx), top: px(topY), transform: `translate(-50%, -50%) scale(${num(Math.max(0, tg))})`, whiteSpace: 'nowrap', background: p.accent, borderRadius: px(40 * s), padding: `${px(8 * s)} ${px(30 * s)}`,
        fontSize: px(Math.min(labelFs * 0.5, 40 * s)), lineHeight: 1.15, boxShadow: `0 ${px(8 * s)} ${px(20 * s)} rgba(0,0,0,0.4), inset 0 ${px(-4 * s)} 0 rgba(0,0,0,0.12)`,
      }, h('span', textPaint({ color: '#111111' }, s), p.tag)))
    }
  })
  parts.push(h('svg', svgBox, ropes, svgAttrs))

  // 横梁：绕支点旋转的圆角条 + 端点圆钮 + 支点 VS 圆盘
  const beamLen = L.half * 2 + 56 * s
  parts.push(h('div', {
    position: 'absolute', left: px(px0 - beamLen / 2), top: px(py0 - 14 * s), width: px(beamLen), height: px(28 * s), borderRadius: px(14 * s), opacity: num(bq),
    background: 'linear-gradient(180deg, #f1f4ff, #98a2c6)', boxShadow: `0 ${px(10 * s)} ${px(24 * s)} rgba(0,0,0,0.42), inset 0 ${px(2 * s)} 0 rgba(255,255,255,0.8)`, transform: `rotate(${num(theta)}deg) scaleX(${num(0.5 + 0.5 * bq)})`, transformOrigin: 'center',
  }))
  for (const [ex, ey] of ends) {
    parts.push(h('div', { position: 'absolute', left: px(ex - 13 * s), top: px(ey - 13 * s), width: px(26 * s), height: px(26 * s), borderRadius: '50%', background: p.accent, boxShadow: `0 ${px(4 * s)} ${px(10 * s)} rgba(0,0,0,0.4)`, opacity: num(bq) }))
  }
  parts.push(...pans)
  const hubD = 92 * s
  parts.push(h('div', {
    position: 'absolute', left: px(px0 - hubD / 2), top: px(py0 - hubD / 2), width: px(hubD), height: px(hubD), borderRadius: '50%', boxSizing: 'border-box', opacity: num(bq),
    background: 'radial-gradient(circle at 35% 30%, #3a4470, #12162b)', border: `${px(5 * s)} solid ${p.accent}`, boxShadow: `0 ${px(8 * s)} ${px(22 * s)} rgba(0,0,0,0.5)`,
    display: 'flex', alignItems: 'center', justifyContent: 'center', transform: `scale(${num(Math.max(0, spring(progress(t, sch.build[0], sch.build[1]))))})`, fontSize: px(hubD * 0.42), lineHeight: 1,
  }, h('span', textPaint({ color: p.accent }, s), 'VS')))

  // 结论面板：不透明，从下方回弹升起
  if (sch.panel) {
    const pq = progress(t, sch.panel[0], sch.panel[1])
    if (pq > 0) {
      const q = settle(pq)
      const vfs = fitFont(p.verdict, L.verdictW - 90 * s, p.fontSize * 1.2 * s, 36 * s)
      parts.push(h('div', {
        ...place({ x: 0.5, y: L.verdictY / H, width: L.verdictW / W, anchor: 'center' }, stage, `translateY(${px(90 * s * (1 - q))})`),
        opacity: num(clamp(pq * 10, 0, 1)), background: p.panel, border: `${px(4 * s)} solid ${p.accent}`, borderRadius: px(36 * s), padding: `${px(28 * s)} ${px(40 * s)}`, boxSizing: 'border-box',
        boxShadow: `0 ${px(18 * s)} ${px(44 * s)} rgba(0,0,0,0.45), inset 0 ${px(2 * s)} 0 rgba(255,255,255,0.1)`,
        textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: px(12 * s),
      }, [
        h('div', { fontSize: px(vfs), lineHeight: 1.15, whiteSpace: 'nowrap' }, h('span', textPaint({ color: p.accent, stroke: 4, strokeColor: '#111111' }, s), p.verdict)),
        p.note ? h('div', { width: px(80 * s), height: px(4 * s), borderRadius: px(2 * s), background: p.accent, opacity: 0.5 }) : null,
        p.note ? h('div', { fontSize: px(Math.min(vfs * 0.52, fitFont(p.note, L.verdictW - 90 * s, 99 * s, 22 * s))), lineHeight: 1.2, whiteSpace: 'nowrap' }, h('span', textPaint({ color: p.color, shadow: 6 }, s), p.note)) : null,
      ]))
    }
  }
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, parts)
}

export const balance: Component<BalanceParams> = {
  id: 'balance',
  label: '天平对比图解',
  doc: {
    title: { desc: '标题（可空）' },
    left: { desc: '左托盘主文字，8 字内' },
    leftNote: { desc: '左托盘小注，12 字内（可空）' },
    right: { desc: '右托盘主文字，8 字内' },
    rightNote: { desc: '右托盘小注，12 字内（可空）' },
    win: { desc: '哪边更重 / 更胜一筹；even = 打平', enum: ['left', 'right', 'even'] },
    tag: { desc: '胜出一侧的小标签（空 = 不出）' },
    verdict: { desc: '结论面板主文字（空 = 不出面板）' },
    note: { desc: '结论小注' },
    tiltAt: { desc: '开始倾斜的位置（窗口比例 0–1）' },
    verdictAt: { desc: '结论面板升起的位置（窗口比例，要晚于 tiltAt）' },
    maxAngle: { desc: '横梁最大倾角（度，4–18）' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
