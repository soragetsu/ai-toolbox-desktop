// 3 张调性静帧：?s=1 亮场工作台 / ?s=2 生图 / ?s=3 暗场专家团
// window.__ready 置 true 后可截图；window.__dof 给后期景深用（1920 坐标系）
import { h, preload, ASSET, Backdrop, Window, HomeScreen, Greeting, Composer, GenCard, ExpertMsg, ExpertAvatar } from './components.js'

const q = new URLSearchParams(location.search)
const S = Number(q.get('s') || 1)
const stage = document.getElementById('stage')

// 镜头：把窗口里的点 at=[x,y] 放到屏幕 to=[x,y]，深度 z（>0 靠近镜头），再绕该点转 rx/ry/rz（度）
function cam({ at, to, z = 0, rx = 0, ry = 0, rz = 0, scale = 1, persp }) {
  const o = [960, 540], f = (persp - z) / persp
  const s = [o[0] + (to[0] - o[0]) * f, o[1] + (to[1] - o[1]) * f]
  return `translate3d(${s[0]}px, ${s[1]}px, ${z}px) rotateZ(${rz}deg) rotateX(${rx}deg) rotateY(${ry}deg) scale(${scale}) translate(${-at[0]}px, ${-at[1]}px)`
}

function rig(theme, win, { persp, origin = '0 0', tf, view }) {
  if (view) tf = cam({ ...view, persp })
  stage.className = theme === 'ink' ? 'hb-ink' : 'hb-light'
  stage.append(Backdrop(theme))
  const p = h('div', { class: 'persp', style: { perspective: persp + 'px', perspectiveOrigin: '960px 540px' } })
  const r = h('div', { class: 'rig', style: { transformOrigin: origin, transform: tf } }, win)
  p.append(r); stage.append(p)
  stage.append(h('div', { class: 'hb-note' + (theme === 'ink' ? ' ink' : '') }, '画面经缩短与模拟'))
}

const scenes = {
  // 1 亮场工作台：大斜角，左侧近、右侧远，焦点在第一张卡片和问候语左半
  1: ({ l1 }) => {
    rig('light', HomeScreen({ l1, phase: 0.08 }), { persp: 1500, origin: '0 0',
      view: { at: [399, 470], to: [620, 620], z: 420, scale: 1.75, rx: 12, ry: 34, rz: -3 } })
    return { fx: 560, fy: 620, n: [1, -0.25], r: 220, kf: 0.008, kn: 0.004, rp: 420, kp: 0.006, max: 9 }
  },
  // 2 生图：输入框里是 A0 原句，上方结果卡里 A0 正在生成
  2: ({ a0 }) => {
    const win = Window({ active: 'image', style: { '--phase': 0.3 }, children: [
      h('div', { class: 'hb-col', style: { top: '96px' } },
        GenCard({ src: ASSET.A0, progress: 0.74, style: { width: '760px', height: '428px' } })),
      h('div', { class: 'hb-col', style: { top: '600px' } }, Composer({ text: a0, caret: true })),
    ] })
    rig('light', win, { persp: 1700, origin: '0 0',
      view: { at: [330, 640], to: [380, 860], z: 400, scale: 1.3, rx: 10, ry: 22, rz: -3 } })
    return { fx: 620, fy: 860, n: [1, -0.35], r: 460, kf: 0.007, kn: 0.004, rp: 300, kp: 0.007, max: 8 }
  },
  // 3 暗场专家团：墨主题，T1 节选，近处阿剪那条正在输出
  3: ({ t1 }) => {
    const [guan, ya, jian] = t1
    const cut = jian.text.indexOf('每条')
    const win = Window({ active: 'team', style: { '--phase': 0.5 }, children: [
      h('div', { class: 'hb-col', style: { top: '40px', display: 'flex', alignItems: 'center', gap: '14px' } },
        h('span', { style: { fontSize: '17px', fontWeight: 350, color: 'var(--text-2)' } }, '专家团'),
        h('span', { style: { display: 'flex', gap: '6px' } }, t1.map((m) => ExpertAvatar(m.color)))),
      h('div', { class: 'hb-col', style: { top: '120px', display: 'flex', flexDirection: 'column', gap: '18px' } },
        ExpertMsg({ m: guan }),
        ExpertMsg({ m: ya, imgs: [ASSET.A4p, ASSET.A4l] }),
        ExpertMsg({ m: jian, accent: true, body: [jian.text.slice(0, cut), h('span', { class: 'dim' }, jian.text.slice(cut, cut + 6)), h('span', { class: 'caret', style: { display: 'inline-block', width: '2px', height: '1.1em', verticalAlign: '-0.18em', marginLeft: '3px', background: jian.color } })] })),
    ] })
    rig('ink', win, { persp: 1400, origin: '0 0',
      view: { at: [470, 560], to: [600, 700], z: 360, scale: 1.12, rx: -10, ry: 28, rz: 5 } })
    return { fx: 620, fy: 760, n: [1, 0.3], r: 380, kf: 0.008, kn: 0.004, rp: 320, kp: 0.007, max: 9 }
  },
}

const data = await preload()
window.__dof = scenes[S](data)
await Promise.all([...document.images].map((i) => i.decode().catch(() => {})))
await document.fonts.ready
if (q.has('note')) document.body.classList.add('note-only')
window.__ready = true
