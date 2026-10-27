/**
 * 榜单 / 排名（SPEC Q5）：视觉和音效共用同一张排期表——rankingSchedule → renderFrame 与 rankingSfxEvents 都只读它。
 * - column 竖排名次 / tiers 分档板：外窗口 + 每个条目一个揭晓窗口（念到这一条的那几个词），窗口在外窗口内、互不重叠；
 *   分档板窗口至少 2 帧；预置条目从外窗口开头就在；揭晓后定格到外窗口结束。
 * - podium 领奖台：每个条目一个触发时刻 + 终止时刻，触发严格递增；独占段 = [自己, 下一个)，累积段 = [自己, 外窗口止点)。
 * - 入场两相（出现 + 落位）按窗口长度自适应；音效 = 出现事件（窗口第一帧）+ 落位事件（落位起点）。
 */
import { clamp, ease, h, num, place, progress, px, textPaint, type Child, type Placement, type VNode } from '../html'
import { isNum, mergeParams, oneOf } from '../params'
import type { Component, FrameCtx, Stage } from '../types'
import type { RecipeName } from '../synth/recipes'

export type RankingMode = 'column' | 'tiers' | 'podium'

export interface RankingItem {
  label: string
  /** 名次（column / podium）；不给按顺序 */
  rank?: number
  /** 分档（tiers）：S / A / B … */
  tier?: string
  /** 揭晓窗口 [起, 止)（column / tiers） */
  window?: [number, number]
  /** 触发时刻（podium） */
  at?: number
  /** 预置：外窗口开头就在 */
  preset?: boolean
}

export interface RankingParams {
  mode: RankingMode
  title: string
  items: RankingItem[]
  /** 外窗口；null = 实例窗口 */
  outer: [number, number] | null
  /** podium 的终止时刻；null = 外窗口止点 */
  endAt: number | null
  tiers: string[]
  appearFrames: number
  moveFrames: number
  /** 分档板「下落」型：落位放在窗口末尾 */
  drop: boolean
  placement: Placement
  fontSize: number
  color: string
  accent: string
  rowColor: string
  stroke: number
}

const DEFAULTS: RankingParams = {
  mode: 'column',
  title: '',
  items: [],
  outer: null,
  endAt: null,
  tiers: ['S', 'A', 'B', 'C'],
  appearFrames: 6,
  moveFrames: 8,
  drop: false,
  placement: { x: 0.06, y: 0.36, width: 0.62, anchor: 'top-left' },
  fontSize: 60,
  color: '#ffffff',
  accent: '#ffd84a',
  rowColor: 'rgba(17,17,17,0.72)',
  stroke: 5,
}

export interface ScheduledItem {
  index: number
  label: string
  rank: number
  tier?: string
  preset: boolean
  /** 揭晓窗口（podium = 独占段） */
  window: [number, number]
  /** 累积段（揭晓后定格到外窗口止点） */
  hold: [number, number]
  /** 出现相 [起, 止) */
  appear: [number, number]
  /** 落位相 [起, 止)；无动画时长度 0 */
  move: [number, number]
}

export interface RankingSchedule {
  mode: RankingMode
  outer: [number, number]
  items: ScheduledItem[]
}

/** 入场两相自适应（SPEC Q5）：返回相对窗口起点的 [出现帧数, 落位起点偏移, 落位帧数] */
export function entryPhases(len: number, wantAppear: number, wantMove: number, moveAtEnd: boolean): { appear: number; moveStart: number; move: number } {
  const A = Math.max(0, Math.round(wantAppear))
  const M = Math.max(0, Math.round(wantMove))
  if (len <= 1) return { appear: 0, moveStart: 0, move: 0 } // 1 帧：直接出现，无动画
  let appear = A
  let move = M
  if (len < A + M) {
    appear = A + M > 0 ? clamp(Math.round((len * A) / (A + M)), 1, len - 1) : 0
    move = len - appear
  }
  const moveStart = moveAtEnd ? Math.max(appear, len - move) : appear
  return { appear, moveStart, move }
}

export class RankingError extends Error {}

/** 排期（纯函数）：校验窗口 / 触发规则，算出每个条目的出现与落位帧 */
export function rankingSchedule(p: Pick<RankingParams, 'mode' | 'items' | 'appearFrames' | 'moveFrames' | 'drop'>, outer: [number, number], endAt?: number | null): RankingSchedule {
  const [o0, o1] = outer
  if (!(o1 > o0)) throw new RankingError(`榜单外窗口 [${outer}] 为空`)
  const items: ScheduledItem[] = []
  if (p.mode === 'podium') {
    const end = endAt ?? o1
    if (!(end > o0 && end <= o1)) throw new RankingError(`领奖台终止时刻 ${end} 必须在外窗口 (${o0}, ${o1}] 内`)
    const trig = p.items.map((x, i) => ({ x, i, at: x.at }))
    for (const t of trig) {
      if (!isNum(t.at)) throw new RankingError(`领奖台条目「${t.x.label}」缺触发时刻`)
      if (!(t.at >= o0 && t.at < end)) throw new RankingError(`领奖台条目「${t.x.label}」的触发 ${t.at} 不在 [${o0}, ${end}) 内`)
    }
    for (let k = 1; k < trig.length; k++) if (!(trig[k].at! > trig[k - 1].at!)) throw new RankingError(`领奖台触发必须严格递增：「${trig[k].x.label}」(${trig[k].at}) 不晚于「${trig[k - 1].x.label}」(${trig[k - 1].at})`)
    trig.forEach((t, k) => {
      const s = t.at!
      const e = k + 1 < trig.length ? trig[k + 1].at! : end
      const ph = entryPhases(e - s, p.appearFrames, p.moveFrames, false)
      items.push({ index: t.i, label: t.x.label, rank: t.x.rank ?? trig.length - k, preset: false, window: [s, e], hold: [s, o1], appear: [s, s + ph.appear], move: [s + ph.moveStart, s + ph.moveStart + ph.move] })
    })
    return { mode: p.mode, outer, items }
  }
  const revealed = p.items.map((x, i) => ({ x, i })).filter((t) => !t.x.preset)
  for (const t of revealed) {
    const w = t.x.window
    if (!w || !isNum(w[0]) || !isNum(w[1]) || !(w[1] > w[0])) throw new RankingError(`榜单条目「${t.x.label}」缺揭晓窗口`)
    if (!(w[0] >= o0 && w[1] <= o1)) throw new RankingError(`榜单条目「${t.x.label}」的窗口 [${w}] 不在外窗口 [${outer}] 内`)
    if (p.mode === 'tiers' && w[1] - w[0] < 2) throw new RankingError(`分档板条目「${t.x.label}」的窗口只有 ${w[1] - w[0]} 帧（至少 2 帧，入场要能动）`)
  }
  const sorted = [...revealed].sort((a, b) => a.x.window![0] - b.x.window![0])
  for (let k = 1; k < sorted.length; k++) {
    if (sorted[k].x.window![0] < sorted[k - 1].x.window![1]) throw new RankingError(`榜单条目「${sorted[k].x.label}」的揭晓窗口与「${sorted[k - 1].x.label}」重叠，请让导演重放标记`)
  }
  p.items.forEach((x, i) => {
    const rank = x.rank ?? i + 1
    if (x.preset) {
      items.push({ index: i, label: x.label, rank, tier: x.tier, preset: true, window: [o0, o0], hold: [o0, o1], appear: [o0, o0], move: [o0, o0] })
      return
    }
    const [s, e] = x.window!
    const ph = entryPhases(e - s, p.appearFrames, p.moveFrames, p.mode === 'column' || p.drop)
    items.push({ index: i, label: x.label, rank, tier: x.tier, preset: false, window: [s, e], hold: [s, o1], appear: [s, s + ph.appear], move: [s + ph.moveStart, s + ph.moveStart + ph.move] })
  })
  return { mode: p.mode, outer, items }
}

/** 音效事件名：榜单 / 模板音效点的 appear / move / hit，加上各组件直接取用的 synth 配方名 */
export type SfxKind = 'appear' | 'move' | 'hit' | RecipeName

export interface SfxEvent {
  frame: number
  kind: SfxKind
  source: string
}

/** 音效事件表：出现落在窗口第一帧；有落位相的再加一个落位事件；按帧排序 */
export function rankingSfxEvents(s: RankingSchedule, source = 'ranking'): SfxEvent[] {
  const ev: SfxEvent[] = []
  for (const it of s.items) {
    if (it.preset) continue
    ev.push({ frame: it.window[0], kind: 'appear', source: `${source}:${it.label}` })
    if (it.move[1] > it.move[0]) ev.push({ frame: it.move[0], kind: 'move', source: `${source}:${it.label}` })
  }
  return ev.sort((a, b) => a.frame - b.frame || (a.kind === b.kind ? 0 : a.kind === 'appear' ? -1 : 1))
}

interface Prepared extends RankingParams { schedule: RankingSchedule }

function normalize(input: unknown, stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings) as Prepared
  p.mode = oneOf(p.mode, ['column', 'tiers', 'podium'] as const, 'column', 'mode', warnings)
  p.items = (Array.isArray(p.items) ? p.items : []).filter((x) => x && typeof x.label === 'string')
  if (!p.items.length) errors.push('榜单没有条目')
  const outer: [number, number] = p.outer && isNum(p.outer[0]) && isNum(p.outer[1]) ? [p.outer[0], p.outer[1]] : window
  try {
    p.schedule = rankingSchedule(p, outer, p.endAt)
  } catch (e: any) {
    errors.push(String(e?.message ?? e))
    p.schedule = { mode: p.mode, outer, items: [] }
  }
  return { params: p, errors, warnings }
}

/** 条目在第 f 帧的状态：不可见 / 出现中 / 落位中 / 定格 */
function itemState(it: ScheduledItem, f: number) {
  if (it.preset) return f >= it.hold[0] && f < it.hold[1] ? { opacity: 1, appear: 1, move: 1 } : null
  if (f < it.window[0] || f >= it.hold[1]) return null
  const appear = it.appear[1] > it.appear[0] ? ease.outBack(progress(f + 1, it.appear[0], it.appear[1])) : 1
  const move = it.move[1] > it.move[0] ? ease.outCubic(progress(f + 1, it.move[0], it.move[1])) : 1
  return { opacity: clamp(appear * 1.5, 0, 1), appear, move }
}

function renderFrame(p: Prepared, _tMs: number, ctx: FrameCtx): VNode | null {
  const f = ctx.frame
  const { stage } = ctx
  const u = stage.u
  const s = p.schedule
  if (!s.items.length || f < s.outer[0] || f >= s.outer[1]) return null
  const fs = p.fontSize * u
  const rowH = fs * 1.5
  const gap = fs * 0.28
  const label = (text: string, color: string) => h('span', textPaint({ color, stroke: p.stroke, strokeColor: '#111111' }, u), text)
  const children: Child[] = []
  if (p.title) children.push(h('div', { marginBottom: px(gap * 2), fontSize: px(fs * 1.05) }, label(p.title, p.accent)))

  if (s.mode === 'column') {
    const rows = [...s.items].sort((a, b) => a.rank - b.rank)
    for (const it of rows) {
      const st = itemState(it, f)
      // 没揭晓的名次先占位（只显示名次号），揭晓后从右侧滑入落位
      const dx = st ? (1 - st.move) * 0.35 * stage.width : 0
      children.push(h('div', { display: 'flex', alignItems: 'center', height: px(rowH), marginBottom: px(gap), background: p.rowColor, borderRadius: px(rowH * 0.18), overflow: 'hidden' }, [
        h('div', { width: px(rowH * 1.1), textAlign: 'center', flexShrink: 0, background: st ? p.accent : 'rgba(255,255,255,0.18)', height: '100%', lineHeight: px(rowH), color: '#111111', fontSize: px(fs * 0.9) }, `${it.rank}`),
        st ? h('div', { paddingLeft: px(gap * 1.5), whiteSpace: 'nowrap', opacity: num(st.opacity), transform: `translateX(${px(dx)}) scale(${num(0.6 + 0.4 * st.appear)})`, transformOrigin: 'left center' }, label(it.label, p.color)) : null,
      ]))
    }
  } else if (s.mode === 'tiers') {
    const tiers = [...p.tiers]
    for (const it of s.items) if (it.tier && !tiers.includes(it.tier)) tiers.push(it.tier)
    for (const t of tiers) {
      const cells: Child[] = []
      for (const it of s.items.filter((x) => (x.tier ?? tiers[0]) === t)) {
        const st = itemState(it, f)
        if (!st) continue
        const dy = (1 - st.move) * -0.25 * stage.height
        cells.push(h('div', { display: 'inline-block', marginLeft: px(gap), padding: `0 ${px(gap)}`, background: 'rgba(255,255,255,0.14)', borderRadius: px(rowH * 0.14), opacity: num(st.opacity), transform: `translateY(${px(dy)}) scale(${num(0.6 + 0.4 * st.appear)})` }, label(it.label, p.color)))
      }
      children.push(h('div', { display: 'flex', alignItems: 'center', minHeight: px(rowH), marginBottom: px(gap), background: p.rowColor, borderRadius: px(rowH * 0.18) }, [
        h('div', { width: px(rowH * 1.1), flexShrink: 0, textAlign: 'center', alignSelf: 'stretch', lineHeight: px(rowH), background: p.accent, color: '#111111', borderRadius: px(rowH * 0.18) }, t),
        ...cells,
      ]))
    }
  } else {
    // 领奖台：第 2 / 1 / 3 名从左到右，台子高度按名次
    const order = [2, 1, 3]
    const cols: Child[] = order.map((rank) => {
      const it = s.items.find((x) => x.rank === rank)
      const st = it ? itemState(it, f) : null
      const hgt = (rank === 1 ? 3.2 : rank === 2 ? 2.4 : 1.8) * rowH
      const solo = it && f >= it.window[0] && f < it.window[1] // 独占段：放大强调
      return h('div', { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', width: '30%' }, [
        st ? h('div', { opacity: num(st.opacity), transform: `translateY(${px((1 - st.move) * -rowH)}) scale(${num((0.6 + 0.4 * st.appear) * (solo ? 1.12 : 1))})`, marginBottom: px(gap), whiteSpace: 'nowrap' }, label(it!.label, p.color)) : null,
        h('div', { width: '100%', height: px(hgt), background: st ? p.accent : p.rowColor, borderRadius: `${px(gap)} ${px(gap)} 0 0`, textAlign: 'center', color: '#111111', fontSize: px(fs * 1.2), lineHeight: px(rowH * 1.2) }, `${rank}`),
      ])
    })
    children.push(h('div', { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between' }, cols))
  }
  return h('div', { ...place(p.placement, stage), fontSize: px(fs), lineHeight: 1.2 }, children)
}

export const ranking: Component<Prepared> = {
  id: 'ranking',
  label: '榜单 / 排名',
  doc: {
    mode: { desc: 'column 竖排名次 / tiers 分档板 / podium 领奖台', enum: ['column', 'tiers', 'podium'] },
    items: { desc: '条目：label + rank / tier + 揭晓窗口 window（或领奖台触发 at）+ preset' },
    outer: { desc: '外窗口（默认 = 实例窗口）' },
    endAt: { desc: '领奖台终止时刻' },
    appearFrames: { desc: '期望出现帧数（窗口不够按比例缩）' },
    moveFrames: { desc: '期望落位帧数' },
    drop: { desc: '分档板下落型：落位放到窗口末尾' },
    placement: { desc: '位置（相对画面 0–1）' },
  },
  defaults: DEFAULTS as Prepared,
  normalize,
  renderFrame,
}
