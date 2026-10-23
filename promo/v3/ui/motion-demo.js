// 卡片动效小样：?demo=home（错落浮入 + 倾斜视差 + 光扫 + 焦点拉近）/ ?demo=expand（卡片展开为结果 + 海报长出来）
// window.__seek(t) 渲染第 t 秒（纯函数，可任意顺序 seek）；window.__dur 为时长
import { h, preload, ASSET, Backdrop, HomeScreen, GenCard, sweepable } from './components.js'
import * as M from './motion.js'

const q = new URLSearchParams(location.search)
const demo = q.get('demo') || 'home'
const stage = document.getElementById('stage')
stage.className = 'hb-light'
const PERSP = 1500
const { l1 } = await preload()

const bd = Backdrop('light'); stage.append(bd)
const win = HomeScreen({ l1, three: true })
const persp = h('div', { class: 'persp', style: { perspective: PERSP + 'px', perspectiveOrigin: '960px 540px' } })
const rig = h('div', { class: 'rig' }, win); persp.append(rig); stage.append(persp)
stage.append(h('div', { class: 'hb-note' }, '画面经缩短与模拟'))
const greet = win.querySelector('.hb-greet'), flow = win.querySelector('.flow')
const composer = win.querySelector('.hb-composer')
const cards = [...win.querySelectorAll('.hb-card')].map(sweepable)
const LIFT = [24, 50, 85, 130]   // 卡片离开窗口平面的高度：镜头转动时产生视差

let seek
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

await Promise.all([...document.images].map((i) => i.decode().catch(() => {})))
await document.fonts.ready
window.__seek = (t) => { seek(t); return true }
window.__seek(Number(q.get('t') || 0))
window.__ready = true
