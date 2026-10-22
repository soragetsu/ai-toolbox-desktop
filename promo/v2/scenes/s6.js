// S6 · 37.88 → 46.79s　客户自己会来（PLAN-v2 §5）
// 一条竖向评论流（L1 真实内容）从下往上慢慢滚动，整体在暗处；识别出的意向评论被一束顶光照亮，
// 每条落在一个强拍上（4～5 条）；被照亮的评论像卡片一样飞出评论流，落进右侧线索看板（U6 玻璃屏），
// 落地有接触阴影，看板上的数字随之加一。镜头先平视评论流，再慢慢摇到看板。
// 文案「客户，自己会来。」——「自己会来」朱砂色（全片第 3 次朱砂）。
import * as THREE from 'three'
import { beat, bar, B, io, ox, prog, lerp, clamp, CSS } from '../lib/timeline.js'
import { baseScene, focusDist } from '../lib/scene-base.js'
import { makeRig, upperLeft45 } from '../lib/lights.js'
import * as M from '../lib/materials.js'
import { glassScreen, ground, roundedRect } from '../lib/objects.js'
import { caption } from '../lib/captions.js'
import { CONFIG } from '../lib/config.js'
import { ScreenCanvas } from '../lib/compose.js'
import * as A from '../lib/assets.js'

const CARD_W = 2.7, CARD_H = 0.6, GAP = 0.12
const STREAM_X = -2.9
const BOARD = new THREE.Vector3(2.5, 1.55, -0.4)
const LIT = [70, 72, 74, 76, 78].map(beat)        // 强拍
const SCROLL = 0.11                               // 评论流上滚速度（单位/秒）
const TEX_W = 1024

function drawComment(c, lit) {
  const cv = document.createElement('canvas')
  cv.width = TEX_W; cv.height = Math.round(TEX_W * CARD_H / CARD_W)
  const g = cv.getContext('2d'), H = cv.height
  g.fillStyle = CSS.ink; g.fillRect(0, 0, TEX_W, H)
  // 头像：纯色圆 + 首字（不画人脸）
  const r = H * 0.26, ax = H * 0.42, ay = H * 0.5
  g.fillStyle = CSS.paper; g.beginPath(); g.arc(ax, ay, r, 0, Math.PI * 2); g.fill()
  g.fillStyle = CSS.ink; g.font = `700 ${Math.round(r * 1.05)}px "Noto Sans SC"`; g.textAlign = 'center'; g.textBaseline = 'middle'
  g.fillText(String(c.avatarChar || (c.name || ' ')[0]), ax, ay + r * 0.04)
  g.textAlign = 'left'; g.textBaseline = 'alphabetic'
  const x0 = ax + r + H * 0.2
  g.fillStyle = 'rgba(242,237,228,0.55)'; g.font = `500 ${Math.round(H * 0.16)}px "Noto Sans SC"`
  g.fillText(String(c.name || ''), x0, H * 0.36)
  if (c.intent && c.score != null) {
    g.textAlign = 'right'; g.fillStyle = 'rgba(242,237,228,0.75)'; g.font = `600 ${Math.round(H * 0.16)}px Inter, "Noto Sans SC"`
    g.fillText('意向 ' + c.score, TEX_W - H * 0.22, H * 0.36); g.textAlign = 'left'
  }
  g.fillStyle = CSS.paper; g.font = `500 ${Math.round(H * 0.2)}px "Noto Sans SC"`
  // 正文最多一行，超出加省略号
  let s = String(c.text || ''), maxW = TEX_W - x0 - H * 0.22
  if (g.measureText(s).width > maxW) { while (s.length && g.measureText(s + '…').width > maxW) s = s.slice(0, -1); s += '…' }
  g.fillText(s, x0, H * 0.72)
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8
  return t
}

function makeCard(c) {
  const tex = drawComment(c)
  const mat = M.screenGlass(tex, { emissive: 0.2 })
  mat.roughness = 0.3
  M.addSweep(mat)
  const g = new THREE.Group()
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(roundedRect(CARD_W, CARD_H, 0.08), { depth: 0.02, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.01, bevelOffset: -0.01, bevelSegments: 3, curveSegments: 8 }),
    new THREE.MeshPhysicalMaterial({ color: 0x18181b, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1, envMapIntensity: 0.25 }))
  body.geometry.translate(0, 0, -0.02)
  body.castShadow = true
  const face = new THREE.Mesh(new THREE.ShapeGeometry(roundedRect(CARD_W - 0.02, CARD_H - 0.02, 0.07), 8), mat)
  // ShapeGeometry 的 UV 归一化
  const uv = face.geometry.attributes.uv, p = face.geometry.attributes.position
  for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / (CARD_W - 0.02) + 0.5, p.getY(i) / (CARD_H - 0.02) + 0.5)
  face.position.z = 0.0215
  g.add(body, face)
  g.userData = { mat, data: c }
  return g
}

const S = {
  name: 'S6 客户自己来', start: bar(17), end: bar(21),
  async setup(ctx) {
    const { scene, camera } = baseScene(ctx, { bg: 0x000000, mm: 50, near: 0.3, far: 60 })
    this.scene = scene; this.camera = camera
    scene.add(ground({ color: 0x070708, envI: 0.04, rough: 0.8 }))

    // 评论流
    const l1 = (await A.json('L1.json')) || []
    if (!l1.length) A.warn('L1.json（没有评论：评论流跳过）')
    this.stream = new THREE.Group()
    this.stream.position.set(STREAM_X, 0, 0)
    scene.add(this.stream)
    this.cards = l1.map((c, i) => {
      const card = makeCard(c)
      card.position.set(0, -i * (CARD_H + GAP), 0)
      card.userData.home = card.position.clone()
      this.stream.add(card)
      return card
    })
    // 选出要被照亮的意向评论：按顺序取前 5 条 intent=true，并把评论流的滚动对准它们
    const intents = this.cards.filter((c) => c.userData.data.intent).slice(0, LIT.length)
    this.lit = intents.map((card, i) => ({ card, t: LIT[i] }))
    // 滚动关键帧：每条意向评论在被照亮的那一拍刚好滚到视线高度（y≈1.5），关键帧之间匀速
    this.keys = this.lit.map(({ card, t }) => [t, 1.5 - card.userData.home.y])
    if (!this.keys.length) this.keys = [[this.start, 1.2]]
    if (this.lit.length < 4 && l1.length) A.warn(`L1.json（意向评论只有 ${this.lit.length} 条，方案要 4～5 条）`)

    // 线索看板（U6）：截图画进 canvas，落地前把对应线索卡和列头数字盖成干净背景
    this.sc = await ScreenCanvas.load('U6.png', A.getTexMax())
    this.board = glassScreen(this.sc ? this.sc.tex : null, { width: 3.6 })
    if (this.sc && this.board.userData.screenMat) this.sc.users.push(this.board.userData.screenMat.emissiveMap)
    this.board.position.copy(BOARD)
    this.board.rotation.set(-0.08, -0.42, 0)
    scene.add(this.board)
    const bcs = M.contactShadow(3.4, 0.8, 0.6)
    bcs.rotation.x = -Math.PI / 2; bcs.rotation.z = 0.42; bcs.position.set(BOARD.x, 0.003, BOARD.z + 0.1)
    scene.add(bcs)
    const { t: th } = this.board.userData
    const cfg = CONFIG.s6
    if (this.sc) {
      this.patches = {}
      for (const [name, s] of Object.entries(cfg.slots)) { const c = cfg.cols[s.col]; this.patches[name] = this.sc.bgPatch(s.r, c.sl, c.sr) }
      this.countPatch = {}; this.countColor = {}; this.counts0 = {}
      for (const [k, c] of Object.entries(cfg.cols)) { this.countPatch[k] = this.sc.bgPatch(c.count, c.cl, c.cr); this.countColor[k] = this.sc.brightest(c.count) }
    }
    // 每条意向评论的落点：截图里有这张卡就落在它的位置；没有（列表往下滚出屏幕）就落进列底部
    this.slots = this.lit.map(({ card }) => {
      const name = card.userData.data.name
      const s = cfg.slots[name]
      const r = s ? s.r : cfg.cols.new.bottom
      const p = this.board.userData.uvToLocal((r[0] + r[2]) / 2, s ? (r[1] + Math.min(r[3], 0.99)) / 2 : 1.0)
      p.z = th / 2 + 0.012
      return { p, name, col: s ? s.col : 'new', has: !!s, wFrac: r[2] - r[0] }
    })
    this.landShadows = this.slots.map(({ p }) => {
      const s = M.contactShadow(CARD_W * 0.3, CARD_H * 0.5, 0)
      s.position.copy(p).setZ(th / 2 + 0.004)
      this.board.add(s)
      return s
    })
    this.lastKey = ''

    // 顶光：一束窄光从上方打到当前意向评论
    this.spot = new THREE.SpotLight(0xfdfaf4, 0, 9, 0.16, 0.65, 1.2)
    this.spot.castShadow = true
    this.spot.shadow.mapSize.set(1024, 1024)
    scene.add(this.spot, this.spot.target)

    this.rig = makeRig(scene, {
      target: new THREE.Vector3(0, 1.4, 0),
      key: { pos: upperLeft45(new THREE.Vector3(1.5, 1.4, 0), 7, 0.8), w: 4, h: 4, intensity: 1.2 },
      rim: { pos: new THREE.Vector3(4.6, 2.4, -3.4), w: 0.35, h: 5, intensity: 26 },
      fill: { intensity: 0.04 },
      shadow: { extent: 6, intensity: 0.3 },
    })
    this.cap = caption(ctx.layer, { x: 160, y: 1000, align: 'left', valign: 'bottom', size: 76, cls: 'zh',
      html: '客户，<span style="color:var(--cinnabar-lit)">自己会来</span>。', t: beat(79) })
  },

  /** 按已落地的情况重画看板：没落地的卡和列头数字盖成干净背景，数字按已落地数量画 */
  drawBoard(landed) {
    if (!this.sc) return
    const key = landed.join(',')
    if (key === this.lastKey) return
    this.lastKey = key
    const g = this.sc.g
    this.sc.reset()
    const n = { new: 0, replied: 0 }
    this.slots.forEach((s, i) => { if (landed[i] >= 1) n[s.col]++ })
    for (const [name, pt] of Object.entries(this.patches)) {
      const i = this.slots.findIndex((s) => s.name === name)
      const k = i < 0 ? 1 : 1 - Math.min(1, landed[i])        // 1 = 完全盖住
      if (k <= 0) continue
      g.globalAlpha = k; g.drawImage(pt.canvas, pt.x, pt.y); g.globalAlpha = 1
    }
    for (const [col, pt] of Object.entries(this.countPatch)) {
      g.drawImage(pt.canvas, pt.x, pt.y)
      g.fillStyle = this.countColor[col]
      g.font = `500 ${Math.round(pt.h * 0.62)}px Inter, sans-serif`; g.textAlign = 'right'; g.textBaseline = 'middle'
      g.fillText(String(n[col]), pt.x + pt.w - pt.w * 0.12, pt.y + pt.h * 0.5)
    }
    this.sc.flush()
  },

  update(t) {
    const cam = this.camera
    // 平视评论流 → 慢慢摇到看板（机位基本不动，只转）
    const k = io(t, beat(70), beat(77))
    cam.position.set(lerp(-1.4, 0.6, k), 1.6, 11.2)
    const look = new THREE.Vector3(lerp(STREAM_X + 1.0, 1.5, k), lerp(1.45, 1.35, k), lerp(0, -0.2, k))
    cam.lookAt(look)

    // 评论流上滚（分段匀速，保证每条意向评论亮起时在视线高度）
    const K = this.keys
    let y
    if (t <= K[0][0]) y = K[0][1] - SCROLL * (K[0][0] - t)
    else if (t >= K[K.length - 1][0]) y = K[K.length - 1][1] + SCROLL * (t - K[K.length - 1][0])
    else { let i = 0; while (t > K[i + 1][0]) i++; y = lerp(K[i][1], K[i + 1][1], (t - K[i][0]) / (K[i + 1][0] - K[i][0])) }
    this.stream.position.y = y
    this.stream.updateMatrixWorld(true)
    this.board.updateMatrixWorld(true)
    for (const c of this.cards) { c.userData.mat.emissiveIntensity = 0.2; c.position.copy(c.userData.home); c.quaternion.identity(); c.scale.setScalar(1); c.visible = true }

    const landed = this.lit.map(() => 0)
    const faceW = this.board.userData.faceW
    let spotOn = 0, spotAt = null
    for (let i = 0; i < this.lit.length; i++) {
      const { card, t: tl } = this.lit[i]
      const glow = io(t, tl - 0.05, tl + 0.12)
      if (t < tl - 0.05) continue
      card.userData.mat.emissiveIntensity = 0.2 + 0.75 * glow
      // 飞行：亮起后半拍出发，1.2 拍内落进看板
      const f0 = tl + B * 0.5, f1 = f0 + B * 1.25
      const kf = io(t, f0, f1)
      const slot = this.board.localToWorld(this.slots[i].p.clone())
      if (t < f0) {
        spotOn = Math.max(spotOn, env(t, tl - 0.05, tl + 0.1, f0, f1))
        spotAt = card.getWorldPosition(new THREE.Vector3())
        continue
      }
      // 把卡片挂到场景根下，按世界坐标飞（不改层级：直接算 stream 局部坐标）
      const from = this.stream.localToWorld(card.userData.home.clone())
      const mid = from.clone().lerp(slot, 0.5).add(new THREE.Vector3(0, 0.55, 1.1))
      const p = new THREE.Vector3()
        .addScaledVector(from, (1 - kf) * (1 - kf)).addScaledVector(mid, 2 * kf * (1 - kf)).addScaledVector(slot, kf * kf)
      card.position.copy(this.stream.worldToLocal(p))
      // 朝向：从评论流的正面 → 看板的朝向；大小缩到槽位
      const qB = this.board.getWorldQuaternion(new THREE.Quaternion())
      const qS = this.stream.getWorldQuaternion(new THREE.Quaternion()).invert()
      card.quaternion.copy(new THREE.Quaternion().slerp(qS.multiply(qB), kf))
      card.scale.setScalar(lerp(1, (this.slots[i].wFrac * faceW) / CARD_W, kf))
      card.userData.mat.emissiveIntensity = lerp(0.95, 0.85, kf)
      // 接触阴影：卡片越接近看板越实、越小
      const sh = this.landShadows[i]
      // 落地后 0.25s：截图里对应的那张线索卡淡入，飞来的卡片隐去
      const rv = prog(t, f1, f1 + 0.25)
      landed[i] = rv
      if (rv >= 0.5) card.visible = false
      sh.material.opacity = 0.6 * Math.pow(kf, 3) * (1 - rv)
      sh.scale.setScalar(lerp(1.5, 1, kf))
      if (kf < 0.6) { spotOn = Math.max(spotOn, 1 - prog(kf, 0, 0.6)); spotAt = p }
    }
    if (spotAt) {
      this.spot.position.set(spotAt.x, spotAt.y + 3.2, spotAt.z + 1.6)
      this.spot.target.position.copy(spotAt)
    }
    this.spot.intensity = 60 * spotOn
    this.drawBoard(landed)
    // 主光随镜头摇向看板略增
    this.rig.set({ key: lerp(0.6, 1, k), rim: 1, fill: 1 })
    const bu = this.board.userData.frameMat.userData.sweep
    bu.uSweepDir.value.set(0, -1, 0); bu.uSweepWidth.value = 0.25; bu.uSweepEdge.value = 0.5
    bu.uSweepPos.value = lerp(-3.5, -0.2, io(t, beat(72), this.end)); bu.uSweepPower.value = 0.6

    this.cap.at(t, this.end - 0.45)
    const fp = spotAt || look
    return { focus: focusDist(cam, fp), aperture: 0.007, maxblur: 0.007, exposure: 1.0, bloom: 0.2, bloomThreshold: 0.85 }
  },
}
function env(t, a, b, c, d) { if (t < a || t > d) return 0; if (t < b) return io(t, a, b); if (t <= c) return 1; return 1 - io(t, c, d) }
export default S
