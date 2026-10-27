/**
 * 层叠卡片展示（3D 翻入卡堆）：2–5 张卡片依次从侧面「翻」进来落在卡堆最前，先到的卡退后、缩窄、压暗，
 * 只在上沿露出一条「序号 + 标题」；最新一张黄描边发光，落位时一道高光扫过。适合「产品亮点 / 功能介绍 / 几类人群」逐张展示。
 * 每项写「标题|说明」（说明可空）。节奏由排期 deckSchedule 一次算出（帧整数）；窗口放不下直接报错，不加速、不补项；文字放不下也报错。
 * 演出思路改编自 adu-motion-video 的 dark-3d-showcase「深色 3D 多屏展陈」（透视翻入、层叠退后、落位高光），声明见 ../../THIRD-PARTY-NOTICES.md。
 * 尺寸按 1080 短边 s 缩放（竖屏 s = u，横屏 s = 画面高 / 1080），比例取画面 0–1，不写死分辨率；不使用其人物、素材与字体。
 */
import { out5, smooth5 } from '../easing'
import { clamp, h, num, progress, px, textPaint, type VNode } from '../html'
import { mergeParams } from '../params'
import type { Component, FrameCtx, Stage } from '../types'
import { charW, wrapText } from './chat'

export interface DeckParams {
  /** 标题（可空） */
  title: string
  /** 卡片（2–5 张，不补项）：「标题|说明」 */
  items: string[]
  fontSize: number
  color: string
  accent: string
}

const DEFAULTS: DeckParams = { title: '', items: [], fontSize: 54, color: '#ffffff', accent: '#ffd84a' }

const INTRO = 10
const FLIP = 24
const MIN_GAP = 18
const MAX_GAP = 44
const HOLD = 30
const FADE = 4
const MIN_N = 2
const MAX_N = 5
const MAX_DESC_LINES = 4

export class DeckError extends Error {}

export interface DeckSchedule {
  title: [number, number]
  /** 每张卡翻入的 [起, 止] */
  flips: Array<[number, number]>
  gap: number
}

/** 排期（纯函数）：张数 2–5；间隔在 [MIN_GAP, MAX_GAP] 内按窗口匀开，放不下报错 */
export function deckSchedule(n: number, window: [number, number]): DeckSchedule {
  const [s, e] = window
  if (n < MIN_N || n > MAX_N) throw new DeckError(`层叠卡片需要 ${MIN_N}–${MAX_N} 张，现在有 ${n} 张`)
  const need = INTRO + (n - 1) * MIN_GAP + FLIP + HOLD
  if (e - s < need) throw new DeckError(`层叠卡片 ${n} 张至少需要 ${need} 帧，窗口只有 ${e - s} 帧，请延长窗口或减少张数`)
  const gap = clamp(Math.floor((e - s - INTRO - FLIP - HOLD) / (n - 1)), MIN_GAP, MAX_GAP)
  return { title: [s, s + INTRO], flips: Array.from({ length: n }, (_, i): [number, number] => [s + INTRO + i * gap, s + INTRO + i * gap + FLIP]), gap }
}

export interface DeckItem { head: string; desc: string }

export function parseDeckItem(raw: string): DeckItem {
  const i = raw.indexOf('|')
  return i < 0 ? { head: raw.trim(), desc: '' } : { head: raw.slice(0, i).trim(), desc: raw.slice(i + 1).trim() }
}

export interface DeckLayout {
  s: number
  land: boolean
  cw: number
  ch: number
  /** 相邻卡片露出的竖向间距 */
  off: number
  /** 标题区高 */
  titleH: number
  titleFs: number
  /** 卡标题字号 / 说明字号 / 序号块边长 */
  ft: number
  fd: number
  chip: number
  pad: number
  descLines: string[][]
  /** 头部（序号块 + 标题）距卡顶 */
  headTop: number
  fits: boolean
}

const lineW = (line: string, fs: number) => [...line].reduce((a, c) => a + charW(c) * fs, 0)

/** 版式：卡片宽高固定（随横竖屏），字号从大到小试，直到标题单行、说明 ≤ 4 行且放进卡内 */
export function deckLayout(stage: Stage, items: DeckItem[], title: string, fontSize: number): DeckLayout {
  const W = stage.width
  const H = stage.height
  const land = W > H
  const s = Math.min(W, H) / 1080
  const k = fontSize / 54
  const cw = (land ? 0.46 : 0.86) * W
  const maxCh = (land ? 0.44 : 0.34) * H
  const minCh = (land ? 0.3 : 0.26) * H
  const pad = 52 * s
  const inner = cw - 2 * pad
  let ft = 54 * s * k
  let fd = 46 * s * k
  let ch = minCh
  let fits = false
  let descLines: string[][] = []
  let chip = 0
  let off = 0
  let headTop = 0
  const n = items.length
  for (;;) {
    chip = ft * 1.35
    const headW = inner - chip - ft * 0.5
    descLines = items.map((it) => (it.desc ? wrapText(it.desc, inner, fd) : []))
    off = (pad * 0.4 + chip + 36 * s) * (n <= 3 ? 1.3 : 1)
    headTop = (off - chip) / 2
    const bodyTop = headTop + chip + pad * 0.5
    const bodyH = maxCh - bodyTop - pad * 0.7
    const okHead = items.every((it) => lineW(it.head, ft) <= headW + 1e-6)
    const okDesc = descLines.every((ls) => ls.length <= MAX_DESC_LINES && ls.every((l) => lineW(l, fd) <= inner + 1e-6) && ls.length * fd * 1.5 <= bodyH + 1e-6)
    if (okHead && okDesc) {
      const lines = Math.max(...descLines.map((l) => l.length))
      ch = clamp(bodyTop + lines * fd * 1.5 + pad * 0.7 + fd * 0.4, minCh, maxCh)
      fits = true
      break
    }
    if (ft <= 34 * s + 1e-6) break
    ft = Math.max(34 * s, ft * 0.94)
    fd = Math.max(26 * s, fd * 0.94)
  }
  const titleFs = 64 * s * k
  return { s, land, cw, ch, off, headTop, titleH: title ? titleFs * 1.3 + 44 * s : 0, titleFs, ft, fd, chip, pad, descLines, fits }
}

function normalize(input: unknown, stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.title = String(p.title).trim()
  p.items = (Array.isArray(p.items) ? p.items : []).map((x: unknown) => String(x).trim())
  const n = p.items.length
  if (n < MIN_N || n > MAX_N) errors.push(`层叠卡片需要 ${MIN_N}–${MAX_N} 张，现在有 ${n} 张（不会替你补项）`)
  else if (p.items.some((x: string) => !parseDeckItem(x).head)) errors.push('每张卡片的标题不能为空（格式「标题|说明」）')
  else if (p.items.some((x: string) => [...parseDeckItem(x).head].length > 12 || [...parseDeckItem(x).desc].length > 72)) errors.push('卡片标题最多 12 个字、说明最多 72 个字，请精简')
  else if ([...p.title].length > 16) errors.push('标题超过 16 个字，请精简')
  if (!errors.length) {
    const L = deckLayout(stage, p.items.map(parseDeckItem), p.title, p.fontSize)
    const gh = L.titleH + L.ch + (n - 1) * L.off
    if (!L.fits) errors.push('卡片文字太长，放不下（标题需单行、说明最多 4 行，字号已缩到下限），请精简文字')
    else if (gh > 0.94 * stage.height) errors.push('卡堆放不进画面，请减少张数或调小字号')
    try { deckSchedule(n, window) } catch (e: any) { errors.push(String(e.message)) }
  }
  return { params: p, errors, warnings }
}

function renderFrame(p: DeckParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s0, endFrame: e, stage } = ctx
  const items = p.items.map(parseDeckItem)
  const n = items.length
  const L = deckLayout(stage, items, p.title, p.fontSize)
  const sch = deckSchedule(n, [s0, e])
  const s = L.s
  const W = stage.width
  const H = stage.height
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const arr = sch.flips.map(([a, b]) => progress(t, a, b))
  // 已到场的卡数（连续），决定整堆高度，整堆始终竖直居中
  const m = arr.slice(1).reduce((a, k) => a + smooth5(k), 0)
  const gh = L.titleH + L.ch + m * L.off
  const top = (H - gh) / 2
  const A = 'rgba(255,255,255,'
  const nodes: VNode[] = []

  if (p.title) {
    const tk = out5(progress(t, sch.title[0], sch.title[1]))
    let fs = L.titleFs
    const tw = [...p.title].reduce((a, c) => a + charW(c), 0)
    if (tw * fs > 0.86 * W) fs = (0.86 * W) / tw
    nodes.push(h('div', { position: 'absolute', left: 0, width: '100%', top: px(top + (1 - tk) * -20 * s), textAlign: 'center', whiteSpace: 'nowrap', fontSize: px(fs), lineHeight: 1.3, opacity: num(tk) },
      h('span', textPaint({ color: p.accent, stroke: 4, strokeColor: '#111111', shadow: 14 }, s), p.title)))
  }

  const x = (W - L.cw) / 2
  items.forEach((it, i) => {
    const k = arr[i]
    if (k <= 0) return
    // 退后深度：之后每来一张 +1（连续）
    let d = 0
    for (let j = i + 1; j < n; j++) d += smooth5(arr[j])
    const nextK = i + 1 < n ? smooth5(arr[i + 1]) : 0
    const hl = 1 - nextK
    const zin = out5(k)
    const rot = -78 * (1 - out5(k))
    const y = top + L.titleH + i * L.off + (1 - zin) * -36 * s
    const sc = 1 - 0.035 * d
    const dim = Math.min(0.5, 0.16 * d)
    const glare = progress(k, 0.55, 1)
    const edge = 0.14 + 0.78 * hl
    const children: Array<VNode | null> = [
      // 左上柔光
      h('div', { position: 'absolute', left: px(-L.cw * 0.25), top: px(-L.ch * 0.5), width: px(L.cw * 0.8), height: px(L.cw * 0.8), borderRadius: '50%', background: 'radial-gradient(closest-side, rgba(255,216,74,0.075), rgba(255,216,74,0))' }),
      // 右下序号水印
      h('div', { position: 'absolute', right: px(L.pad * 0.7), bottom: px(-L.ch * 0.12), fontSize: px(L.ch * 0.62), lineHeight: 1, whiteSpace: 'nowrap', opacity: num(0.07 * clamp(1 - d * 1.8, 0, 1)) }, h('span', { color: '#ffffff' }, String(i + 1).padStart(2, '0'))),
      // 头部：序号块 + 标题
      h('div', { position: 'absolute', left: px(L.pad), top: px(L.headTop), height: px(L.chip), display: 'flex', alignItems: 'center', gap: px(L.ft * 0.5) }, [
        h('div', { width: px(L.chip), height: px(L.chip), borderRadius: px(L.chip * 0.3), background: `linear-gradient(160deg, #ffe27a, ${p.accent})`, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: `0 ${px(4 * s)} ${px(10 * s)} rgba(0,0,0,0.35)` },
          h('span', { fontSize: px(L.ft * 0.78), lineHeight: 1, color: '#1a1a1a', whiteSpace: 'nowrap' }, String(i + 1).padStart(2, '0'))),
        h('div', { fontSize: px(L.ft), lineHeight: 1, whiteSpace: 'nowrap' }, h('span', textPaint({ color: p.color, stroke: 3.5, strokeColor: '#0b1022', shadow: 10 }, s), it.head)),
      ]),
      // 说明
      L.descLines[i].length
        ? h('div', { position: 'absolute', left: px(L.pad), right: px(L.pad), top: px(L.headTop + L.chip + L.pad * 0.5), bottom: px(L.pad * 0.7), display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', opacity: num(clamp(1 - d * 1.8, 0, 1)) },
            L.descLines[i].map((line) => h('div', { fontSize: px(L.fd), lineHeight: 1.5, whiteSpace: 'nowrap' }, h('span', textPaint({ color: 'rgba(222,229,255,0.94)' }, s), line))))
        : null,
      // 落位高光
      glare > 0 && glare < 1
        ? h('div', { position: 'absolute', top: 0, bottom: 0, left: px(-L.cw * 0.3 + glare * L.cw * 1.4), width: px(L.cw * 0.22), transform: 'skewX(-18deg)', background: `linear-gradient(90deg, ${A}0), ${A}${num(0.2 * Math.sin(glare * Math.PI))}), ${A}0))` })
        : null,
      // 退后压暗
      dim > 0.001 ? h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', background: `rgba(8,11,24,${num(dim)})` }) : null,
    ]
    nodes.push(h('div', {
      position: 'absolute', left: px(x), top: px(y), width: px(L.cw), height: px(L.ch), boxSizing: 'border-box', borderRadius: px(48 * s), overflow: 'hidden',
      opacity: num(Math.min(1, k * 5)),
      transform: `${Math.abs(rot) > 0.05 ? `perspective(${px(1500 * s)}) rotateY(${num(rot)}deg) ` : ''}translateX(${px((1 - zin) * L.cw * 0.28)}) scale(${num(sc)})`, transformOrigin: '50% 0%',
      background: 'linear-gradient(165deg, #222b50, #0d1124)',
      border: `${px(3.5 * s)} solid ${hl > 0.001 ? `rgba(255,216,74,${num(edge)})` : A + '0.14)'}`,
      boxShadow: `0 ${px(22 * s)} ${px(54 * s)} rgba(0,0,0,0.5), 0 0 ${px(34 * s * hl)} rgba(255,216,74,${num(0.28 * hl)}), inset 0 ${px(2 * s)} 0 ${A}0.09)`,
    }, children))
  })
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, nodes)
}

export const deck: Component<DeckParams> = {
  id: 'deck',
  label: '层叠卡片展示',
  doc: {
    title: { desc: '标题（可空），如「三大亮点」' },
    items: { desc: '卡片 2–5 张，每项「标题|说明」：标题最多 12 字单行、说明最多 72 字 4 行（说明可空）' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
