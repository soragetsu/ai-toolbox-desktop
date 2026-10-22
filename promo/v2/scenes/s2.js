// S2 · 11.71 → 17.83s　一句话（PLAN-v2 §5）
// 黑底上一条极简输入条：悬浮玻璃材质、有厚度、顶部反光条。特写打字，逐字打出 A0 的真实提示词（A0.txt），
// 每字落在 1/8 拍上；光标朱砂色（全片第 1 次朱砂）。bar(7) 按下「生成」：按钮下沉 2px，接触阴影随之收缩。
// 镜头 45° 俯角、微距、浅景深，焦点跟着光标。文案：右下「一句话。」
import * as THREE from 'three'
import { beat, bar, B, io, ox, prog, lerp, clamp, CSS } from '../lib/timeline.js'
import { baseScene, focusDist } from '../lib/scene-base.js'
import { makeRig, upperLeft45 } from '../lib/lights.js'
import * as M from '../lib/materials.js'
import { roundedRect, ground } from '../lib/objects.js'
import { caption } from '../lib/captions.js'
import * as A from '../lib/assets.js'

const BAR_W = 6.4, BAR_D = 1.0, BAR_T = 0.16, LIFT = 0.42     // 输入条：宽、进深、厚、离地
const FACE_PX = 2048                                           // 输入面贴图宽度
const TYPE0 = beat(22)                                         // 开始打字
const PRESS = bar(7)                                           // 按下「生成」
const PX2 = (2 / 1080) * 4.2                                   // 「下沉 2px」：按画面高度折算到世界单位（约）

const S = {
  name: 'S2 一句话', start: beat(21), end: bar(8),
  async setup(ctx) {
    const { scene, camera } = baseScene(ctx, { bg: 0x000000, mm: 70, near: 0.2, far: 40 })
    this.scene = scene; this.camera = camera
    scene.add(ground({ color: 0x0b0b0c, envI: 0.04, rough: 0.7 }))

    // 输入条本体：墨色玻璃，有厚度（圆角挤出），平放
    const bodyMat = new THREE.MeshPhysicalMaterial({ color: 0x18181b, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 0.12 })
    this.bodySweep = M.addSweep(bodyMat)
    const body = new THREE.Mesh(new THREE.ExtrudeGeometry(roundedRect(BAR_W, BAR_D, BAR_D * 0.5), {
      depth: BAR_T * 0.5, bevelEnabled: true, bevelThickness: BAR_T * 0.25, bevelSize: BAR_T * 0.25, bevelOffset: -BAR_T * 0.25, bevelSegments: 8, curveSegments: 24,
    }), bodyMat)
    body.geometry.translate(0, 0, -BAR_T / 2)
    body.rotation.x = -Math.PI / 2
    body.position.y = LIFT
    body.castShadow = true; body.receiveShadow = true
    scene.add(body)
    this.body = body

    // 输入面：画布贴图（提示词 + 朱砂光标），作为自发光
    this.prompt = ((await A.text('A0.txt')) || '').trim().replace(/\s+/g, ' ')
    if (!this.prompt) A.warn('A0.txt（提示词为空：不打字）')
    this.chars = [...this.prompt]
    const faceW = BAR_W - BAR_D * 0.5 - 1.25, faceH = BAR_D * 0.62
    this.faceW = faceW
    this.canvas = document.createElement('canvas')
    this.canvas.width = FACE_PX; this.canvas.height = Math.round(FACE_PX * faceH / faceW)
    this.g = this.canvas.getContext('2d')
    this.tex = new THREE.CanvasTexture(this.canvas)
    this.tex.colorSpace = THREE.SRGBColorSpace
    this.tex.anisotropy = 8
    const faceMat = M.screenGlass(this.tex, { emissive: 1 })
    this.face = new THREE.Mesh(new THREE.PlaneGeometry(faceW, faceH), faceMat)
    this.face.rotation.x = -Math.PI / 2
    this.face.position.set(-BAR_W / 2 + BAR_D * 0.25 + faceW / 2 + 0.05, LIFT + BAR_T / 2 + 0.002, 0)
    scene.add(this.face)
    // 字号：按输入面高度的 46%
    this.fontPx = Math.round(this.canvas.height * 0.46)
    this.g.font = `500 ${this.fontPx}px "Noto Sans SC"`
    this.widths = [0]
    for (let i = 1; i <= this.chars.length; i++) this.widths.push(this.g.measureText(this.chars.slice(0, i).join('')).width)

    // 打字节奏：每字 1/8 拍（从 beat(22) 起）；提示词太长放不下时改成 1/16 拍、从 beat(21.5) 起，
    // 再不够就 1/32 拍。保证在按下「生成」前 1 拍打完。
    this.type0 = TYPE0; this.step = B / 8
    const n = this.chars.length
    if (TYPE0 + n * B / 8 > PRESS - B) {
      this.type0 = beat(21.5)
      this.step = this.type0 + n * B / 16 <= PRESS - B ? B / 16 : B / 32
    }
    this.typeEnd = this.type0 + this.chars.length * this.step

    // 「生成」按钮：宣色哑光陶瓷小块，独立 mesh，可下沉
    const btnW = 1.0, btnD = BAR_D * 0.62, btnT = 0.09
    const btnMat = M.ceramicPaper(0.3)
    this.btnSweep = M.addSweep(btnMat)
    const btn = new THREE.Mesh(new THREE.ExtrudeGeometry(roundedRect(btnW, btnD, btnD * 0.5), {
      depth: btnT * 0.5, bevelEnabled: true, bevelThickness: btnT * 0.25, bevelSize: btnT * 0.25, bevelOffset: -btnT * 0.25, bevelSegments: 6, curveSegments: 20,
    }), btnMat)
    btn.geometry.translate(0, 0, -btnT / 2)
    btn.rotation.x = -Math.PI / 2
    btn.castShadow = true
    this.btnY = LIFT + BAR_T / 2 + btnT / 2 + 0.03
    btn.position.set(BAR_W / 2 - BAR_D * 0.25 - btnW / 2 - 0.08, this.btnY, 0)
    scene.add(btn)
    this.btn = btn
    // 按钮上的字（界面文字，墨色）
    const lc = document.createElement('canvas'); lc.width = 512; lc.height = Math.round(512 * btnD / btnW)
    const lg = lc.getContext('2d')
    lg.fillStyle = CSS.ink; lg.font = `700 ${Math.round(lc.height * 0.42)}px "Noto Sans SC"`; lg.textAlign = 'center'; lg.textBaseline = 'middle'
    lg.fillText('生成', lc.width / 2, lc.height / 2 + lc.height * 0.03)
    const lt = new THREE.CanvasTexture(lc); lt.colorSpace = THREE.SRGBColorSpace
    const label = new THREE.Mesh(new THREE.PlaneGeometry(btnW * 0.9, btnD * 0.9), new THREE.MeshStandardMaterial({ map: lt, transparent: true, roughness: 0.6, envMapIntensity: 0.3 }))
    label.rotation.x = -Math.PI / 2
    label.position.y = btnT / 2 + 0.003
    // label 跟着按钮走：放进按钮的父级坐标（按钮自身旋转过，单独放）
    this.label = label
    scene.add(label)
    // 按钮的接触阴影（按下时收缩）
    this.btnShadow = M.contactShadow(btnW * 1.25, btnD * 1.35, 0.7)
    this.btnShadow.rotation.x = -Math.PI / 2
    this.btnShadow.position.set(btn.position.x, LIFT + BAR_T / 2 + 0.004, 0)
    scene.add(this.btnShadow)
    // 输入条落在地面上的接触阴影
    const cs = M.contactShadow(BAR_W * 1.08, BAR_D * 1.6, 0.8)
    cs.rotation.x = -Math.PI / 2; cs.position.y = 0.003
    scene.add(cs)

    const target = new THREE.Vector3(0, LIFT, 0)
    this.rig = makeRig(scene, {
      target,
      key: { pos: upperLeft45(target, 6, 0.5), w: 3, h: 3, intensity: 2.2 },
      rim: { pos: new THREE.Vector3(2.5, LIFT + 1.6, -3.2), w: 6, h: 0.25, intensity: 30 },   // 背后横条：给顶面边缘勾一道反光条
      fill: { intensity: 0.05 },
      shadow: { extent: 5, intensity: 0.45 },
    })
    this.cap = caption(ctx.layer, { x: 1760, y: 960, align: 'right', valign: 'bottom', size: 84, cls: 'zh', html: '一句话。', t: beat(25) })
  },

  /** 第 n 个字打完时的光标位置（画布像素） */
  caretPx(n) { return this.widths[Math.min(n, this.widths.length - 1)] },
  typedAt(t) { return this.chars.length && t >= this.type0 ? clamp(Math.floor((t - this.type0) / this.step) + 1, 0, this.chars.length) : 0 },

  drawFace(t) {
    const g = this.g, W = this.canvas.width, H = this.canvas.height
    g.clearRect(0, 0, W, H)
    g.fillStyle = CSS.ink; g.fillRect(0, 0, W, H)
    const n = this.typedAt(t)
    const pad = H * 0.3
    const cx = this.caretPx(n)
    const scroll = Math.max(0, cx - (W - pad * 2.2))      // 超出就向左滚
    g.save()
    g.beginPath(); g.rect(pad * 0.6, 0, W - pad * 1.2, H); g.clip()
    g.font = `500 ${this.fontPx}px "Noto Sans SC"`
    g.textBaseline = 'middle'
    g.fillStyle = CSS.paper
    g.fillText(this.chars.slice(0, n).join(''), pad - scroll, H / 2 + this.fontPx * 0.04)
    // 光标：朱砂色；打字时常亮，停下后按半拍闪烁
    const blinkOn = t < this.typeEnd + 0.05 || Math.floor((t - this.typeEnd) / (B / 2)) % 2 === 0
    if (blinkOn && t < PRESS) {
      g.fillStyle = CSS.cinnabarLit
      g.fillRect(pad - scroll + cx + this.fontPx * 0.06, H / 2 - this.fontPx * 0.62, Math.max(3, this.fontPx * 0.07), this.fontPx * 1.24)
    }
    g.restore()
    this.tex.needsUpdate = true
    return (pad - scroll + cx) / W     // 光标在输入面上的横向比例
  },

  update(t) {
    const cam = this.camera
    const u = this.drawFace(t)
    // 光标世界坐标；镜头跟随取过去 0.25s 的平均，避免逐字跳
    const caretX = (k) => this.face.position.x - this.faceW / 2 + this.faceW * k
    let avg = 0
    for (let i = 0; i < 8; i++) { const tt = Math.max(this.start, t - i * 0.035); avg += caretX(this.drawFaceRatio(tt)) }
    avg /= 8
    // 45° 俯角微距；按下前 1 拍拉开一点，把按钮带进画面
    const wide = io(t, PRESS - B * 1.5, PRESS)
    const tx = lerp(Math.min(avg - 0.3, BAR_W / 2 - 2.2), this.btn.position.x - 0.85, wide)
    const dist = lerp(4.8, 6.6, wide) * lerp(1.02, 1, io(t, this.start, PRESS))
    const target = new THREE.Vector3(tx, LIFT + BAR_T / 2, 0.02)
    cam.position.set(tx - 0.25, target.y + dist * Math.SQRT1_2, dist * Math.SQRT1_2)
    cam.lookAt(target)

    // 按钮下沉 2px + 接触阴影收缩
    const p = ox(t, PRESS, PRESS + 0.18) * (1 - io(t, PRESS + 0.35, PRESS + 0.9) * 0.5)
    this.btn.position.y = this.btnY - PX2 * p
    this.label.position.set(this.btn.position.x, this.btn.position.y + 0.045 + 0.003, 0)
    this.btnShadow.scale.setScalar(1 - 0.18 * p)
    this.btnShadow.material.opacity = 0.7 + 0.2 * p

    // 顶部反光条：一条很淡的高光沿进深方向停在输入条背边，按下时扫过一次
    this.bodySweep.uSweepDir.value.set(0, 0, -1)
    this.bodySweep.uSweepWidth.value = 0.09
    this.bodySweep.uSweepEdge.value = 0.2
    this.bodySweep.uSweepPos.value = lerp(BAR_D * 0.42, -BAR_D * 0.42, io(t, PRESS, PRESS + B * 2))
    this.bodySweep.uSweepPower.value = 0.35
    this.btnSweep.uSweepDir.value.set(1, 0, 0)
    this.btnSweep.uSweepPos.value = lerp(this.btn.position.x - 0.8, this.btn.position.x + 0.8, io(t, PRESS, PRESS + B))
    this.btnSweep.uSweepWidth.value = 0.12
    this.btnSweep.uSweepPower.value = 0.6 * Math.sin(Math.PI * prog(t, PRESS, PRESS + B))

    this.rig.set({ key: io(t, this.start, this.start + 0.25) * 0.85 + 0.15, rim: 1, fill: 1 })
    this.cap.at(t)
    const caret = new THREE.Vector3(caretX(u), target.y, 0)
    const focusP = wide > 0.5 ? this.btn.position : caret
    return { focus: focusDist(cam, focusP), aperture: 0.03, maxblur: 0.009, exposure: 1.0, bloom: 0.2, bloomThreshold: 0.8 }
  },
  drawFaceRatio(t) {
    const W = this.canvas.width, H = this.canvas.height, pad = H * 0.3
    const n = this.typedAt(t)
    const cx = this.caretPx(n)
    const scroll = Math.max(0, cx - (W - pad * 2.2))
    return (pad - scroll + cx) / W
  },
}
export default S
