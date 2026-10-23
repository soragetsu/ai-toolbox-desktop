// T6（46.10–64.0，参考片 But that's not all → Introducing → 下拉菜单 → 亮转暗 → 暗场卡片 reasoning / coding_ / and more）：
// 「还不止这些」→ 硬切大号「认识一下」→ 亮场窗口升起、下拉菜单选中「专家团」→ 镜头猛推 + 暗色从中心扩散
// → 墨主题窗口「专家团 ▾」发光标题、拉开到整窗、专家卡浮入 →「做方案」「出海报」→ 卡片排焦点 小管→小雅
// →「剪视频_」→ 阿剪（翻成成片）→「找客户」→ 阿拓 + 意向评论 →「还有更多」→ 交给 T7。
//
// 画法：文字镜头走 WebGL（lib/text.js 贴图 + 品牌渐变，与 T3/T7 同款）；界面镜头走 #ui DOM 层（ui/ 组件，矢量，2K 由 DPR 重绘）。
// 背景始终是 lib/bg.js（亮 / 墨），DOM 层不画底色。
import { draw } from '../lib/stage.js'
import { MORE as T } from '../lib/timing.js'
import { rasterText, textSprite, FONT_ZH } from '../lib/text.js'
import { clamp, lerp, inv, sstep, easeOutCubic, easeInOutCubic, easeInCubic } from '../lib/util.js'
import { h, preload, ASSET, Window, Greeting, Composer, ExpertMsg, Mark, FlipCard, Fog, sweepable, glowable } from '../ui/components.js'
import { ICONS } from '../ui/icons.js'
import * as M from '../ui/motion.js'

const INK = [0.094, 0.094, 0.106]
const PERSP = 1500

// ---------------- 文字（WebGL） ----------------
function makeLine(chars, { size, weight, light, grad = [], k }) {
  // 逐字精灵：按字宽排开，墨迹中心 / 基线换算到同一坐标；渐变按屏幕 x 连续
  const sp = [...chars].map((c) => {
    const s = textSprite(rasterText(c, { family: FONT_ZH, weight, size, k }))
    s.u.uLight.value = light ? 1 : 0
    if (light) s.u.uColor.value.setRGB(...INK)
    return s
  })
  let x = 0
  const orig = sp.map((s) => { const v = x; x += s.r.advance; return v })
  const W = x, base = -0.36 * size
  const isGrad = [...chars].map((_, i) => grad.includes(i))
  return {
    sp, W, size, isGrad,
    /** 画前 n 个字（默认全部）；o 透明度，s 缩放，(cx,cy) 整行中心；g 渐变强度，phase 流动相位，showX 从左往右显出的边界（屏幕 x） */
    draw(stage, { cx = 0, cy = 0, s = 1, o = 1, blur = 0, g = 1, phase = 0, gs = 1.2, glow = 0, showX = 1e5, soft = 30, n = sp.length } = {}) {
      for (let i = 0; i < n; i++) {
        const q = sp[i], r = q.r
        const ox = orig[i] - W / 2 + ((r.ink.x0 + r.ink.x1) / 2 - r.ox)
        const oy = base + (r.oy - (r.ink.y0 + r.ink.y1) / 2)
        q.place(cx + ox * s, cy + oy * s, s)
        q.u.uOpacity.value = o; q.u.uBlur.value = blur
        q.u.uGrad.value = isGrad[i] ? g : 0
        q.u.uGradScale.value = W * s * gs; q.u.uGradPhase.value = phase
        q.u.uGlow.value = isGrad[i] ? glow : glow * 0.25
        q.u.uShowX.value = showX; q.u.uShowSoft.value = soft
        if (o > 0.002) draw(stage, q.mesh)
      }
    },
    /** 第 n 个字左缘（行内坐标，相对行中心） */
    xAt: (n) => (n < sp.length ? orig[n] : W) - W / 2,
  }
}

// ---------------- 界面（DOM）样式：只在本场景用到的下拉菜单、标题、评论行 ----------------
const CSS = `
.t6 { position: absolute; inset: 0; }
.t6 .shot { position: absolute; inset: 0; }
.t6 .persp { position: absolute; inset: 0; transform-style: preserve-3d; perspective: ${PERSP}px; perspective-origin: 960px 540px; }
.t6 .rig { position: absolute; left: 0; top: 0; transform-origin: 0 0; transform-style: preserve-3d; }
.t6-hdr { position: absolute; left: 130px; top: 20px; display: flex; align-items: center; gap: 9px; font-size: 22px; font-weight: 350; color: var(--text-2); letter-spacing: .02em; white-space: nowrap; }
.t6-hdr .tri { width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-top: 6px solid currentColor; margin-top: 2px; }
.t6-hdr.glow .w { background: var(--grad-flow); background-size: 220% 100%; background-position: calc(var(--phase) * 100%) 0;
  -webkit-background-clip: text; background-clip: text; color: transparent; }
.t6-hdr.glow { color: var(--text); filter: drop-shadow(0 0 6px rgba(238,118,86,.55)) drop-shadow(0 0 16px rgba(141,176,220,.35)); }
.t6-menu { position: absolute; left: 120px; top: 64px; width: 430px; padding: 10px; box-sizing: border-box; border-radius: 20px; background: var(--card-hi);
  box-shadow: 0 2px 6px rgba(90,60,30,.05), 0 24px 60px rgba(120,80,45,.13), 0 0 30px rgba(238,118,86,.10); transform-origin: 30% 0; }
.t6-menu::before { content: ''; position: absolute; inset: 0; border-radius: 20px; padding: 1.2px; background: var(--grad-edge); opacity: .8;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; }
.t6-menu .hl { position: absolute; left: 10px; right: 10px; height: 62px; border-radius: 13px; background: rgba(224,103,75,.075); }
.t6-item { position: relative; height: 62px; display: flex; align-items: center; gap: 14px; padding: 0 16px; font-size: 20px; font-weight: 350; color: var(--text); }
.t6-item .ic { width: 26px; height: 26px; display: grid; place-items: center; flex: none; }
.t6-item .ic svg { width: 24px; height: 24px; display: block; }
.t6-item .sp { flex: 1; }
.t6-item .ok { width: 24px; height: 24px; color: var(--text-2); }
.t6-item .ok svg { width: 100%; height: 100%; display: block; }
.t6-item .pill { font-size: 15px; font-weight: 450; padding: 7px 14px; border-radius: 12px; color: var(--text); background: #fff; box-shadow: 0 1px 4px rgba(90,60,30,.10); position: relative; overflow: hidden; }
.t6-item .pill .f { position: absolute; inset: 0; background: var(--grad-flow); background-size: 200% 100%; }
.t6-item .pill span { position: relative; }
.t6-leads { display: flex; flex-direction: column; gap: 9px; margin-top: 16px; }
.t6-lead { display: flex; align-items: center; gap: 10px; font-size: 14.5px; font-weight: 350; color: var(--text); white-space: nowrap; }
.t6-lead .av { flex: none; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; font-size: 12.5px; font-weight: 450; color: #fff; }
.t6-lead .tx { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.t6-lead .tag { flex: none; font-size: 12px; padding: 3px 8px; border-radius: 9px; color: #F3A08A; background: rgba(224,103,75,.16); }
.t6 .dimmer { position: absolute; inset: 0; background: #0f0e12; }
.t6 .iris { position: absolute; border-radius: 50%; background: radial-gradient(closest-side, #121115 0%, #121115 82%, rgba(18,17,21,0) 100%); }
`
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.7 2.7L16.2 9.5"/></svg>'

export async function createMoreScene(stage, { bg }) {
  const scale = stage.scale
  const RK = 2 * Math.max(1, scale)
  const { t1, l1 } = await preload()

  // ---- 文字 ----
  const L = {
    notAll: makeLine('还不止这些', { size: 72, weight: 350, light: true, grad: [1, 2, 3, 4], k: RK }),
    intro: makeLine('认识一下', { size: 300, weight: 350, light: true, grad: [0, 1, 2, 3], k: Math.min(4, RK) }),
    w1: makeLine('做方案', { size: 80, weight: 400, light: false, grad: [1, 2], k: RK }),
    w2: makeLine('出海报', { size: 80, weight: 400, light: false, grad: [1, 2], k: RK }),
    w3: makeLine('剪视频', { size: 80, weight: 400, light: false, grad: [0, 1, 2], k: RK }),
    w4: makeLine('找客户', { size: 80, weight: 400, light: false, grad: [1, 2], k: RK }),
    more: makeLine('还有更多', { size: 80, weight: 400, light: false, grad: [2, 3], k: RK }),
  }
  const caret = makeLine('_', { size: 80, weight: 400, light: false, k: RK })

  // ---- 界面 DOM ----
  if (!document.getElementById('t6-css')) document.head.append(h('style', { id: 't6-css' }, CSS))
  const host = document.getElementById('ui') || document.body
  const root = h('div', { class: 't6', style: { display: 'none' } }); host.append(root)

  // 亮场：窗口 + 「通用助手 ▾」下拉菜单
  const hdrL = h('div', { class: 't6-hdr' }, h('span', { class: 'w' }, '通用助手'), h('span', { class: 'tri' }))
  const hl = h('div', { class: 'hl', style: { top: '10px' } })
  const ok1 = h('span', { class: 'ok', html: CHECK })
  const pillF = h('span', { class: 'f' })
  const pill = h('span', { class: 'pill' }, pillF, h('span', null, '4 位专家'))
  const item1 = h('div', { class: 't6-item' }, h('span', { class: 'ic' }, Mark('m', '#E0674B')), h('span', { class: 'sp' }, '通用助手'), ok1)
  const item2 = h('div', { class: 't6-item' }, h('span', { class: 'ic', html: ICONS.team, style: { color: '#B8432B' } }), h('span', { class: 'sp' }, '专家团'), pill)
  const menu = h('div', { class: 't6-menu' }, hl, item1, item2)
  const winL = Window({ children: [hdrL, menu] })
  const rigL = h('div', { class: 'rig' }, winL)
  const shotL = h('div', { class: 'shot hb-light' }, h('div', { class: 'persp' }, rigL), h('div', { class: 'hb-note' }, '画面经缩短与模拟'))
  item1.querySelector('.ic .m')?.style && Object.assign(item1.querySelector('.ic .m').style, { width: '22px', height: '22px', display: 'block' })
  const iris = h('div', { class: 'iris' })

  // 墨场：窗口 + 发光「专家团 ▾」+ 问候 + 专家卡一排 + 输入框
  const hdrK = h('div', { class: 't6-hdr glow' }, h('span', { class: 'w' }, '专家团'), h('span', { class: 'tri' }))
  const greet = Greeting({ size: 44 }); Object.assign(greet.style, { position: 'absolute', left: '63px', top: '92px' })
  const W = 290, H = 400, GAP = 26, ROW_X = (1364 - (4 * W + 3 * GAP)) / 2, ROW_Y = 262
  const first = (s) => { const p = s.split(/(?<=。)/); return (p[0].length <= 4 ? p[1] : p[0]).trim() }
  const bodies = t1.map((m) => first(m.text))
  const msgs = t1.map((m, i) => ExpertMsg({ m, body: bodies[i], imgs: i === 1 ? [ASSET.A4p, ASSET.A4l] : null, style: { width: W + 'px', height: H + 'px' } }))
  msgs[1].querySelector('.imgs').style.cssText = 'gap:10px'
  const yaImgs = [...msgs[1].querySelectorAll('.imgs img')]
  yaImgs.forEach((im, k) => { im.style.height = '128px'; im.style.width = k ? '128px' : '96px' })
  // 阿拓：意向评论（L1.json 原文，头像 = 纯色 + 首字）
  const pick = (n) => l1.find((x) => x.name === n)
  const leadRows = [['阿杰', '#C8664E'], ['林小满', '#7F95AD'], ['周周', '#B98A4E']].map(([n, c]) => {
    const r = pick(n)
    return h('div', { class: 't6-lead' }, h('span', { class: 'av', style: { background: c } }, r.avatarChar), h('span', { class: 'tx' }, r.text), h('span', { class: 'tag' }, '意向 ' + r.score))
  })
  msgs[3].append(h('div', { class: 't6-leads' }, leadRows))
  // 阿剪：翻转卡，背面是剪好的竖屏成片（中秋主视觉 + 播放条，同 T2 小样）
  const back = h('div', { class: 'hb-msg', style: { '--c': t1[2].color, padding: '0', overflow: 'hidden' } },
    h('img', { src: ASSET.A4p, style: { width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: '22px' } }),
    h('span', { class: 'hb-gen', style: { position: 'absolute', inset: 0, background: 'none', boxShadow: 'none', borderRadius: '22px' } },
      h('span', { class: 'label' }, '24 条竖屏 · 已导出')),
    h('span', { html: ICONS.play, style: { position: 'absolute', left: '18px', bottom: '18px', width: '40px', height: '40px', borderRadius: '50%',
      background: 'rgba(255,255,255,.85)', display: 'grid', placeItems: 'center', color: '#7a5a40' } }),
    h('span', { style: { position: 'absolute', left: '72px', right: '20px', bottom: '36px', height: '3px', borderRadius: '2px', background: 'rgba(255,255,255,.35)' } },
      h('span', { style: { display: 'block', width: '38%', height: '100%', borderRadius: '2px', background: 'var(--c)' } })))
  back.querySelectorAll('svg').forEach((s) => { s.style.cssText = 'width:15px;height:15px' })
  const jian = FlipCard({ front: msgs[2], back, style: { width: W + 'px', height: H + 'px', borderRadius: '22px', '--c': t1[2].color } })
  msgs[2].style.width = msgs[2].style.height = ''
  const cards = [msgs[0], msgs[1], jian, msgs[3]].map((el) => glowable(sweepable(el)))
  cards.forEach((el, i) => Object.assign(el.style, { position: 'absolute', left: ROW_X + i * (W + GAP) + 'px', top: ROW_Y + 'px' }))
  const row = h('div', { style: { position: 'absolute', inset: 0, transformStyle: 'preserve-3d' } }, cards)
  const comp = h('div', { class: 'hb-col', style: { bottom: '52px' } }, Composer({ placeholder: '交给专家团…' }))
  const winK = Window({ active: 'team', three: true, children: [hdrK, greet, row, comp] })
  const rigK = h('div', { class: 'rig' }, winK)
  const fog = Fog([{ x: 600, y: 250, r: 560, a: .07 }, { x: 1550, y: 850, r: 620, a: .05 }, { x: 150, y: 950, r: 420, a: .05 }])
  const dimmer = h('div', { class: 'dimmer' })
  const shotK = h('div', { class: 'shot hb-ink' }, h('div', { class: 'persp' }, rigK), fog, h('div', { class: 'hb-note ink' }, '画面经缩短与模拟'), dimmer)
  root.append(shotL, shotK, iris)
  await Promise.all([...root.querySelectorAll('img')].map((i) => i.decode().catch(() => {})))
  await document.fonts.ready

  // ---- 镜头 ----
  const MENU = [76 + 120 + 215, 64 + 72]            // 菜单中心（窗口坐标）
  const ITEM2 = [76 + 120 + 150, 64 + 10 + 62 + 31]  // 「专家团」一项
  const HDR = [76 + 130 + 46, 35]
  const CAM_L = [
    { t: T.win[0], at: MENU, to: [880, 1180], scale: 2.0, rx: 16, ry: 12, rz: -1 },
    { t: T.win[1], at: MENU, to: [900, 560], scale: 2.05, rx: 7, ry: 6, rz: -1 },
    { t: T.push[0], at: MENU, to: [930, 545], scale: 2.15, rx: 5, ry: 5, rz: -1 },
  ]
  const CAM_K = [
    { t: T.cutDark, at: HDR, to: [520, 520], z: 0, scale: 3.3, rx: 12, ry: 30, rz: -4 },
    { t: T.pull[0], at: HDR, to: [760, 470], z: 0, scale: 3.0, rx: 9, ry: 22, rz: -3 },
    { t: T.pull[1], at: [720, 450], to: [960, 548], z: 0, scale: 0.98, rx: 5, ry: -5, rz: 0 },
    { t: T.w1, at: [720, 450], to: [960, 548], z: 0, scale: 1.01, rx: 5, ry: -8, rz: 0 },
  ]
  const cx = (f) => 76 + ROW_X + W / 2 + f * (W + GAP)
  const FOCUS = [
    { t: T.w1, f: 1.5 },
    { t: T.shot1, f: -0.1 }, { t: T.shot1 + 0.4, f: 0 }, { t: T.shot1 + 0.9, f: 1 },
    { t: T.shot2, f: 1.88 }, { t: T.shot2 + 0.45, f: 2 },
    { t: T.shot3, f: 2.82 }, { t: T.shot3 + 0.6, f: 3 },
  ]
  // 近景三镜：各自机位微变 + 镜头缓推
  const close = (t) => {
    const s = t < T.w3 ? { t0: T.shot1, t1: T.w3, ry: -22, rx: 7, rz: -5, z: [380, 420], to: [1010, 610], dx: -70 }
      : t < T.w4 ? { t0: T.shot2, t1: T.w4, ry: -19, rx: 6, rz: -4, z: [360, 410], to: [980, 600], dx: -60 }
        : { t0: T.shot3, t1: T.more, ry: -16, rx: 6, rz: -4, z: [330, 250], to: [900, 600], dx: -40 }
    const k = M.E.inOutSine(inv(s.t0, s.t1, t))
    return { to: [s.to[0] + s.dx * k, s.to[1]], z: lerp(s.z[0], s.z[1], k), scale: 1.16, rx: s.rx, ry: s.ry, rz: s.rz }
  }

  function renderLight(t) {
    shotL.style.display = ''
    let c = M.camAt(t, CAM_L, M.E.outCubic)
    if (t > T.push[0]) {
      const k = easeInCubic(inv(T.push[0], T.push[1], t))
      c = { ...c, at: [lerp(MENU[0], ITEM2[0], k), lerp(MENU[1], ITEM2[1], k)], to: [lerp(930, 960, k), lerp(545, 540, k)], scale: Math.exp(lerp(Math.log(2.15), Math.log(6.5), k)), rx: lerp(5, 0, k), ry: lerp(5, 0, k) }
    }
    rigL.style.transform = M.cam(c, PERSP)
    winL.style.setProperty('--phase', M.flowPhase(t, { base: 0.1, speed: 0.1 }))
    // 菜单展开：从标题下方长出来，两项依次浮现
    const km = M.seg(t, T.menu[0], T.menu[1] - T.menu[0], M.E.outCubic)
    menu.style.transform = `translateY(${(1 - km) * -14}px) scaleY(${lerp(0.55, 1, km)})`
    menu.style.opacity = clamp(km * 1.6).toFixed(3)
    M.stepIn(t, [item1, item2], { t0: T.menu[0] + 0.08, stagger: 0.12, dur: 0.35, dy: -8, blur: 5 })
    // 选中「专家团」：高亮块滑下去，对勾淡出，「4 位专家」填上渐变
    const kp = M.seg(t, T.pick[0], T.pick[1] - T.pick[0], M.E.inOutCubic)
    hl.style.top = 10 + 62 * kp + 'px'
    ok1.style.opacity = (1 - kp).toFixed(3)
    pillF.style.opacity = kp.toFixed(3); pill.style.color = kp > 0.5 ? '#fff' : ''
    pillF.style.backgroundPosition = `${M.flowPhase(t, { base: 0.2, speed: 0.15 }) * 100}% 0`
    item2.style.fontWeight = kp > 0.5 ? '450' : '350'
    // 暗色从中心扩散
    if (t > T.iris[0]) {
      const r = lerp(0, 2300, easeInCubic(inv(T.iris[0], T.iris[1], t)))
      const b = item2.querySelector('.ic').getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2
      Object.assign(iris.style, { display: '', left: cx - r + 'px', top: cy - r + 'px', width: 2 * r + 'px', height: 2 * r + 'px' })
    }
  }

  function renderInk(t) {
    shotK.style.display = ''
    const ov = t < T.w1
    const fa = ov ? 0 : 1
    let c
    if (ov) c = M.camAt(t, CAM_K, M.E.inOutCubic)
    else { const f = M.focusTrack(t, FOCUS); c = { at: [cx(f), 440], ...close(t) } }
    rigK.style.transform = M.cam(c, PERSP)
    winK.style.setProperty('--phase', M.flowPhase(t, { base: 0.15, speed: 0.12 }))
    // 标题：从左往右显出 + 辉光
    const kh = M.seg(t, T.title[0], T.title[1] - T.title[0], M.E.inOutSine)
    hdrK.style.clipPath = ov ? `inset(-30px ${(1 - kh) * 100}% -30px -30px)` : ''
    hdrK.style.transform = 'translateZ(6px)'
    // 问候语、输入框
    const kg = M.seg(t, T.greet, 0.5)
    M.applyPose(greet, { ...M.POSE0, z: 4, y: 16 * (1 - kg), o: kg, blur: (1 - kg) * 8 + (ov ? 0 : 2.5) })
    M.applyPose(comp, { ...M.POSE0, z: 4, o: M.seg(t, T.cards + 0.3, 0.5), blur: ov ? 0 : 4 })
    // 卡片
    const f = M.focusTrack(t, FOCUS)
    const fl = M.flip(t, { t0: T.shot2 + 0.5, dur: 0.75 })
    const poses = cards.map((el, i) => {
      const tr = M.trackPose(i, f, { lift: 130, scale: 1.05, dim: 0.42, blur: 4, spread: 30, turn: 8 })
      const p = M.addPose(M.floatIn(t, { t0: T.cards, i, stagger: 0.1, dur: 0.85, from: { x: 140, y: 40, z: 40, ry: -18, o: 0, blur: 10, s: 0.97 } }),
        M.drift(t, { i, depth: 1, amp: 4, tilt: 0.8 }), { z: 40 }, M.mixPose(M.POSE0, tr.pose, fa),
        i === 2 ? { ry: fl.ry, z: 30 * Math.sin(Math.PI * fl.k) } : null)
      M.applyPose(el, p)
      M.setGlow(el, tr.k * fa)
      return p
    })
    // 焦点卡到达时：描边光扫；小雅两张图由虚到实；阿拓评论行逐条浮现
    const arrive = [T.shot1 + 0.05, T.shot1 + 0.75, T.shot2 + 0.1, T.shot3 + 0.35]
    cards.forEach((el, i) => M.setSweep(el, ov ? M.sweep(t, { t0: T.cards + 0.7, i, dur: 0.9 }) : M.sweep(t, { t0: arrive[i], dur: 0.8 })))
    if (ov) { yaImgs.forEach((im) => M.applyPose(im, M.POSE0)); leadRows.forEach((r) => M.applyPose(r, M.POSE0)) }
    else {
      M.stepIn(t, yaImgs, { t0: T.shot1 + 0.62, stagger: 0.12, dur: 0.45, dy: 10, blur: 10 })
      M.stepIn(t, leadRows, { t0: arrive[3], stagger: 0.16, dur: 0.45, dy: 12, blur: 6 })
    }
    M.applyFlip(jian, fl)
    if (!ov) M.depthOfField(cards, poses, { focus: f, k: 6, max: 8 })
    // 明暗：亮场切暗后整体由暗渐亮；第三镜从暗处亮起，结尾退暗
    let d = 0
    if (ov) d = 0.6 * (1 - sstep(T.cutDark, T.cutDark + 0.5, t))
    else if (t > T.shot3) d = 0.55 * (1 - sstep(T.shot3, T.shot3 + 1.0, t)) + 0.75 * sstep(T.dim[0], T.dim[1], t)
    dimmer.style.opacity = d.toFixed(3)
  }

  function render(t) {
    // —— 背景 ——
    const light = t < T.cutDark
    bg.set(t, light ? 1 : 0); draw(stage, bg.mesh)
    root.style.display = 'none'; shotL.style.display = shotK.style.display = iris.style.display = 'none'
    // —— 1. 还不止这些（46.10–48.067）——
    if (t < T.cutIntro) {
      const L1 = L.notAll
      const a0 = sstep(T.notAll[0], T.notAll[0] + 0.12, t)
      const show = lerp(-L1.W / 2 + L1.xAt(1) + L1.W / 2 - 10, L1.W / 2 + 40, easeOutCubic(inv(T.notAll[1], T.notAll[2], t)))
      const s = lerp(1, 1.03, inv(T.t0, T.cutIntro, t))
      const g = 1 - sstep(T.ink1[0], T.ink1[1], t)
      // 「还」先出，「不止这些」从左往右显出
      L1.draw(stage, { s, o: a0, blur: 1.6 * (1 - sstep(T.notAll[0], T.notAll[0] + 0.16, t)), g, phase: -(t - 46.4) * 0.8, showX: t < T.notAll[1] ? L1.xAt(1) * s : show * s, soft: 26 })
      return
    }
    // —— 2. 认识一下 → 亮场下拉菜单 → 暗色扩散（48.067–50.667）——
    if (t < T.cutDark) {
      if (t < T.introUp[1] + 0.05) {
        const k1 = easeOutCubic(inv(T.cutIntro, T.cutIntro + 0.4, t))
        const ku = easeInOutCubic(inv(T.introUp[0], T.introUp[1], t))
        const s = lerp(1.0, 0.7, k1) * lerp(1, 0.94, inv(T.cutIntro + 0.4, T.introUp[0], t)) * lerp(1, 0.55, ku)
        const g = sstep(T.cutIntro + 0.05, T.cutIntro + 0.3, t) * (1 - 0.7 * ku)
        L.intro.draw(stage, { s, cy: lerp(10, 300, ku), o: 1 - sstep(T.introUp[1] - 0.15, T.introUp[1] + 0.05, t),
          blur: 3.2 * (1 - sstep(T.cutIntro, T.cutIntro + 0.28, t)) + 1.5 * ku, g, phase: -(t - 48) * 0.35, gs: 1.1 })
      }
      if (t >= T.win[0]) { root.style.display = ''; renderLight(t) }
      return
    }
    // —— 3. 墨主题：标题 → 整窗 → 卡片（50.667–54.70）——
    if (t < T.w1) { root.style.display = ''; renderInk(t); return }
    // —— 4. 文字与卡片近景交替（54.70–64.0）——
    const word = (line, t0, t1, { phase0 = 0, n, glow = 0, inBlur = 2.4, s0 = 1.0, s1 = 0.985 } = {}) => {
      const a = sstep(t0, t0 + 0.14, t) * (1 - sstep(t1 - 0.12, t1, t))
      const s = lerp(s0, s1, easeOutCubic(inv(t0, t1, t)))
      const g = 1 - sstep(t0 + 0.45, t1 - 0.05, t)
      line.draw(stage, { s, o: a, blur: inBlur * (1 - sstep(t0, t0 + 0.18, t)), g, phase: -(t - t0) * 0.9 + phase0, n, glow })
      return s
    }
    if (t < T.w2) { word(L.w1, T.w1, T.w2 + 0.06, { s0: 1.04, inBlur: 3.5 }); return }
    if (t < T.shot1) { word(L.w2, T.w2 - 0.04, T.shot1, { phase0: 0.3 }); return }
    if (t < T.w3 || (t >= T.shot2 && t < T.w4) || (t >= T.shot3 && t < T.more)) { root.style.display = ''; renderInk(t); return }
    if (t < T.shot2) {
      // 「剪视频_」逐字打出（参考 coding _：58.0 起每 0.1s 一个字母，光标闪）
      const n = clamp(Math.floor((t - T.w3 - 0.03) / 0.13) + 1, 0, 3)
      const a = 1 - sstep(T.shot2 - 0.1, T.shot2, t)
      L.w3.draw(stage, { o: a, g: 1 - sstep(T.w3 + 0.5, T.w3 + 1.0, t), phase: -(t - T.w3) * 0.9, n })
      const on = t < T.w3 + 0.5 || ((t - T.w3 - 0.5) % 0.5) < 0.3
      if (on) caret.draw(stage, { cx: L.w3.xAt(n) + 0.62 * 80 * 0.5 + 8, o: a * 0.9 })
      return
    }
    if (t < T.shot3) { word(L.w4, T.w4, T.shot3, { s0: 1.12, s1: 1.0, glow: 0.9, phase0: 0.15 }); return }
    // 「还有更多」：淡入 + 辉光，交给 T7
    word(L.more, T.more, T.end + 0.2, { s0: 1.0, s1: 0.98, glow: 0.8, inBlur: 3 })
  }

  return { t0: T.t0, t1: T.end, s: { render, hide: () => { root.style.display = 'none' } } }
}
