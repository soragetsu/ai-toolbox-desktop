/**
 * 数据强调（大数字滚动 + 变化）：1–3 张指标卡逐张升起，卡内大数字从 0 滚动到目标值（落点精确、位宽恒定不抖），
 * 数字停稳时轻轻一脉冲，再弹出「变化」胶囊（上涨绿 / 下跌红）。适合「播放量破 128 万」「涨粉 +3.2 万」这类数据金句。
 * 每项写成「标签|数值|变化」，数值可带前后缀与千分位（¥3,200 / 12.8万 / -35%），变化可省略。
 * 节奏由排期 statSchedule 一次算出（帧整数）；窗口放不下直接报错，不静默加速；文字放不下卡片也报错。
 * 玩法与动效数学改编自 adu-motion-video（MIT）的 anim3「编辑卡片连续叙事」里 counter 数字滚动 + 卡片逐张进场的演出思路，声明见 ../../THIRD-PARTY-NOTICES.md。
 * 尺寸按 1080 短边 s 缩放（竖屏 s = u，横屏 s = 画面高 / 1080），比例取画面 0–1，不写死分辨率；不使用其人物与素材。
 */
import { back, out5, settle, smooth5 } from '../easing'
import { h, num, progress, px, textPaint, type VNode } from '../html'
import { mergeParams } from '../params'
import type { Component, FrameCtx, Stage } from '../types'
import { charW } from './chat'

export interface StatParams {
  /** 标题（可空） */
  title: string
  /** 指标（1–3 项），每项「标签|数值|变化」；变化可省略 */
  items: string[]
  fontSize: number
  color: string
  accent: string
}

const DEFAULTS: StatParams = { title: '', items: [], fontSize: 64, color: '#ffffff', accent: '#ffd84a' }

const INTRO = 12
const STAG = 20
const LEAD = 6
const POP = 14
const PILL = 14
const HOLD = 24
const FADE = 4
const COUNT_MAX = 60
const COUNT_MIN = 20

const UP = '#4ade80'
const DOWN = '#ff7a7a'

export class StatError extends Error {}

export interface StatItem {
  label: string
  prefix: string
  /** 目标数值的原文数字部分（可含千分位与小数点） */
  digits: string
  suffix: string
  delta: string
  /** 小数位数 */
  decimals: number
  commas: boolean
  value: number
  /** 变化是否为下跌 */
  down: boolean
}

/** 解析「标签|数值|变化」；数值里必须有数字，否则 null */
export function parseStat(raw: string): StatItem | null {
  const [label = '', val = '', delta = ''] = raw.split('|').map((x) => x.trim())
  const m = /^(\D*?)(\d[\d,]*(?:\.\d+)?)(.*)$/.exec(val)
  if (!m) return null
  const digits = m[2]
  const plain = digits.replace(/,/g, '')
  const decimals = plain.includes('.') ? plain.split('.')[1].length : 0
  return {
    label, prefix: m[1].trim(), digits, suffix: m[3].trim(), delta, decimals, commas: digits.includes(','),
    value: Number(plain), down: /[↓▼\-−跌降减]/.test(delta),
  }
}

/** 数值格式化：固定小数位 + 可选千分位（手写，不依赖运行环境的区域设置） */
export function formatStat(v: number, decimals: number, commas: boolean): string {
  const [i, d] = v.toFixed(decimals).split('.')
  const g = commas ? i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : i
  return d === undefined ? g : `${g}.${d}`
}

/** 滚动中某一时刻的数值：p ∈ [0, 1]，p = 1 精确落在目标值 */
export const statValueAt = (it: StatItem, p: number) => (p >= 1 ? it.value : it.value * out5(p))

export interface StatSlot {
  /** 卡片开始升起 */
  start: number
  countStart: number
  countEnd: number
  /** 变化胶囊开始 / 结束弹出 */
  pillStart: number
  end: number
}

export interface StatSchedule {
  intro: [number, number]
  slots: StatSlot[]
  /** 数字滚动帧数 */
  count: number
}

/** 排期（纯函数）：条数 1–3；滚动时长在 [COUNT_MIN, COUNT_MAX] 内取窗口放得下的最大值，最短也放不下就报错 */
export function statSchedule(n: number, window: [number, number]): StatSchedule {
  const [s, e] = window
  if (n < 1 || n > 3) throw new StatError(`数据强调需要 1–3 项指标，现在有 ${n} 项`)
  const build = (count: number): StatSchedule => ({
    intro: [s, s + INTRO],
    count,
    slots: Array.from({ length: n }, (_, i) => {
      const start = s + INTRO + i * STAG
      const countStart = start + LEAD
      const countEnd = countStart + count
      const pillStart = countEnd - 4
      return { start, countStart, countEnd, pillStart, end: pillStart + PILL }
    }),
  })
  for (let c = COUNT_MAX; c >= COUNT_MIN; c -= 4) {
    const sch = build(c)
    if (sch.slots[n - 1].end + HOLD <= e) return sch
  }
  const need = build(COUNT_MIN).slots[n - 1].end + HOLD - s
  throw new StatError(`数据强调 ${n} 项指标至少需要 ${need} 帧，窗口只有 ${e - s} 帧，请延长窗口或减少指标`)
}

export interface StatCard {
  x: number
  y: number
  w: number
  h: number
  numFs: number
  labelFs: number
  pillFs: number
  affixFs: number
  padX: number
}

export interface StatLayout {
  s: number
  land: boolean
  cards: StatCard[]
  titleY: number
  fits: boolean
}

const CELL_D = 0.47
const CELL_P = 0.26
const AFFIX = 0.5

/** 数字整串的宽度（字号为 1，数字格宽恒定；前后缀按缩小后的字号） */
export function statWidth(it: StatItem): number {
  const nw = [...it.digits].reduce((a, c) => a + (c === ',' || c === '.' ? CELL_P : CELL_D), 0)
  const aw = [...(it.prefix + it.suffix)].reduce((a, c) => a + charW(c), 0) * AFFIX
  return nw + aw + (it.prefix ? 0.06 : 0) + (it.suffix ? 0.06 : 0)
}

const textW = (t: string, fs: number) => [...t].reduce((a, c) => a + charW(c), 0) * fs

/** 版式：竖屏整行卡片纵向叠放，横屏卡片并排；字号取「基准」与「放得进卡片」中较小者，小于下限则 fits = false */
export function statLayout(stage: Stage, items: StatItem[], hasTitle: boolean, fontSize: number): StatLayout {
  const W = stage.width
  const H = stage.height
  const land = W > H
  const s = Math.min(W, H) / 1080
  const n = items.length
  const k = fontSize / 64
  const regionTop = (hasTitle ? 0.2 : 0.08) * H
  const regionBot = 0.93 * H
  const regionH = regionBot - regionTop
  const gap = (land ? 0.03 * W : 0.026 * H)
  let cw: number
  let ch: number
  if (land) {
    cw = [0.5, 0.36, 0.29][n - 1] * W
    ch = Math.min(regionH, [0.62, 0.62, 0.62][n - 1] * H)
  } else {
    cw = 0.92 * W
    ch = Math.min([0.46, 0.3, 0.22][n - 1] * H, (regionH - gap * (n - 1)) / n)
  }
  const base = (land ? [270, 190, 140] : [340, 220, 150])[n - 1] * s * k
  const padX = 44 * s
  let fits = true
  const cards: StatCard[] = items.map((it, i) => {
    const inner = cw - 2 * padX
    let numFs = Math.min(base, (inner * 0.9) / statWidth(it))
    const min = 56 * s
    if (numFs < min) { fits = false; numFs = min }
    // 数字 + 标签 + 胶囊要能放进卡高
    const labelFs = Math.min((land ? 46 : 50) * s, numFs * 0.34 + 14 * s, inner / Math.max(4, textW(it.label, 1)))
    const pillFs = Math.min(40 * s, (inner - 56 * s) / Math.max(4, textW(it.delta, 1) + 1.6))
    if (labelFs < 26 * s || (it.delta && pillFs < 26 * s)) fits = false
    const content = labelFs * 1.2 + numFs * 1.12 + (it.delta ? pillFs * 2.1 : 0) + (it.delta ? 2 : 1) * 24 * s
    if (content > ch - 24 * s) fits = false
    const x = land ? (W - (n * cw + (n - 1) * gap)) / 2 + i * (cw + gap) : (W - cw) / 2
    const y = land ? regionTop + (regionH - ch) / 2 : regionTop + (regionH - (n * ch + (n - 1) * gap)) / 2 + i * (ch + gap)
    return { x, y, w: cw, h: ch, numFs, labelFs, pillFs, affixFs: numFs * AFFIX, padX }
  })
  return { s, land, cards, titleY: (land ? 0.115 : 0.115) * H, fits }
}

function normalize(input: unknown, stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.items = p.items.map(String).map((x) => x.trim()).filter(Boolean)
  const n = p.items.length
  if (n < 1) errors.push('数据强调至少要 1 项指标（不会替你补）')
  else if (n > 3) errors.push(`数据强调最多 3 项指标，现在有 ${n} 项，请拆成两段`)
  const parsed: StatItem[] = []
  p.items.forEach((raw, i) => {
    const it = parseStat(raw)
    if (!it) { errors.push(`第 ${i + 1} 项「${raw.slice(0, 12)}」的数值里没有数字，格式应为「标签|数值|变化」，如「播放量|128万|↑ 320%」`); return }
    if (!it.label) errors.push(`第 ${i + 1} 项缺少标签，格式应为「标签|数值|变化」`)
    if (it.digits.replace(/[,.]/g, '').length > 12) errors.push(`第 ${i + 1} 项的数字超过 12 位，请换成「万 / 亿」单位`)
    if ([...it.label].length > 16) errors.push(`第 ${i + 1} 项标签超过 16 个字，请精简`)
    if ([...it.delta].length > 16) errors.push(`第 ${i + 1} 项变化超过 16 个字，请精简`)
    parsed.push(it)
  })
  if (!errors.length) {
    const L = statLayout(stage, parsed, !!p.title, p.fontSize)
    if (!L.fits) errors.push('指标文字太长，卡片放不下（字号已缩到下限），请精简数值 / 标签 / 变化或减少项数')
    try { statSchedule(n, window) } catch (e: any) { errors.push(String(e.message)) }
  }
  return { params: p, errors, warnings }
}

function renderFrame(p: StatParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s0, endFrame: e, stage } = ctx
  const items = p.items.map((x) => parseStat(x)!)
  const sch = statSchedule(items.length, [s0, e])
  const L = statLayout(stage, items, !!p.title, p.fontSize)
  const s = L.s
  const W = stage.width
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const parts: VNode[] = []
  const pk = out5(progress(t, s0, s0 + INTRO))
  const A = 'rgba(255,255,255,'

  if (p.title) {
    const fs = Math.min(p.fontSize * 1.35 * s, (0.86 * W) / (Math.max(2, [...p.title].length) * 1.04))
    parts.push(h('div', { position: 'absolute', left: px(W / 2), top: px(L.titleY), whiteSpace: 'nowrap', fontSize: px(fs), lineHeight: 1.1, opacity: num(pk), transform: `translate(-50%, calc(-50% + ${px((1 - pk) * -24 * s)}))` },
      h('span', textPaint({ color: p.accent, stroke: 4, strokeColor: '#111111', shadow: 14 }, s), p.title)))
    parts.push(h('div', { position: 'absolute', left: px(W / 2), top: px(L.titleY + fs * 0.78), width: px(160 * s * pk), height: px(7 * s), borderRadius: px(4 * s), background: p.accent, opacity: num(pk * 0.9), transform: 'translate(-50%, -50%)' }))
  }

  items.forEach((it, i) => {
    const sl = sch.slots[i]
    if (t < sl.start) return
    const c = L.cards[i]
    const ck = progress(t, sl.start, sl.start + POP)
    const m = back(ck)
    const cp = progress(t, sl.countStart, sl.countEnd)
    const done = t >= sl.countEnd
    const finalStr = formatStat(it.value, it.decimals, it.commas)
    const curStr = formatStat(statValueAt(it, cp), it.decimals, it.commas)
    const pad = finalStr.length - curStr.length
    // 数字停稳后的一次脉冲（settle 过冲回摆）
    const pulse = done ? 1 + 0.07 * (1 - settle(progress(t, sl.countEnd, sl.countEnd + 18))) : 1
    const glow = done ? 1 - progress(t, sl.countEnd + 18, sl.countEnd + 40) : 0
    const cells = [...finalStr].map((ch, ci) => {
      const wcell = (ch === ',' || ch === '.' ? CELL_P : CELL_D) * c.numFs
      const vis = ci >= pad
      return h('span', { display: 'inline-block', width: px(wcell), textAlign: 'center', opacity: vis ? 1 : 0 }, vis ? curStr[ci - pad] : ch)
    })
    const numPaint = textPaint({ color: p.accent, stroke: 5, strokeColor: '#111111', shadow: 18, shadowColor: `rgba(255,216,74,${num(0.18 + 0.5 * glow)})` }, s)
    const affix = (t2: string, ml: number, mr: number) => h('span', { fontSize: px(c.affixFs), marginLeft: px(ml), marginRight: px(mr), whiteSpace: 'nowrap' }, h('span', textPaint({ color: p.color, stroke: 3, strokeColor: '#111111', shadow: 8 }, s), t2))
    const numRow = h('div', { display: 'flex', alignItems: 'baseline', justifyContent: 'center', whiteSpace: 'nowrap', lineHeight: 1.12, fontSize: px(c.numFs), transform: `scale(${num(pulse)})`, transformOrigin: '50% 60%' }, [
      it.prefix ? affix(it.prefix, 0, c.numFs * 0.06) : null,
      h('span', { display: 'inline-flex' }, cells.map((cell) => h('span', numPaint, [cell]))),
      it.suffix ? affix(it.suffix, c.numFs * 0.06, 0) : null,
    ])
    const dk = it.delta ? progress(t, sl.pillStart, sl.end) : 0
    const col = it.down ? DOWN : UP
    const pill = it.delta
      ? h('div', {
          boxSizing: 'border-box', padding: `${px(c.pillFs * 0.28)} ${px(c.pillFs * 0.8)}`, borderRadius: px(c.pillFs * 1.2), whiteSpace: 'nowrap', lineHeight: 1.2, fontSize: px(c.pillFs),
          background: it.down ? 'rgba(255,122,122,0.16)' : 'rgba(74,222,128,0.16)', border: `${px(3 * s)} solid ${col}`, boxShadow: `0 ${px(6 * s)} ${px(18 * s)} rgba(0,0,0,0.35)`,
          opacity: num(Math.min(1, dk * 5)), transform: `scale(${num(0.6 + 0.4 * back(dk))}) translateY(${px((1 - back(dk)) * 16 * s)})`,
        }, h('span', textPaint({ color: col }, s), it.delta))
      : null
    // 细进度线：随数字滚动填满
    const bar = h('div', { width: px(c.w - 2 * c.padX), height: px(8 * s), borderRadius: px(5 * s), background: `${A}0.1)`, overflow: 'hidden' },
      h('div', { width: px((c.w - 2 * c.padX) * smooth5(cp)), height: '100%', borderRadius: px(5 * s), background: `linear-gradient(90deg, rgba(255,216,74,0.55), ${p.accent})` }))
    parts.push(h('div', {
      position: 'absolute', left: px(c.x), top: px(c.y + (1 - m) * 60 * s), width: px(c.w), height: px(c.h), boxSizing: 'border-box', borderRadius: px(48 * s),
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: px(c.pillFs * 0.5), paddingTop: px(20 * s), paddingBottom: px(32 * s),
      opacity: num(Math.min(1, ck * 4) * pk), transform: `scale(${num(0.9 + 0.1 * m)})`, transformOrigin: '50% 50%',
      background: 'linear-gradient(165deg, rgba(30,38,72,0.96), rgba(12,15,32,0.97))', border: `${px(3.5 * s)} solid ${done ? 'rgba(255,216,74,0.5)' : A + '0.16)'}`,
      boxShadow: `0 ${px(24 * s)} ${px(60 * s)} rgba(0,0,0,0.5), inset 0 ${px(2 * s)} 0 ${A}0.09)`,
    }, [
      h('div', { display: 'flex', alignItems: 'center', gap: px(c.labelFs * 0.4), fontSize: px(c.labelFs), lineHeight: 1.2, whiteSpace: 'nowrap' }, [
        h('div', { width: px(c.labelFs * 0.32), height: px(c.labelFs * 0.32), borderRadius: '50%', background: p.accent, boxShadow: `0 0 ${px(10 * s)} rgba(255,216,74,0.7)` }),
        h('span', textPaint({ color: 'rgba(226,232,255,0.92)' }, s), it.label),
      ]),
      numRow,
      pill,
      h('div', { height: px(10 * s) }),
      bar,
    ]))
  })
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, parts)
}

export const stat: Component<StatParams> = {
  id: 'stat',
  label: '数据强调',
  doc: {
    title: { desc: '标题（可空）' },
    items: { desc: '指标数组，1–3 项，每项「标签|数值|变化」，如「播放量|128万|↑ 320%」；数值可带前后缀与千分位，变化可省略，含 ↓ / - / 降 / 跌 显示为红色' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
