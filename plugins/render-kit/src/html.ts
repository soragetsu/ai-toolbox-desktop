/**
 * 组件的输出：极简虚拟节点 → HTML 字符串。组件在 Node 里算好每一帧的「静态快照」（内联样式），
 * 页面只负责摆上去截图，不跑任何动画（seek-only，SPEC Q6）。
 */

export type Style = Record<string, string | number | undefined | null | false>
export interface VNode {
  tag: string
  style?: Style
  attrs?: Record<string, string | number | undefined>
  children?: Child[]
}
export type Child = VNode | string | null | undefined | false

export const h = (tag: string, style?: Style, children?: Child[] | Child, attrs?: VNode['attrs']): VNode => ({
  tag,
  ...(style ? { style } : {}),
  ...(attrs ? { attrs } : {}),
  children: Array.isArray(children) ? children : children === undefined ? [] : [children],
})

/** 数字统一保留 3 位小数，去掉浮点尾巴（同一帧在任何进程算出的字符串完全一样） */
export const num = (v: number) => {
  if (!Number.isFinite(v)) return '0'
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}
export const px = (v: number) => `${num(v)}px`
export const pct = (v: number) => `${num(v)}%`

const UNITLESS = new Set(['opacity', 'z-index', 'font-weight', 'line-height', 'flex', 'flex-grow', 'flex-shrink', 'order', 'scale'])

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export function styleText(s: Style): string {
  const out: string[] = []
  for (const [k, v] of Object.entries(s)) {
    if (v === undefined || v === null || v === false || v === '') continue
    const name = k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
    const val = typeof v === 'number' ? (UNITLESS.has(name) ? num(v) : px(v)) : v
    out.push(`${name}:${val}`)
  }
  return out.join(';')
}

const VOID = new Set(['img', 'br'])
const TAG = /^[a-z][a-z0-9-]*$/

export function toHtml(n: Child | Child[]): string {
  if (Array.isArray(n)) return n.map(toHtml).join('')
  if (n === null || n === undefined || n === false) return ''
  if (typeof n === 'string') return escapeHtml(n)
  if (!TAG.test(n.tag)) throw new Error(`不允许的标签：${n.tag}`)
  let a = ''
  if (n.style) {
    const s = styleText(n.style)
    if (s) a += ` style="${escapeHtml(s)}"`
  }
  for (const [k, v] of Object.entries(n.attrs ?? {})) {
    if (v === undefined) continue
    if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(k) || /^on/i.test(k)) throw new Error(`不允许的属性：${k}`)
    a += ` ${k}="${escapeHtml(String(v))}"`
  }
  if (VOID.has(n.tag)) return `<${n.tag}${a}>`
  return `<${n.tag}${a}>${toHtml(n.children ?? [])}</${n.tag}>`
}

// ---------- 动画求值（全部是帧号的纯函数） ----------

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** 区间 [a, b) 内的进度 0–1（b ≤ a 时直接 1） */
export const progress = (f: number, a: number, b: number) => (b <= a ? 1 : clamp((f - a) / (b - a), 0, 1))

export const ease = {
  linear: (t: number) => t,
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  inCubic: (t: number) => t ** 3,
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  outBack: (t: number) => {
    const c1 = 1.70158
    const c3 = c1 + 1
    return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2
  },
  outElastic: (t: number) => (t === 0 || t === 1 ? t : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
}

/** 文字描边 + 阴影（得意黑只有一个字重：要更粗就加描边，禁合成粗体） */
export function textPaint(o: { color: string; stroke?: number; strokeColor?: string; shadow?: number; shadowColor?: string }, u: number): Style {
  return {
    color: o.color,
    ...(o.stroke ? { WebkitTextStroke: `${px(o.stroke * u)} ${o.strokeColor ?? '#000'}`, paintOrder: 'stroke fill' } : {}),
    ...(o.shadow ? { textShadow: `0 ${px(o.shadow * 0.35 * u)} ${px(o.shadow * u)} ${o.shadowColor ?? 'rgba(0,0,0,0.55)'}` } : {}),
  }
}

/** 相对画面的 0–1 坐标 + 锚点 → 绝对定位样式 */
export type Anchor = 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right'
export interface Placement { x: number; y: number; width?: number; anchor?: Anchor }

export function place(p: Placement, stage: { width: number; height: number }, extraTransform = ''): Style {
  const a = p.anchor ?? 'center'
  const tx = a.endsWith('left') || a === 'left' ? 0 : a.endsWith('right') || a === 'right' ? -100 : -50
  const ty = a.startsWith('top') ? 0 : a.startsWith('bottom') ? -100 : -50
  return {
    position: 'absolute',
    left: px(p.x * stage.width),
    top: px(p.y * stage.height),
    ...(p.width ? { width: px(p.width * stage.width) } : {}),
    transform: `translate(${tx}%, ${ty}%)${extraTransform ? ` ${extraTransform}` : ''}`,
    transformOrigin: `${tx === 0 ? 'left' : tx === -100 ? 'right' : 'center'} ${ty === 0 ? 'top' : ty === -100 ? 'bottom' : 'center'}`,
  }
}
