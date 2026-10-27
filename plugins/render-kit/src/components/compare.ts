/**
 * 前后对比 compare：左右两张卡片依次滑入（顶部各带一个「之前 / 之后」小标签），中间 VS 徽章弹出，
 * 最后胜出一侧放大发光并出对勾，另一侧变暗；winner = none 时两边都不加强。
 * 参数：left / right（「主词|小注」，小注可省）、labels（「之前|之后」）、winner（left / right / none）。
 * 节奏由排期 compareSchedule 一次算出（帧整数）；窗口放不下直接报错，不静默加速。
 * 只由帧号驱动（无时钟 / 随机 / 网络），尺寸按 1080 宽写、乘 u 缩放；竖屏左右并排，横屏同样并排但卡高受画面高限制。
 */
import { back, out5, settle, smooth5 } from '../easing'
import { h, num, progress, px, textPaint, type VNode } from '../html'
import { mergeParams, oneOf } from '../params'
import type { Component, FrameCtx, Stage } from '../types'
import { charW } from './chat'

export interface CompareParams {
  /** 左侧「主词|小注」 */
  left: string
  /** 右侧「主词|小注」 */
  right: string
  /** 两侧小标签「左|右」 */
  labels: string
  winner: 'left' | 'right' | 'none'
  fontSize: number
  color: string
  accent: string
}

const DEFAULTS: CompareParams = { left: '', right: '', labels: '之前|之后', winner: 'right', fontSize: 72, color: '#ffffff', accent: '#ffd84a' }

const LEAD = 4
const SLIDE = 16
const GAP = 8
const VS = 12
const PICK = 18
const HOLD = 24
const FADE = 4
const MAX_MAIN = 8
const MAX_NOTE = 14
const MAX_LABEL = 4

export class CompareError extends Error {}

export interface CompareSchedule {
  left: [number, number]
  right: [number, number]
  vs: [number, number]
  /** 胜出强调 */
  pick: [number, number]
  /** 全部演完的帧 */
  done: number
}

/** 排期（纯函数）：放不下报错 */
export function compareSchedule(window: [number, number]): CompareSchedule {
  const [s, e] = window
  const left: [number, number] = [s + LEAD, s + LEAD + SLIDE]
  const right: [number, number] = [left[0] + GAP, left[0] + GAP + SLIDE]
  const vs: [number, number] = [right[1] - 4, right[1] - 4 + VS]
  const pick: [number, number] = [vs[1] + 2, vs[1] + 2 + PICK]
  const done = pick[1]
  if (done + HOLD > e) throw new CompareError(`对比图至少需要 ${done + HOLD - s} 帧，窗口只有 ${e - s} 帧，请延长窗口`)
  return { left, right, vs, pick, done }
}

/** 「主词|小注」拆开（只拆第一个 |） */
export function splitSide(v: string): { main: string; note: string } {
  const i = v.indexOf('|')
  return i < 0 ? { main: v.trim(), note: '' } : { main: v.slice(0, i).trim(), note: v.slice(i + 1).trim() }
}

const textW = (s: string, fs: number) => [...s].reduce((a, c) => a + charW(c) * fs, 0)

export interface CompareLayout {
  u: number
  cardW: number
  cardH: number
  gap: number
  y: number
  xL: number
  xR: number
  fs: number
  noteFs: number
  labelFs: number
}

/** 版式：两张卡并排居中；字号随最长主词 / 小注缩小，保证放进卡内 */
export function compareLayout(stage: Stage, left: string, right: string, fontSize: number): CompareLayout {
  const W = stage.width
  const H = stage.height
  const u = stage.u
  const gap = 36 * u
  const margin = 48 * u
  const cardW = (W - 2 * margin - gap) / 2
  const cardH = Math.min(560 * u, 0.62 * H)
  const inner = cardW - 56 * u
  const L = splitSide(left)
  const R = splitSide(right)
  let fs = fontSize * u
  const longest = Math.max(textW(L.main, 1), textW(R.main, 1), 1)
  fs = Math.min(fs, inner / longest)
  const noteLongest = Math.max(textW(L.note, 1), textW(R.note, 1), 1)
  const noteFs = Math.min(Math.max(26 * u, fs * 0.46), 40 * u, inner / noteLongest)
  const labelFs = 32 * u
  return { u, cardW, cardH, gap, y: (H - cardH) / 2, xL: margin, xR: margin + cardW + gap, fs, noteFs, labelFs }
}

function normalize(input: unknown, stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.left = String(p.left).trim()
  p.right = String(p.right).trim()
  p.labels = String(p.labels).trim() || DEFAULTS.labels
  p.winner = oneOf(p.winner, ['left', 'right', 'none'] as const, 'right', 'winner', warnings)
  for (const [name, v] of [['left', p.left], ['right', p.right]] as const) {
    const s = splitSide(v)
    if (!s.main) errors.push(`${name === 'left' ? '左侧' : '右侧'}主词不能为空（写成「主词|小注」，小注可省）`)
    else if ([...s.main].length > MAX_MAIN) errors.push(`${name === 'left' ? '左侧' : '右侧'}主词超过 ${MAX_MAIN} 个字，请精简`)
    if ([...s.note].length > MAX_NOTE) errors.push(`${name === 'left' ? '左侧' : '右侧'}小注超过 ${MAX_NOTE} 个字，请精简`)
  }
  const lb = splitSide(p.labels)
  if (!lb.main || !lb.note) errors.push('labels 要写成「左标签|右标签」，例如「之前|之后」')
  else if ([...lb.main].length > MAX_LABEL || [...lb.note].length > MAX_LABEL) errors.push(`标签最多 ${MAX_LABEL} 个字`)
  if (!errors.length) try { compareSchedule(window) } catch (e: any) { errors.push(String(e.message)) }
  void stage
  return { params: p, errors, warnings }
}

function renderFrame(p: CompareParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s0, endFrame: e, stage } = ctx
  const L = compareLayout(stage, p.left, p.right, p.fontSize)
  const sch = compareSchedule([s0, e])
  const u = L.u
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const sides = [
    { ...splitSide(p.left), label: splitSide(p.labels).main, x: L.xL, win: p.winner === 'left', win2: sch.left, dir: -1 },
    { ...splitSide(p.right), label: splitSide(p.labels).note, x: L.xR, win: p.winner === 'right', win2: sch.right, dir: 1 },
  ]
  const pk = smooth5(progress(t, sch.pick[0], sch.pick[1]))
  const settled = settle(progress(t, sch.pick[0], sch.pick[1]))
  const cards = sides.map((sd) => {
    const k = out5(progress(t, sd.win2[0], sd.win2[1]))
    const won = p.winner !== 'none' && sd.win
    const lost = p.winner !== 'none' && !sd.win
    const scale = 1 + (won ? 0.06 * settled : 0)
    const dim = lost ? 1 - 0.3 * pk : 1
    const glow = won ? pk : 0
    const accent = won ? p.accent : 'rgba(255,255,255,0.22)'
    const check = won
      ? h('div', { position: 'absolute', right: px(20 * u), top: px(-22 * u), width: px(56 * u), height: px(56 * u), borderRadius: '50%', background: p.accent, color: '#16110a', fontSize: px(34 * u), lineHeight: px(56 * u), textAlign: 'center', fontWeight: 700, opacity: num(Math.min(1, pk * 3)), transform: `scale(${num(back(progress(t, sch.pick[0] + 4, sch.pick[1])))})` }, '✓')
      : null
    return h('div', {
      position: 'absolute', left: px(sd.x + sd.dir * (1 - k) * 160 * u), top: px(L.y), width: px(L.cardW), height: px(L.cardH), boxSizing: 'border-box', borderRadius: px(48 * u),
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', opacity: num(Math.min(1, k * 3) * dim), transform: `scale(${num(scale)})`, transformOrigin: '50% 50%',
      background: 'linear-gradient(165deg, rgba(30,38,72,0.96), rgba(12,15,32,0.97))',
      border: `${px(4 * u)} solid ${glow > 0 ? `rgba(255,216,74,${num(0.3 + 0.7 * glow)})` : accent}`,
      boxShadow: `0 ${px(24 * u)} ${px(56 * u)} rgba(0,0,0,0.5)${glow > 0 ? `, 0 0 ${px(44 * u * glow)} rgba(255,216,74,${num(0.5 * glow)})` : ''}`,
    }, [
      h('div', { position: 'absolute', top: px(26 * u), left: 0, width: '100%', textAlign: 'center', whiteSpace: 'nowrap', fontSize: px(L.labelFs), lineHeight: 1.2 }, h('span', textPaint({ color: 'rgba(214,223,255,0.9)' }, u), sd.label)),
      h('div', { whiteSpace: 'nowrap', fontSize: px(L.fs), lineHeight: 1.25, textAlign: 'center' }, h('span', textPaint({ color: won ? p.accent : p.color, stroke: 4, strokeColor: '#0b1022', shadow: 12 }, u), sd.main)),
      sd.note ? h('div', { marginTop: px(L.fs * 0.3), whiteSpace: 'nowrap', fontSize: px(L.noteFs), lineHeight: 1.35, textAlign: 'center' }, h('span', textPaint({ color: 'rgba(214,223,255,0.92)' }, u), sd.note)) : null,
      check,
    ])
  })
  const vk = progress(t, sch.vs[0], sch.vs[1])
  const vsSize = 88 * u
  const vs = h('div', {
    position: 'absolute', left: px(L.xL + L.cardW + L.gap / 2 - vsSize / 2), top: px(L.y + L.cardH / 2 - vsSize / 2), width: px(vsSize), height: px(vsSize), borderRadius: '50%',
    background: '#ffffff', color: '#16110a', fontSize: px(36 * u), lineHeight: px(vsSize), textAlign: 'center', fontWeight: 700,
    opacity: num(Math.min(1, vk * 3) * (1 - 0.5 * pk * (p.winner === 'none' ? 0 : 1))), transform: `scale(${num(back(vk))})`, boxShadow: `0 ${px(8 * u)} ${px(24 * u)} rgba(0,0,0,0.45)`,
  }, 'VS')
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, [...cards, vs])
}

export const compare: Component<CompareParams> = {
  id: 'compare',
  label: '前后对比',
  doc: {
    left: { desc: '左侧「主词|小注」，主词 8 字内、小注 14 字内（可省）' },
    right: { desc: '右侧「主词|小注」，同上' },
    labels: { desc: '两侧小标签「左|右」，各 4 字内，默认「之前|之后」' },
    winner: { desc: '哪一侧胜出（放大发光 + 对勾，另一侧变暗）；none = 不强调', enum: ['left', 'right', 'none'] },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
