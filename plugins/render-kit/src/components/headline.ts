/**
 * 关键词弹出大字：窗口开头入场（pop 弹出 / slam 砸下 / rise 上浮 / fade 淡入），窗口末尾退场；可选「强调词」换色。
 */
import { clamp, ease, h, num, place, progress, px, textPaint, type Placement, type VNode } from '../html'
import { mergeParams, oneOf } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

export interface HeadlineParams {
  text: string
  /** text 里需要换色的词（如价格、数字） */
  emphasis: string[]
  placement: Placement
  fontSize: number
  color: string
  emphasisColor: string
  stroke: number
  strokeColor: string
  shadow: number
  box: { enabled: boolean; color: string; padX: number; padY: number; radius: number }
  rotate: number
  motion: { in: 'pop' | 'slam' | 'rise' | 'fade' | 'none'; inFrames: number; out: 'fade' | 'shrink' | 'none'; outFrames: number }
}

const DEFAULTS: HeadlineParams = {
  text: '',
  emphasis: [],
  placement: { x: 0.5, y: 0.3, width: 0.9, anchor: 'center' },
  fontSize: 132,
  color: '#ffffff',
  emphasisColor: '#ffd84a',
  stroke: 10,
  strokeColor: '#111111',
  shadow: 18,
  box: { enabled: false, color: '#e8312f', padX: 28, padY: 8, radius: 10 },
  rotate: -3,
  motion: { in: 'pop', inFrames: 7, out: 'fade', outFrames: 4 },
}

function normalize(input: unknown, _stage: Stage) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.motion.in = oneOf(p.motion.in, ['pop', 'slam', 'rise', 'fade', 'none'] as const, 'pop', 'motion.in', warnings)
  p.motion.out = oneOf(p.motion.out, ['fade', 'shrink', 'none'] as const, 'fade', 'motion.out', warnings)
  p.text = p.text.trim()
  if (!p.text) errors.push('大字没有文字（模板事件的 text 为空，L3 改写后应补上）')
  p.emphasis = p.emphasis.filter((x) => typeof x === 'string' && x)
  return { params: p, errors, warnings }
}

/** 把 text 按强调词切段 */
export function splitEmphasis(text: string, words: string[]): { text: string; hot: boolean }[] {
  if (!words.length) return [{ text, hot: false }]
  const out: { text: string; hot: boolean }[] = []
  let i = 0
  while (i < text.length) {
    let best = -1
    let w = ''
    for (const x of words) {
      const k = text.indexOf(x, i)
      if (k >= 0 && (best < 0 || k < best || (k === best && x.length > w.length))) { best = k; w = x }
    }
    if (best < 0) { out.push({ text: text.slice(i), hot: false }); break }
    if (best > i) out.push({ text: text.slice(i, best), hot: false })
    out.push({ text: w, hot: true })
    i = best + w.length
  }
  return out
}

function renderFrame(p: HeadlineParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s, endFrame: e, stage } = ctx
  const u = stage.u
  const tin = progress(f + 1, s, s + Math.max(1, p.motion.inFrames))
  const tout = p.motion.out === 'none' ? 0 : progress(f + 1, e - Math.max(1, p.motion.outFrames), e)
  let scale = 1
  let dy = 0
  let opacity = 1
  switch (p.motion.in) {
    case 'pop': scale = 0.3 + 0.7 * ease.outBack(tin); opacity = clamp(tin * 3, 0, 1); break
    case 'slam': scale = 1 + 1.4 * (1 - ease.outCubic(tin)); opacity = clamp(tin * 2, 0, 1); break
    case 'rise': dy = 80 * (1 - ease.outCubic(tin)); opacity = tin; break
    case 'fade': opacity = tin; break
  }
  if (p.motion.out === 'fade') opacity *= 1 - tout
  if (p.motion.out === 'shrink') { scale *= 1 - 0.6 * ease.inCubic(tout); opacity *= 1 - tout }
  if (opacity <= 0) return null
  const parts = splitEmphasis(p.text, p.emphasis).map((x) =>
    h('span', textPaint({ color: x.hot ? p.emphasisColor : p.color, stroke: p.stroke, strokeColor: p.strokeColor, shadow: p.shadow }, u), x.text))
  const transform = `translateY(${px(dy * u)}) rotate(${num(p.rotate)}deg) scale(${num(scale)})`
  return h('div', {
    ...place(p.placement, stage, transform),
    opacity: num(opacity),
    textAlign: 'center',
    fontSize: px(p.fontSize * u),
    lineHeight: 1.1,
    wordBreak: 'break-all',
    ...(p.box.enabled ? { background: p.box.color, padding: `${px(p.box.padY * u)} ${px(p.box.padX * u)}`, borderRadius: px(p.box.radius * u) } : {}),
  }, parts)
}

export const headline: Component<HeadlineParams> = {
  id: 'headline',
  label: '关键词弹出大字',
  doc: {
    text: { desc: '大字内容' },
    emphasis: { desc: '需要换色的词（价格、数字、关键词）' },
    placement: { desc: '位置（相对画面 0–1）' },
    fontSize: { desc: '字号（按 1080 宽）' },
    motion: { desc: '入场 pop / slam / rise / fade、退场 fade / shrink 与帧数', enum: ['pop', 'slam', 'rise', 'fade', 'none'] },
    box: { desc: '色块底（花字常见的红底白字）' },
    rotate: { desc: '倾斜角度（度）' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
