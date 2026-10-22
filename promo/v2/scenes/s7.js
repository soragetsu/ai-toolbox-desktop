// S7 · 46.79 → 51.24s　墨与宣（PLAN-v2 §5）
// 玻璃屏正对镜头，屏上是 U1 工作台墨主题；一道竖向光幕从左到右扫过，扫过的地方屏幕变成宣主题（U1p），
// 背景也从墨变宣；扫完再扫回来一次（回到墨），两次各占一小节；屏幕边框的反光随光幕同步移动。
// 文案「墨，或宣。」：宣色背景下字用墨色，墨色背景下字用宣色（按光幕位置把同一句话裁成两半）。
import * as THREE from 'three'
import { beat, bar, B, io, prog, lerp, clamp, C } from '../lib/timeline.js'
import { baseScene, focusDist, toScreen } from '../lib/scene-base.js'
import { makeRig, upperLeft45 } from '../lib/lights.js'
import * as M from '../lib/materials.js'
import { glassScreen } from '../lib/objects.js'
import { caption } from '../lib/captions.js'
import { preTone } from '../lib/tone.js'
import * as A from '../lib/assets.js'

const SW = 4.3
const BACK_Z = -2.2
const X0 = -4.8, X1 = 4.8                       // 光幕扫过的世界 x 范围（背景平面上）

const S = {
  name: 'S7 墨与宣', start: bar(21), end: bar(23),
  async setup(ctx) {
    const { scene, camera } = baseScene(ctx, { bg: 0x000000, mm: 50, near: 0.3, far: 60 })
    this.scene = scene; this.camera = camera

    // 背景墙：左宣右墨，分界随光幕移动（不受光，颜色经 ACES 反解后正好是墨 / 宣）
    this.backMat = new THREE.ShaderMaterial({
      uniforms: { uSplit: { value: X0 }, uA: { value: preTone(0xf2ede4) }, uB: { value: preTone(0x18181b) }, uSoft: { value: 0.05 } },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: 'uniform float uSplit, uSoft; uniform vec3 uA, uB; varying vec3 vW; void main(){ float k = smoothstep(uSplit - uSoft, uSplit + uSoft, vW.x); gl_FragColor = vec4(mix(uA, uB, k), 1.0); }',
    })
    const back = new THREE.Mesh(new THREE.PlaneGeometry(40, 24), this.backMat)
    back.position.z = BACK_Z
    scene.add(back)
    // 背景墙上的阴影（玻璃屏的软投影）
    const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(40, 24), new THREE.ShadowMaterial({ opacity: 0.32, color: 0x2a2520 }))
    shadowCatcher.position.z = BACK_Z + 0.01
    shadowCatcher.receiveShadow = true
    scene.add(shadowCatcher)

    // 光幕：一条竖向发光带（加色），贴着背景墙
    this.curtainMat = new THREE.ShaderMaterial({
      uniforms: { uI: { value: 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform float uI; varying vec2 vUv; void main(){ float d = abs(vUv.x - 0.5) * 2.0; float a = exp(-d*d*9.0) * 0.9 + exp(-d*d*120.0) * 2.5; float v = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.75, vUv.y); gl_FragColor = vec4(vec3(1.0, 0.985, 0.955) * a * v * uI, 1.0); }',
    })
    this.curtain = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 16), this.curtainMat)
    this.curtain.position.z = BACK_Z + 0.05
    scene.add(this.curtain)

    // 玻璃屏：U1（墨）为主图，U1p（宣）为第二张，按光幕位置在屏上分界
    const u1 = await A.texture('U1.png'), u1p = await A.texture('U1p.png')
    if (u1 && !u1p) A.warn('U1p.png（只显示墨主题）')
    this.screen = glassScreen(u1, { width: SW, mix2: u1p || null })
    this.screen.position.set(0, 0.3, 0)
    scene.add(this.screen)

    const target = new THREE.Vector3(0, 0.3, 0)
    this.rig = makeRig(scene, {
      target,
      key: { pos: upperLeft45(target, 7, 0.9), w: 4, h: 4, intensity: 2.4 },
      rim: { pos: new THREE.Vector3(X0, 0.2, 2.2), w: 0.25, h: 7, intensity: 60 },     // 跟着光幕走的窄条光：边框反光随之移动
      fill: { intensity: 0.06 },
      shadow: { extent: 6, intensity: 0.5, near: 0.5, far: 30 },
    })

    // 文案：两层同一句话，按光幕在画面上的位置裁切
    const opt = { x: 960, y: 1012, align: 'center', valign: 'bottom', size: 84, cls: 'zh', html: '墨，或宣。', t: beat(85) }
    this.capInk = caption(ctx.layer, { ...opt, color: 'var(--ink)' })      // 宣色背景上
    this.capPaper = caption(ctx.layer, { ...opt, color: 'var(--paper)' })  // 墨色背景上
  },

  /** 光幕的世界 x：第一小节左→右，第二小节右→左 */
  curtainX(t) {
    const m = bar(22)
    return t < m ? lerp(X0, X1, io(t, this.start + 0.05, m - 0.05)) : lerp(X1, X0, io(t, m + 0.05, this.end - 0.05))
  },

  update(t) {
    const cam = this.camera
    cam.position.set(0, 0.2, lerp(9.6, 9.2, io(t, this.start, this.end)))
    cam.lookAt(0, 0.2, 0)
    const x = this.curtainX(t)
    this.backMat.uniforms.uSplit.value = x
    this.curtain.position.x = x
    // 屏幕上的分界：光幕从背景墙投到屏幕平面（按相机透视换算到 z=0 平面上的 x）
    const k = (0 - cam.position.z) / (BACK_Z - cam.position.z)
    const xs = cam.position.x + (x - cam.position.x) * k
    const sm = this.screen.userData.screenMat
    if (sm) {
      const u = sm.userData.sweep
      u.uSplitX.value = xs; u.uSplitSoft.value = 0.03
      u.uSweepDir.value.set(1, 0, 0); u.uSweepPos.value = xs; u.uSweepWidth.value = 0.12; u.uSweepEdge.value = 0; u.uSweepPower.value = 0.35
    }
    const fu = this.screen.userData.frameMat.userData.sweep
    fu.uSweepDir.value.set(1, 0, 0); fu.uSweepPos.value = xs; fu.uSweepWidth.value = 0.18; fu.uSweepEdge.value = 0.6; fu.uSweepPower.value = 1.4
    this.rig.moveRim(new THREE.Vector3(xs, 0.3, 2.2), new THREE.Vector3(xs, 0.3, 0))
    this.curtainMat.uniforms.uI.value = 1

    // 文案按光幕的屏幕 x 裁成两半：左边（宣）墨字，右边（墨）宣字
    const sx = toScreen(cam, new THREE.Vector3(x, -3.2, BACK_Z)).x
    this.capInk.at(t, this.end + 1); this.capPaper.at(t, this.end + 1)
    // clip-path 的 inset 是相对元素自身的：换算到元素坐标
    const r = this.capInk.el.getBoundingClientRect(), stage = document.getElementById('stage').getBoundingClientRect()
    const scale = stage.width / 1920
    const left = (r.left - stage.left) / scale, width = r.width / scale
    const cut = clamp(sx - left, 0, width)
    this.capInk.el.style.clipPath = `inset(-60px ${(width - cut).toFixed(2)}px -60px -60px)`
    this.capPaper.el.style.clipPath = `inset(-60px -60px -60px ${cut.toFixed(2)}px)`

    return { focus: focusDist(cam, new THREE.Vector3(0, 0.3, 0)), aperture: 0.002, maxblur: 0.004, exposure: 1.0, bloom: 0.15, bloomThreshold: 2.2, vignette: 0.28 }
  },
}
export default S
