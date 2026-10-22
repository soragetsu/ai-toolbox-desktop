// S8 · 51.24 → 60s　风车合拢 + 品牌（PLAN-v2 §5）
// 背景退成纯黑（S7 第二次光幕扫回墨色，所以这里是墨 → 黑）；四块从四角旋转飞入，bar(24) 精确合拢；合拢瞬间整体转 90° 停住；
// 补光短暂亮一下再落下，Bloom 微溢；下方出 Helabogen（Inter，-2%，宣色），
// 再出「营销，一个就够。」（「一个就够」朱砂，全片第 4 次，也是最后一次）；最后 1.5s 所有光收掉回黑场。
import * as THREE from 'three'
import { beat, bar, io, ox, prog, lerp, env, clamp, C } from '../lib/timeline.js'
import { baseScene, focusDist } from '../lib/scene-base.js'
import { makeRig } from '../lib/lights.js'
import { makeWindmill } from '../lib/windmill.js'
import * as M from '../lib/materials.js'
import { caption } from '../lib/captions.js'
import { preToneMix } from '../lib/tone.js'

const LAND = bar(24)            // 合拢那一拍
const FLY0 = beat(92.5)          // 起飞
const TURN = [LAND, beat(98)]     // 合拢后整体转 90°
const FLASH = beat(98)           // 补光闪一下
const END_FADE = 58.5

const S = {
  name: 'S8 品牌', start: bar(23), end: 60,
  async setup(ctx) {
    const { scene, camera } = baseScene(ctx, { bg: 0x000000, mm: 50, near: 0.5, far: 60 })
    this.scene = scene; this.camera = camera
    const mat = M.ceramicInk(0.25)
    this.sweep = M.addSweep(mat)
    this.sweep.uSweepWidth.value = 0.3
    this.sweep.uSweepEdge.value = 0.85
    this.wm = await makeWindmill(mat, { size: 2 })
    // 合拢那一刻换成不切开的整体（同材质、同外形），中心不留切缝
    this.whole = await makeWindmill(mat, { size: 2, whole: true })
    this.group = new THREE.Group()
    this.group.position.set(0, 0.62, 0)
    if (this.wm) this.group.add(this.wm)
    if (this.whole) this.group.add(this.whole)
    scene.add(this.group)
    // 四块各自的起飞点：从各自所在的角飞进来
    if (this.wm) for (const m of this.wm.children) {
      const h = m.userData.home
      const dir = new THREE.Vector3(Math.sign(h.x) || 1, Math.sign(h.y) || 1, 0)
      m.userData.from = new THREE.Vector3(dir.x * 7.5, dir.y * 4.6, -2.5 + (dir.x * dir.y > 0 ? 1.2 : -0.6))
      m.userData.spin = new THREE.Euler(dir.y * 1.4, -dir.x * 1.8, dir.x * dir.y * Math.PI * 1.5)
    }
    this.rig = makeRig(scene, {
      target: new THREE.Vector3(0, 0.62, 0),
      key: { pos: new THREE.Vector3(-4, 4.6, 3.6), w: 4.5, h: 4.5, intensity: 4.5 },
      rim: { pos: new THREE.Vector3(3, 1.6, -2.6), w: 0.3, h: 5, intensity: 40 },
      fill: { intensity: 0.06 },
      shadow: { extent: 3, intensity: 0.3 },
    })
    this.flash = new THREE.PointLight(0xfdfaf4, 0, 20, 2)
    this.flash.position.set(0.4, 1.2, 3.2)
    scene.add(this.flash)

    this.brand = caption(ctx.layer, { x: 960, y: 790, align: 'center', size: 72, weight: 600, font: 'Inter, sans-serif', tracking: '-0.02em', color: 'var(--paper)', html: 'Helabogen', t: beat(99) })
    this.slogan = caption(ctx.layer, { x: 960, y: 890, align: 'center', size: 46, weight: 500, cls: 'zh', color: 'var(--paper)',
      html: '营销，<span style="color:var(--cinnabar-lit)">一个就够</span>。', t: beat(102.5) })
  },
  update(t) {
    const cam = this.camera
    cam.position.set(0, 0.1, lerp(12.4, 12.0, io(t, this.start, 60)))
    cam.lookAt(0, 0.1, 0)

    // S7 收在墨色上（光幕扫回来），这里从墨退成纯黑（约 1 拍）
    const bgK = io(t, this.start, beat(93))
    this.scene.background = preToneMix(0x18181b, 0x000000, bgK)

    if (this.wm) {
      const k = ox(t, FLY0, LAND)
      for (const m of this.wm.children) {
        const { home, from, spin } = m.userData
        m.position.lerpVectors(from, home, k)
        m.rotation.set(spin.x * (1 - k), spin.y * (1 - k), spin.z * (1 - k))
        m.visible = t >= FLY0
      }
      // 合拢瞬间整体转 90°，然后停住
      this.wm.rotation.z = -Math.PI / 2 * ox(t, TURN[0], TURN[1])
      const merged = t >= LAND && !!this.whole
      this.wm.visible = !merged
      if (this.whole) { this.whole.visible = merged; this.whole.rotation.z = this.wm.rotation.z }
    }
    // 补光短暂亮一下再落下
    const fl = env(t, FLASH - 0.05, FLASH + 0.12, FLASH + 0.25, FLASH + 1.4)
    this.flash.intensity = 26 * fl
    // 合拢后扫光掠过一次
    const sk = io(t, beat(100), beat(106))
    this.sweep.uSweepPos.value = lerp(-2, 2, sk)
    this.sweep.uSweepPower.value = 1.1 * Math.sin(Math.PI * sk)
    // 最后 1.5s 所有光慢慢收掉
    const out = 1 - io(t, END_FADE, 59.85)
    const lightsIn = io(t, beat(93), LAND)
    this.rig.set({ key: lightsIn * out, rim: (0.4 + 0.6 * lightsIn) * out, fill: out })
    this.rig.moveRim(new THREE.Vector3(lerp(2.2, 3.4, io(t, LAND, 60)), lerp(2.2, 1.0, io(t, LAND, 60)), -2.6))

    this.brand.at(t); this.slogan.at(t)
    const tf = (1 - io(t, END_FADE, 59.7)).toFixed(4)
    this.brand.el.style.opacity = tf; this.slogan.el.style.opacity = tf

    const fp = new THREE.Vector3(0, 0.62, 0)
    return {
      focus: focusDist(cam, fp), aperture: 0.006, maxblur: 0.005,
      exposure: 1.0, bloom: (0.2 + 0.5 * fl) * bgK, bloomThreshold: lerp(0.85, 0.6, fl), bloomRadius: 0.5,
      fade: 1 - out,
    }
  },
}
export default S
