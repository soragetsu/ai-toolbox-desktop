// S1 · 0 → 11.71s　开场：光从黑暗里找到风车（PLAN-v2 §5）
// 纯黑；墨釉陶瓷风车在画面右侧 60%；轮廓光从 0 升起，高光沿边缘从左上扫到右下（约 3 小节），
// 四块倒角依次亮起；每两拍转 1.5°；50mm，推近 5%；景深对准最靠前的一块。
// 文案：beat(8)「营销，」beat(12)「本该很简单。」左侧三分线，宣色。beat(20) 主光关，只剩轮廓光，硬切。
import * as THREE from 'three'
import { beat, bar, io, prog, steps, lerp, easeInOutCubic } from '../lib/timeline.js'
import { baseScene, focusDist } from '../lib/scene-base.js'
import { makeRig } from '../lib/lights.js'
import { makeWindmill } from '../lib/windmill.js'
import * as M from '../lib/materials.js'
import { caption } from '../lib/captions.js'

const S = {
  name: 'S1 开场', start: 0, end: beat(21),
  async setup(ctx) {
    const { scene, camera } = baseScene(ctx, { bg: 0x000000, mm: 50, near: 0.5, far: 40 })
    this.scene = scene; this.camera = camera
    const mat = M.ceramicInk(0.22)
    this.mat = mat
    this.sweep = M.addSweep(mat)
    this.sweep.uSweepWidth.value = 0.24
    this.sweep.uSweepEdge.value = 1.0
    this.wm = await makeWindmill(mat, { size: 2, whole: true })
    this.pivot = new THREE.Group()
    // 微微侧转：右侧几块离镜头近，左侧几块落在景深外
    this.pivot.rotation.set(0.10, -0.42, 0)
    if (this.wm) this.pivot.add(this.wm)
    scene.add(this.pivot)

    const target = new THREE.Vector3(0, 0, 0)
    this.rig = makeRig(scene, {
      target,
      key: { pos: new THREE.Vector3(-3.4, 3.6, 2.6), w: 3, h: 3, intensity: 11 },
      rim: { pos: new THREE.Vector3(3.2, 1.2, -2.6), w: 0.3, h: 5, intensity: 40 },
      fill: { intensity: 0.05 },
      shadow: { extent: 2.5, intensity: 0.3 },
    })
    // 最靠前的一块（右上叶片的中心，图标坐标 (0.45, 0.45)），用来对焦
    this.front = new THREE.Object3D()
    this.front.position.set(0.45, 0.45, 0)
    if (this.wm) this.wm.add(this.front)

    this.cap = caption(ctx.layer, {
      x: 300, y: 540, align: 'left', size: 88, color: 'var(--paper)', cls: 'zh',
      parts: [{ html: '营销，', t: beat(8) }, { html: '本该很简单。', t: beat(12) }],
    })
    this.cap.el.style.lineHeight = '1.18'
    this.cap.parts[1].el.style.display = 'block'
  },
  update(t) {
    const cam = this.camera
    // 50mm，从近处缓慢推近 5%；风车落在画面右侧 60% 处
    const d = lerp(7.4, 7.4 * 0.95, io(t, 0, this.end))
    cam.position.set(-0.95, 0.12, d)
    cam.lookAt(-0.95, 0.04, 0)
    // 每两拍转一个极小的角度（约 1.5°），像在呼吸
    if (this.wm) this.wm.rotation.z = -THREE.MathUtils.degToRad(1.5) * steps(t, beat(2), 2 * (beat(1) - beat(0)), 0.9 * (beat(1) - beat(0)))

    // 轮廓光从 0 升起；主光很晚才、很轻地进来，beat(20) 关掉
    const rimK = io(t, 0.2, bar(2))
    const keyK = io(t, beat(5), bar(4)) * (1 - io(t, beat(20), beat(20.6)))
    this.rig.set({ key: keyK, rim: rimK, fill: keyK })
    this.mat.envMapIntensity = 0.22 * io(t, 0, bar(3))     // 环境反射也从黑暗里慢慢起来
    // 光扫：从左上扫到右下，约 3 小节（bar 1 → bar 4），轮廓光同步沿弧线移动
    const k = io(t, bar(1), bar(4))
    this.sweep.uSweepPos.value = lerp(-1.9, 1.9, k)
    this.sweep.uSweepDir.value.set(1, -1, 0).normalize()
    this.sweep.uSweepPower.value = 2.2 * Math.sin(Math.PI * Math.min(1, prog(t, bar(1) - 0.3, bar(4) + 0.3)))
    this.rig.moveRim(new THREE.Vector3(lerp(1.6, 3.6, k), lerp(2.6, -0.6, k), -2.6))

    const fp = this.front.getWorldPosition(new THREE.Vector3())
    this.cap.at(t, beat(20))
    return {
      focus: focusDist(cam, fp), aperture: 0.012, maxblur: 0.006,
      exposure: 1.0, bloom: 0.22, bloomThreshold: 0.85, bloomRadius: 0.5,
    }
  },
}
export default S
