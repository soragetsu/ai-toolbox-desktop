/**
 * 金句引用卡：大引号弹出，卡片升起，金句逐行从遮罩下方「揭开」（行内容自下滑入、行框裁切），
 * 高亮词的荧光底随后一笔扫过，黄色细线生长，最后落出处。适合爆款视频里的「一句话观点 / 名人名言 / 结论金句」。
 * 参数：text（金句，可含 \n 强制换行）、author（出处，可空）、highlight（要荧光标出的词，可空，必须在同一行内）。
 * 节奏由排期 quoteSchedule 一次算出（帧整数）；窗口放不下直接报错，不静默加速；文字放不下卡片（最多 6 行）也报错。
 * 演出思路改编自 adu-motion-video 的 editorial-performance「杂志分栏交接与遮罩」（遮罩揭开 + settle 落定），声明见 ../../THIRD-PARTY-NOTICES.md。
 * 尺寸按 1080 短边 s 缩放（竖屏 s = u，横屏 s = 画面高 / 1080），比例取画面 0–1，不写死分辨率；不使用其人物与素材。
 */
import { back, out5, settle, smooth5 } from '../easing'
import { h, num, progress, px, textPaint, type VNode } from '../html'
import { mergeParams } from '../params'
import type { Component, FrameCtx, Stage } from '../types'
import { charW, wrapText } from './chat'

export interface QuoteParams {
  /** 金句（可含 \n 强制换行） */
  text: string
  /** 出处（可空） */
  author: string
  /** 荧光标出的词（可空） */
  highlight: string
  fontSize: number
  color: string
  accent: string
}

const DEFAULTS: QuoteParams = { text: '', author: '', highlight: '', fontSize: 72, color: '#ffffff', accent: '#ffd84a' }

const INTRO = 16
const LEAD = 6
const STAG = 9
const LINE = 18
const MARK = 14
const RULE = 14
const AUTH = 14
const HOLD = 30
const FADE = 4
const MAX_LINES = 6
const MAX_CHARS = 120

export class QuoteError extends Error {}

export interface QuoteSchedule {
  intro: [number, number]
  lines: Array<[number, number]>
  /** 荧光底扫过 */
  mark: [number, number]
  rule: [number, number]
  author: [number, number]
  /** 全部演完（出处落定）的帧 */
  done: number
}

/** 排期（纯函数）：行数 1–6；放不下报错 */
export function quoteSchedule(n: number, hasAuthor: boolean, window: [number, number]): QuoteSchedule {
  const [s, e] = window
  if (n < 1 || n > MAX_LINES) throw new QuoteError(`金句最多 ${MAX_LINES} 行，现在有 ${n} 行`)
  const lines = Array.from({ length: n }, (_, i): [number, number] => [s + LEAD + i * STAG, s + LEAD + i * STAG + LINE])
  const lastEnd = lines[n - 1][1]
  const mark: [number, number] = [lastEnd - 6, lastEnd + 10]
  const rule: [number, number] = [lastEnd - 4, lastEnd - 4 + RULE]
  const author: [number, number] = [rule[0] + 6, rule[0] + 6 + AUTH]
  const done = hasAuthor ? author[1] : rule[1]
  if (done + HOLD > e) throw new QuoteError(`金句 ${n} 行至少需要 ${done + HOLD - s} 帧，窗口只有 ${e - s} 帧，请延长窗口或精简文字`)
  return { intro: [s, s + INTRO], lines, mark, rule, author, done }
}

export interface QuoteLayout {
  s: number
  land: boolean
  fs: number
  lines: string[]
  lineH: number
  card: { x: number; y: number; w: number; h: number }
  markFs: number
  authFs: number
  padX: number
  fits: boolean
}

const lineW = (line: string, fs: number) => [...line].reduce((a, c) => a + charW(c) * fs, 0)

/** 版式：字号从大到小试，直到 ≤ 6 行且整张卡放进画面区；卡片有最小高度，句子短时也不显空 */
export function quoteLayout(stage: Stage, text: string, author: string, fontSize: number): QuoteLayout {
  const W = stage.width
  const H = stage.height
  const land = W > H
  const s = Math.min(W, H) / 1080
  const k = fontSize / 72
  const cw = (land ? 0.66 : 0.9) * W
  const padX = 64 * s
  const inner = cw - 2 * padX
  const maxH = (land ? 0.84 : 0.8) * H
  const minH = (land ? 0.6 : 0.44) * H
  const lineK = 1.5
  const base = (land ? 96 : 104) * s * k
  const lo = 44 * s
  let fs = base
  let lines: string[] = []
  let fits = false
  let ch = 0
  let markFs = 0
  let authFs = 0
  for (;;) {
    lines = wrapText(text, inner, fs)
    markFs = fs * 3.2
    authFs = Math.max(28 * s, Math.min(fs * 0.5, 46 * s))
    const need = fs * 1.0 + lines.length * fs * lineK + fs * 0.52 + 7 * s + (author ? fs * 0.35 + authFs * 1.4 : 0) + 120 * s
    ch = Math.max(minH, need)
    const okW = lines.every((l) => lineW(l, fs) <= inner + 1e-6)
    if (lines.length <= MAX_LINES && ch <= maxH && okW) { fits = true; break }
    if (fs <= lo + 1e-6) break
    fs = Math.max(lo, fs * 0.94)
  }
  return {
    s, land, fs, lines, lineH: fs * lineK, markFs, authFs, padX, fits,
    card: { x: (W - cw) / 2, y: (H - ch) / 2, w: cw, h: ch },
  }
}

/** 在某一行里找高亮词：返回 [前, 词, 后]；该行没有则 null */
export function splitHighlight(line: string, hl: string): [string, string, string] | null {
  if (!hl) return null
  const i = line.indexOf(hl)
  return i < 0 ? null : [line.slice(0, i), hl, line.slice(i + hl.length)]
}

function normalize(input: unknown, stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.text = String(p.text).trim()
  p.author = String(p.author).trim()
  p.highlight = String(p.highlight).trim()
  if (!p.text) errors.push('金句不能为空（不会替你补）')
  else if ([...p.text].length > MAX_CHARS) errors.push(`金句超过 ${MAX_CHARS} 个字，请精简`)
  if ([...p.author].length > 24) errors.push('出处超过 24 个字，请精简')
  if (!errors.length) {
    const L = quoteLayout(stage, p.text, p.author, p.fontSize)
    if (!L.fits) errors.push(`金句太长，卡片放不下（最多 ${MAX_LINES} 行，字号已缩到下限），请精简文字`)
    else if (p.highlight && !L.lines.some((l) => l.includes(p.highlight))) errors.push(`高亮词「${p.highlight}」不在金句里，或被换行拆到两行；请改词，或在合适处用 \\n 手动换行`)
    if (L.fits) try { quoteSchedule(L.lines.length, !!p.author, window) } catch (e: any) { errors.push(String(e.message)) }
  }
  return { params: p, errors, warnings }
}

function renderFrame(p: QuoteParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s0, endFrame: e, stage } = ctx
  const L = quoteLayout(stage, p.text, p.author, p.fontSize)
  const sch = quoteSchedule(L.lines.length, !!p.author, [s0, e])
  const s = L.s
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const c = L.card
  const ik = progress(t, sch.intro[0], sch.intro[1])
  const cm = back(ik)
  const A = 'rgba(255,255,255,'
  const mk = progress(t, sch.intro[0] + 2, sch.intro[0] + 2 + MARK)
  const markPop = 1 + 0.12 * (1 - settle(mk))
  const settled = progress(t, sch.done, sch.done + 24)

  const lineNodes = L.lines.map((line, i) => {
    const [a, b] = sch.lines[i]
    const k = out5(progress(t, a, b))
    const sp = splitHighlight(line, p.highlight)
    const paint = textPaint({ color: p.color, stroke: 4, strokeColor: '#0b1022', shadow: 12 }, s)
    let content: Array<VNode | string>
    if (sp) {
      const sweep = smooth5(progress(t, sch.mark[0], sch.mark[1]))
      content = [
        sp[0],
        h('span', { position: 'relative', display: 'inline-block' }, [
          h('span', { position: 'absolute', left: px(-L.fs * 0.06), bottom: px(L.fs * 0.1), width: px((lineW(sp[1], L.fs) + L.fs * 0.12) * sweep), height: px(L.fs * 0.075), borderRadius: px(L.fs * 0.04), background: p.accent, boxShadow: `0 0 ${px(12 * s)} rgba(255,216,74,0.55)` }),
          h('span', { position: 'relative', ...textPaint({ color: p.accent, stroke: 4, strokeColor: '#0b1022', shadow: 12 }, s) }, sp[1]),
        ]),
        sp[2],
      ]
    } else content = [line]
    // 行框裁切（遮罩）：行内容自下滑入 + 轻微放大回落
    return h('div', { width: '100%', height: px(L.lineH), overflow: 'hidden', display: 'flex', justifyContent: 'center', alignItems: 'center' },
      h('div', { whiteSpace: 'nowrap', fontSize: px(L.fs), lineHeight: 1, transform: `translateY(${px((1 - k) * L.lineH * 1.05)})`, opacity: num(Math.min(1, k * 3)) },
        h('span', paint, content)))
  })

  const rk = out5(progress(t, sch.rule[0], sch.rule[1]))
  const ak = progress(t, sch.author[0], sch.author[1])
  const rule = h('div', { width: px(Math.min(c.w - 2 * L.padX, L.fs * 3.2) * rk), height: px(7 * s), borderRadius: px(4 * s), background: `linear-gradient(90deg, rgba(255,216,74,0.4), ${p.accent})`, marginTop: px(L.fs * 0.3), boxShadow: `0 0 ${px(14 * s)} rgba(255,216,74,${num(0.55 * rk)})` })
  const author = p.author
    ? h('div', { marginTop: px(L.fs * 0.3), whiteSpace: 'nowrap', fontSize: px(L.authFs), lineHeight: 1.4, opacity: num(Math.min(1, ak * 3)), transform: `translateY(${px((1 - out5(ak)) * 18 * s)})` },
        h('span', textPaint({ color: 'rgba(214,223,255,0.92)' }, s), `—— ${p.author}`))
    : null

  const card = h('div', {
    position: 'absolute', left: px(c.x), top: px(c.y + (1 - cm) * 70 * s), width: px(c.w), height: px(c.h), boxSizing: 'border-box', borderRadius: px(56 * s),
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    opacity: num(Math.min(1, ik * 4)), transform: `scale(${num(0.92 + 0.08 * cm)})`, transformOrigin: '50% 50%', overflow: 'hidden',
    background: 'linear-gradient(165deg, rgba(30,38,72,0.96), rgba(12,15,32,0.97))',
    border: `${px(3.5 * s)} solid ${settled > 0 ? `rgba(255,216,74,${num(0.18 + 0.32 * settled)})` : A + '0.16)'}`,
    boxShadow: `0 ${px(26 * s)} ${px(64 * s)} rgba(0,0,0,0.5), inset 0 ${px(2 * s)} 0 ${A}0.09)`,
  }, [
    // 卡内左上柔光，增加层次
    h('div', { position: 'absolute', left: px(-c.w * 0.2), top: px(-c.h * 0.25), width: px(c.w * 0.7), height: px(c.w * 0.7), borderRadius: '50%', background: 'radial-gradient(circle, rgba(255,216,74,0.10), rgba(255,216,74,0))' }),
    h('div', { height: px(L.fs * 1.0), display: 'flex', alignItems: 'flex-start', justifyContent: 'center', overflow: 'visible', opacity: num(Math.min(1, mk * 3)), transform: `scale(${num(markPop * (0.5 + 0.5 * back(mk)))})` },
      h('div', { fontSize: px(L.markFs), lineHeight: 1, height: px(L.fs * 1.0), whiteSpace: 'nowrap' },
        h('span', textPaint({ color: p.accent, shadow: 16, shadowColor: 'rgba(255,216,74,0.35)' }, s), '“'))),
    h('div', { height: px(L.fs * 0.22) }),
    ...lineNodes,
    rule,
    author,
  ])
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, [card])
}

export const quote: Component<QuoteParams> = {
  id: 'quote',
  label: '金句引用卡',
  doc: {
    text: { desc: '金句，最多 120 字、6 行；可含 \\n 强制换行' },
    author: { desc: '出处（可空），显示为「—— 出处」' },
    highlight: { desc: '要荧光标出的词（可空），必须整词落在同一行里' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
