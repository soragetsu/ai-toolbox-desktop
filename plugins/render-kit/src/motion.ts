import { back, out5, settle, spring } from './easing'
import { clamp, ease, h, num, progress, px, type Child, type VNode } from './html'
import type { EventMotion, FrameCtx, Stage } from './types'

const curves: Record<string, (x: number) => number> = {
  linear: ease.linear,
  'out-cubic': ease.outCubic,
  'in-cubic': ease.inCubic,
  'in-out-cubic': ease.inOutCubic,
  'out-quint': out5,
  'out-back': back,
  spring,
  settle,
}

export function motionProgress(m: EventMotion, ctx: FrameCtx, delayMs = 0): number {
  const elapsed = ((ctx.frame - ctx.startFrame) * 1000) / ctx.stage.fps
  const duration = Math.max(1, Number(m.durationMs) || 420)
  return (curves[m.easing ?? 'out-quint'] ?? out5)(progress(elapsed, delayMs, delayMs + duration))
}

const staggerOf = (m: EventMotion) => Math.max(0, Number(m.staggerMs) || 60)
const transform = (node: VNode, value: string): VNode => ({ ...node, style: { ...node.style, transform: `${node.style?.transform ?? ''} ${value}`.trim() } })
const opacity = (node: VNode, value: number): VNode => ({ ...node, style: { ...node.style, opacity: num(Number(node.style?.opacity ?? 1) * clamp(value, 0, 1)) } })

function offset(from: EventMotion['from'], stage: Stage, distance: number): [number, number] {
  const d = distance * stage.u
  if (from === 'top') return [0, -d]
  if (from === 'left') return [-d, 0]
  if (from === 'right') return [d, 0]
  if (from === 'bottom') return [0, d]
  return [0, 0]
}

function move(node: VNode, m: EventMotion, ctx: FrameCtx, k: number, distance: number): VNode {
  const [x, y] = offset(m.from, ctx.stage, distance)
  return transform(node, `translate(${px(x * (1 - k))}, ${px(y * (1 - k))})${m.from === 'scale' ? ` scale(${num(0.7 + 0.3 * k)})` : ''}`)
}

function stagger(node: VNode, m: EventMotion, ctx: FrameCtx): VNode {
  let index = 0
  const children = (node.children ?? []).map((child) => {
    if (!child || typeof child === 'string') return child
    const k = motionProgress(m, ctx, index++ * staggerOf(m))
    return opacity(move(child, m, ctx, k, 64), k)
  })
  return { ...node, children }
}

function words(node: VNode, visit: (text: string) => VNode[]): VNode {
  const walk = (current: VNode): VNode => ({
    ...current,
    children: (current.children ?? []).flatMap((child): Child[] => {
      if (typeof child === 'string') return visit(child)
      if (!child) return [child]
      return [walk(child)]
    }),
  })
  return walk(node)
}

function reveal(node: VNode, m: EventMotion, ctx: FrameCtx): VNode {
  let index = 0
  return words(node, (text) => [...text].map((char) => {
    const k = motionProgress(m, ctx, index++ * staggerOf(m))
    return h('span', { display: 'inline-block', overflow: 'hidden', verticalAlign: 'bottom' },
      h('span', { display: 'inline-block', opacity: num(k), transform: `translateY(${num((1 - k) * 100)}%)` }, char))
  }))
}

function emphasis(node: VNode, m: EventMotion, ctx: FrameCtx): VNode {
  const k = motionProgress(m, ctx)
  const pulse = 1 + 0.16 * Math.sin(k * Math.PI)
  return words(node, (text) => [h('span', { display: 'inline-block', color: '#ffd84a', fontWeight: 700, transform: `scale(${num(pulse)})` }, text)])
}

function count(node: VNode, m: EventMotion, ctx: FrameCtx): VNode {
  const k = motionProgress(m, ctx)
  const replace = (text: string): string => text.replace(/-?\d[\d,]*(?:\.\d+)?/, (raw) => {
    const target = Number(raw.replace(/,/g, ''))
    if (!Number.isFinite(target)) return raw
    const decimals = raw.includes('.') ? raw.split('.')[1].length : 0
    const value = Math.abs(target * k).toFixed(decimals)
    const [integer, fraction] = value.split('.')
    const grouped = raw.includes(',') ? integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : integer
    return `${target < 0 && Number(value) ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`
  })
  const walk = (current: VNode): VNode => ({ ...current, children: (current.children ?? []).map((child) => typeof child === 'string' ? replace(child) : child ? walk(child) : child) })
  return walk(node)
}

export function applyEventMotion(node: VNode, m: EventMotion, ctx: FrameCtx): VNode {
  if (m.kind === 'stagger') return stagger(node, m, ctx)
  if (m.kind === 'reveal') return reveal(node, m, ctx)
  if (m.kind === 'emphasis') return emphasis(node, m, ctx)
  if (m.kind === 'count') return count(node, m, ctx)
  const k = motionProgress(m, ctx)
  if (m.kind === 'follow') return move(node, m, ctx, k, 96)
  return opacity(move(node, m, ctx, k, Math.min(ctx.stage.width, ctx.stage.height) * 0.3), k)
}
