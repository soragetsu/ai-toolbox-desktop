/**
 * 流程步骤图解：节点逐个弹出，连线按贝塞尔描边生长（线头跟一个小圆点），末尾逐个打勾 + 「完成」胶囊。
 * 整场的节奏由排期表 stepsSchedule 一次算出（帧整数），renderFrame 只读它；窗口放不下就报错，不加速、不补项。
 * 玩法与动作数学改编自 adu-motion-video（MIT）的「四步骤 → 完成确认」，声明见 ../../THIRD-PARTY-NOTICES.md。
 */
import { bezier, bezierPath, out5, settle, spring, strokeDash, vis, type Point } from '../easing'
import { clamp, h, num, place, progress, px, textPaint, type VNode } from '../html'
import { mergeParams, oneOf } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

export interface StepsParams {
  title: string
  /** 步骤文字（2–6 个；不补项） */
  steps: string[]
  /** 全部完成后的确认文字；'' = 不打勾、不出胶囊 */
  done: string
  /** auto：竖屏竖排、横屏横排 */
  direction: 'auto' | 'row' | 'column'
  /** 图解区域（相对画面 0–1） */
  area: { x: number; y: number; width: number; height: number }
  /** 每步间隔帧数；0 = 按窗口自动分 */
  stepFrames: number
  /** 节点弹出所用帧数 */
  popFrames: number
  /** 打勾 + 胶囊阶段的帧数（至少放得下逐个打勾） */
  doneFrames: number
  /** 连线弯曲度（0 = 直线，相对线长） */
  curve: number
  /** 节点直径（按 1080 宽） */
  nodeSize: number
  fontSize: number
  color: string
  accent: string
  line: string
  nodeFill: string
  /** 步骤底卡片 */
  cardFill: string
  stroke: number
}

const DEFAULTS: StepsParams = {
  title: '',
  steps: [],
  done: '',
  direction: 'auto',
  area: { x: 0.08, y: 0.24, width: 0.84, height: 0.5 },
  stepFrames: 0,
  popFrames: 10,
  doneFrames: 18,
  curve: 0.12,
  nodeSize: 96,
  fontSize: 56,
  color: '#ffffff',
  accent: '#ffd84a',
  line: 'rgba(255,255,255,0.6)',
  nodeFill: 'radial-gradient(circle at 35% 28%, #3a4263, #14172a)',
  cardFill: 'linear-gradient(160deg, rgba(36,42,66,0.94), rgba(15,18,32,0.94))',
  stroke: 5,
}

/** 末尾留给画面定格的帧数 */
const HOLD = 6
/** 退场淡出帧数 */
const FADE = 4
/** 打勾逐个错开的帧数 / 单个打勾所用帧数 */
const CHECK_GAP = 2
const CHECK_LEN = 6

export interface StepsSchedule {
  /** 每步间隔 */
  step: number
  /** 节点弹出 [起, 止) */
  nodes: [number, number][]
  /** 第 i 条连线（i → i+1）生长 [起, 止) */
  links: [number, number][]
  /** 第 i 个勾 [起, 止)；没有确认文字时为空 */
  checks: [number, number][]
  /** 完成胶囊 [起, 止)；没有确认文字时为 null */
  done: [number, number] | null
}

export class StepsError extends Error {}

/** 排期（纯函数）：窗口放不下直接报错，不偷偷加速 */
export function stepsSchedule(n: number, window: [number, number], o: { stepFrames: number; popFrames: number; doneFrames: number; hasDone: boolean }): StepsSchedule {
  const [s, e] = window
  const total = e - s
  const pop = Math.max(1, Math.round(o.popFrames))
  const tail = o.hasDone ? Math.max(Math.round(o.doneFrames), (n - 1) * CHECK_GAP + CHECK_LEN + 2) : 0
  const step = o.stepFrames > 0 ? Math.round(o.stepFrames) : Math.floor((total - tail - HOLD) / n)
  if (step < 2) throw new StepsError(`流程图窗口 ${total} 帧放不下 ${n} 个步骤${o.hasDone ? ' + 完成确认' : ''}（每步至少 2 帧），请延长窗口或减少步骤`)
  if (n * step + tail > total) throw new StepsError(`流程图需要 ${n * step + tail} 帧（${n} 步 × ${step} + 确认 ${tail}），窗口只有 ${total} 帧`)
  const starts = Array.from({ length: n }, (_, i) => s + i * step)
  const nodes = starts.map((a): [number, number] => [a, a + Math.min(pop, step + 4)])
  const links = starts.slice(0, -1).map((a, i): [number, number] => [a + Math.min(Math.round(pop / 2), step - 1), starts[i + 1]])
  const cs = s + n * step
  const checks = o.hasDone ? starts.map((_, i): [number, number] => [cs + i * CHECK_GAP, cs + i * CHECK_GAP + CHECK_LEN]) : []
  const done: [number, number] | null = o.hasDone ? [cs + (n - 1) * CHECK_GAP + 2, cs + (n - 1) * CHECK_GAP + 2 + pop] : null
  return { step, nodes, links, checks, done }
}

function normalize(input: unknown, _stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.direction = oneOf(p.direction, ['auto', 'row', 'column'] as const, 'auto', 'direction', warnings)
  p.steps = p.steps.map(String).filter((x) => x.trim())
  if (p.steps.length < 2) errors.push('流程图至少要 2 个步骤（不会替你补项）')
  else if (p.steps.length > 6) errors.push(`流程图最多 6 个步骤，现在有 ${p.steps.length} 个，请拆成两段`)
  for (const t of p.steps) if ([...t].length > 10) warnings.push(`步骤「${t}」超过 10 个字，可能放不下，建议缩短`)
  p.curve = clamp(p.curve, 0, 0.4)
  p.popFrames = Math.max(1, Math.round(p.popFrames))
  if (!errors.length) {
    try { stepsSchedule(p.steps.length, window, { stepFrames: p.stepFrames, popFrames: p.popFrames, doneFrames: p.doneFrames, hasDone: !!p.done }) } catch (e: any) { errors.push(String(e.message)) }
  }
  return { params: p, errors, warnings }
}

export interface Layout {
  column: boolean
  r: number
  centers: Point[]
  /** 标签框：左上角 + 宽 */
  labels: { x: number; y: number; w: number; align: 'left' | 'center' }[]
  /** 每步的底卡片（竖排整行卡、横排节点骑在卡片上沿） */
  cards?: { x: number; y: number; w: number; h: number }[]
  /** 整块内容的上下沿（标题、完成胶囊据此摆位） */
  top?: number
  bottom?: number
  /** 横排标签框高（两行） */
  labelH?: number
  /** 竖排「第 N 步」小标的右边界与宽 */
  tagW?: number
}

function layout(p: StepsParams, stage: Stage): Layout {
  const n = p.steps.length
  const W = stage.width
  const H = stage.height
  const u = stage.u
  const column = p.direction === 'auto' ? H >= W : p.direction === 'column'
  let r = (p.nodeSize * u) / 2
  const ax = p.area.x * W
  const ay = p.area.y * H
  const aw = p.area.width * W
  const ah = p.area.height * H
  const centers: Point[] = []
  const labels: Layout['labels'] = []
  const cards: NonNullable<Layout['cards']> = []
  if (column) {
    const pad = 34 * u
    const tagW = 150 * u
    const cardH = Math.min(2 * r + 64 * u, (ah - (n - 1) * 36 * u) / n)
    r = Math.min(r, (cardH - 24 * u) / 2)
    for (let i = 0; i < n; i++) {
      const top = n === 1 ? ay + (ah - cardH) / 2 : ay + (i * (ah - cardH)) / (n - 1)
      const cy = top + cardH / 2
      const lx = ax + pad + 2 * r + 30 * u
      centers.push([ax + pad + r, cy])
      labels.push({ x: lx, y: cy, w: ax + aw - pad - tagW - lx, align: 'left' })
      cards.push({ x: ax, y: top, w: aw, h: cardH })
    }
    return { column, r, centers, labels, cards, top: cards[0].y, bottom: cards[n - 1].y + cardH, tagW }
  }
  const gap = 28 * u
  const cw = (aw - gap * (n - 1)) / n
  const inner = cw - 40 * u
  const probe: Layout = { column, r, centers: [], labels: Array.from({ length: n }, () => ({ x: 0, y: 0, w: inner, align: 'center' as const })) }
  const fs = labelFontSize(p, probe, stage)
  const longest = Math.max(2, ...p.steps.map((t) => [...t].length))
  const labelH = (longest * fs * 1.02 > inner ? 2 : 1) * fs * 1.15
  const cardH = r + 22 * u + labelH + 28 * u
  const blockH = r + cardH
  const blockTop = ay + (ah - blockH) / 2
  const cy = blockTop + r
  for (let i = 0; i < n; i++) {
    const x = ax + i * (cw + gap)
    centers.push([x + cw / 2, cy])
    labels.push({ x: x + 20 * u, y: cy + r + 22 * u, w: inner, align: 'center' })
    cards.push({ x, y: cy, w: cw, h: cardH })
  }
  return { column, r, centers, labels, cards, top: blockTop, bottom: blockTop + blockH, labelH }
}

/** 第 i → i+1 条连线的贝塞尔四点（端点收到节点边缘外一点，S 形弯曲） */
export function linkPoints(a: Point, b: Point, r: number, curve: number): [Point, Point, Point, Point] {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const gap = r + 8
  const p0: Point = [a[0] + ux * gap, a[1] + uy * gap]
  const p3: Point = [b[0] - ux * gap, b[1] - uy * gap]
  const off = curve * len
  const nx = -uy * off
  const ny = ux * off
  const c1: Point = [p0[0] + (p3[0] - p0[0]) / 3 + nx, p0[1] + (p3[1] - p0[1]) / 3 + ny]
  const c2: Point = [p0[0] + ((p3[0] - p0[0]) * 2) / 3 - nx, p0[1] + ((p3[1] - p0[1]) * 2) / 3 - ny]
  return [p0, c1, c2, p3]
}

/** 横排时标签只有一列宽：字号缩到最长的标签一行放得下，最小不低于设定值的 6 成（再长就换行，换行时 text-wrap: balance 匀开） */
export function labelFontSize(p: StepsParams, lay: Layout, stage: Stage): number {
  const base = p.fontSize * stage.u
  if (lay.column) return base
  const longest = Math.max(2, ...p.steps.map((t) => [...t].length))
  return Math.max(base * 0.6, Math.min(base, (lay.labels[0].w * 0.92) / longest))
}

function renderFrame(p: StepsParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s, endFrame: e, stage } = ctx
  const u = stage.u
  const sch = stepsSchedule(p.steps.length, [s, e], { stepFrames: p.stepFrames, popFrames: p.popFrames, doneFrames: p.doneFrames, hasDone: !!p.done })
  const lay = layout(p, stage)
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const svgAttrs = { viewBox: `0 0 ${stage.width} ${stage.height}`, xmlns: 'http://www.w3.org/2000/svg' }
  const svgBox = { position: 'absolute', left: 0, top: 0, width: px(stage.width), height: px(stage.height), overflow: 'visible' } as const

  // 连线 + 线头小圆点
  const links: VNode[] = []
  sch.links.forEach(([a, b], i) => {
    const k = progress(t, a, b)
    if (k <= 0) return
    const [p0, c1, c2, p3] = linkPoints(lay.centers[i], lay.centers[i + 1], lay.r, p.curve * 0.35)
    const g = out5(k)
    links.push(h('path', undefined, [], { d: bezierPath(p0, c1, c2, p3), fill: 'none', stroke: p.line, 'stroke-width': num(6 * u), 'stroke-linecap': 'round', ...strokeDash(g) }))
    if (k < 1) {
      const [x, y] = bezier(p0, c1, c2, p3, g)
      links.push(h('circle', undefined, [], { cx: num(x), cy: num(y), r: num(9 * u), fill: p.accent }))
    }
  })

  const nodes: VNode[] = []
  const checks: VNode[] = []
  const D = lay.r * 2
  const labelFs = labelFontSize(p, lay, stage)
  p.steps.forEach((label, i) => {
    const pk = progress(t, sch.nodes[i][0], sch.nodes[i][1])
    if (pk <= 0) return
    const [cx, cy] = lay.centers[i]
    const ck = sch.checks.length ? progress(t, sch.checks[i][0], sch.checks[i][1]) : 0
    const lb = lay.labels[i]
    const cd = lay.cards![i]
    const lk = out5(progress(t, sch.nodes[i][0] + 2, sch.nodes[i][1] + 4))
    const slide = (1 - lk) * 36 * u
    // 底卡片：随节点滑入，打勾后描边点亮
    const cardBox = { position: 'absolute', left: px(cd.x + (lay.column ? slide : 0)), top: px(cd.y + (lay.column ? 0 : slide)), width: px(cd.w), height: px(cd.h), borderRadius: px((lay.column ? 40 : 36) * u) } as const
    nodes.push(h('div', { ...cardBox, opacity: num(lk), background: p.cardFill, border: `${px(2.5 * u)} solid rgba(255,255,255,0.16)`, boxShadow: `0 ${px(14 * u)} ${px(36 * u)} rgba(0,0,0,0.38), inset 0 ${px(2 * u)} 0 rgba(255,255,255,0.08)`, boxSizing: 'border-box' }))
    if (ck > 0) nodes.push(h('div', { ...cardBox, opacity: num(ck), border: `${px(3 * u)} solid ${p.accent}`, boxSizing: 'border-box' }))
    nodes.push(h('div', { position: 'absolute', left: px(cx - lay.r), top: px(cy - lay.r), width: px(D), height: px(D), transform: `scale(${num(Math.max(0, settle(pk)))})`, opacity: num(clamp(pk * 4, 0, 1)) }, [
      h('div', { position: 'absolute', left: px(-8 * u), top: px(-8 * u), width: px(D + 16 * u), height: px(D + 16 * u), borderRadius: '50%', border: `${px(2 * u)} solid ${p.accent}`, opacity: 0.35, boxSizing: 'border-box' }),
      h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', borderRadius: '50%', background: p.nodeFill, border: `${px(4.5 * u)} solid ${p.accent}`, boxShadow: `0 ${px(8 * u)} ${px(20 * u)} rgba(0,0,0,0.45)`, boxSizing: 'border-box' }),
      ck > 0 ? h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', borderRadius: '50%', background: p.accent, opacity: num(ck) }) : null,
      h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: px(D * 0.44), lineHeight: 1, opacity: num(1 - ck) },
        h('span', textPaint({ color: p.color }, u), String(i + 1))),
    ]))
    if (lay.column) {
      nodes.push(h('div', {
        position: 'absolute', left: px(lb.x + slide), top: px(lb.y), width: px(lb.w), transform: 'translateY(-50%)', textAlign: 'left', whiteSpace: 'nowrap', fontSize: px(labelFs), lineHeight: 1.15, opacity: num(lk),
      }, h('span', textPaint({ color: p.color, stroke: p.stroke * 0.6, strokeColor: '#111111', shadow: 8 }, u), label)))
      nodes.push(h('div', {
        position: 'absolute', left: px(cd.x + cd.w - lay.tagW! - 34 * u + slide), top: px(lb.y), width: px(lay.tagW!), transform: 'translateY(-50%)', textAlign: 'right', whiteSpace: 'nowrap', fontSize: px(labelFs * 0.5), lineHeight: 1, opacity: num(lk * 0.8),
      }, h('span', textPaint({ color: p.accent }, u), `第${i + 1}步`)))
    } else {
      nodes.push(h('div', {
        position: 'absolute', left: px(lb.x), top: px(lb.y + slide), width: px(lb.w), height: px(lay.labelH!), display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', fontSize: px(labelFs), textWrap: 'balance', lineHeight: 1.15, opacity: num(lk),
      }, h('span', textPaint({ color: p.color, stroke: p.stroke * 0.6, strokeColor: '#111111', shadow: 8 }, u), label)))
    }
    if (ck > 0) {
      const d = [[cx - D * 0.24, cy + D * 0.02], [cx - D * 0.06, cy + D * 0.2], [cx + D * 0.26, cy - D * 0.16]]
      checks.push(h('path', undefined, [], { d: `M ${num(d[0][0])} ${num(d[0][1])} L ${num(d[1][0])} ${num(d[1][1])} L ${num(d[2][0])} ${num(d[2][1])}`, fill: 'none', stroke: '#111111', 'stroke-width': num(10 * u), 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...strokeDash(out5(ck)) }))
    }
  })

  const parts: VNode[] = []
  if (p.title) {
    const tk = vis(t, s, null, 6)
    parts.push(h('div', { ...place({ x: 0.5, y: Math.max(0.05, (lay.top! - 58 * u) / stage.height), anchor: 'bottom' }, stage), whiteSpace: 'nowrap', fontSize: px(p.fontSize * 1.3 * u), lineHeight: 1.1, opacity: num(tk) },
      h('span', textPaint({ color: p.accent, stroke: p.stroke * 0.8, strokeColor: '#111111', shadow: 14 }, u), p.title)))
  }
  parts.push(h('svg', svgBox, links, svgAttrs))
  parts.push(...nodes)
  parts.push(h('svg', svgBox, checks, svgAttrs))
  if (sch.done) {
    const dk = progress(t, sch.done[0], sch.done[1])
    if (dk > 0) {
      const topY = Math.min(0.94 * stage.height - 110 * u, lay.bottom! + 64 * u)
      parts.push(h('div', { ...place({ x: 0.5, y: topY / stage.height, anchor: 'top' }, stage, `scale(${num(Math.max(0, spring(dk)))})`), opacity: num(clamp(dk * 4, 0, 1)), whiteSpace: 'nowrap', background: p.accent, borderRadius: px(60 * u), padding: `${px(14 * u)} ${px(60 * u)}`, boxShadow: `0 ${px(10 * u)} ${px(28 * u)} rgba(0,0,0,0.4), inset 0 ${px(-5 * u)} 0 rgba(0,0,0,0.12)`, fontSize: px(p.fontSize * 1.1 * u), lineHeight: 1.15 },
        h('span', textPaint({ color: '#111111' }, u), p.done)))
    }
  }
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, parts)
}

export const steps: Component<StepsParams> = {
  id: 'steps',
  label: '流程步骤图解',
  doc: {
    title: { desc: '图解标题（可空）' },
    steps: { desc: '步骤文字，2–6 个，每个建议 10 字内；不够不补、多了报错' },
    done: { desc: '全部完成后的确认文字（如「全搞定」）；空 = 不打勾' },
    direction: { desc: 'auto 竖屏竖排横屏横排 / row / column', enum: ['auto', 'row', 'column'] },
    area: { desc: '图解区域（相对画面 0–1）' },
    stepFrames: { desc: '每步间隔帧数；0 = 按窗口自动分' },
    popFrames: { desc: '节点弹出帧数' },
    doneFrames: { desc: '打勾 + 胶囊阶段的帧数' },
    curve: { desc: '连线弯曲度 0–0.4' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
