// T4 界面段（16.9–30.333，参考片 Gemini 标题 → 斜角界面 → It's everything → 图标环绕 → 打字 → 回答 → And more → Starting with…）
// 全部用 ui/ 的 DOM 组件（亮主题）叠在 WebGL 背景光团上，按逻辑 1920×1080 排版；分辨率由页面 DPR 决定（矢量重绘，2K 不糊）。
// 镜头：
//   A 16.900 匹配切：粒子灰字标 → 窗口左上角字标（同中心，缩到 0.8 倍），窗口从字标周围淡显，镜头拉开转到大斜角 → 问候语、卡片浮入 → 拉远转正
//   B 20.733「一切，都在这里」一行行重复铺满屏，中间一行墨色清晰，其余流动渐变、焦外，交替横移，最后整屏后缩
//   C 21.567 8 张真实海报（v2 A1–A8）从四周收拢成倾斜的环，绕「你熟悉的每一个题材」转，再向镜头飞散
//   D 22.933 输入框大特写，逐字打出 A0 提示词，镜头跟着光标横移
//   E 24.333 斜角结果镜：提问 + 结果卡，A0 海报由虚到实长出来，描边光扫
//   F 26.667「一句」「话，」大字 → 缩小 →「话」拖出残影甩出 →「就能」「动」「起」「来」逐字 →「动起来」渐变 → 波浪扭动离场（30.333 交给 T5）
import { draw } from '../lib/stage.js'
import { UI } from '../lib/timing.js'
import { h, preload, ASSET, Window, HomeScreen, Composer, GenCard, Ask, sweepable } from '../ui/components.js'
import * as M from '../ui/motion.js'

const { seg, mix, clamp, E } = M
const PERSP = 1500
const POSTERS = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => new URL(`./t4/A${i}_p.jpg`, import.meta.url).href)

const CSS = `
.t4 { position: absolute; inset: 0; overflow: hidden; }
.t4 .shot { position: absolute; inset: 0; transform-style: preserve-3d; }
.t4 .persp { position: absolute; inset: 0; transform-style: preserve-3d; perspective-origin: 960px 540px; }
.t4 .rig { position: absolute; left: 0; top: 0; transform-origin: 0 0; transform-style: preserve-3d; }
.t4 .t4win::before { opacity: var(--edge-a, 1); }
.t4 .t4win::after { opacity: calc(.55 * var(--edge-a, 1)); }
.t4 .row { position: absolute; left: 0; white-space: nowrap; font-weight: 300; letter-spacing: .01em; line-height: 1; }
.t4 .row.flow, .t4 .flowtxt { background: var(--grad-flow); background-size: 1200px 100%; background-repeat: repeat-x;
  -webkit-background-clip: text; background-clip: text; color: transparent; }
.t4 .row.ink { color: #2E2B28; font-weight: 350; }
.t4 .center { position: absolute; left: 960px; top: 540px; white-space: nowrap; line-height: 1; color: #3A3733; font-weight: 350; }
.t4 .w { display: inline-block; }
.t4 .poster { position: absolute; left: 0; top: 0; width: 150px; height: 200px; border-radius: 14px; overflow: hidden;
  box-shadow: 0 10px 30px rgba(90,60,30,.16); background: #ddd; }
.t4 .poster img { width: 100%; height: 100%; object-fit: cover; display: block; }
.t4 .surface { position: absolute; inset: 0; background: var(--surface); }
.t4 .hb-composer.one { white-space: nowrap; font-size: 50px; line-height: 1.5; padding: 30px 60px; border-radius: 60px; font-weight: 330; }
.t4 .hb-composer.one::before { border-radius: 60px; }
.t4 .hb-composer.one .tools { display: none; }
.t4 .hb-composer.one .caret { width: 3px; }
.t4 .foot { position: absolute; left: 40px; bottom: 30px; font-size: 14px; font-weight: 350; color: rgba(110,104,96,.8); letter-spacing: .04em; }
`

export async function createWorkbenchScene(stage, { bg, lockup }) {
  const { l1, a0 } = await preload()
  const host = document.getElementById('ui')
  const style = h('style', null, CSS); document.head.append(style)
  const root = h('div', { class: 't4 hb-light' }); host.append(root)
  const note = h('div', { class: 'foot' }, '画面经缩短与模拟')
  const shots = {}
  const mkShot = (k) => (shots[k] = root.appendChild(h('div', { class: 'shot' })))

  // ---------- A 工作台 ----------
  const sA = mkShot('A')
  const win = HomeScreen({ l1, three: true }); win.classList.add('t4win')
  const pA = h('div', { class: 'persp', style: { perspective: PERSP + 'px' } }), rigA = h('div', { class: 'rig' }, win)
  pA.append(rigA); sA.append(pA)
  const wm = win.querySelector('.hb-wordmark'), rail = win.querySelector('.hb-rail')
  const greet = win.querySelector('.hb-greet'), composerA = win.querySelector('.hb-composer')
  const cards = [...win.querySelectorAll('.hb-card')].map(sweepable)
  const LIFT = [24, 50, 85, 130]
  // 匹配切：DOM 字标（风车 + Helabogen）的中心 = 粒子字标中心，大写高度 = 0.8 × 粒子大写高度
  const wmBox = { x: 30 + wm.offsetWidth / 2, y: 27 + wm.offsetHeight / 2 }
  const lockCx = (lockup.LX + lockup.X1) / 2
  const S0 = (0.8 * lockup.cap) / (0.727 * 22)
  const CUT = { t: UI.t0, at: [wmBox.x, wmBox.y], to: [960 + lockCx, 540 - lockup.LY], z: 0, scale: S0 }
  const CAM_A = [
    CUT,
    { ...CUT, t: UI.tilt[0], scale: S0 * 0.94 },
    { t: UI.tilt[1], at: [420, 230], to: [1000, 470], z: 200, scale: 1.8, rx: 10, ry: 32, rz: -5 },
    { t: 18.6, at: [520, 420], to: [900, 540], z: 240, scale: 1.6, rx: 13, ry: 25, rz: -4 },
    { t: 19.45, at: [700, 440], to: [1020, 560], z: 40, scale: 1.05, rx: 6, ry: 12, rz: -1.5 },
    { t: UI.pullBack[1], at: [720, 450], to: [1130, 545], z: 0, scale: 0.78, rx: 3, ry: 5, rz: -0.5 },
    { t: UI.cut1, at: [720, 450], to: [860, 560], z: 0, scale: 0.80, rx: 5, ry: 11, rz: -1.2 },
  ]
  // 段内缓动：拉开用 inOutCubic，其余 inOutSine
  const camA = (t) => (t < UI.tilt[1] ? M.camAt(t, CAM_A.slice(0, 3), E.inOutCubic) : M.camAt(t, CAM_A.slice(2), E.inOutSine))

  function renderA(t) {
    rigA.style.transform = M.cam(camA(t), PERSP)
    win.style.setProperty('--phase', M.flowPhase(t, { base: 0.05, speed: 0.08 }))
    // 窗口淡显：只淡表面/描边/侧栏，字标始终清晰
    const a = seg(t, UI.winIn[0], UI.winIn[1] - UI.winIn[0], E.inOutSine)
    win.style.setProperty('--surface', `rgba(255,253,249,${(0.12 + 0.88 * a).toFixed(3)})`)
    win.style.setProperty('--edge-a', (a * a).toFixed(3))
    win.style.boxShadow = a < 1 ? `0 30px 90px rgba(120,80,45,${(0.09 * a).toFixed(3)})` : ''
    rail.style.opacity = seg(t, 17.05, 0.4).toFixed(3)
    M.applyPose(greet, M.floatIn(t, { t0: UI.greet, dur: 0.9, from: { y: 34, z: 0, rx: 0, o: 0, blur: 10 } }))
    M.applyPose(composerA, M.floatIn(t, { t0: UI.cards + 0.45, dur: 0.8, from: { y: 40, o: 0, blur: 6 } }))
    const poses = M.animateCards(t, cards, { inAt: UI.cards, stagger: 0.11, sweepAt: 18.75, lifts: LIFT,
      from: { y: 90, z: 60, rx: 16, ry: -6, o: 0, blur: 12, s: 0.96 } })
    M.depthOfField(cards, poses, { focus: 0, k: 6, max: 8 })
  }

  // ---------- B「一切，都在这里」铺满屏 ----------
  const sB = mkShot('B')
  const PH = '一切，都在这里'
  const FS = 118, GAP_Y = 168, NR = 13
  const unit = `${PH}\u3000\u3000`
  const boardB = h('div', { class: 'shot', style: { transformOrigin: '960px 540px' } }); sB.append(boardB)
  const rows = []
  for (let r = 0; r < NR; r++) {
    const k = r - (NR - 1) / 2
    const el = h('div', { class: 'row ' + (k === 0 ? 'ink' : 'flow'), style: { fontSize: FS + 'px', top: 540 + k * GAP_Y - FS / 2 + 'px' } }, unit.repeat(6))
    boardB.append(el); rows.push({ el, k })
  }
  let unitW = 0
  function renderB(t) {
    if (!unitW) { const m = h('span', { class: 'row', style: { fontSize: FS + 'px', position: 'absolute', visibility: 'hidden' } }, unit); root.append(m); unitW = m.offsetWidth; m.remove() }
    const u = t - UI.cut1
    const zk = seg(t, UI.zoomOut[0], UI.zoomOut[1] - UI.zoomOut[0], E.inOutCubic)
    boardB.style.transform = `scale(${mix(1.0, 0.5, zk) * (1 + 0.04 * u)})`
    for (const { el, k } of rows) {
      const dir = k % 2 === 0 ? 1 : -1
      // 中间一行居中「一切，都在这里」，其余行错开半个词、交替横移
      const base = 960 - unitW * 2 - (unitW - unitW * 0.0) / 2 + (Math.abs(k) % 2) * unitW * 0.5 + 40
      el.style.transform = `translateX(${(base + dir * (110 + Math.abs(k) * 25) * u).toFixed(1)}px)`
      const d = Math.abs(k)
      el.style.filter = d ? `blur(${Math.min(9, 0.8 + d * 1.5).toFixed(1)}px)` : ''
      el.style.opacity = d ? Math.max(0.5, 1 - d * 0.07).toFixed(2) : '1'
      if (d) el.style.backgroundPosition = `${((t * 260 + k * 170) % 1200).toFixed(1)}px 0`
    }
  }

  // ---------- C 海报环绕「你熟悉的每一个题材」 ----------
  const sC = mkShot('C')
  const pC = h('div', { class: 'persp', style: { perspective: '1300px' } }); sC.append(pC)
  const posters = POSTERS.map((src) => h('div', { class: 'poster' }, h('img', { src }))); posters.forEach((p) => pC.append(p))
  const wC = ['你熟悉的', '每一个', '题材'].map((s) => h('span', { class: 'w' }, s))
  const lineC = h('div', { class: 'center', style: { fontSize: '58px' } }, wC); pC.append(lineC)   // 放进同一 3D 空间：前面的海报挡字，后面的被字挡
  const JIT = [0.10, -0.25, 0.18, -0.08, 0.28, -0.18, 0.05, -0.3]   // 每张的高低 / 歪斜错落
  function renderC(t) {
    const u = t - UI.cut2
    const ring = seg(t, UI.ring[0], UI.ring[1] - UI.ring[0], E.outCubic)
    const fly = seg(t, UI.fly[0], UI.fly[1] - UI.fly[0], (k) => k * k * k)
    const R = mix(1700, 720, ring) + 900 * fly
    posters.forEach((el, i) => {
      const th = (i / 8) * Math.PI * 2 + 0.35 + 1.05 * u + 0.25 * (1 - ring)
      const x = R * Math.cos(th), zr = R * 0.72 * Math.sin(th)
      const y = R * 0.30 * Math.sin(th) + JIT[i] * 130
      const z = zr + 1150 * fly - 160
      const near = Math.max(0, z) / 600, far = Math.max(0, -z) / 900
      const s = 0.95 + 0.15 * (i % 3)
      el.style.transform = `translate3d(${(960 + x - 75).toFixed(1)}px, ${(540 + y - 100).toFixed(1)}px, ${z.toFixed(1)}px) rotateY(${(-Math.cos(th) * 14).toFixed(2)}deg) rotateZ(${(JIT[i] * 18).toFixed(2)}deg) scale(${s})`
      el.style.filter = `blur(${Math.min(12, near * 5 + far * 4).toFixed(2)}px)`
      el.style.opacity = clamp(u / 0.12).toFixed(3)
    })
    // 字：三段从不同方向收进来
    const from = [{ x: -120, y: 0 }, { x: 0, y: 46 }, { x: 110, y: -10 }]
    wC.forEach((el, i) => {
      const k = seg(t, UI.words[i], 0.32, E.outCubic), ko = seg(t, UI.words[i], 0.16, E.linear)
      el.style.transform = `translate(${(from[i].x * (1 - k)).toFixed(1)}px, ${(from[i].y * (1 - k)).toFixed(1)}px)`
      el.style.opacity = ko.toFixed(3); el.style.filter = k < 1 ? `blur(${(8 * (1 - k)).toFixed(2)}px)` : ''
    })
    const zs = 1 + 0.03 * u + 0.18 * fly
    lineC.style.transform = `translate(-50%, -50%) translateZ(0px) scale(${zs.toFixed(4)})`
  }

  // ---------- D 输入框大特写：逐字打 A0 ----------
  const sD = mkShot('D')
  sD.append(h('div', { class: 'surface' }))
  const comp = Composer({ text: '', placeholder: '', caret: true }); comp.classList.add('one')
  const camD = h('div', { class: 'shot', style: { transformOrigin: '0 0' } }, h('div', { style: { position: 'absolute', left: '640px', top: '462px' } }, comp))
  sD.append(camD)
  const chars = [...a0]
  let prefixW = null
  const TYPE_CPS = chars.length / (UI.type[1] - UI.type[0])
  const nTyped = (t) => clamp((t - UI.type[0]) * TYPE_CPS, 0, chars.length)
  function measureD() {
    prefixW = []
    for (let k = 0; k <= chars.length; k++) { comp.setText(chars.slice(0, k).join(''), true); prefixW.push(comp.firstChild.offsetWidth) }
  }
  const caretX = (n) => { const a = Math.floor(n), b = Math.min(chars.length, a + 1); return mix(prefixW[a], prefixW[b], n - a) }
  function renderD(t) {
    if (!prefixW) measureD()
    const n = nTyped(t)
    comp.setText(chars.slice(0, Math.floor(n)).join(''), M.caretOn(t, { typingUntil: UI.type[1] + 0.05, period: 0.5 }))
    comp.style.width = Math.max(1300, prefixW[chars.length] + 200) + 'px'
    // 镜头跟光标：光标在屏幕上约停在 x≈1240；用 0.25s 窗口平均让跟随柔和（纯函数）
    let acc = 0; for (let j = 0; j < 8; j++) acc += caretX(nTyped(t - j * 0.035))
    const cx = 640 + 60 + acc / 8
    const pan = Math.max(0, cx - 1240)
    const s = mix(1.0, 0.94, seg(t, UI.cut3, UI.cut4 - UI.cut3, E.inOutSine))
    camD.style.transform = `translate(${960 - 960 * s - pan * s}px, ${540 - 540 * s}px) scale(${s})`
  }

  // ---------- E 斜角结果镜 ----------
  const sE = mkShot('E')
  const gen = sweepable(GenCard({ src: ASSET.A0, grow: 0, label: '海报 · 4K', style: { width: '940px', height: '529px' } }))
  const ask = Ask({ text: a0 })
  const winE = Window({ active: 'image', three: true, children: [
    h('div', { class: 'hb-col', style: { top: '64px' } }, ask),
    h('div', { class: 'hb-col', style: { top: '196px', transformStyle: 'preserve-3d' } }, gen),
  ] })
  const pE = h('div', { class: 'persp', style: { perspective: '1700px' } }), rigE = h('div', { class: 'rig' }, winE); pE.append(rigE); sE.append(pE)
  const CAM_E = [
    { t: UI.cut4, at: [640, 330], to: [880, 520], z: 330, scale: 1.3, rx: 11, ry: 24, rz: -3.5 },
    { t: UI.cut5, at: [700, 430], to: [930, 600], z: 330, scale: 1.08, rx: 8, ry: 15, rz: -2.2 },
  ]
  function renderE(t) {
    rigE.style.transform = M.cam(M.camAt(t, CAM_E, E.inOutSine), 1700)
    M.applyPose(ask, M.floatIn(t, { t0: UI.cut4 - 0.3, dur: 0.6, from: { y: 16, o: 0.4, blur: 3 } }))
    gen.setGrow(M.grow(t, { t0: UI.grow[0], dur: UI.grow[1] }))
    M.applyPose(gen, M.addPose(M.floatIn(t, { t0: UI.cut4 - 0.15, dur: 0.75, from: { y: 50, z: 70, rx: 8, o: 0, blur: 10, s: 0.97 } }), { z: 40 }))
    M.setSweep(gen, M.sweep(t, { t0: UI.sweep, dur: 0.6 }))
  }

  // ---------- F「一句话，」→「就能动起来」 ----------
  const sF = mkShot('F')
  const f1 = h('span', { class: 'w' }, '一句'), f2 = h('span', { class: 'w flowtxt', style: { transformOrigin: '0 50%' } }, '话'), f3 = h('span', { class: 'w flowtxt' }, '，')
  const lineF1 = h('div', { class: 'center' }, f1, h('span', { class: 'w' }, f2, f3)); sF.append(lineF1)
  const g = ['就能', '动', '起', '来'].map((s) => h('span', { class: 'w' }, s))
  const gFlow = g.map((el) => { const c = h('span', { class: 'flowtxt', style: { position: 'absolute', left: 0, top: 0 } }, el.textContent); el.style.position = 'relative'; el.append(c); return c })
  const lineF2 = h('div', { class: 'center', style: { fontSize: '66px' } }, g); sF.append(lineF2)
  let gw = null
  function renderF(t) {
    // 第一句：大字 → 缩小 → 拖影甩出
    const sh = seg(t, UI.shrink, 0.1, E.inOutCubic)
    const big = 150, small = 66
    const fs = mix(big, small, sh) * (1 + 0.05 * seg(t, UI.cut5, 0.4, E.outCubic) * (1 - sh))
    lineF1.style.fontSize = fs.toFixed(2) + 'px'
    f2.parentNode.style.opacity = seg(t, UI.word2, 0.08, E.linear).toFixed(3)
    const bp = `${(-(t - UI.cut5) * 500).toFixed(1)}px 0`
    // 「话」像「mooore」一样被拉长：横向拉伸 + 加粗 + 彩色重影，最后加速甩出左边
    const sm = clamp((t - UI.smear[0]) / (UI.smear[1] - UI.smear[0]))
    const st = 1 + 9 * sm ** 1.6
    f2.style.transform = `scaleX(${st.toFixed(3)})`
    f2.style.backgroundSize = `${(1200 / st).toFixed(1)}px 100%`
    f2.style.backgroundPosition = `${(-(t - UI.cut5) * 500 / st).toFixed(1)}px 0`
    f3.style.backgroundPosition = bp
    f3.style.transform = `translateX(${((st - 1) * fs).toFixed(1)}px)`
    const exit = (st - 1) * fs * 0.5 + 60 * sm + 1700 * seg(t, UI.smear[1] - 0.3, 0.32, (k) => k * k * k)
    lineF1.style.transform = `translate(calc(-50% - ${exit.toFixed(1)}px), -50%)`
    lineF1.style.visibility = t < UI.smear[1] ? '' : 'hidden'
    const ink = clamp(sm * 2.5)
    f1.style.color = ink > 0 ? `rgb(${mix(58, 196, ink * 0.6).toFixed(0)},${mix(55, 92, ink * 0.6).toFixed(0)},${mix(51, 120, ink * 0.6).toFixed(0)})` : ''
    lineF1.style.filter = sm > 0 ? `drop-shadow(${(-6 * ink).toFixed(1)}px 0 0 rgba(224,103,75,${(0.55 * ink).toFixed(2)})) drop-shadow(${(5 * ink).toFixed(1)}px 0 0 rgba(110,140,220,${(0.5 * ink).toFixed(2)}))` : ''
    lineF1.style.fontWeight = String(Math.round(mix(350, 520, ink)))
    // 第二句：逐字出现，整行随长度重新居中
    if (!gw) gw = g.map((el) => el.offsetWidth)
    let W = 0, Wv = 0
    g.forEach((el, i) => {
      const k = seg(t, UI.line2[i], 0.22, E.outCubic)
      W += gw[i]; Wv += gw[i] * k
      el.style.opacity = seg(t, UI.line2[i], 0.1, E.linear).toFixed(3)
    })
    // 波浪扭动 + 彩色重影
    const wv = seg(t, UI.wave[0], UI.wave[1] - UI.wave[0], (k) => k * k)
    let x = 0
    g.forEach((el, i) => {
      const cx = x + gw[i] / 2 - Wv / 2; x += gw[i]
      const ph = cx * 0.012 - (t - UI.wave[0]) * 9
      const y = wv * 60 * Math.sin(ph), rot = wv * 26 * Math.cos(ph), sc = 1 + wv * 0.25 * Math.sin(ph + 1)
      el.style.transform = `translateY(${y.toFixed(2)}px) rotate(${rot.toFixed(2)}deg) scale(${sc.toFixed(3)})`
      el.style.textShadow = wv > 0 ? `${(-11 * wv).toFixed(1)}px ${(-3 * wv).toFixed(1)}px ${(4 * wv).toFixed(1)}px rgba(224,103,75,${(0.8 * wv).toFixed(2)}), ${(11 * wv).toFixed(1)}px ${(3 * wv).toFixed(1)}px ${(4 * wv).toFixed(1)}px rgba(110,140,220,${(0.8 * wv).toFixed(2)})` : ''
      const gk = i > 0 ? seg(t, UI.grad2, 0.3, E.inOutSine) : 0
      gFlow[i].style.opacity = gk.toFixed(3)
      el.style.color = gk > 0 ? `rgba(58,55,51,${(1 - gk).toFixed(3)})` : ''
      gFlow[i].style.backgroundPosition = `${(-(t - UI.grad2) * 400 - (cx + 300)).toFixed(1)}px 0`
    })
    lineF2.style.transform = `translate(${(-Wv / 2).toFixed(1)}px, -50%)`
    lineF2.style.visibility = t >= UI.line2[0] ? '' : 'hidden'
  }

  const SHOTS = [
    { k: 'A', t1: UI.cut1, r: renderA, note: true }, { k: 'B', t1: UI.cut2, r: renderB }, { k: 'C', t1: UI.cut3, r: renderC },
    { k: 'D', t1: UI.cut4, r: renderD, note: true }, { k: 'E', t1: UI.cut5, r: renderE, note: true }, { k: 'F', t1: Infinity, r: renderF },
  ]
  root.append(note)
  await Promise.all([...root.querySelectorAll('img')].map((i) => i.decode().catch(() => {})))
  await document.fonts.ready

  function hide() { root.style.display = 'none' }
  hide()
  function render(t) {
    bg.set(t, 1); draw(stage, bg.mesh)
    root.style.display = ''
    const cur = SHOTS.find((s) => t < s.t1)
    for (const s of SHOTS) shots[s.k].style.display = s === cur ? '' : 'none'
    note.style.display = cur.note ? '' : 'none'
    cur.r(t)
  }
  return { render, hide }
}
