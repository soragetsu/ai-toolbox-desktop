// 卡片动效小样：?demo=home（错落浮入 + 倾斜视差 + 光扫 + 焦点拉近）/ ?demo=expand（卡片展开为结果 + 海报长出来）
//              / ?demo=team（墨主题：专家卡一排，焦点沿排递过去 + 底边光 + 卡内逐字 + 翻转成结果）
// window.__seek(t) 渲染第 t 秒（纯函数，可任意顺序 seek）；window.__dur 为时长
import { h, preload, ASSET, Backdrop, HomeScreen, GenCard, Window, ExpertMsg, ExpertAvatar, FlipCard, Fog, sweepable, glowable } from './components.js'
import * as M from './motion.js'
import { ICONS } from './icons.js'

const q = new URLSearchParams(location.search)
const demo = q.get('demo') || 'home'
const stage = document.getElementById('stage')
stage.className = 'hb-light'
const PERSP = 1500
const { l1, t1 } = await preload()

// ---- 墨主题专家团：一排专家卡，镜头沿排横移，焦点 小管 → 小雅 → 阿剪 递过去；阿剪的卡翻成剪好的视频 ----
function teamDemo() {
  stage.className = 'hb-ink'
  const bd = Backdrop('ink'); stage.append(bd)
  const first = (s) => { const p = s.split(/(?<=。)/); return (p[0].length <= 4 ? p[1] : p[0]).trim() }
  const W = 290, H = 400, GAP = 26, ROW_X = (1364 - (4 * W + 3 * GAP)) / 2, ROW_Y = 220
  const bodies = t1.map((m) => first(m.text))
  const msgs = t1.map((m, i) => ExpertMsg({ m, body: bodies[i], imgs: i === 1 ? [ASSET.A4p, ASSET.A4l] : null,
    style: { width: W + 'px', height: H + 'px' } }))
  msgs[1].querySelector('.imgs').style.cssText = 'gap:10px'
  msgs[1].querySelectorAll('.imgs img').forEach((im, k) => { im.style.height = '128px'; im.style.width = k ? '128px' : '96px' })
  // 阿剪：翻转卡，背面是剪好的竖屏成片（中秋主视觉 + 播放条）
  const back = h('div', { class: 'hb-msg', style: { '--c': t1[2].color, padding: '0', overflow: 'hidden' } },
    h('img', { src: ASSET.A4p, style: { width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: '22px' } }),
    h('span', { class: 'hb-gen', style: { position: 'absolute', inset: 0, background: 'none', boxShadow: 'none', borderRadius: '22px' } },
      h('span', { class: 'label' }, '24 条竖屏 · 已导出')),
    h('span', { html: ICONS.play, style: { position: 'absolute', left: '18px', bottom: '18px', width: '40px', height: '40px', borderRadius: '50%',
      background: 'rgba(255,255,255,.85)', display: 'grid', placeItems: 'center', color: '#7a5a40' } }),
    h('span', { style: { position: 'absolute', left: '72px', right: '20px', bottom: '36px', height: '3px', borderRadius: '2px', background: 'rgba(255,255,255,.35)' } },
      h('span', { style: { display: 'block', width: '38%', height: '100%', borderRadius: '2px', background: 'var(--c)' } })))
  back.lastChild.previousSibling.querySelector('svg').style.cssText = 'width:15px;height:15px'
  const jian = FlipCard({ front: msgs[2], back, style: { width: W + 'px', height: H + 'px', borderRadius: '22px', '--c': t1[2].color } })
  msgs[2].style.width = msgs[2].style.height = ''
  const cards = [msgs[0], msgs[1], jian, msgs[3]].map((el) => glowable(sweepable(el)))
  cards.forEach((el, i) => Object.assign(el.style, { position: 'absolute', left: ROW_X + i * (W + GAP) + 'px', top: ROW_Y + 'px' }))
  const head = h('div', { style: { position: 'absolute', left: ROW_X + 'px', top: '120px', display: 'flex', alignItems: 'center', gap: '14px' } },
    h('span', { style: { fontSize: '26px', fontWeight: 350, color: 'var(--text-2)' } }, '专家团'),
    h('span', { style: { display: 'flex', gap: '6px' } }, t1.map((m) => ExpertAvatar(m.color))))
  const row = h('div', { style: { position: 'absolute', inset: 0, transformStyle: 'preserve-3d' } }, cards)
  const win = Window({ active: 'team', three: true, children: [head, row] })
  const persp = h('div', { class: 'persp', style: { perspective: PERSP + 'px', perspectiveOrigin: '960px 540px' } })
  const rig = h('div', { class: 'rig' }, win); persp.append(rig); stage.append(persp)
  stage.append(Fog([{ x: 600, y: 250, r: 560, a: .08 }, { x: 1550, y: 850, r: 620, a: .06 }, { x: 150, y: 950, r: 420, a: .05 }]))
  stage.append(h('div', { class: 'hb-note ink' }, '画面经缩短与模拟'))
  const bodyEls = cards.map((el) => el.querySelector('.body'))
  const cx = (f) => 76 + ROW_X + W / 2 + f * (W + GAP)
  const FOCUS = [{ t: 0, f: 0.55 }, { t: 1.0, f: 1 }, { t: 1.65, f: 1 }, { t: 2.3, f: 2 }]
  const ARRIVE = [0.1, 0.75, 2.05, 9]                     // 焦点到达各卡、开始逐字出现的时刻
  return (t) => {
    const f = M.focusTrack(t, FOCUS)
    rig.style.transform = M.cam({ at: [cx(f), ROW_Y + H / 2], to: [mixX(t), 560], z: 380, scale: 1.16, rx: 7, ry: -20, rz: -5 }, PERSP)
    M.backdropDrift(bd, t, { amp: 40 })
    M.applyPose(head, M.addPose(M.floatIn(t, { t0: 0, dur: 0.8, from: { y: 20, o: 0, blur: 8 } }), { z: 20, o: 0.85 }))
    const fl = M.flip(t, { t0: 2.2, dur: 0.75 })
    const poses = cards.map((el, i) => {
      const tr = M.trackPose(i, f, { lift: 130, scale: 1.05, dim: 0.45, blur: 4, spread: 30, turn: 8 })
      const p = M.addPose(M.floatIn(t, { t0: 0, i, stagger: 0.1, dur: 0.85, from: { x: 140, y: 40, z: 40, ry: -18, o: 0, blur: 10, s: 0.97 } }),
        M.drift(t, { i, depth: 1, amp: 4, tilt: 0.8 }), { z: 40 }, tr.pose, i === 2 ? { ry: fl.ry, z: 30 * Math.sin(Math.PI * fl.k) } : null)
      M.applyPose(el, p)
      M.setGlow(el, tr.k * M.seg(t, 0.3, 0.5))
      M.setSweep(el, M.sweep(t, { t0: ARRIVE[i] + 0.15, dur: 0.8 }))
      if (i !== 2 || !fl.back) M.typeInto(bodyEls[i], t, { t0: ARRIVE[i], text: bodies[i], cps: 34 })
      return p
    })
    M.applyFlip(jian, fl)
    M.depthOfField(cards, poses, { focus: f, k: 6, max: 8 })
  }
}
const mixX = (t) => M.mix(980, 900, M.seg(t, 0, 3, M.E.inOutSine))   // 镜头取景点缓慢漂移

let seek
if (demo === 'team') { seek = teamDemo(); window.__dur = 3 } else {

const bd = Backdrop('light'); stage.append(bd)
const win = HomeScreen({ l1, three: true })
const persp = h('div', { class: 'persp', style: { perspective: PERSP + 'px', perspectiveOrigin: '960px 540px' } })
const rig = h('div', { class: 'rig' }, win); persp.append(rig); stage.append(persp)
stage.append(h('div', { class: 'hb-note' }, '画面经缩短与模拟'))
const greet = win.querySelector('.hb-greet'), flow = win.querySelector('.flow')
const composer = win.querySelector('.hb-composer')
const cards = [...win.querySelectorAll('.hb-card')].map(sweepable)
const LIFT = [24, 50, 85, 130]   // 卡片离开窗口平面的高度：镜头转动时产生视差

if (demo === 'home') {
  const CAM = [
    { t: 0, at: [470, 520], to: [760, 600], z: 260, scale: 1.45, rx: 10, ry: 24, rz: -2 },
    { t: 3, at: [440, 500], to: [660, 610], z: 400, scale: 1.65, rx: 12, ry: 34, rz: -3 },
  ]
  seek = (t) => {
    rig.style.transform = M.cam(M.camAt(t, CAM, M.E.inOutSine), PERSP)
    M.backdropDrift(bd, t)
    win.style.setProperty('--phase', M.flowPhase(t, { base: 0.1, speed: 0.08 }))
    M.applyPose(greet, M.floatIn(t, { t0: 0, dur: 0.9, from: { y: 30, z: 0, rx: 0, o: 0, blur: 8 } }))
    M.applyPose(composer, M.floatIn(t, { t0: 0.55, dur: 0.8, from: { y: 40, o: 0, blur: 6 } }))
    const poses = M.animateCards(t, cards, { inAt: 0.2, stagger: 0.11, sweepAt: 1.25, focusAt: 2.05, focus: 0, lifts: LIFT,
      focusOpt: { dur: 0.95, lift: 150, scale: 1.1, toward: [10, -14], recede: 0, dim: 0.7, blur: 3 } })
    M.depthOfField(cards, poses, { focus: 0, k: 7, max: 9 })
  }
  window.__dur = 3
} else {
  // 卡片展开：第一张卡被选中拉近 → 缩略图飞出、放大成结果卡，海报由虚到实长出来 → 结果卡描边光扫
  const gen = GenCard({ src: ASSET.A4p, grow: 0, style: { position: 'absolute', zIndex: 5 } })
  const main = win.querySelector('.hb-main'); main.append(gen)
  const FROM = { x: 212, y: 406, w: 223, h: 252, r: 20 }           // 整张卡展开成结果卡
  const TO = { x: (1364 - 405) / 2, y: 150, w: 405, h: 540, r: 22 }
  const CAM = [
    { t: 0, at: [460, 520], to: [700, 640], z: 380, scale: 1.55, rx: 11, ry: 30, rz: -3 },
    { t: 1.6, at: [682, 420], to: [940, 540], z: 360, scale: 1.18, rx: 9, ry: 22, rz: -2 },
    { t: 3, at: [682, 420], to: [960, 540], z: 400, scale: 1.22, rx: 8, ry: 17, rz: -2 },
  ]
  sweepable(gen)
  seek = (t) => {
    rig.style.transform = M.cam(M.camAt(t, CAM, M.E.inOutSine), PERSP)
    M.backdropDrift(bd, t)
    win.style.setProperty('--phase', M.flowPhase(t, { base: 0.2, speed: 0.08 }))
    // 选中卡片拉近，其余退后变淡
    const out = M.seg(t, 0.75, 0.6, M.E.inOutCubic)   // 展开开始后，卡片组和问候语淡出
    const poses = cards.map((el, i) => {
      const p = M.addPose({ z: LIFT[i] }, M.drift(t, { i, depth: 1 + LIFT[i] / 120, amp: 5 }),
        M.focusPull(t, { t0: 0.0, dur: 0.75, i, focus: 0, lift: 110, scale: 1.08, recede: 0, dim: 0.6, blur: 3 }), { o: 1 - out })
      M.applyPose(el, p); return p
    })
    M.applyPose(greet, { ...M.POSE0, o: 1 - out, y: -30 * out, blur: 6 * out })
    // 缩略图 → 结果卡
    const r = M.expand(t, { t0: 0.7, dur: 0.95, from: FROM, to: TO })
    M.applyRect(gen, r)
    const handoff = M.seg(t, 0.7, 0.25, M.E.linear)          // 卡片 → 结果卡交接（结果卡淡入盖住原卡）
    M.applyPose(gen, { ...M.POSE0, z: M.mix(24 + 110 + 45, 60, r.k), o: handoff })
    gen.setGrow(M.grow(t, { t0: 0.95, dur: 1.6 }))
    M.setSweep(gen, M.sweep(t, { t0: 2.25, dur: 0.75 }))
    M.depthOfField(cards, poses, { focus: 0, k: 7, max: 9 })
  }
  window.__dur = 3
}
}

await Promise.all([...document.images].map((i) => i.decode().catch(() => {})))
await document.fonts.ready
window.__seek = (t) => { seek(t); return true }
window.__seek(Number(q.get('t') || 0))
window.__ready = true
