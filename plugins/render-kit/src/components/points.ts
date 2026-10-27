/**
 * 要点清单（节拍整词落字）：标题淡入 → 2–6 条要点逐条「砸」进来（整张卡片从上方落下、压扁回弹，文字自下而上揭开），
 * 最新落下的一条高亮（黄描边 + 发光 + 黄字），其余退成常态；最后一条高亮保持到结束。
 * 节奏由排期 pointsSchedule 一次算出（帧整数）；窗口放不下直接报错，不加速、不补项。
 * 玩法与动效数学改编自 adu-motion-video（MIT）的 kinetic-performance「整词落字 / 实体推动」，声明见 ../../THIRD-PARTY-NOTICES.md。
 * 尺寸按 1080 短边 s 缩放（竖屏 s = u，横屏 s = 画面高 / 1080），比例取画面 0–1，不写死分辨率。
 */
import { out5, smooth5, vis } from '../easing'
import { clamp, h, num, place, progress, px, textPaint, type VNode } from '../html'
import { mergeParams } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

export interface PointsParams {
  /** 标题（可空），如「三个理由」 */
  title: string
  /** 要点文字（2–6 条；不补项）。可用「主词|小注」给一条加小注 */
  items: string[]
  fontSize: number
  color: string
  accent: string
  /** 卡片底 */
  card: string
}

const DEFAULTS: PointsParams = {
  title: '',
  items: [],
  fontSize: 64,
  color: '#ffffff',
  accent: '#ffd84a',
  card: 'linear-gradient(160deg, rgba(40,47,74,0.97), rgba(16,19,34,0.97))',
}

const INTRO = 10
const STAMP = 16
const MIN_GAP = 14
const MAX_GAP = 44
const HOLD = 24
const FADE = 4

export interface PointsSchedule {
  title: [number, number]
  /** 每条落下的起始帧 */
  stamps: number[]
  gap: number
}

export class PointsError extends Error {}

/** 排期（纯函数）：条数 2–6；逐条间隔在 [MIN_GAP, MAX_GAP] 内按窗口匀开，放不下就报错 */
export function pointsSchedule(n: number, window: [number, number]): PointsSchedule {
  const [s, e] = window
  if (n < 2 || n > 6) throw new PointsError(`要点清单需要 2–6 条，现在有 ${n} 条`)
  const need = INTRO + (n - 1) * MIN_GAP + STAMP + HOLD
  if (e - s < need) throw new PointsError(`要点清单 ${n} 条至少需要 ${need} 帧，窗口只有 ${e - s} 帧，请延长窗口或减少条数`)
  const gap = clamp(Math.floor((e - s - INTRO - STAMP - HOLD) / (n - 1)), MIN_GAP, MAX_GAP)
  return { title: [s, s + INTRO], stamps: Array.from({ length: n }, (_, i) => s + INTRO + i * gap), gap }
}

/** 落地时的压扁回弹脉冲：p ∈ [0,1]，0 与 1 处为 0 */
export function stampPulse(p: number): number {
  return p > 0 && p < 1 ? Math.sin(p * Math.PI * 2) * (1 - p) : 0
}

/** 单条落字的形变：k = 落下进度 0–1。dy 为竖向偏移（负 = 在上方）、scale 为整体缩放、sx / sy 为压扁 */
export function stampMotion(k: number, s: number): { dy: number; scale: number; sx: number; sy: number; alpha: number; reveal: number } {
  const z = out5(k)
  const pu = stampPulse(progress(k, 0.35, 1))
  return { dy: -(1 - z) * 120 * s, scale: 1 + 0.1 * (1 - z), sx: 1 + 0.045 * pu, sy: 1 - 0.06 * pu, alpha: clamp(k * 6, 0, 1), reveal: z }
}

export interface PointsLayout {
  s: number
  land: boolean
  cardW: number
  rowH: number
  gap: number
  /** 第一张卡片顶 y */
  top: number
  titleY: number
  badge: number
}

export function pointsLayout(stage: Stage, n: number, hasTitle: boolean): PointsLayout {
  const W = stage.width
  const H = stage.height
  const land = W > H
  const s = Math.min(W, H) / 1080
  const gap = (land ? 20 : 30) * s
  const regionTop = (land ? (hasTitle ? 0.24 : 0.1) : hasTitle ? 0.2 : 0.08) * H
  const regionBot = (land ? 0.93 : 0.9) * H
  const rowH = Math.min((land ? 230 : 400) * s, (regionBot - regionTop - gap * (n - 1)) / n)
  const total = rowH * n + gap * (n - 1)
  const top = regionTop + (regionBot - regionTop - total) / 2
  return { s, land, cardW: (land ? 0.7 : 0.9) * W, rowH, gap, top, titleY: (land ? 0.11 : 0.13) * H, badge: Math.min(rowH * 0.52, 130 * s) }
}

/** 「主词|小注」拆分 */
export function splitItem(raw: string): { main: string; note: string } {
  const i = raw.indexOf('|')
  return i < 0 ? { main: raw.trim(), note: '' } : { main: raw.slice(0, i).trim(), note: raw.slice(i + 1).trim() }
}

/** 一行文字在给定宽度内放得下的字号（不超过 base；CJK 按每字约 1 个字号宽估算） */
function fit(text: string, width: number, base: number, min: number): number {
  const n = Math.max(2, [...text].length)
  return Math.max(min, Math.min(base, width / (n * 1.04)))
}

function normalize(input: unknown, _stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.items = p.items.map(String).filter((x) => splitItem(x).main)
  if (p.items.length < 2) errors.push('要点清单至少要 2 条（不会替你补项）')
  else if (p.items.length > 6) errors.push(`要点清单最多 6 条，现在有 ${p.items.length} 条，请拆成两段`)
  for (const raw of p.items) {
    const it = splitItem(raw)
    if ([...it.main].length > 12) warnings.push(`要点「${it.main}」超过 12 个字，字号会自动缩小，建议缩短`)
    if ([...it.note].length > 16) warnings.push(`小注「${it.note}」超过 16 个字，字号会自动缩小，建议缩短`)
  }
  if (!errors.length) {
    try { pointsSchedule(p.items.length, window) } catch (e: any) { errors.push(String(e.message)) }
  }
  return { params: p, errors, warnings }
}

function renderFrame(p: PointsParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s0, endFrame: e, stage } = ctx
  const items = p.items.map(splitItem)
  const sch = pointsSchedule(items.length, [s0, e])
  const L = pointsLayout(stage, items.length, !!p.title)
  const s = L.s
  const W = stage.width
  const H = stage.height
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const parts: VNode[] = []

  if (p.title) {
    const tk = vis(t, s0, null, 8)
    const fs = fit(p.title, 0.86 * W, p.fontSize * 1.35 * s, 40 * s)
    parts.push(h('div', { ...place({ x: 0.5, y: L.titleY / H, anchor: 'center' }, stage), whiteSpace: 'nowrap', fontSize: px(fs), lineHeight: 1.1, opacity: num(tk), transform: `translate(-50%, calc(-50% + ${px((1 - tk) * -24 * s)}))` },
      h('span', textPaint({ color: p.accent, stroke: 4, strokeColor: '#111111', shadow: 14 }, s), p.title)))
    parts.push(h('div', { ...place({ x: 0.5, y: (L.titleY + fs * 0.78) / H, anchor: 'center' }, stage), width: px(160 * s * tk), height: px(7 * s), borderRadius: px(4 * s), background: p.accent, opacity: num(tk * 0.9) }))
  }

  // 全体共用一个字号，保证各条齐整
  const padL = 44 * s
  const textX = padL + L.badge + 36 * s
  const textW = L.cardW - textX - 44 * s
  const hasNote = items.some((x) => x.note)
  const baseFs = Math.min(p.fontSize * 1.7 * s, L.rowH * (hasNote ? 0.33 : 0.42))
  const fs = Math.min(...items.map((x) => fit(x.main, textW, baseFs, 28 * s)))
  const noteFs = Math.min(fs * 0.58, ...items.filter((x) => x.note).map((x) => fit(x.note, textW, 99 * s, 20 * s)))
  const left = (W - L.cardW) / 2

  items.forEach((it, i) => {
    const a = sch.stamps[i]
    const k = progress(t, a, a + STAMP)
    if (k <= 0) return
    const m = stampMotion(k, s)
    const next = i + 1 < items.length ? sch.stamps[i + 1] : null
    // 高亮：落下后迅速亮起；被下一条顶替时褪去，最后一条保持
    const lit = progress(t, a, a + 8) * (next === null ? 1 : 1 - smooth5(progress(t, next, next + 10)))
    const y = L.top + i * (L.rowH + L.gap)
    const badgeFill = lit > 0.5
    parts.push(h('div', {
      position: 'absolute', left: px(left), top: px(y), width: px(L.cardW), height: px(L.rowH), boxSizing: 'border-box', opacity: num(m.alpha),
      transform: `translateY(${px(m.dy)}) scale(${num(m.scale * m.sx)}, ${num(m.scale * m.sy)})`, transformOrigin: '50% 100%',
      background: p.card, borderRadius: px(Math.min(40 * s, L.rowH * 0.22)), border: `${px(3.5 * s)} solid ${lit > 0.02 ? p.accent : 'rgba(255,255,255,0.18)'}`,
      boxShadow: `0 ${px(14 * s)} ${px(34 * s)} rgba(0,0,0,0.4), inset 0 ${px(2 * s)} 0 rgba(255,255,255,0.09)${lit > 0.02 ? `, 0 0 ${px(44 * s * lit)} rgba(255,216,74,${num(0.4 * lit)})` : ''}`,
      display: 'flex', alignItems: 'center', paddingLeft: px(padL),
    }, [
      h('div', {
        width: px(L.badge), height: px(L.badge), flex: 'none', borderRadius: '50%', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: px(L.badge * 0.5), lineHeight: 1,
        background: badgeFill ? p.accent : 'radial-gradient(circle at 35% 30%, #3a4470, #12162b)', border: `${px(4 * s)} solid ${p.accent}`, boxShadow: `0 ${px(6 * s)} ${px(16 * s)} rgba(0,0,0,0.45)`,
      }, h('span', textPaint({ color: badgeFill ? '#111111' : p.accent }, s), String(i + 1))),
      h('div', { marginLeft: px(36 * s), flex: 'none', width: px(textW), display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: px(8 * s), clipPath: `inset(${num((1 - m.reveal) * 100)}% 0 0 0)` }, [
        h('div', { fontSize: px(fs), lineHeight: 1.15, whiteSpace: 'nowrap' }, h('span', textPaint({ color: lit > 0.5 ? p.accent : p.color, stroke: 4, strokeColor: '#111111', shadow: 8 }, s), it.main)),
        it.note ? h('div', { fontSize: px(noteFs), lineHeight: 1.2, whiteSpace: 'nowrap' }, h('span', textPaint({ color: 'rgba(226,232,255,0.92)', shadow: 6 }, s), it.note)) : null,
      ]),
    ]))
  })
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, parts)
}

export const points: Component<PointsParams> = {
  id: 'points',
  label: '要点清单',
  doc: {
    title: { desc: '标题（可空）' },
    items: { desc: '要点文字数组，2–6 条，每条 12 字内；「主词|小注」可加一行小注' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
