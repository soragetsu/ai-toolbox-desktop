/**
 * 对话演示（聊天界面）：一块聊天面板（头像 + 名称 + 在线状态 + 输入栏），2–6 条消息交替出现——
 * 「我」的气泡弹出（黄底），「AI」的先出「正在输入」三个点，再整泡弹出并逐字打出（带光标），
 * 头部状态在 AI 回复期间变成「正在输入…」。适合「问 AI 一句、AI 答一句」的产品演示 / 提示词展示。
 * 节奏由排期 chatSchedule 一次算出（帧整数）；窗口放不下直接报错，不静默加速；文案太长放不下面板也报错。
 * 玩法与动效数学改编自 adu-motion-video（MIT）的 doubao-console-performance「三步对话」的演出思路，声明见 ../../THIRD-PARTY-NOTICES.md。
 * 尺寸按 1080 短边 s 缩放（竖屏 s = u，横屏 s = 画面高 / 1080），比例取画面 0–1，不写死分辨率；不使用其人物与素材。
 */
import { back, out5, smooth5 } from '../easing'
import { clamp, h, num, progress, px, textPaint, type VNode } from '../html'
import { mergeParams } from '../params'
import type { Component, FrameCtx, Stage } from '../types'

export interface ChatParams {
  /** 标题（可空） */
  title: string
  /** 消息文字（2–6 条），按「我 / AI」交替；可用 \n 手动换行 */
  messages: string[]
  /** 第一条是谁说的：user = 我，ai = AI */
  first: string
  userName: string
  aiName: string
  fontSize: number
  color: string
  accent: string
}

const DEFAULTS: ChatParams = {
  title: '',
  messages: [],
  first: 'user',
  userName: '我',
  aiName: 'AI',
  fontSize: 64,
  color: '#ffffff',
  accent: '#ffd84a',
}

const INTRO = 12
const POP = 12
const THINK = 16
const GAP = 10
const HOLD = 24
const FADE = 4
const MIN_TYPE = 12
const K_MAX = 1.6
const K_MIN = 0.5

export class ChatError extends Error {}

export interface ChatMsgSlot {
  /** 出现（用户弹出 / AI 开始「正在输入」）的帧 */
  start: number
  /** AI 开始逐字的帧；用户消息 = start + POP */
  typeStart: number
  /** 打完的帧 */
  end: number
}

export interface ChatSchedule {
  intro: [number, number]
  slots: ChatMsgSlot[]
  /** 每字帧数（越小越快） */
  perChar: number
}

/** 角色：first 起交替 */
export function chatRoles(n: number, first: string): ('user' | 'ai')[] {
  return Array.from({ length: n }, (_, i) => ((i % 2 === 0) === (first !== 'ai') ? 'user' : 'ai'))
}

/** 排期（纯函数）：条数 2–6；打字速度在 [K_MIN, K_MAX] 帧/字内按窗口取最大可放下的值，最慢也放不下就报错（不加速到不可读） */
export function chatSchedule(lens: number[], roles: ('user' | 'ai')[], window: [number, number]): ChatSchedule {
  const [s, e] = window
  const n = lens.length
  if (n < 2 || n > 6) throw new ChatError(`对话演示需要 2–6 条消息，现在有 ${n} 条`)
  const build = (k: number): ChatSchedule => {
    let cur = s + INTRO
    const slots = lens.map((len, i) => {
      const start = cur
      const typeStart = roles[i] === 'ai' ? start + THINK : start + POP
      const end = roles[i] === 'ai' ? typeStart + Math.max(MIN_TYPE, Math.round(len * k)) : typeStart
      cur = end + GAP
      return { start, typeStart, end }
    })
    return { intro: [s, s + INTRO], slots, perChar: k }
  }
  for (let k = K_MAX; k >= K_MIN - 1e-9; k -= 0.1) {
    const sch = build(Math.round(k * 10) / 10)
    if (sch.slots[n - 1].end + HOLD <= e) return sch
  }
  const need = build(K_MIN).slots[n - 1].end + HOLD - s
  throw new ChatError(`对话演示 ${n} 条消息（共 ${lens.reduce((a, b) => a + b, 0)} 字）至少需要 ${need} 帧，窗口只有 ${e - s} 帧，请延长窗口或精简文字`)
}

const OPENERS = '“‘（「『([{'
const CLOSERS = '，。！？、：；）」』”’…,.!?:;)]}'

/** 字宽估算（以字号为 1）：得意黑 CJK 实测约 0.75 字号宽，取 0.8；ASCII 取 0.52（均略偏保守） */
export function charW(c: string): number {
  const code = c.codePointAt(0)!
  return code < 0x2e80 ? (code === 32 ? 0.3 : 0.52) : 0.8
}

/** 按宽度贪心折行（\n 强制换行；行首不放收尾标点——宁可这一行多出一格） */
function wrapRaw(text: string, maxW: number, fs: number): string[] {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    let cur = ''
    let w = 0
    for (const c of [...para]) {
      const cw = charW(c) * fs
      if (cur && w + cw > maxW && !CLOSERS.includes(c)) {
        // 行末不留开引号 / 开括号：带到下一行
        const last = [...cur].pop()!
        if (OPENERS.includes(last) && cur.length > 1) { lines.push(cur.slice(0, -last.length)); cur = last; w = charW(last) * fs } else { lines.push(cur); cur = ''; w = 0 }
      }
      cur += c
      w += cw
    }
    lines.push(cur)
  }
  return lines
}

/** 折行并均衡各行（保持行数不变的前提下收窄，避免末行只剩一两个字） */
export function wrapText(text: string, maxW: number, fs: number): string[] {
  const first = wrapRaw(text, maxW, fs)
  if (first.length < 2 || text.includes('\n')) return first
  let best = first
  for (let w = maxW - fs * 0.5; w > fs; w -= fs * 0.5) {
    const l = wrapRaw(text, w, fs)
    if (l.length !== first.length) break
    best = l
  }
  return best
}

const lineW = (line: string, fs: number) => [...line].reduce((a, c) => a + charW(c) * fs, 0)

export interface ChatBubble {
  lines: string[]
  w: number
  h: number
  /** 相对面板内容区顶的 y */
  y: number
}

export interface ChatLayout {
  s: number
  land: boolean
  fs: number
  panel: { x: number; y: number; w: number; h: number }
  headH: number
  inputH: number
  pad: number
  bodyPad: number
  avatar: number
  padX: number
  padY: number
  titleY: number
  bubbles: ChatBubble[]
  /** 第一条消息顶的绝对 y（= 面板 y + 头部 + 内边距） */
  bodyTop: number
}

/** 版式：字号从大到小试，直到整段对话放进面板区；最小字号仍放不下则 fits = false */
export function chatLayout(stage: Stage, texts: string[], hasTitle: boolean, fontSize: number): ChatLayout & { fits: boolean } {
  const W = stage.width
  const H = stage.height
  const land = W > H
  const s = Math.min(W, H) / 1080
  const panelW = (land ? 0.72 : 0.92) * W
  const pad = 40 * s
  const avatar = (land ? 72 : 84) * s
  const headH = (land ? 104 : 132) * s
  const inputH = (land ? 100 : 132) * s
  const msgGap = (land ? 22 : 30) * s
  const regionTop = (land ? (hasTitle ? 0.19 : 0.05) : hasTitle ? 0.19 : 0.07) * H
  const regionBot = (land ? 0.95 : 0.93) * H
  const bodyPad = (land ? 24 : 36) * s
  const maxBubble = panelW - 2 * pad - avatar - 20 * s - 24 * s
  const bodyAvail = regionBot - regionTop - headH - inputH - 2 * bodyPad
  const base = fontSize * (land ? 0.9 : 1.2) * s
  const min = 30 * s
  let fs = base
  for (;;) {
    const padX = fs * 0.62
    const padY = fs * 0.46
    let y = 0
    const bubbles = texts.map((t) => {
      const lines = wrapText(t, maxBubble - 2 * padX, fs)
      const w = Math.min(maxBubble, Math.max(...lines.map((l) => lineW(l, fs))) + 2 * padX)
      const hh = Math.max(avatar, lines.length * fs * 1.36 + 2 * padY)
      const b = { lines, w, h: hh, y }
      y += hh + msgGap
      return b
    })
    const total = y - msgGap
    if (total <= bodyAvail || fs <= min + 1e-6) {
      const panelH = Math.max(headH + inputH + 2 * bodyPad + total, land ? 0 : 0.52 * H)
      const py = regionTop + (regionBot - regionTop - panelH) / 2
      return {
        s, land, fs, headH, inputH, pad, bodyPad, avatar, padX, padY, bubbles, fits: total <= bodyAvail + 1e-6,
        panel: { x: (W - panelW) / 2, y: py, w: panelW, h: panelH }, bodyTop: py + headH + bodyPad, titleY: (land ? 0.11 : 0.115) * H,
      }
    }
    fs = Math.max(min, fs - 2 * s)
  }
}

function normalize(input: unknown, stage: Stage, window: [number, number]) {
  const warnings: string[] = []
  const errors: string[] = []
  const p = mergeParams(DEFAULTS, input, '', warnings)
  p.messages = p.messages.map(String).map((x) => x.trim()).filter(Boolean)
  if (p.first !== 'user' && p.first !== 'ai') { warnings.push('参数 first 只能是 user / ai，已用 user'); p.first = 'user' }
  const n = p.messages.length
  if (n < 2) errors.push('对话演示至少要 2 条消息（不会替你补）')
  else if (n > 6) errors.push(`对话演示最多 6 条消息，现在有 ${n} 条，请拆成两段`)
  for (const m of p.messages) if ([...m].length > 60) warnings.push(`消息「${m.slice(0, 8)}…」超过 60 个字，字号会自动缩小，建议精简`)
  if (!errors.length) {
    const L = chatLayout(stage, p.messages, !!p.title, p.fontSize)
    if (!L.fits) errors.push('对话文字太多，面板放不下（字号已缩到下限），请精简文字或减少条数')
    try { chatSchedule(p.messages.map((m) => [...m].length), chatRoles(n, p.first), window) } catch (e: any) { errors.push(String(e.message)) }
  }
  return { params: p, errors, warnings }
}

function initial(name: string): string {
  return [...name.trim()].slice(0, 2).join('') || '?'
}

function renderFrame(p: ChatParams, _tMs: number, ctx: FrameCtx): VNode | null {
  const { frame: f, startFrame: s0, endFrame: e, stage } = ctx
  const roles = chatRoles(p.messages.length, p.first)
  const sch = chatSchedule(p.messages.map((m) => [...m].length), roles, [s0, e])
  const L = chatLayout(stage, p.messages, !!p.title, p.fontSize)
  const s = L.s
  const W = stage.width
  const H = stage.height
  const t = f + 1
  const fade = 1 - progress(t, e - FADE, e)
  if (fade <= 0) return null
  const parts: VNode[] = []
  const pk = out5(progress(t, s0, s0 + INTRO))

  if (p.title) {
    const tk = pk
    const fs = Math.min(p.fontSize * 1.35 * s, (0.86 * W) / (Math.max(2, [...p.title].length) * 1.04))
    parts.push(h('div', { position: 'absolute', left: px(W / 2), top: px(L.titleY), whiteSpace: 'nowrap', fontSize: px(fs), lineHeight: 1.1, opacity: num(tk), transform: `translate(-50%, calc(-50% + ${px((1 - tk) * -24 * s)}))` },
      h('span', textPaint({ color: p.accent, stroke: 4, strokeColor: '#111111', shadow: 14 }, s), p.title)))
    parts.push(h('div', { position: 'absolute', left: px(W / 2), top: px(L.titleY + fs * 0.78), width: px(160 * s * tk), height: px(7 * s), borderRadius: px(4 * s), background: p.accent, opacity: num(tk * 0.9), transform: 'translate(-50%, -50%)' }))
  }

  // 头部状态：AI 在「正在输入」或逐字时显示「正在输入…」
  const typing = sch.slots.some((sl, i) => roles[i] === 'ai' && t >= sl.start && t < sl.end)
  const pn = L.panel
  const A = 'rgba(255,255,255,'
  const avatarBox = (label: string, ai: boolean, size: number): VNode =>
    h('div', {
      width: px(size), height: px(size), flex: 'none', borderRadius: '50%', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
      fontSize: px(size * (label.length > 1 ? 0.36 : 0.5)),
      background: ai ? `radial-gradient(circle at 35% 30%, #4a5a9a, #1b2142)` : `radial-gradient(circle at 35% 30%, #ffe27a, #e6a817)`,
      border: `${px(3.5 * s)} solid ${ai ? p.accent : 'rgba(255,255,255,0.7)'}`, boxShadow: `0 ${px(6 * s)} ${px(16 * s)} rgba(0,0,0,0.45)`,
    }, h('span', textPaint({ color: ai ? p.accent : '#111111' }, s), label))

  const panelKids: VNode[] = []
  // 头部
  panelKids.push(h('div', {
    position: 'absolute', left: 0, top: 0, width: '100%', height: px(L.headH), boxSizing: 'border-box', display: 'flex', alignItems: 'center', paddingLeft: px(L.pad), gap: px(22 * s),
    background: `${A}0.05)`, borderBottom: `${px(2.5 * s)} solid ${A}0.12)`, borderRadius: `${px(48 * s)} ${px(48 * s)} 0 0`,
  }, [
    avatarBox(initial(p.aiName), true, L.avatar * 0.82),
    h('div', { display: 'flex', flexDirection: 'column', gap: px(6 * s) }, [
      h('div', { fontSize: px(L.avatar * 0.42), lineHeight: 1.1, whiteSpace: 'nowrap' }, h('span', textPaint({ color: p.color, stroke: 3, strokeColor: '#111111', shadow: 6 }, s), p.aiName)),
      h('div', { display: 'flex', alignItems: 'center', gap: px(10 * s), fontSize: px(L.avatar * 0.3), lineHeight: 1.1, whiteSpace: 'nowrap' }, [
        h('div', { width: px(L.avatar * 0.2), height: px(L.avatar * 0.2), borderRadius: '50%', background: typing ? p.accent : '#4ade80', boxShadow: `0 0 ${px(10 * s)} ${typing ? 'rgba(255,216,74,0.7)' : 'rgba(74,222,128,0.7)'}` }),
        h('span', textPaint({ color: typing ? p.accent : 'rgba(226,232,255,0.8)' }, s), typing ? '正在输入…' : '在线'),
      ]),
    ]),
  ]))
  // 输入栏
  const inH = L.inputH
  panelKids.push(h('div', {
    position: 'absolute', left: px(L.pad), top: px(pn.h - inH + inH * 0.14), width: px(pn.w - 2 * L.pad), height: px(inH * 0.72), boxSizing: 'border-box', borderRadius: px(inH * 0.36),
    background: 'rgba(8,10,22,0.6)', border: `${px(2.5 * s)} solid ${A}0.16)`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingLeft: px(34 * s), paddingRight: px(10 * s),
  }, [
    h('div', { fontSize: px(inH * 0.26), whiteSpace: 'nowrap' }, h('span', textPaint({ color: 'rgba(200,208,240,0.55)' }, s), '发消息…')),
    h('div', { width: px(inH * 0.52), height: px(inH * 0.52), borderRadius: '50%', background: p.accent, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: px(inH * 0.3), lineHeight: 1, boxShadow: `0 ${px(4 * s)} ${px(12 * s)} rgba(0,0,0,0.4)` },
      h('span', textPaint({ color: '#111111' }, s), '↑')),
  ]))

  // 消息
  const innerX = L.pad
  const bodyY = L.headH + L.bodyPad
  p.messages.forEach((_, i) => {
    const sl = sch.slots[i]
    if (t < sl.start) return
    const ai = roles[i] === 'ai'
    const b = L.bubbles[i]
    const y = bodyY + b.y
    const gapAv = 20 * s
    const bx = ai ? innerX + L.avatar + gapAv : pn.w - innerX - L.avatar - gapAv - b.w
    const avx = ai ? innerX : pn.w - innerX - L.avatar
    const showBubble = !ai || t >= sl.typeStart
    const bk = ai ? progress(t, sl.typeStart, sl.typeStart + POP) : progress(t, sl.start, sl.start + POP)
    const ak = progress(t, sl.start, sl.start + POP) // 头像与「正在输入」
    const m = back(bk)
    const wrapStyle = { position: 'absolute' as const, left: 0, top: 0, width: '100%', height: '100%' }
    const kids: VNode[] = []
    // 头像
    kids.push(h('div', { position: 'absolute', left: px(avx), top: px(y + b.h - L.avatar), opacity: num(ak) }, avatarBox(initial(ai ? p.aiName : p.userName), ai, L.avatar)))
    if (ai && !showBubble) {
      // 三个点
      const dw = L.fs * 2.7
      const dh = L.fs * 1.5
      kids.push(h('div', {
        position: 'absolute', left: px(bx), top: px(y + b.h - dh), width: px(dw), height: px(dh), boxSizing: 'border-box', borderRadius: px(dh * 0.5), opacity: num(ak), display: 'flex', alignItems: 'center', justifyContent: 'center', gap: px(L.fs * 0.28),
        background: 'linear-gradient(160deg, rgba(48,57,92,0.98), rgba(22,26,48,0.98))', border: `${px(3 * s)} solid ${A}0.2)`, boxShadow: `0 ${px(8 * s)} ${px(20 * s)} rgba(0,0,0,0.4)`,
      }, [0, 1, 2].map((d) => {
        const ph = Math.sin((t - sl.start) * 0.42 - d * 0.9)
        return h('div', { width: px(L.fs * 0.2), height: px(L.fs * 0.2), borderRadius: '50%', background: p.accent, opacity: num(0.55 + 0.45 * (ph * 0.5 + 0.5)), transform: `translateY(${px(-ph * L.fs * 0.1)})` })
      })))
    } else if (showBubble) {
      const total = b.lines.reduce((a, l) => a + [...l].length, 0)
      const shown = ai ? Math.floor(total * progress(t, sl.typeStart, sl.end)) : total
      const done = shown >= total
      let left = shown
      let acc = 0
      const cursorLine = shown === 0 ? 0 : b.lines.findIndex((l) => (acc += [...l].length) >= shown)
      const lineNodes = b.lines.map((ln, li) => {
        const cs = [...ln]
        const take = clamp(left, 0, cs.length)
        left -= cs.length
        return h('div', { height: px(L.fs * 1.36), lineHeight: px(L.fs * 1.36), fontSize: px(L.fs), whiteSpace: 'nowrap' }, [
          h('span', textPaint(ai ? { color: p.color, stroke: 3, strokeColor: '#111111', shadow: 6 } : { color: '#1a1a1a' }, s), cs.slice(0, take).join('')),
          ai && !done && li === cursorLine
            ? h('span', { display: 'inline-block', width: px(L.fs * 0.1), height: px(L.fs * 0.9), marginLeft: px(L.fs * 0.08), verticalAlign: 'middle', background: p.accent, opacity: num(Math.floor(t / 7) % 2 === 0 ? 1 : 0.25) })
            : null,
        ])
      })
      kids.push(h('div', {
        position: 'absolute', left: px(bx), top: px(y), width: px(b.w), height: px(b.h), boxSizing: 'border-box', padding: `${px(L.padY)} ${px(L.padX)}`, display: 'flex', flexDirection: 'column', justifyContent: 'center',
        borderRadius: px(Math.min(L.fs * 0.9, b.h * 0.42)), borderBottomLeftRadius: ai ? px(L.fs * 0.22) : undefined, borderBottomRightRadius: ai ? undefined : px(L.fs * 0.22),
        background: ai ? 'linear-gradient(160deg, rgba(48,57,92,0.98), rgba(22,26,48,0.98))' : 'linear-gradient(160deg, #ffe27a, #ffc21a)',
        border: ai ? `${px(3.5 * s)} solid ${done ? 'rgba(255,216,74,0.55)' : A + '0.22)'}` : `${px(3.5 * s)} solid rgba(255,255,255,0.6)`,
        boxShadow: `0 ${px(10 * s)} ${px(26 * s)} rgba(0,0,0,0.4), inset 0 ${px(2 * s)} 0 ${A}${ai ? '0.09' : '0.5'})`,
        opacity: num(clamp(bk * 6, 0, 1)),
        transform: `translate(${px((1 - m) * (ai ? -50 : 50) * s)}, ${px((1 - m) * 26 * s)}) scale(${num(0.8 + 0.2 * m)})`, transformOrigin: ai ? 'left bottom' : 'right bottom',
      }, lineNodes))
    }
    panelKids.push(h('div', wrapStyle, kids))
  })

  parts.push(h('div', {
    position: 'absolute', left: px(pn.x), top: px(pn.y + (1 - pk) * 30 * s), width: px(pn.w), height: px(pn.h), boxSizing: 'border-box', borderRadius: px(48 * s), opacity: num(smooth5(pk)),
    background: 'linear-gradient(165deg, rgba(30,38,72,0.96), rgba(12,15,32,0.97))', border: `${px(3.5 * s)} solid ${A}0.16)`,
    boxShadow: `0 ${px(24 * s)} ${px(60 * s)} rgba(0,0,0,0.5), inset 0 ${px(2 * s)} 0 ${A}0.09)`, transform: `scale(${num(0.95 + 0.05 * pk)})`, transformOrigin: '50% 50%',
  }, panelKids))
  return h('div', { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', opacity: num(fade) }, parts)
}

export const chat: Component<ChatParams> = {
  id: 'chat',
  label: '对话演示',
  doc: {
    title: { desc: '标题（可空）' },
    messages: { desc: '消息文字数组，2–6 条，按「我 / AI」交替；\\n 可手动换行' },
    first: { desc: '第一条是谁说的', enum: ['user', 'ai'] },
    userName: { desc: '我的名字（头像取前两字）' },
    aiName: { desc: 'AI 的名字（头部与头像）' },
  },
  defaults: DEFAULTS,
  normalize,
  renderFrame,
}
