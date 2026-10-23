// Helabogen 宣传片专用极简界面 · 可复用组件（纯 DOM，无依赖；亮 .hb-light / 墨 .hb-ink 两套主题见 theme.css）
// 每个函数返回一个 HTMLElement。素材路径相对 promo/v3/ui/（经 v3/server.js 的静态服务访问）。
import { ICONS, RAIL } from './icons.js'

// 路径相对本模块解析（import.meta.url），这样 ui/*.html 和成片 index.html 里都能用
const U = (p) => new URL(p, import.meta.url).href
export const ASSET = {
  mark: U('../../v2/assets/mark.svg'),
  A0: U('./assets/A0.jpg'), A4p: U('./assets/A4_p.jpg'), A4l: U('./assets/A4_l.jpg'), V1f: U('./assets/V1_f.jpg'),
  V2: ['./assets/V2_01.jpg', './assets/V2_04.jpg', './assets/V2_07.jpg'].map(U),
  A0txt: U('../../v2/assets/A0.txt'), T1: U('../../v2/assets/T1.json'), L1: U('../../v2/assets/L1.json'),
}

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else if (k === 'html') el.innerHTML = v
    else el.setAttribute(k, v)
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)))
  return el
}

let markSvg = ''
/** 预加载风车 SVG 与要用到的文本素材，返回 { a0, t1, l1 } */
export async function preload() {
  const [svg, a0, t1, l1] = await Promise.all([
    fetch(ASSET.mark).then((r) => r.text()), fetch(ASSET.A0txt).then((r) => r.text()),
    fetch(ASSET.T1).then((r) => r.json()), fetch(ASSET.L1).then((r) => r.json()),
  ])
  markSvg = svg.replace(/<!--[\s\S]*?-->/g, '').trim()
  await document.fonts.load('300 40px "Noto Sans SC"', '晚上好今天想做点什么')
  await document.fonts.load('500 40px Inter', 'Helabogen')
  return { a0: a0.trim(), t1, l1 }
}

/** 风车小标（currentColor） */
export const Mark = (cls = 'mark', color) => h('span', { class: cls, style: color ? { color } : null, html: markSvg })

/** 字标：风车 + 细字重 Helabogen（与粒子字标同字重/字距/比例：风车 = 1.32×大写高，间距 0.46×大写高） */
export const Wordmark = ({ size = 22 } = {}) => h('div', { class: 'hb-wordmark', style: { fontSize: size + 'px' } }, Mark(), 'Helabogen')

/** 左侧细图标栏（5 个，无文字） */
export const Rail = ({ active } = {}) => h('nav', { class: 'hb-rail' },
  RAIL.map((r) => h('span', { class: 'ico' + (r.id === active ? ' on' : ''), title: r.label, html: ICONS[r.id] })))

/** 问候语：「晚上好，」浅灰 +「今天想做点什么？」流动渐变 */
export const Greeting = ({ hello = '晚上好，', ask = '今天想做点什么？', size } = {}) =>
  h('div', { class: 'hb-greet', style: size ? { fontSize: size + 'px' } : null }, h('span', { class: 'l1' }, hello), h('span', { class: 'l2 flow' }, ask))

/** 建议卡片；thumb 为 Thumb.* 生成的元素 */
export const Card = ({ title, thumb, style }) => h('div', { class: 'hb-card', style }, h('div', { class: 't' }, title), thumb)

export const Thumb = {
  poster: (src = ASSET.A4p) => h('div', { class: 'thumb th-poster' }, h('img', { src })),
  motion: (src = ASSET.V1f) => h('div', { class: 'thumb th-motion' }, h('img', { src }), h('span', { class: 'play', html: ICONS.play })),
  batch: (srcs = ASSET.V2) => h('div', { class: 'thumb th-batch' },
    srcs.map((src, i) => h('img', { src, style: { left: (i * 52) + 'px', transform: `rotate(${(i - 1) * 4}deg)`, zIndex: i === 1 ? 2 : 1 } }))),
  leads: (rows) => h('div', { class: 'thumb th-leads' }, rows.map((r) =>
    h('div', { class: 'c' + (r.intent ? ' hit' : '') }, h('span', { class: 'av', style: { background: r.color } }, r.avatarChar),
      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, r.text), r.intent ? h('span', { class: 'tag' }, '想买') : null))),
}

/** 4 张默认建议卡（真实素材） */
export function SuggestionCards(l1) {
  const pick = (n) => l1.find((x) => x.name === n)
  const leadRows = [
    { ...pick('一一'), color: '#C9BFB2' },
    { ...pick('阿杰'), color: '#E0674B', text: '要订 80 盒，有团购价吗' },
    { ...pick('大熊'), color: '#BDB4A8' },
  ]
  return h('div', { class: 'hb-cards' },
    Card({ title: '做一张中秋海报', thumb: Thumb.poster() }),
    Card({ title: '让这张图动起来', thumb: Thumb.motion() }),
    Card({ title: '一份素材剪 24 条', thumb: Thumb.batch() }),
    Card({ title: '找出想买的客户', thumb: Thumb.leads(leadRows) }))
}

/** 输入框：text 为空时显示占位；caret=true 显示光标 */
export function Composer({ text = '', placeholder = '说说你想做什么…', caret = false, xl = false, style } = {}) {
  const txt = h('span'), ph = h('span', { class: 'ph' }, placeholder), cr = h('span', { class: 'caret' })
  const el = h('div', { class: 'hb-composer' + (xl ? ' xl' : ''), style }, txt, ph, cr,
    h('div', { class: 'tools' }, h('span', { html: ICONS.attach }), h('span', { class: 'send', html: ICONS.send })))
  /** 逐帧更新：setText(已打出的字, 是否显示光标) */
  el.setText = (s, showCaret = caret) => { txt.textContent = s; ph.style.display = s ? 'none' : ''; cr.style.display = showCaret ? '' : 'none' }
  el.setText(text, caret)
  return el
}

/** 生成结果卡：progress 0–1（1 = 刚生成完）。未完成部分做虚化 + 扫描光带 */
export function GenCard({ src = ASSET.A0, progress = 1, grow, label, style } = {}) {
  const el = h('div', { class: 'hb-gen', style })
  if (grow != null) {   // 「长出来」模式：整图由虚到实、由中心向外清晰起来；el.setGrow(g) 逐帧更新（g 0–1）
    const base = h('img', { src, style: { position: 'absolute', inset: 0 } })
    const sharp = h('img', { src, style: { position: 'absolute', inset: 0 } })
    const glow = h('div', { class: 'veil' })
    el.append(base, sharp, glow)
    el.setGrow = (g) => {
      g = Math.max(0, Math.min(1, g))
      const e = 1 - (1 - g) ** 2
      base.style.filter = `blur(${(1 - e) * 34}px) saturate(${0.35 + 0.65 * e}) brightness(${1.25 - 0.25 * e})`
      base.style.transform = `scale(${1.12 - 0.12 * e})`
      const r = e * 95, f = 18 + (1 - e) * 20
      sharp.style.webkitMaskImage = sharp.style.maskImage = `radial-gradient(ellipse 72% 80% at 52% 48%, #000 ${Math.max(0, r - f)}%, transparent ${r + 2}%)`
      sharp.style.transform = `scale(${1.04 - 0.04 * e})`
      sharp.style.opacity = g <= 0 ? 0 : 1
      glow.style.background = `radial-gradient(ellipse 80% 85% at 52% 48%, transparent ${Math.max(0, r - 6)}%, rgba(255,226,190,${0.35 * (1 - e)}) ${r + 4}%, rgba(253,250,244,${0.5 * (1 - e)}) 100%)`
    }
    el.setGrow(grow)
    if (label) el.append(h('span', { class: 'label' }, label))
    return el
  }
  el.append(h('img', { src }))
  if (progress < 1) {
    const y = (progress * 100).toFixed(1)
    const blur = h('img', { src, style: { position: 'absolute', inset: 0, filter: 'blur(22px) saturate(.8) brightness(1.05)', transform: 'scale(1.08)',
      WebkitMaskImage: `linear-gradient(180deg, transparent ${y - 6}%, #000 ${+y + 6}%)` } })
    el.append(blur, h('div', { class: 'veil', style: { background: `linear-gradient(180deg, transparent ${y}%, rgba(253,250,244,.16) ${+y + 10}%)` } }),
      h('div', { class: 'scan', style: { top: y + '%' } }))
  }
  if (label) el.append(h('span', { class: 'label' }, label))
  return el
}

/** 用户提问 */
export const Ask = ({ text }) => h('div', { class: 'hb-ask' }, h('span', { class: 'av', html: ICONS.user }), h('div', null, text))

/** 专家头像：风车小标 + 专家原色 */
export const ExpertAvatar = (color) => h('span', { class: 'hb-avatar', style: { '--c': color } }, Mark('m', color))

/** 专家团消息卡 */
export const ExpertMsg = ({ m, body, imgs, accent, style }) => h('div', { class: 'hb-msg' + (accent ? ' accent' : ''), style: { '--c': m.color, ...style } },
  h('div', { class: 'who' }, ExpertAvatar(m.color), h('span', { class: 'n' }, m.expert), h('span', { class: 'r' }, m.role)),
  h('div', { class: 'body' }, body ?? m.text),
  imgs ? h('div', { class: 'imgs' }, imgs.map((src) => h('img', { src }))) : null)

/** 背景虚化光团；theme 'light' | 'ink' */
export function Backdrop(theme = 'light', blobs) {
  const L = [
    { x: 1500, y: 120, r: 620, c: '#F4CFC0', a: .55 }, { x: 260, y: 860, r: 560, c: '#EDE3EE', a: .55 },
    { x: 820, y: 220, r: 480, c: '#F6DFC0', a: .45 }, { x: 1680, y: 980, r: 460, c: '#DCE4EC', a: .5 },
  ]
  const K = [
    { x: 1450, y: 300, r: 700, c: '#3A1E1A', a: .55 }, { x: 300, y: 900, r: 600, c: '#22202C', a: .6 }, { x: 900, y: 600, r: 520, c: '#2A1A14', a: .35 },
  ]
  return h('div', { class: 'hb-backdrop' }, (blobs || (theme === 'ink' ? K : L)).map((b) => h('span', { class: 'blob', style: {
    left: (b.x - b.r) + 'px', top: (b.y - b.r) + 'px', width: 2 * b.r + 'px', height: 2 * b.r + 'px', background: b.c, '--a': b.a, '--b': (b.blur || 140) + 'px' } })))
}

/** 整个应用窗口：wordmark + rail + main（children 放进 main） */
export const Window = ({ active, children = [], style, three = false } = {}) =>
  h('div', { class: 'hb-win' + (three ? ' hb-3d' : ''), style }, h('div', { class: 'clip' }, Wordmark(), Rail({ active }), h('div', { class: 'hb-main' }, children)))

/** 墨主题淡雾 */
export const Fog = (spots = [{ x: 700, y: 300, r: 520, a: .07 }, { x: 1500, y: 800, r: 600, a: .06 }, { x: 200, y: 900, r: 400, a: .05 }]) =>
  h('div', { class: 'hb-fog' }, spots.map((s) => h('span', { style: { left: s.x - s.r + 'px', top: s.y - s.r + 'px', width: 2 * s.r + 'px', height: 2 * s.r + 'px',
    background: `rgba(${s.c || '230,215,200'},${s.a})` } })))

/** 给卡片加描边光扫层（配合 motion.sweep 写 --sw） */
export function sweepable(el) { el.classList.add('hb-sweep'); el.append(h('span', { class: 'sheen' })); return el }

/** 工作台主页 */
export const HomeScreen = ({ l1, phase = 0.2, three = false }) => Window({ three, style: { '--phase': phase }, children: [
  h('div', { class: 'hb-col', style: { top: '210px' } }, Greeting()),
  h('div', { class: 'hb-col', style: { top: '406px' } }, SuggestionCards(l1)),
  h('div', { class: 'hb-col', style: { bottom: '58px' } }, Composer()),
] })

/** 给卡片加底边光层（配合 motion.setGlow 写 --gl 0–1）；color 默认用卡片的 --c（专家色）或朱砂 */
export function glowable(el, color) {
  el.classList.add('hb-glowable'); if (color) el.style.setProperty('--glc', color)
  el.append(h('span', { class: 'uglow' }), h('span', { class: 'ubloom' })); return el
}

/** 可翻转卡片：front / back 为两面内容元素，整卡尺寸由 style 给定；配合 motion.flip + applyFlip */
export function FlipCard({ front, back, style, cls = '' } = {}) {
  return h('div', { class: 'hb-flip ' + cls, style }, h('div', { class: 'face front' }, front), h('div', { class: 'face back' }, back))
}
