// S3 · 17.83 → 24.51s　一组海报（PLAN-v2 §5）
// bar(8) 硬切：A0 成图全屏铺满；之后 A1～A6 逐张全屏，各带 3% 慢推（Ken Burns）。
// 最后：8 张海报变成有厚度的相纸，在宣色背景上排成一排，主光左上，地面软阴影，依次被扫光掠过；文案「一组海报。」
// 转场：最靠前的一张相纸翻转 180°，背面正是 A0 —— 匹配切进 S4（A0 相纸平放）。
//
// 时间分配说明：§5 写的是「每 2 拍切一张 A1～A6」，但本段只有 12 拍（bar 8→11），放不下 A0 + 6×2 拍 + 收尾。
// 这里取：A0 2 拍（冲击最大）→ A1～A6 各 1 拍 → 最后 4 拍相纸排队（前 2 拍扫光、后 2 拍文案 + 翻转）。
import * as THREE from 'three'
import { beat, bar, B, io, prog, lerp, CSS } from '../lib/timeline.js'
import { baseScene, focusDist } from '../lib/scene-base.js'
import { makeRig, upperLeft45 } from '../lib/lights.js'
import * as M from '../lib/materials.js'
import { photoCard, ground } from '../lib/objects.js'
import { caption } from '../lib/captions.js'
import { preTone } from '../lib/tone.js'
import * as A from '../lib/assets.js'

const ROW0 = beat(40)            // 相纸排队开始
const FLIP = [beat(42.5), beat(43.75)]
const CARD_H = 1.0, CARD_W = 16 / 9

const S = {
  name: 'S3 一组海报', start: bar(8), end: bar(11),
  async setup(ctx) {
    // ---------- 全屏海报：相纸平面 + 左上主光 + 很淡的纸面高光 ----------
    const f = baseScene(ctx, { bg: 0x000000, mm: 50, near: 0.5, far: 30 })
    this.fScene = f.scene; this.fCam = f.camera
    this.flashTex = []
    for (const p of ['A0.jpg', 'A1_l.jpg', 'A2_l.jpg', 'A3_l.jpg', 'A4_l.jpg', 'A5_l.jpg', 'A6_l.jpg']) {
      const t = await A.texture(A.first(p, p.replace('_l', '_p')) || p)
      if (t) { const c = t.clone(); c.needsUpdate = true; M.coverUV(c, 16 / 9); this.flashTex.push(c) } else this.flashTex.push(null)
    }
    this.flashMat = new THREE.MeshPhysicalMaterial({ roughness: 0.55, clearcoat: 0.3, clearcoatRoughness: 0.3, envMapIntensity: 0.2, emissive: 0xffffff, emissiveIntensity: 0.62 })
    this.flashSweep = M.addSweep(this.flashMat)
    this.flash = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 1.8), this.flashMat)
    this.fScene.add(this.flash)
    this.fRig = makeRig(this.fScene, {
      target: new THREE.Vector3(0, 0, 0),
      key: { pos: new THREE.Vector3(-3.2, 3.2, 3.0), w: 3, h: 3, intensity: 2.6 },
      rim: { pos: new THREE.Vector3(3, 0, -2), w: 0.2, h: 3, intensity: 0 },
      fill: { intensity: 0.04 }, shadow: false,
    })

    // ---------- 相纸一排：宣色无缝背景 ----------
    const r = baseScene(ctx, { bg: 0xf2ede4, mm: 50, near: 0.3, far: 60 })
    this.rScene = r.scene; this.rCam = r.camera
    this.rScene.background = preTone(0xf2ede4)
    this.rScene.add(ground({ shadowOnly: true, opacity: 0.42 }))
    this.cards = []
    const a0 = await A.texture('A0.jpg')
    for (let i = 0; i < 8; i++) {
      const p = A.first(`A${i + 1}_l.jpg`, `A${i + 1}_p.jpg`)
      const tex = p ? await A.texture(p) : (A.warn(`A${i + 1}_l.jpg`), null)
      if (!tex) continue
      const last = i === 7
      const card = photoCard(tex, { w: CARD_W, h: CARD_H, backTex: last ? a0 : null })
      // 由远到近：A1 最远（左后），A8 最近（右前）
      const k = 7 - i
      card.position.set(-k * 1.75, CARD_H / 2 + 0.16, -k * 1.45)
      card.rotation.y = 0.5
      card.userData.idx = i
      this.rScene.add(card)
      const cs = M.contactShadow(CARD_W * 1.05, 0.5, 0.35)
      cs.rotation.x = -Math.PI / 2
      cs.position.set(card.position.x, 0.002, card.position.z + 0.05)
      cs.rotation.z = 0.5
      this.rScene.add(cs)
      this.cards.push(card)
    }
    this.hero = this.cards.find((c) => c.userData.idx === 7) || null
    const tgt = new THREE.Vector3(-3.5, 0.6, -4)
    this.rRig = makeRig(this.rScene, {
      target: tgt,
      key: { pos: tgt.clone().add(new THREE.Vector3(-6, 7.5, 5)), w: 6, h: 6, intensity: 3.4 },
      rim: { pos: new THREE.Vector3(4, 2.6, -8), w: 0.4, h: 6, intensity: 22 },
      fill: { intensity: 0.35, color: 0xf2ede4 },
      shadow: { extent: 9, intensity: 1.1, size: 2048 },
    })
    this.cap = caption(ctx.layer, { x: 300, y: 860, align: 'left', size: 84, cls: 'zh', color: 'var(--ink)', html: '一组海报。', t: beat(40.5) })
  },

  update(t) {
    if (t < ROW0) return this.updateFlash(t)
    return this.updateRow(t)
  },

  updateFlash(t) {
    this.scene = this.fScene; this.camera = this.fCam
    // A0 占 2 拍，之后每拍一张
    const k = t < beat(34) ? 0 : 1 + Math.floor((t - beat(34)) / B)
    const i = Math.min(6, k)
    const st = i === 0 ? this.start : beat(34) + (i - 1) * B
    const en = i === 0 ? beat(34) : st + B
    const tex = this.flashTex[i]
    this.flash.visible = !!tex
    if (tex && this.flashMat.map !== tex) { this.flashMat.map = tex; this.flashMat.emissiveMap = tex; this.flashMat.needsUpdate = true }
    // 铺满画面：50mm 下 1.8 高的平面在 4.405 处正好填满；再慢推 3%
    const d0 = 0.9 / Math.tan(THREE.MathUtils.degToRad(this.fCam.fov / 2)) * 0.985
    const kb = io(t, st, en + B * 0.5)
    this.fCam.position.set(0, 0, d0 / (1 + 0.03 * kb))
    this.fCam.lookAt(0, 0, 0)
    // 纸面高光：一条很宽很淡的反光从左上缓缓滑过
    this.flashSweep.uSweepDir.value.set(1, -0.6, 0).normalize()
    this.flashSweep.uSweepWidth.value = 0.9
    this.flashSweep.uSweepEdge.value = 0
    this.flashSweep.uSweepPos.value = lerp(-2.4, -0.6, prog(t, st, en))
    this.flashSweep.uSweepPower.value = 0.06
    return { aperture: 0, exposure: 1.0, bloom: 0.1, bloomThreshold: 1.6, vignette: 0.3 }
  },

  updateRow(t) {
    this.scene = this.rScene; this.camera = this.rCam
    const cam = this.rCam
    // 总览：右前方俯视这一排；翻转时推到最近那张的正面
    const p0 = new THREE.Vector3(3.4, 1.9, 6.6), l0 = new THREE.Vector3(-4.2, 0.5, -3.6)
    const drift = io(t, ROW0, FLIP[0])
    p0.x -= 0.25 * drift; p0.z -= 0.35 * drift
    const k = io(t, FLIP[0] - B * 0.25, this.end)
    let p = p0, l = l0
    if (this.hero) {
      const h = this.hero.position
      const n = new THREE.Vector3(Math.sin(0.5), 0, Math.cos(0.5))   // 相纸翻转前的正面朝向
      const p1 = h.clone().add(n.multiplyScalar(3.35)).add(new THREE.Vector3(0, 0.08, 0))
      p = p0.clone().lerp(p1, k); l = l0.clone().lerp(h, k)
      // 翻转 180°，露出背面的 A0
      this.hero.rotation.y = 0.5 + Math.PI * io(t, FLIP[0], FLIP[1])
      this.hero.position.y = CARD_H / 2 + 0.16 + 0.12 * Math.sin(Math.PI * prog(t, FLIP[0], FLIP[1]))
    }
    cam.position.copy(p); cam.lookAt(l)
    // 扫光：由远到近依次掠过每一张
    const sk = io(t, ROW0 + 0.1, FLIP[0])
    const pos = lerp(-17.5, 1.5, sk)
    for (const c of this.cards) {
      for (const m of [c.userData.faceMat, c.userData.edgeMat, c.userData.backMat]) {
        if (!m) continue
        const u = m.userData.sweep
        u.uSweepDir.value.set(0.77, 0, 0.64)
        u.uSweepPos.value = pos
        u.uSweepWidth.value = 0.45
        u.uSweepEdge.value = 0.15
        u.uSweepPower.value = 0.55
      }
    }
    this.cap.at(t, FLIP[0])
    const focusOn = this.hero ? this.hero.position : l0
    const sweepCard = this.cards[Math.min(this.cards.length - 1, Math.max(0, Math.round(sk * (this.cards.length - 1))))]
    const fp = k > 0.05 || !sweepCard ? focusOn : sweepCard.position
    return { focus: focusDist(cam, fp), aperture: 0.004, maxblur: 0.006, exposure: 1.0, bloom: 0.08, bloomThreshold: 3.0, vignette: 0.22 }
  },
}
export default S
