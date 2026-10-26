/**
 * 贴纸 / 表情：内置矢量图标（自己画的简单图形，不依赖系统表情字体，跨机器像素一致）+ 文字标签胶囊；
 * 也可给本机图片（file 路径，页面 CSP 只放行本机文件）。入场 pop / bounce / slide，停留期可 wiggle / float / pulse（帧号的周期函数）。
 * 表情符号字符（😀）依赖系统字体，会提示「不保证跨机器一致」。
 */
import { pathToFileURL } from 'node:url'
import { clamp, ease, h, num, place, progress, px, textPaint, type Placement, type VNode } from '../html'
import { mergeParams, oneOf } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

/** 24×24 画布上的图形：自绘路径 */
export const ICONS: Record<string, string> = {
  heart: 'M12 21 L3.6 12.6 A5 5 0 0 1 12 5.6 A5 5 0 0 1 20.4 12.6 Z',
  star: 'M12 2 L14.9 8.6 L22 9.3 L16.6 14 L18.2 21 L12 17.3 L5.8 21 L7.4 14 L2 9.3 L9.1 8.6 Z',
  arrow: 'M9 3 H15 V12 H20 L12 21 L4 12 H9 Z',
  check: 'M3 12.5 L6 9.5 L10 13.5 L18 5.5 L21 8.5 L10 19.5 Z',
  cross: 'M5 8 L8 5 L12 9 L16 5 L19 8 L15 12 L19 16 L16 19 L12 15 L8 19 L5 16 L9 12 Z',
  plus: 'M10 3 H14 V10 H21 V14 H14 V21 H10 V14 H3 V10 H10 Z',
  cart: 'M2 4 H5.5 L6.3 7 H21.5 L18.8 15 H8.2 Z M9 17.4 A1.8 1.8 0 1 0 9 21 A1.8 1.8 0 1 0 9 17.4 Z M17 17.4 A1.8 1.8 0 1 0 17 21 A1.8 1.8 0 1 0 17 17.4 Z',
  bang: 'M10 3 H14 L13.2 15 H10.8 Z M12 17.5 A1.8 1.8 0 1 0 12 17.51',
  bolt: 'M13 2 L4 14 H11 L10 22 L20 9 H13 Z',
}

/** 文字 → 默认图标（模板事件只有文字时猜一个） */
export function iconFor(text: string): string {
  if (/关注|订阅|加号/.test(text)) return 'plus'
  if (/车|购|买|链接|下单/.test(text)) return 'cart'
  if (/赞|喜欢|爱|心/.test(text)) return 'heart'
  if (/对|正确|推荐|✓/.test(text)) return 'check'
  if (/错|别|不要|避雷|✗/.test(text)) return 'cross'
  if (/注意|警告|!|！/.test(text)) return 'bang'
  if (/下方|往下|评论/.test(text)) return 'arrow'
  if (/快|闪|爆/.test(text)) return 'bolt'
  return 'star'
}

export interface StickerParams {
  /** 内置图标名；'' = 不要图标 */
  icon: string
  /** 本机图片路径（png / jpg / svg） */
  image: string
  text: string
  placement: Placement
  size: number
  color: string
  textColor: string
  pill: string
  rotate: number
  motion: { in: 'pop' | 'bounce' | 'slide' | 'none'; inFrames: number; idle: 'wiggle' | 'float' | 'pulse' | 'none'; periodFrames: number; out: 'fade' | 'none'; outFrames: number }
}

const DEFAULTS: StickerParams = {
  icon: 'star',
  image: '',
  text: '',
  placement: { x: 0.78, y: 0.62, anchor: 'center' },
  size: 120,
  color: '#ffd84a',
  textColor: '#111111',
  pill: '#ffffff',
  rotate: 8,
  motion: { in: 'bounce', inFrames: 9, idle: 'wiggle', periodFrames: 30, out: 'fade', outFrames: 4 },
}

const EMOJI = /\p{Extended_Pictographic}/u

function normalize(input: unknown, _stage: Stage) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.motion.in = oneOf(p.motion.in, ['pop', 'bounce', 'slide', 'none'] as const, 'bounce', 'motion.in', warnings)
  p.motion.idle = oneOf(p.motion.idle, ['wiggle', 'float', 'pulse', 'none'] as const, 'wiggle', 'motion.idle', warnings)
  p.motion.out = oneOf(p.motion.out, ['fade', 'none'] as const, 'fade', 'motion.out', warnings)
  p.motion.periodFrames = Math.max(2, Math.round(p.motion.periodFrames))
  if (p.icon && !ICONS[p.icon]) { warnings.push(`没有内置图标「${p.icon}」，改用 star（可选：${Object.keys(ICONS).join(' / ')}）`); p.icon = 'star' }
  if (EMOJI.test(p.text)) warnings.push(`贴纸文字里的表情符号依赖系统表情字体，不保证跨机器像素一致；建议改用内置图标`)
  if (!p.icon && !p.image && !p.text) errors.push('贴纸既没有图标、图片，也没有文字')
  return { params: p, errors, warnings }
}

function renderFrame(p: StickerParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s, endFrame: e, stage } = ctx
  const u = stage.u
  const tin = progress(f + 1, s, s + Math.max(1, p.motion.inFrames))
  let scale = 1
  let dx = 0
  let opacity = 1
  if (p.motion.in === 'pop') { scale = ease.outBack(tin); opacity = clamp(tin * 3, 0, 1) }
  else if (p.motion.in === 'bounce') { scale = ease.outElastic(tin); opacity = clamp(tin * 3, 0, 1) }
  else if (p.motion.in === 'slide') { dx = (1 - ease.outCubic(tin)) * 0.4 * stage.width; opacity = tin }
  if (p.motion.out === 'fade') opacity *= 1 - progress(f + 1, e - Math.max(1, p.motion.outFrames), e)
  if (opacity <= 0) return null
  // 停留期动作：入场结束后按帧号的正弦周期
  const idleT = Math.max(0, f - s - p.motion.inFrames)
  const phase = ((idleT % p.motion.periodFrames) / p.motion.periodFrames) * 2 * Math.PI
  let rot = p.rotate
  let dy = 0
  if (tin >= 1) {
    if (p.motion.idle === 'wiggle') rot += 6 * Math.sin(phase)
    else if (p.motion.idle === 'float') dy = -12 * Math.sin(phase)
    else if (p.motion.idle === 'pulse') scale *= 1 + 0.06 * Math.sin(phase)
  }
  const size = p.size * u
  const parts: VNode[] = []
  if (p.image) parts.push(h('img', { width: px(size), height: px(size), objectFit: 'contain' }, [], { src: pathToFileURL(p.image).href }))
  else if (p.icon) {
    parts.push(h('svg', { width: px(size), height: px(size), overflow: 'visible' }, [
      h('path', undefined, [], { d: ICONS[p.icon], fill: p.color, stroke: '#111111', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }),
    ], { viewBox: '0 0 24 24', xmlns: 'http://www.w3.org/2000/svg' }))
  }
  if (p.text) {
    parts.push(h('div', { background: p.pill, borderRadius: px(size * 0.5), padding: `${px(size * 0.08)} ${px(size * 0.28)}`, marginTop: px(size * 0.06), whiteSpace: 'nowrap', fontSize: px(size * 0.42), lineHeight: 1.15, boxShadow: `0 ${px(4 * u)} ${px(12 * u)} rgba(0,0,0,0.35)` },
      h('span', textPaint({ color: p.textColor }, u), p.text)))
  }
  return h('div', {
    ...place(p.placement, stage, `translate(${px(dx)}, ${px(dy * u)}) rotate(${num(rot)}deg) scale(${num(scale)})`),
    opacity: num(opacity),
    display: 'flex', flexDirection: 'column', alignItems: 'center',
  }, parts)
}

export const sticker: Component<StickerParams> = {
  id: 'sticker',
  label: '贴纸 / 表情',
  doc: {
    icon: { desc: '内置图标', enum: Object.keys(ICONS) },
    image: { desc: '本机图片路径（不联网）' },
    text: { desc: '标签文字（胶囊底）' },
    placement: { desc: '位置（相对画面 0–1）' },
    size: { desc: '图标尺寸（按 1080 宽）' },
    motion: { desc: '入场 pop / bounce / slide、停留 wiggle / float / pulse、退场 fade' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
