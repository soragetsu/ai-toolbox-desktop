// S5 · 31.19 → 37.88s　一支 AI 团队（PLAN-v2 §5）
// 墨色背景；U5 专家团界面做成悬浮玻璃屏，斜放，铝边，主光从右上打来。
// 屏幕上真实的 T1 对话一段一段出现（截图里对话区按段「被照亮」，未出现的部分压暗）；
// 每位专家接手时，屏幕前方浮出一个风车小标作为他的头像，用专家原有的颜色（T1[i].color）。
// 镜头绕玻璃屏慢慢环绕 10°，焦点从提问移到最后的方案。文案「一支 AI 团队，随叫随到。」
import * as THREE from 'three'
import { beat, bar, B, io, ox, prog, lerp, clamp } from '../lib/timeline.js'
import { baseScene, focusDist } from '../lib/scene-base.js'
import { makeRig, upperRight45 } from '../lib/lights.js'
import * as M from '../lib/materials.js'
import { glassScreen, ground } from '../lib/objects.js'
import { makeWindmill } from '../lib/windmill.js'
import { caption } from '../lib/captions.js'
import { CONFIG } from '../lib/config.js'
import { ScreenCanvas } from '../lib/compose.js'
import * as A from '../lib/assets.js'

const SW = 3.6                 // 屏宽
const CENTER = new THREE.Vector3(0, 1.45, 0)
const Q0 = beat(56.5)          // 提问出现

const S = {
  name: 'S5 AI 团队', start: bar(14), end: bar(17),
  async setup(ctx) {
    const { scene, camera } = baseScene(ctx, { bg: 0x000000, mm: 50, near: 0.3, far: 60 })
    this.scene = scene; this.camera = camera
    scene.add(ground({ color: 0x070708, envI: 0.04, rough: 0.8 }))

    // 截图合成：U5_top（前半段）+ U5（后半段）拼成一条对话带，在聊天区里随对话推进逐段出现并滚动
    this.sc = await ScreenCanvas.load('U5_top.png', A.getTexMax())
    this.bmB = this.sc ? await A.image('U5.png', { max: A.getTexMax() }) : null
    if (this.sc) {
      const c = CONFIG.s5
      this.viewPatch = this.sc.bgPatch(c.view, c.sampleL, c.sampleR)
    }
    this.screen = glassScreen(this.sc ? this.sc.tex : null, { width: SW })
    if (this.sc && this.screen.userData.screenMat) this.sc.users.push(this.screen.userData.screenMat.emissiveMap)
    this.lastKey = ''
    this.screen.position.copy(CENTER)
    this.screen.rotation.set(-0.06, -0.38, 0)
    scene.add(this.screen)
    const { w, h } = this.screen.userData
    const cs = M.contactShadow(w * 0.9, 0.8, 0.6)
    cs.rotation.x = -Math.PI / 2; cs.rotation.z = 0.38
    cs.position.set(0, 0.003, 0.1)
    scene.add(cs)

    // T1：[{ expert, color, text }]
    this.t1 = (await A.json('T1.json')) || []
    if (!this.t1.length) A.warn('T1.json（没有对话：不出头像，屏幕不做逐段揭示）')
    const n = this.t1.length
    // 节奏：提问 → 每位专家（对齐到拍点，整段 ≤ 9 拍）
    const step = n ? Math.max(1.5, Math.min(2.5, 9 / n)) : 2
    this.stages = [Q0, ...this.t1.map((_, i) => beat(58 + Math.round(i * step * 2) / 2))]

    // 风车小标：每位专家一个，颜色取自 T1
    this.avatars = []
    for (let i = 0; i < n; i++) {
      const col = new THREE.Color(this.t1[i].color || '#F2EDE4')
      const mat = new THREE.MeshPhysicalMaterial({ color: col, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1, envMapIntensity: 0.4 })
      const wm = await makeWindmill(mat, { size: 0.26, whole: true })
      if (!wm) break
      const holder = new THREE.Group()
      holder.add(wm)
      this.screen.add(holder)
      this.avatars.push(holder)
    }

    this.rig = makeRig(scene, {
      target: CENTER,
      key: { pos: upperRight45(CENTER, 6.5, 0.7), w: 5, h: 5, intensity: 3.2 },
      rim: { pos: new THREE.Vector3(-3.6, 1.6, -2.8), w: 0.35, h: 4, intensity: 28 },
      fill: { intensity: 0.05 },
      shadow: { extent: 5, intensity: 0.5 },
    })
    this.cap = caption(ctx.layer, { x: 960, y: 1000, align: 'center', valign: 'bottom', size: 72, cls: 'zh', html: '一支 AI 团队，随叫随到。', t: beat(60) })
  },

  /** 重画聊天区：reveal = 已出现到对话带的哪里，scroll = 对话带向上滚了多少（单位都是截图高度） */
  drawChat(reveal, scroll) {
    if (!this.sc || !this.bmB) return
    const key = reveal.toFixed(4) + '|' + scroll.toFixed(4)
    if (key === this.lastKey) return
    this.lastKey = key
    const c = CONFIG.s5, sc = this.sc, g = sc.g, H = sc.H
    const [x0, y0, x1, y1] = sc.px(c.view)
    sc.reset()
    g.drawImage(this.viewPatch.canvas, this.viewPatch.x, this.viewPatch.y)
    g.save()
    g.beginPath(); g.rect(x0, y0, x1 - x0, Math.max(0, Math.min(y1 - y0, (reveal - scroll) * H))); g.clip()
    const [a0, a1] = c.partA, [b0, b1] = c.partB
    const top = y0 - scroll * H
    g.drawImage(sc.bm, x0, a0 * H, x1 - x0, (a1 - a0) * H, x0, top, x1 - x0, (a1 - a0) * H)
    g.drawImage(this.bmB, x0, b0 * H, x1 - x0, (b1 - b0) * H, x0, top + (a1 - a0) * H, x1 - x0, (b1 - b0) * H)
    g.restore()
    sc.flush()
  },

  update(t) {
    const cam = this.camera
    // 绕屏环绕 10°
    const ang = THREE.MathUtils.degToRad(lerp(-4, 6, io(t, this.start, this.end)))
    const R = 8.2
    cam.position.set(CENTER.x + Math.sin(ang) * R, CENTER.y + 0.35, CENTER.z + Math.cos(ang) * R)
    cam.lookAt(CENTER.x + 0.15, CENTER.y - 0.05, CENTER.z)

    // 逐段出现：每段在自己的拍点上展开，对话带跟着向上滚（像真实群聊自动滚到底）
    const c = CONFIG.s5
    const viewH = c.view[3] - c.view[1]
    let reveal = 0
    for (let i = 0; i < this.stages.length && i < c.stops.length; i++) {
      const k = ox(t, this.stages[i], this.stages[i] + 0.5)
      if (k <= 0) break
      reveal = lerp(i === 0 ? 0 : c.stops[i - 1], c.stops[i], k)
    }
    const scroll = Math.max(0, reveal - viewH + 0.012)
    this.drawChat(reveal, scroll)
    const { w, h, screenMat } = this.screen.userData
    // 专家头像：在屏幕左侧前方，按接手顺序自上而下浮出
    const n = this.avatars.length
    this.avatars.forEach((a, i) => {
      const t0 = this.stages[i + 1]
      const k = ox(t, t0, t0 + 0.7)
      a.visible = k > 0
      const ly = h * 0.3 - (n > 1 ? i * (h * 0.6) / (n - 1) : 0)
      a.position.set(-w / 2 - 0.24, ly - 0.25 * (1 - k), 0.32 * k + 0.05)
      a.scale.setScalar(0.4 + 0.6 * k)
      a.children[0].rotation.set(0.15, 0.4, -Math.PI / 2 * ox(t, t0, t0 + 1.2) - (t - t0) * 0.15)
    })
    // 屏面一道很淡的反光随环绕滑过
    if (screenMat) {
      const u = screenMat.userData.sweep
      u.uSweepDir.value.set(1, -0.3, 0).normalize(); u.uSweepWidth.value = 0.7; u.uSweepEdge.value = 0
      u.uSweepPos.value = lerp(-3, 3, io(t, this.start, this.end)); u.uSweepPower.value = 0.05
    }
    const fu = this.screen.userData.frameMat.userData.sweep
    fu.uSweepDir.value.set(1, -0.3, 0).normalize(); fu.uSweepWidth.value = 0.5; fu.uSweepEdge.value = 0.5
    fu.uSweepPos.value = lerp(-3, 3, io(t, this.start, this.end)); fu.uSweepPower.value = 0.5

    this.cap.at(t)
    // 焦点：从提问移到当前揭示到的位置
    const ry = c.view[1] + Math.min(viewH, reveal - scroll)
    const fp = this.screen.localToWorld(this.screen.userData.uvToLocal(0.6, ry))
    return { focus: focusDist(cam, fp), aperture: 0.006, maxblur: 0.006, exposure: 1.0, bloom: 0.18, bloomThreshold: 0.9 }
  },
}
export default S
