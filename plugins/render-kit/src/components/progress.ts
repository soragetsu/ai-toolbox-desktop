/**
 * 进度条 / 计数器：bar = 窗口内从 from 走到 to 的进度条（也可铺全片做「看完进度」）；counter = 数字滚动（0 → 98%、¥199 → ¥19.9）；
 * both = 两个一起。数值只由帧号决定。
 */
import { ease, h, num, place, progress, px, textPaint, type Placement, type VNode } from '../html'
import { mergeParams, oneOf } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

export interface ProgressParams {
  mode: 'bar' | 'counter' | 'both'
  /** 计数起止值 */
  from: number
  to: number
  decimals: number
  prefix: string
  suffix: string
  /** 千分位 */
  grouping: boolean
  /** 数字滚完所用的帧数；0 = 整个窗口 */
  countFrames: number
  easing: 'linear' | 'outCubic' | 'inOutCubic'
  label: string
  placement: Placement
  fontSize: number
  color: string
  stroke: number
  bar: { x: number; y: number; width: number; thickness: number; color: string; track: string; radius: number; from: number; to: number }
}

const DEFAULTS: ProgressParams = {
  mode: 'counter',
  from: 0,
  to: 100,
  decimals: 0,
  prefix: '',
  suffix: '',
  grouping: true,
  countFrames: 18,
  easing: 'outCubic',
  label: '',
  placement: { x: 0.5, y: 0.6, anchor: 'center' },
  fontSize: 150,
  color: '#ffd84a',
  stroke: 10,
  bar: { x: 0.05, y: 0.04, width: 0.9, thickness: 14, color: '#ffd84a', track: 'rgba(255,255,255,0.28)', radius: 7, from: 0, to: 1 },
}

/** 解析大字里的数字：「涨了 98%」→ { prefix: '涨了 ', value: 98, suffix: '%', decimals: 0 } */
export function parseCounterText(text: string): { prefix: string; value: number; suffix: string; decimals: number } | null {
  const m = /(-?\d[\d,]*(?:\.\d+)?)/.exec(text)
  if (!m) return null
  const raw = m[1].replace(/,/g, '')
  const value = Number(raw)
  if (!Number.isFinite(value)) return null
  return { prefix: text.slice(0, m.index), value, suffix: text.slice(m.index + m[1].length), decimals: raw.includes('.') ? raw.split('.')[1].length : 0 }
}

export function formatNumber(v: number, decimals: number, grouping: boolean) {
  const fixed = Math.abs(v).toFixed(decimals)
  const [i, d] = fixed.split('.')
  const int = grouping ? i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : i
  return `${v < 0 && Number(fixed) !== 0 ? '-' : ''}${int}${d ? `.${d}` : ''}`
}

function normalize(input: unknown, _stage: Stage) {
  const warnings: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.mode = oneOf(p.mode, ['bar', 'counter', 'both'] as const, 'counter', 'mode', warnings)
  p.easing = oneOf(p.easing, ['linear', 'outCubic', 'inOutCubic'] as const, 'outCubic', 'easing', warnings)
  p.decimals = Math.max(0, Math.min(4, Math.round(p.decimals)))
  return { params: p, errors: [] as string[], warnings }
}

function renderFrame(p: ProgressParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s, endFrame: e, stage } = ctx
  const u = stage.u
  const parts: VNode[] = []
  if (p.mode !== 'counter') {
    const k = progress(f + 1, s, e)
    const w = p.bar.from + (p.bar.to - p.bar.from) * k
    parts.push(h('div', { position: 'absolute', left: px(p.bar.x * stage.width), top: px(p.bar.y * stage.height), width: px(p.bar.width * stage.width), height: px(p.bar.thickness * u), background: p.bar.track, borderRadius: px(p.bar.radius * u), overflow: 'hidden' }, [
      h('div', { width: `${num(Math.max(0, Math.min(1, w)) * 100)}%`, height: '100%', background: p.bar.color, borderRadius: px(p.bar.radius * u) }),
    ]))
  }
  if (p.mode !== 'bar') {
    const dur = p.countFrames > 0 ? p.countFrames : e - s
    const k = ease[p.easing](progress(f + 1, s, s + Math.max(1, dur)))
    const v = p.from + (p.to - p.from) * k
    const popIn = ease.outBack(progress(f + 1, s, s + 6))
    parts.push(h('div', { ...place(p.placement, stage, `scale(${num(0.5 + 0.5 * popIn)})`), textAlign: 'center', whiteSpace: 'nowrap', fontSize: px(p.fontSize * u), lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }, [
      h('span', textPaint({ color: p.color, stroke: p.stroke, strokeColor: '#111111', shadow: 16 }, u), `${p.prefix}${formatNumber(v, p.decimals, p.grouping)}${p.suffix}`),
      p.label ? h('div', { fontSize: px(p.fontSize * 0.36 * u) }, h('span', textPaint({ color: '#ffffff', stroke: 5, strokeColor: '#111111' }, u), p.label)) : null,
    ]))
  }
  return parts.length === 1 ? parts[0] : h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' }, parts)
}

export const progressBar: Component<ProgressParams> = {
  id: 'progress',
  label: '进度条 / 计数器',
  doc: {
    mode: { desc: 'bar 进度条 / counter 数字滚动 / both', enum: ['bar', 'counter', 'both'] },
    from: { desc: '计数起始值' },
    to: { desc: '计数终值' },
    decimals: { desc: '小数位' },
    prefix: { desc: '数字前缀（¥ 等）' },
    suffix: { desc: '数字后缀（% / 万 等）' },
    countFrames: { desc: '数字滚完用的帧数（0 = 整个窗口）' },
    bar: { desc: '进度条位置、粗细、颜色、起止比例' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
