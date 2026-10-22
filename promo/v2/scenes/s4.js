// S4 · 24.51 → 31.19s　让画面动起来 + 一百条成片（高潮，PLAN-v2 §5）
// 4a（bar 11 → 12.5）：A0 相纸平放在宣色台面，镜头从斜上方俯冲到正上方，相纸填满画面；
//     画面开始动——直接播 V1 的 JPEG 帧序列；底部一条极细的宣色进度线。文案「让画面，动起来。」
// 4b（bar 12.5 → 14）：镜头急速拉远，V1 成为视频墙中央的一格；墙由 V2 的 ≥24 条竖屏成片组成（纹理图集），
//     每格播放各自 2 秒片段；3D 透视排列，镜头从侧面掠过；每格有铝边和反光。
//     朱砂计数器 1 → 100，跳动卡在 1/16 拍（全片第 2 次朱砂）。文案「一份素材。一百条成片。」
//     V2 不够时循环复用，但相邻格子（左右、上下）不重复。
import * as THREE from 'three'
import { beat, bar, B, io, ox, prog, lerp, clamp } from '../lib/timeline.js'
import { baseScene, focusDist } from '../lib/scene-base.js'
import { makeRig, upperLeft45 } from '../lib/lights.js'
import * as M from '../lib/materials.js'
import { photoCard, ground } from '../lib/objects.js'
import { caption, element } from '../lib/captions.js'
import { preTone } from '../lib/tone.js'
import * as A from '../lib/assets.js'

const SPLIT = bar(12.5)                 // 4a → 4b
const DIVE = [bar(11), beat(46)]        // 俯冲
const PLAY0 = beat(46)                  // V1 开始动
const PULL = [SPLIT, beat(51.5)]        // 急速拉远
const COUNT = [beat(50.5), beat(55.5)]  // 计数 1 → 100
const CARD_W = 3.2

const ROWS = 3, COLS = 11, CW = 0.9, CH = 1.6, GAP = 0.14

const S = {
  name: 'S4 动起来/一百条', start: bar(11), end: bar(14),
  async setup(ctx) {
    // V1：首帧生视频的帧序列（60fps）
    this.v1 = new A.FrameSeq('frames/v1', { fps: 60, flip: true })
    if (this.v1.ok) await this.v1.prime()
    const a0 = await A.texture('A0.jpg')
    this.aspect = (this.v1.tex && this.v1.tex.userData.aspect) || (a0 && a0.userData.aspect) || 16 / 9

    // ---------- 4a：宣色台面上的 A0 相纸 ----------
    const a = baseScene(ctx, { bg: 0xf2ede4, mm: 50, near: 0.2, far: 60 })
    this.aScene = a.scene; this.aCam = a.camera
    this.aScene.background = preTone(0xf2ede4)
    this.aScene.add(ground({ shadowOnly: true, opacity: 0.4 }))
    const ch = CARD_W / this.aspect
    this.card = a0 ? photoCard(a0, { w: CARD_W, h: ch, border: 0.008 }) : null
    if (this.card) {
      this.card.rotation.x = -Math.PI / 2
      this.card.position.y = 0.06
      this.aScene.add(this.card)
      const cs = M.contactShadow(CARD_W * 1.06, ch * 1.08, 0.45)
      cs.rotation.x = -Math.PI / 2; cs.position.y = 0.002
      this.aScene.add(cs)
      this.faceMat = this.card.userData.faceMat
      this.stillMap = this.faceMat.map
      if (this.v1.tex) { this.v1Card = this.v1.tex; M.coverUV(this.v1Card, (CARD_W - 2 * CARD_W * 0.008) / (ch - 2 * CARD_W * 0.008)) }
    } else A.warn('A0.jpg（S4a 相纸跳过）')
    this.aRig = makeRig(this.aScene, {
      target: new THREE.Vector3(0, 0, 0),
      key: { pos: new THREE.Vector3(-4.5, 6.5, 2.5), w: 5, h: 5, intensity: 3.0 },
      rim: { pos: new THREE.Vector3(4, 2.5, -4), w: 0.4, h: 5, intensity: 16 },
      fill: { intensity: 0.4, color: 0xf2ede4 },
      shadow: { extent: 4, intensity: 1.0 },
    })
    this.cardH = ch

    // ---------- 4b：视频墙 ----------
    const b = baseScene(ctx, { bg: 0x000000, mm: 50, near: 0.2, far: 80 })
    this.bScene = b.scene; this.bCam = b.camera
    const dirs = A.subdirs('V2').slice(0, 40)
    if (dirs.length < 24) A.warn(`V2/（只有 ${dirs.length} 条，方案要求 ≥24 条）`)
    const k = Math.min(2, (ctx.dpr || 1) * (ctx.ss || 1))
    const cellH = Math.round(384 * k), cellW = Math.round(cellH * 9 / 16)
    this.v2 = dirs.map((d) => {
      const s = new A.FrameSeq('V2/' + d, { re: /^(?!.*cover).*\.jpe?g$/i, loop: true, flip: false, max: cellH, cache: 6 })
      s.fps = Math.max(1, s.count / 2)       // 每条 2 秒片段
      return s
    }).filter((s) => s.ok)
    this.atlas = this.v2.length ? new A.Atlas(this.v2, { cellW, cellH, cols: Math.min(8, Math.floor(4096 / cellW)) }) : null

    // 格子布局：中间一行的正中是 V1（按 V1 宽高比），其余是 9:16 竖屏
    const v1W = CH * this.aspect
    const cells = []
    for (let r = 0; r < ROWS; r++) {
      const y = (1 - r) * (CH + GAP)
      if (r === 1) {
        const side = (COLS - 1) / 2
        for (let i = 1; i <= side; i++) {
          const x = v1W / 2 + GAP + CW / 2 + (i - 1) * (CW + GAP)
          cells.push({ r, c: side + i, x, y }, { r, c: side - i, x: -x, y })
        }
      } else for (let c = 0; c < COLS; c++) cells.push({ r, c, x: (c - (COLS - 1) / 2) * (CW + GAP), y })
    }
    this.wall = new THREE.Group()
    this.bScene.add(this.wall)
    const N = this.v2.length
    if (N && this.atlas) {
      const pos = [], uv = [], idx = []
      for (const cell of cells) {
        // 相邻不重复：左右差 1，上下差 7（N ≥ 24 时都不会撞）
        const clip = ((cell.r * 7 + cell.c) % N + N) % N
        const [u0, v0, u1, v1] = this.atlas.uv(clip)
        const i0 = pos.length / 3
        const x0 = cell.x - CW / 2, x1 = cell.x + CW / 2, y0 = cell.y - CH / 2, y1 = cell.y + CH / 2
        pos.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0)
        uv.push(u0, v0, u1, v0, u1, v1, u0, v1)
        idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3)
      }
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
      g.setIndex(idx); g.computeVertexNormals()
      this.cellMat = M.screenGlass(this.atlas.tex, { emissive: 0.9 })
      this.cellSweep = M.addSweep(this.cellMat)
      const faces = new THREE.Mesh(g, this.cellMat)
      faces.position.z = 0.026
      this.wall.add(faces)
    } else A.warn('V2/（视频墙只剩中央的 V1）')
    // 铝边：每格背后一块略大的拉丝铝薄板（InstancedMesh）
    const alu = M.aluminum(0.8)
    this.aluSweep = M.addSweep(alu)
    const frames = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), alu, cells.length + 1)
    const m4 = new THREE.Matrix4()
    const list = N ? cells : []
    list.forEach((cell, i) => { m4.compose(new THREE.Vector3(cell.x, cell.y, 0), new THREE.Quaternion(), new THREE.Vector3(CW + 0.045, CH + 0.045, 0.05)); frames.setMatrixAt(i, m4) })
    m4.compose(new THREE.Vector3(0, 0, 0), new THREE.Quaternion(), new THREE.Vector3(v1W + 0.05, CH + 0.05, 0.05))
    frames.setMatrixAt(list.length, m4)
    frames.count = list.length + 1
    frames.castShadow = true
    this.wall.add(frames)
    // 中央 V1 格
    this.v1Mat = M.screenGlass(this.v1.tex || a0, { emissive: 0.92 })
    this.v1Sweep = M.addSweep(this.v1Mat)
    if (this.v1.tex || a0) {
      const v1m = new THREE.Mesh(new THREE.PlaneGeometry(v1W, CH), this.v1Mat)
      v1m.position.set(0, 0, 0.026)
      this.wall.add(v1m)
    }
    this.v1W = v1W
    // 地面：暗色，接住铝边的反光和墙的阴影
    const gnd = ground({ color: 0x0b0b0c, envI: 0.1, rough: 0.4, y: -(1.5 * (CH + GAP)) - 0.25 })
    this.bScene.add(gnd)
    this.bRig = makeRig(this.bScene, {
      target: new THREE.Vector3(0, 0, 0),
      key: { pos: new THREE.Vector3(-6, 6, 7), w: 6, h: 6, intensity: 2.2 },
      rim: { pos: new THREE.Vector3(9, 1, 2), w: 0.4, h: 8, intensity: 45 },
      fill: { intensity: 0.05 },
      shadow: { extent: 10, intensity: 0.4 },
    })

    // ---------- 文字层 ----------
    this.cap1 = caption(ctx.layer, { x: 160, y: 930, align: 'left', valign: 'bottom', size: 84, cls: 'zh', html: '让画面，动起来。', t: beat(46.5) })
    this.cap2 = caption(ctx.layer, { x: 160, y: 960, align: 'left', valign: 'bottom', size: 76, cls: 'zh', html: '一份素材。一百条成片。', t: beat(51) })
    this.counter = element(ctx.layer, '', {
      left: '152px', top: '880px', transform: 'translateY(-100%)', font: '600 200px/1 Inter, sans-serif', letterSpacing: '-0.04em',
      color: 'var(--cinnabar-lit)', fontFeatureSettings: '"tnum"',
    })
    this.progress = element(ctx.layer, '', { left: '0', top: '1076px', height: '2px', width: '0', background: 'var(--paper)' })
  },

  async update(t) {
    if (t < SPLIT) return this.update4a(t)
    return this.update4b(t)
  },

  async update4a(t) {
    this.scene = this.aScene; this.camera = this.aCam
    const cam = this.aCam
    // 斜上方 → 正上方，相纸放大到填满画面
    const k = io(t, DIVE[0], DIVE[1])
    const fill = (this.cardH / 2) / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * 0.975 + 0.06
    const from = new THREE.Vector3(0.3, 3.1, 4.4)
    const to = new THREE.Vector3(0, fill, 0.0001)
    cam.position.lerpVectors(from, to, k)
    cam.up.set(0, 1, 0).lerp(new THREE.Vector3(0, 0, -1), k).normalize()
    cam.lookAt(0, 0.06, 0)
    // 画面开始动：V1 帧序列
    let local = -1
    if (this.card && this.v1.ok && t >= PLAY0) {
      local = t - PLAY0
      const tex = await this.v1.seek(local)
      if (tex && this.faceMat.map !== tex) { this.faceMat.map = tex; this.faceMat.needsUpdate = true }
      this.faceMat.emissive.set(0xffffff); this.faceMat.emissiveMap = tex; this.faceMat.emissiveIntensity = 0.35
    } else if (this.card && this.faceMat.map !== this.stillMap) { this.faceMat.map = this.stillMap; this.faceMat.emissiveMap = null; this.faceMat.needsUpdate = true }
    if (local >= 0) {
      this.progress.style.display = ''
      this.progress.style.width = (1920 * clamp(local / this.v1.duration)).toFixed(1) + 'px'
    }
    // 光扫过相纸
    if (this.card) {
      const u = this.faceMat.userData.sweep
      u.uSweepDir.value.set(1, 0, 0.4).normalize(); u.uSweepWidth.value = 0.6; u.uSweepEdge.value = 0
      u.uSweepPos.value = lerp(-3, 3, io(t, DIVE[0], DIVE[1] + B)); u.uSweepPower.value = 0.12
    }
    this.cap1.at(t, SPLIT + 10)
    return { focus: focusDist(cam, new THREE.Vector3(0, 0.06, 0)), aperture: lerp(0.006, 0.0015, k), maxblur: 0.006, exposure: 1.0, bloom: 0.06, bloomThreshold: 3.0, vignette: 0.28 }
  },

  async update4b(t) {
    this.scene = this.bScene; this.camera = this.bCam
    const cam = this.bCam
    // V1 继续播（时间与 4a 连续）
    if (this.v1.ok) {
      const tex = await this.v1.seek(t - PLAY0)
      if (tex && this.v1Mat.emissiveMap !== tex) { this.v1Mat.emissiveMap = tex; this.v1Mat.needsUpdate = true }
    }
    if (this.atlas) await this.atlas.seek(t - SPLIT)
    // 镜头：从 V1 填满画面 → 急速拉远 → 侧面 30° 掠过整面墙
    const fillD = (CH / 2) / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * 0.975 + 0.026
    const p0 = new THREE.Vector3(0, 0, fillD)
    const ang = THREE.MathUtils.degToRad(55)          // 视线与墙面法线 55°（与墙面约 35°）
    const R = 11.5
    const p1 = new THREE.Vector3(Math.sin(ang) * R + 1.0, 0.9, Math.cos(ang) * R)
    const p2 = new THREE.Vector3(Math.sin(ang) * R - 4.2, 1.2, Math.cos(ang) * R - 0.6)
    const kp = io(t, PULL[0], PULL[1])
    const ks = io(t, PULL[1] - 0.2, this.end + 0.4)
    const pos = p0.clone().lerp(p1, kp).lerp(p2, ks * 0.85)
    const look = new THREE.Vector3(0, 0, 0).lerp(new THREE.Vector3(-1.4, 0, 0), kp).lerp(new THREE.Vector3(-5.2, -0.1, 0), ks * 0.85)
    cam.position.copy(pos); cam.up.set(0, 1, 0); cam.lookAt(look)
    // 铝边和玻璃上的反光随镜头掠过
    for (const u of [this.cellSweep, this.aluSweep, this.v1Sweep].filter(Boolean)) {
      u.uSweepDir.value.set(1, 0, 0); u.uSweepWidth.value = 0.8; u.uSweepEdge.value = 0.4
      u.uSweepPos.value = lerp(6, -7, io(t, PULL[1], this.end)); u.uSweepPower.value = 0.35
    }
    this.bRig.moveRim(new THREE.Vector3(lerp(9, -2, io(t, PULL[1], this.end)), 1.2, 3.2), new THREE.Vector3(0, 0, 0))
    // 朱砂计数器：每 1/16 拍跳一次，1 → 100
    if (t >= COUNT[0]) {
      const steps = Math.round((COUNT[1] - COUNT[0]) / (B / 16))
      const i = Math.min(steps, Math.floor((t - COUNT[0]) / (B / 16)))
      const n = Math.round(1 + 99 * Math.pow(i / steps, 1.6))
      this.counter.style.display = ''
      this.counter.textContent = String(n)
      this.counter.style.opacity = io(t, COUNT[0], COUNT[0] + 0.15).toFixed(3)
    }
    this.cap2.at(t)
    const focusP = kp < 0.6 ? new THREE.Vector3(0, 0, 0) : look
    return { focus: focusDist(cam, focusP), aperture: lerp(0.002, 0.008, kp), maxblur: 0.007, exposure: 1.0, bloom: 0.22, bloomThreshold: 0.85, bloomRadius: 0.5 }
  },
}
export default S
