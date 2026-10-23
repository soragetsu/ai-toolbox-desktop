// 调性静帧：?s=1 亮场工作台 / 2a 输入框特写打字 / 2b 海报长出来 / 3 暗场专家团
// window.__ready 置 true 后可截图；window.__dof 给后期景深用（1920 坐标系）
import { h, preload, ASSET, Backdrop, Window, HomeScreen, Composer, GenCard, Ask, ExpertMsg, ExpertAvatar, Fog, sweepable } from './components.js'
import { cam, applyPose, setSweep, typeOn } from './motion.js'

const q = new URLSearchParams(location.search)
const S = q.get('s') || '1'
const stage = document.getElementById('stage')

function rig(theme, win, { persp, view, fog }) {
  stage.className = theme === 'ink' ? 'hb-ink' : 'hb-light'
  stage.append(Backdrop(theme))
  const p = h('div', { class: 'persp', style: { perspective: persp + 'px', perspectiveOrigin: '960px 540px' } })
  p.append(h('div', { class: 'rig', style: { transformOrigin: '0 0', transform: cam(view, persp) } }, win)); stage.append(p)
  if (fog) stage.append(Fog(fog))
  stage.append(h('div', { class: 'hb-note' + (theme === 'ink' ? ' ink' : '') }, '画面经缩短与模拟'))
}
const firstSentence = (s) => { const parts = s.split(/(?<=。)/); return (parts[0].length <= 4 ? parts[1] : parts[0]).trim() }

const scenes = {
  // 1 亮场工作台：大斜角；后两张卡抬离窗口平面、拉近焦点；第一张卡描边光扫
  '1': ({ l1 }) => {
    const win = HomeScreen({ l1, phase: 0.22, three: true })
    const cards = [...win.querySelectorAll('.hb-card')].map(sweepable)
    applyPose(cards[2], { x: -10, z: 90, s: 1, o: 1, y: 0, rx: 0, ry: 0, rz: 0, blur: 0 })
    applyPose(cards[3], { x: -24, z: 170, s: 1, o: 1, y: 0, rx: 0, ry: 0, rz: 0, blur: 0 })
    setSweep(cards[0], 0.62); setSweep(cards[1], 0.35)
    rig('light', win, { persp: 1500, view: { at: [399, 470], to: [620, 620], z: 420, scale: 1.75, rx: 12, ry: 34, rz: -3 } })
    return { fx: 600, fy: 620, n: [1, -0.25], r: 300, kf: 0.006, kn: 0.004, rp: 440, kp: 0.006, max: 8 }
  },
  // 2a 输入框大特写：A0 提示词逐字打出（停在约 2/3 处）
  '2a': ({ a0 }) => {
    const typed = typeOn(3.2, { t0: 0, text: a0, cps: 16 })
    const win = Window({ active: 'image', three: true, children: [
      h('div', { style: { position: 'absolute', left: '60px', top: '330px', width: '1240px' } }, Composer({ text: typed, caret: true, xl: true })),
    ] })
    rig('light', win, { persp: 1600, view: { at: [136, 420], to: [250, 520], z: 300, scale: 1.3, rx: 6, ry: 16, rz: -2 } })
    return { fx: 560, fy: 540, n: [1, -0.2], r: 520, kf: 0.006, kn: 0.004, rp: 300, kp: 0.008, max: 8 }
  },
  // 2b 结果：海报由虚到实「长」出来（grow≈0.36），上方是提问
  '2b': ({ a0 }) => {
    const win = Window({ active: 'image', three: true, children: [
      h('div', { class: 'hb-col', style: { top: '64px' } }, Ask({ text: a0 })),
      h('div', { class: 'hb-col', style: { top: '196px' } }, GenCard({ src: ASSET.A0, grow: 0.36, style: { width: '940px', height: '529px' } })),
    ] })
    rig('light', win, { persp: 1700, view: { at: [700, 420], to: [840, 620], z: 340, scale: 1.12, rx: 9, ry: 18, rz: -3 } })
    return { fx: 900, fy: 560, n: [1, -0.3], r: 520, kf: 0.006, kn: 0.004, rp: 420, kp: 0.006, max: 8 }
  },
  // 3 暗场专家团：只看清近处小雅这张大卡（带两张月饼图），其余焦外；每条只留一句；淡雾
  '3': ({ t1 }) => {
    const [guan, ya, jian] = t1
    const msgs = [
      ExpertMsg({ m: guan, body: firstSentence(guan.text) }),
      sweepable(ExpertMsg({ m: ya, body: firstSentence(ya.text), imgs: [ASSET.A4p, ASSET.A4l], accent: true })),
      ExpertMsg({ m: jian, body: firstSentence(jian.text) }),
    ]
    const win = Window({ active: 'team', three: true, style: { '--phase': 0.5 }, children: [
      h('div', { class: 'hb-col', style: { top: '40px', display: 'flex', alignItems: 'center', gap: '14px' } },
        h('span', { style: { fontSize: '17px', fontWeight: 350, color: 'var(--text-2)' } }, '专家团'),
        h('span', { style: { display: 'flex', gap: '6px' } }, t1.map((m) => ExpertAvatar(m.color)))),
      h('div', { class: 'hb-col', style: { top: '120px', display: 'flex', flexDirection: 'column', gap: '22px', transformStyle: 'preserve-3d' } }, msgs),
    ] })
    applyPose(msgs[0], { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, s: 1, o: 0.75, blur: 5 })
    applyPose(msgs[1], { x: 30, y: 0, z: 150, rx: 0, ry: 0, rz: 0, s: 1.04, o: 1, blur: 0 })
    applyPose(msgs[2], { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, s: 1, o: 0.7, blur: 6 })
    setSweep(msgs[1], 0.4)
    rig('ink', win, { persp: 1400, fog: [{ x: 600, y: 250, r: 560, a: .09 }, { x: 1550, y: 850, r: 620, a: .07 }, { x: 150, y: 950, r: 420, a: .06 }],
      view: { at: [470, 420], to: [820, 540], z: 340, scale: 1.18, rx: -10, ry: 26, rz: 5 } })
    return { fx: 760, fy: 560, n: [1, 0.3], r: 420, kf: 0.007, kn: 0.004, rp: 360, kp: 0.007, max: 9 }
  },
}

const data = await preload()
window.__dof = scenes[S](data)
await Promise.all([...document.images].map((i) => i.decode().catch(() => {})))
await document.fonts.ready
if (q.has('note')) document.body.classList.add('note-only')
window.__ready = true
