// HTML 文字层（PLAN-v2 §1.4）：叠在 Three.js 画布上面。
// 入场：从下方 24px（4K）上浮 + 模糊 12px→0，0.7s easeOutExpo；出场：只淡出 0.4s。
// 坐标与字号都用 1920×1080 逻辑像素（4K 下是 2 倍：主标题 84px ≈ 4K 168px）。
import { easeOutExpo, clamp } from './timeline.js'

const IN = 0.7, OUT = 0.4, RISE = 12, BLUR = 6
const all = []

/**
 * @param layer  文字层容器
 * @param o.parts [{ html, t }]  分段出现（同一句话），t 为该段入场时间
 * @param o.x, o.y  锚点（逻辑像素）；o.align left|center|right；o.valign top|middle|bottom
 */
export function caption(layer, o) {
  const el = document.createElement('div')
  el.className = 'cap ' + (o.cls || '')
  Object.assign(el.style, {
    left: o.x + 'px', top: o.y + 'px', fontSize: (o.size || 84) + 'px', fontWeight: o.weight || 900,
    color: o.color || 'var(--paper)',
    transform: `translate(${o.align === 'center' ? '-50%' : o.align === 'right' ? '-100%' : '0'}, ${o.valign === 'top' ? '0' : o.valign === 'bottom' ? '-100%' : '-50%'})`,
  })
  if (o.font) el.style.fontFamily = o.font
  if (o.tracking != null) el.style.letterSpacing = o.tracking
  const parts = (o.parts || [{ html: o.html, t: o.t }]).map((p) => {
    const s = document.createElement('span')
    s.innerHTML = p.html
    el.appendChild(s)
    return { el: s, t: p.t }
  })
  layer.appendChild(el)
  const c = {
    el, parts, out: o.out ?? Infinity,
    /** 设置 t 时刻的状态；out 是开始淡出的时间 */
    at(t, out = c.out) {
      const fade = 1 - clamp((t - out) / OUT)
      let any = false
      for (const p of parts) {
        const k = t < p.t ? 0 : easeOutExpo(clamp((t - p.t) / IN))
        const op = (t < p.t ? 0 : clamp((t - p.t) / (IN * 0.45))) * fade
        if (op > 0.001) any = true
        p.el.style.opacity = op.toFixed(4)
        p.el.style.transform = `translateY(${((1 - k) * RISE).toFixed(3)}px)`
        p.el.style.filter = k < 0.999 ? `blur(${((1 - k) * BLUR).toFixed(3)}px)` : 'none'
      }
      el.style.display = any ? '' : 'none'
    },
    hide() { el.style.display = 'none' },
  }
  c.hide()
  all.push(c)
  return c
}

export function hideAllCaptions() { for (const c of all) c.hide() }

/** 普通 HTML 元素（计数器、进度线等），按场景显隐 */
const extras = []
export function element(layer, html, style = {}) {
  const el = document.createElement('div')
  el.className = 'ui'
  el.innerHTML = html
  Object.assign(el.style, style)
  el.style.display = 'none'
  layer.appendChild(el)
  extras.push(el)
  return el
}
export function hideAllElements() { for (const e of extras) e.style.display = 'none' }
