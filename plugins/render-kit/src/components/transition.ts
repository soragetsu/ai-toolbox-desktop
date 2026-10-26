/**
 * 转场遮罩：盖在主轨硬切点上，前半程遮住、后半程揭开（切点在窗口正中）。
 * flash 闪白 / wipe 色块擦除 / circle 圆形收放 / bars 百叶条。只画在动画层上，主轨照常硬切。
 */
import { ease, h, num, pct, progress, px, type VNode } from '../html'
import { mergeParams, oneOf } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

export interface TransitionParams {
  kind: 'flash' | 'wipe' | 'circle' | 'bars'
  /** 总帧数（切点前后各一半）；由 layer.ts 按切点展开窗口 */
  frames: number
  color: string
  direction: 'left' | 'right' | 'up' | 'down'
  bars: number
}

const DEFAULTS: TransitionParams = { kind: 'wipe', frames: 10, color: '#111111', direction: 'left', bars: 6 }

function normalize(input: unknown, _stage: Stage) {
  const warnings: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.kind = oneOf(p.kind, ['flash', 'wipe', 'circle', 'bars'] as const, 'wipe', 'kind', warnings)
  p.direction = oneOf(p.direction, ['left', 'right', 'up', 'down'] as const, 'left', 'direction', warnings)
  p.frames = Math.max(2, Math.round(p.frames))
  p.bars = Math.max(2, Math.min(24, Math.round(p.bars)))
  if (p.kind === 'flash' && p.color === DEFAULTS.color) p.color = '#ffffff'
  return { params: p, errors: [] as string[], warnings }
}

/** 遮挡区间（相对 0–1）：前半程 [0, cover]，后半程 [uncover, 1] */
export function wipeSpan(t: number): [number, number] {
  return t < 0.5 ? [0, ease.inOutCubic(t * 2)] : [ease.inOutCubic((t - 0.5) * 2), 1]
}

function renderFrame(p: TransitionParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s, endFrame: e, stage } = ctx
  const t = progress(f + 0.5, s, e)
  const full = { position: 'absolute', left: 0, top: 0, width: px(stage.width), height: px(stage.height) } as const
  if (p.kind === 'flash') {
    const o = 1 - Math.abs(t * 2 - 1)
    return o > 0 ? h('div', { ...full, background: p.color, opacity: num(ease.outCubic(o)) }) : null
  }
  if (p.kind === 'circle') {
    const r = Math.hypot(stage.width, stage.height) / 2
    if (t < 0.5) return h('div', { ...full, background: p.color, clipPath: `circle(${px(r * ease.inOutCubic(t * 2))} at 50% 50%)` })
    const hole = r * ease.inOutCubic((t - 0.5) * 2)
    return h('div', { ...full, background: `radial-gradient(circle at 50% 50%, transparent ${px(hole)}, ${p.color} ${px(hole + 1)})` })
  }
  const box = (a: number, b: number, extra = {}) => {
    const horiz = p.direction === 'left' || p.direction === 'right'
    const [lo, hi] = p.direction === 'right' || p.direction === 'down' ? [1 - b, 1 - a] : [a, b]
    return horiz
      ? { position: 'absolute', top: 0, height: '100%', left: pct(lo * 100), width: pct((hi - lo) * 100), background: p.color, ...extra }
      : { position: 'absolute', left: 0, width: '100%', top: pct(lo * 100), height: pct((hi - lo) * 100), background: p.color, ...extra }
  }
  if (p.kind === 'wipe') {
    const [a, b] = wipeSpan(t)
    return b > a ? h('div', full, h('div', box(a, b))) : null
  }
  // bars：每条错开一点开始
  const n = p.bars
  const kids: VNode[] = []
  for (let i = 0; i < n; i++) {
    const delay = (i / n) * 0.3
    const ti = Math.max(0, Math.min(1, (t - delay) / 0.7))
    const [a, b] = wipeSpan(ti)
    if (b <= a) continue
    const horiz = p.direction === 'left' || p.direction === 'right'
    const band = horiz ? { top: pct((i / n) * 100), height: pct(100 / n + 0.2) } : { left: pct((i / n) * 100), width: pct(100 / n + 0.2) }
    kids.push(h('div', { ...box(a, b), ...band }))
  }
  return kids.length ? h('div', full, kids) : null
}

export const transition: Component<TransitionParams> = {
  id: 'transition',
  label: '转场遮罩',
  doc: {
    kind: { desc: 'flash 闪白 / wipe 擦除 / circle 圆形 / bars 百叶条', enum: ['flash', 'wipe', 'circle', 'bars'] },
    frames: { desc: '总帧数（切点前后各一半）' },
    color: { desc: '遮罩颜色' },
    direction: { desc: '方向', enum: ['left', 'right', 'up', 'down'] },
    bars: { desc: '百叶条数' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
