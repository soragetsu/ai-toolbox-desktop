// T7 片尾（64–73.84s，对照参考片 63.5–73.84）：
// 「一支 AI 团队」→ 光弧飞入合成发光细环，「专家团」旋转卷入环心 → 环放大冲出画面
// → 硬切「营销，一个就够。」大字 → 上移，两块悬浮屏（ui/ 亮 / 墨主题工作台）从下方升起、慢摇、左滑
// → 硬切黑场光点 → 炸开成小漩涡（lib/particles.js）→ 收拢成风车 → 风车左移，旁边出 Helabogen 字标 → 光收掉回黑场
import * as THREE from 'three'
import { draw, D, FS_VERT, fsGeo, ADD } from '../lib/stage.js'
import { END as E } from '../lib/timing.js'
import { rasterText, textSprite, FONT_ZH, FONT_EN } from '../lib/text.js'
import { createParticles } from '../lib/particles.js'
import { loadSvgMask, motionSprite } from '../lib/msprite.js'
import { loadTexture, uiPlane } from '../lib/uiplane.js'
import { rng, clamp, lerp, inv, sstep, smooth, easeInOutCubic, easeOutCubic, easeInCubic, easeInOutSine, easeOutQuint } from '../lib/util.js'

const SHUTTER = 1 / 60
const WHITE = [0.949, 0.929, 0.894]
const COOL = [0.46, 0.56, 0.92], WARM = [0.95, 0.42, 0.32], AMBER = [0.92, 0.62, 0.30]

// —— 光场：底色 + 6 团高斯光（bg 模式不透明，glow 模式相加）——
const FIELD = /* glsl */ `
uniform vec3 uBase; uniform float uVig, uT;
uniform vec4 uB[6]; uniform vec4 uBC[6];   // (x, y, r, 强度)，(颜色, 光晕尾巴权重)
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 p = (vUv - 0.5) * vec2(1920.0, 1080.0);
  vec3 c = uBase * (1.0 - uVig * smoothstep(200.0, 1250.0, length(p * vec2(0.85, 1.2))));
  for (int i = 0; i < 6; i++) {
    float d = length(p - uB[i].xy) / uB[i].z;
    c += uBC[i].rgb * uB[i].w * (exp(-d * d) + uBC[i].a / (1.0 + 6.0 * d * d));
  }
  c += (hash(gl_FragCoord.xy + fract(uT * 7.3) * 91.7) - 0.5) / 255.0;
  gl_FragColor = vec4(max(c, 0.0), 0.0);
}
`
function field(additive) {
  const u = { uBase: { value: new THREE.Vector3() }, uVig: { value: 0 }, uT: { value: 0 },
    uB: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 1, 0)) }, uBC: { value: Array.from({ length: 6 }, () => new THREE.Vector4()) } }
  const mat = new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: FIELD, uniforms: u, ...(additive ? ADD : { depthTest: false, depthWrite: false }) })
  const mesh = new THREE.Mesh(fsGeo, mat); mesh.frustumCulled = false
  return {
    mesh, u,
    set(t, base, vig, blobs) {
      u.uT.value = t; u.uBase.value.set(...base); u.uVig.value = vig
      for (let i = 0; i < 6; i++) {
        const b = blobs[i]
        if (!b) { u.uB.value[i].set(0, 0, 1, 0); continue }
        u.uB.value[i].set(b.x, b.y, b.r, b.k); u.uBC.value[i].set(...b.c, b.halo || 0)
      }
    },
  }
}

// —— 发光细环：冷暖渐变沿环流动、白热芯、两层辉光；光弧从顶部顺时针飞入 ——
const RING = /* glsl */ `
uniform vec2 uC; uniform float uR, uW, uK, uSquash, uRot, uHead, uLen, uPhase, uHot;
uniform vec3 uCool, uWarm, uAmb;
varying vec2 vUv;
const float TAU = 6.2831853;
void main() {
  vec2 p = (vUv - 0.5) * vec2(1920.0, 1080.0) - uC;
  float cs = cos(uRot), sn = sin(uRot);
  vec2 q = vec2(cs * p.x + sn * p.y, -sn * p.x + cs * p.y);
  q.y /= uSquash;
  float r = length(q);
  float a = fract(atan(q.x, q.y) / TAU + 1.0);                 // 0 = 正上方，顺时针增加
  float d = abs(r - uR) * mix(1.0, 0.7, 1.0 - uSquash);
  // 光弧：头部在 uHead，向后拖 uLen（圈），尾巴渐隐；uLen ≥ 1 为整环
  float rel = fract(a - uHead + 1.0);                          // 0 = 头部，往顺时针方向是尾巴
  float arc = 1.0, head = 0.0;
  if (uLen < 1.0) {
    // 弧外的点按到头部端点的弧长算距离 → 头部是圆头，不会出现径向直线切口
    float dh = (1.0 - rel) * TAU * uR, dt = (rel - uLen) * TAU * uR;
    if (rel > uLen) { d = length(vec2(d, dh)); arc = dh < dt ? 1.0 : 0.0; rel = 0.0; }
    arc *= smoothstep(uLen, uLen * 0.3, rel);
    head = exp(-rel / 0.035) * 1.6;
  }
  // 颜色：冷暖两大块沿环缓慢流动，中间夹一点琥珀
  float k = 0.5 + 0.5 * cos(TAU * (a - uPhase));
  vec3 col = mix(uCool, uWarm, smoothstep(0.15, 0.85, k));
  col = mix(col, uAmb, 0.35 * exp(-pow((k - 0.5) / 0.12, 2.0)) * step(0.5, fract(a - uPhase + 0.25)));
  float hot = pow(0.5 + 0.5 * cos(TAU * (a - uPhase * 1.7 - 0.3)), 14.0) * uHot;   // 沿环流动的一颗亮点
  float core = exp(-pow(d / uW, 2.0));
  float g1 = exp(-d / (uW * 5.0)) * 0.45;
  float g2 = exp(-d / (uW * 26.0)) * 0.16;
  vec3 c = col * (g1 + g2) * (1.0 + hot * 1.5) + mix(col, vec3(1.0, 0.97, 0.94), 0.32 + 0.4 * hot) * core * (1.0 + hot);
  c *= arc * (1.0 + head) * uK;
  gl_FragColor = vec4(c, 0.0);
}
`

export async function createEndScene(stage, { n = 10000, sub = 4, seed = 7 } = {}) {
  const scale = stage.scale
  // 分辨率无关：布局全按逻辑 1920×1080；贴图栅格密度随 scale 提高（1080p 保持 2x，2K 2.67x，4K 4x），
  // 这样 mip 偏置做的模糊 / 辉光在逻辑像素里大小不变
  const RK = 2 * Math.max(1, scale)
  const MP = Math.round(512 * Math.max(1, scale) / 64) * 64   // 风车遮罩边长
  const bgF = field(false), glow = field(true)
  const ringU = { uC: { value: new THREE.Vector2(0, 0) }, uR: { value: 470 }, uW: { value: 2.2 }, uK: { value: 1 }, uSquash: { value: 1 }, uRot: { value: 0 },
    uHead: { value: 0 }, uLen: { value: 1 }, uPhase: { value: 0 }, uHot: { value: 1 },
    uCool: { value: new THREE.Vector3(...COOL) }, uWarm: { value: new THREE.Vector3(...WARM) }, uAmb: { value: new THREE.Vector3(...AMBER) } }
  const ring = new THREE.Mesh(fsGeo, new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: RING, uniforms: ringU, ...ADD }))
  ring.frustumCulled = false

  // —— 文字 ——
  const dark = (sp) => { sp.u.uLight.value = 0; sp.u.uColor.value.setRGB(...WHITE); return sp }
  const T = (text, family, weight, size, spacing = 0) => dark(textSprite(rasterText(text, { family, weight, size, spacing, k: RK })))
  const inkW = (sp) => sp.r.ink.x1 - sp.r.ink.x0
  // 1. 一支 AI 团队
  const L1a = T('一支', FONT_ZH, 400, 80), L1b = T('AI 团队', FONT_ZH, 400, 80)
  const l1g = 80 * 0.3, l1W = inkW(L1a) + l1g + inkW(L1b)
  const l1aX = -l1W / 2 + inkW(L1a) / 2, l1bX = l1W / 2 - inkW(L1b) / 2
  L1b.u.uGradScale.value = inkW(L1b) * 1.3
  // 2. 环心「专家团」
  const RW = T('专家团', FONT_ZH, 500, 196, 4)
  // 3. 营销，一个就够。
  const TS = 100
  const T3a = T('营销，', FONT_ZH, 400, TS), T3b = T('一个就够。', FONT_ZH, 400, TS)
  const aAdv = T3a.r.advance                          // 「，」后面带全角留白，用 advance 排版
  const t3W = aAdv + inkW(T3b)
  const t3aX = -t3W / 2 + inkW(T3a) / 2, t3bX = -t3W / 2 + aAdv + inkW(T3b) / 2
  T3b.u.uGrad.value = 1; T3b.u.uGradScale.value = inkW(T3b) * 1.15
  const SUB = T('生图 · 生视频 · 剪辑 · 专家团 · 获客', FONT_ZH, 300, 22, 1.5)
  SUB.u.uColor.value.setRGB(0.62, 0.59, 0.56)
  const NOTE = T('画面经缩短与模拟', FONT_ZH, 400, 15)
  NOTE.u.uColor.value.setRGB(0.6, 0.57, 0.53)
  NOTE.place(-960 + 40 + inkW(NOTE) / 2, -540 + 34)

  // —— 两块悬浮屏 ——
  const [texL, texK] = await Promise.all([loadTexture('./scenes/end/screen-light.jpg'), loadTexture('./scenes/end/screen-ink.jpg')])
  // 贴图分辨率随 tools/end-screens.js --res 变化，平面尺寸固定按 2880×1800 逻辑单位（窗口 1440×900 @2x）
  const scrL = uiPlane({ ...texL, w: 2880, h: 1800 }), scrK = uiPlane({ ...texK, w: 2880, h: 1800 })
  // 景深模糊是 mip 偏置（按屏幕像素算），高分辨率下补一点，保持逻辑像素里的虚化量
  const dofK = 1 + 0.6 * Math.log2(Math.max(1, scale))
  for (const s of [scrL, scrK]) { s.u.uDof.value *= dofK; s.u.uMaxBlur.value *= dofK }
  for (const s of [scrL, scrK]) { s.u.uRadius.value = 44; s.shadow.material.uniforms.uOpacity.value = 0.5 }
  scrL.group.scale.setScalar(0.31); scrK.group.scale.setScalar(0.47)
  scrK.u.uRim.value = 0.75
  const cam = new THREE.PerspectiveCamera(30, 16 / 9, 10, 40000)
  const FOC = 540 / Math.tan(15 * Math.PI / 180)    // 30° 视角下 1 单位 = 1px 的距离

  // —— 风车 + 字标 ——
  const mask = await loadSvgMask('../v2/assets/mark.svg', MP)
  const mill = motionSprite(mask)
  const WM = 104
  const wmR = rasterText('Helabogen', { family: FONT_EN, weight: 500, size: WM, spacing: -2.5 * WM / 150, k: RK })
  const wm = dark(textSprite(wmR))
  const cap = wmR.asc, markInk = cap * 1.32, gapM = cap * 0.46
  const textW = wmR.ink.x1 - wmR.ink.x0, total = markInk + gapM + textW
  const LX = -total / 2, LY = 0
  const textCx = LX + markInk + gapM + textW / 2
  wm.place(textCx, LY)
  const X0 = textCx - textW / 2, X1 = textCx + textW / 2
  const gradScale = total * 1.1
  wm.u.uGrad.value = 1; wm.u.uGradScale.value = gradScale; wm.u.uShowSoft.value = 40
  mill.u.uGradScale.value = gradScale; mill.u.uLight.value = 0
  const FORM = 190                                    // 风车在画面中心拼成时的墨迹尺寸
  const formC = { x: 0, y: LY }, homeC = { x: LX + markInk / 2, y: LY }
  const sizeOf = (ink) => ink / (1 - 2 * mask.padFrac)

  // —— 粒子：光点 → 小漩涡 → 风车 ——
  const r = rng(seed * 17 + 3)
  const md = mask.canvas.getContext('2d').getImageData(0, 0, MP, MP).data
  const mc = []
  for (let i = 0, q = 0; i < md.length; i += 4, q++) if (md[i + 3] > 140) mc.push(q)
  const start = new Float32Array(n * 3), target = new Float32Array(n * 4), rand = new Float32Array(n * 4)
  const fs = sizeOf(FORM), [a0, a1] = E.assemble, dA = 0.38
  for (let i = 0; i < n; i++) {
    const g = Math.sqrt(-2 * Math.log(r() + 1e-6)) * 5, th = r() * 6.2832
    start[i * 3] = formC.x + g * Math.cos(th); start[i * 3 + 1] = formC.y + g * Math.sin(th)
    start[i * 3 + 2] = E.burst - 0.02 + r() * 0.05
    const kind = r() < 0.7 ? 1 : 0
    const q = mc[Math.floor(r() * mc.length)]
    const tx = formC.x + ((q % MP + r()) / MP - 0.5) * fs, ty = formC.y - ((Math.floor(q / MP) + r()) / MP - 0.5) * fs
    const ang = (Math.atan2(ty - formC.y, tx - formC.x) / 6.2832 + 1.25) % 1        // 按角度顺序归位：像被卷进风车
    target[i * 4] = tx; target[i * 4 + 1] = ty; target[i * 4 + 3] = kind
    target[i * 4 + 2] = kind ? a0 + ang * (a1 - a0) + r() * 0.06 : lerp(70.45, 70.85, r())
    for (let k = 0; k < 4; k++) rand[i * 4 + k] = r()
    rand[i * 4 + 3] *= 0.98                           // R.w > 0.985 是贴镜头的大光斑，片尾不要
  }
  target.rand = rand
  const parts = createParticles({ n, start, target, scale })
  const pu = parts.uniforms
  pu.uAssDur.value = dA; pu.uGradScale.value = gradScale; pu.uKeyScale.value = 300; pu.uLight.value = 0
  pu.uC.value.set(formC.x, formC.y, 0)
  pu.uVortex.value.set(E.burst - 0.02, E.burst + 0.3)
  pu.uDiskR.value.set(22, 175)
  pu.uKick.value.set(0.06, 0.22, 0.35)   // 小漩涡：不往左上甩、盘要薄，像一团被拧紧的光
  pu.uCollapse.value.set(1e6, 1e6 + 1)   // 不收成横带，直接从漩涡卷进风车
  pu.uBand.value.set(formC.x - 40, formC.y)
  pu.uBandSize.value.set(520, 300)
  pu.uOmega.value = 4.2
  pu.uTilt.value = 0.42
  pu.uOpacity.value = 0.85
  pu.uSize.value = 1.5

  // —— 时间函数 ——
  const gradPhase = (t) => (t - 70.6) * 0.22 - 0.35   // 风车拼成时落在朱砂→珊瑚→琥珀段，不扫到米白
  const flowRing = (t) => (t - 64.8) * 0.28
  const ringR = (t) => t < E.grow[0] ? lerp(455, 470, smooth(inv(E.ring[0], E.grow[0], t))) : lerp(470, 1350, easeInCubic(inv(E.grow[0], E.cut1, t)))
  const millAt = (t) => {
    const k = easeInOutCubic(inv(E.slide[0], E.slide[1], t))
    const x = lerp(formC.x, homeC.x, k), y = lerp(formC.y, homeC.y, k)
    const size = sizeOf(lerp(FORM, markInk, k))
    const angle = -6.2832 * 0.5 * easeInOutSine(inv(E.slide[0], E.slide[1] + 0.1, t))   // 滑过去时转半圈
    return { x, y, angle, size, alpha: 1 }
  }
  const outK = (t) => 1 - sstep(E.out[0], E.out[1], t)
  const screensCam = (t) => {
    const kd = easeInOutSine(inv(E.screens[0], E.exit[0], t))
    const ke = easeInCubic(inv(E.exit[0], E.exit[1] + 0.05, t))
    return { x: lerp(-60, 170, kd) + 1100 * ke, y: lerp(-30, 10, kd), z: lerp(2650, 2520, kd), yaw: lerp(0.02, -0.05, kd) - 0.12 * ke }
  }

  function drawText(sp, x, y, s, o, blur = 0) {
    sp.place(x, y, s); sp.mesh.rotation.z = 0
    sp.u.uOpacity.value = o; sp.u.uBlur.value = blur
    if (o > 0.002) draw(stage, sp.mesh)
  }

  function render(t) {
    const R = stage.renderer
    R.setRenderTarget(null)
    // ============ 1. 一支 AI 团队 + 发光圆环（64.0–66.567）============
    if (t < E.cut1) {
      bgF.set(t, [0.071, 0.068, 0.078], 0.35, [{ x: 0, y: 0, r: 900, k: 0.025 * sstep(E.ring[0], E.ring[1], t) + 0.05 * sstep(E.grow[0], E.cut1, t), c: [0.6, 0.4, 0.5] }])
      draw(stage, bgF.mesh)
      if (t < E.line[1] + 0.1) {
        const a = sstep(E.line[0], E.line[0] + 0.14, t) * (1 - sstep(E.line[1] - 0.1, E.line[1] + 0.06, t))
        const bl = 2.4 * (1 - sstep(E.line[0], E.line[0] + 0.16, t)) + 3 * sstep(E.line[1] - 0.1, E.line[1] + 0.06, t)
        const s = lerp(1.0, 0.985, inv(E.line[0], E.line[1], t))
        drawText(L1a, l1aX * s, 0, s, a, bl)
        L1b.u.uGrad.value = 1 - sstep(64.12, 64.42, t)
        L1b.u.uGradPhase.value = -(t - 64) * 0.9
        drawText(L1b, l1bX * s, 0, s, a, bl)
      }
      if (t >= E.comet[0]) {
        // 光弧飞入：头部从右上方顺时针绕，弧长变长；合拢后整环，压扁的椭圆转正
        const kc = inv(E.comet[0], E.ring[1], t)
        ringU.uHead.value = 0.1 - 1.0 * (0.75 * Math.pow(kc, 1.25) + 0.25 * easeOutCubic(kc))   // 头部从右上方逆时针绕（参考 64.8 顶部 → 65.0 左上 → 65.2 绕到右下）
        ringU.uLen.value = t >= E.ring[1] ? 1 : lerp(0.1, 1.05, Math.pow(kc, 1.3))
        ringU.uSquash.value = lerp(0.62, 1, easeOutCubic(inv(E.comet[0], E.ring[1] + 0.15, t)))
        ringU.uRot.value = lerp(-0.5, 0, easeOutCubic(inv(E.comet[0], E.ring[1] + 0.15, t)))
        ringU.uR.value = ringR(t)
        ringU.uW.value = 2.0 + 1.6 * sstep(E.grow[0], E.cut1, t)
        ringU.uK.value = (0.75 + 0.35 * sstep(E.ring[0], E.ring[1], t)) * (1 + 1.6 * easeInCubic(inv(E.grow[0], E.cut1, t)))
        ringU.uPhase.value = flowRing(t)
        ringU.uHot.value = sstep(E.ring[0], E.ring[1] + 0.2, t)
        draw(stage, ring)
      }
      if (t >= E.word[0]) {
        // 「专家团」旋转卷入环心，带几层残影
        const wk = (tt) => easeOutQuint(inv(E.word[0], E.word[1], tt))
        const grow = 1 + 0.28 * easeInCubic(inv(E.grow[0], E.cut1, t))
        RW.u.uGlow.value = 0.35 + 0.5 * sstep(E.grow[0], E.cut1, t)
        for (let e = 4; e >= 0; e--) {
          const tt = t - e * 0.035
          if (tt < E.word[0]) continue
          const k = wk(tt)
          const ang = lerp(-1.1, 0, k), s = lerp(0.5, 1, k) * grow
          RW.place(0, -6, s); RW.mesh.rotation.z = ang
          RW.u.uOpacity.value = (e === 0 ? 1 : 0.45 * (1 - e / 5) * (1 - k)) * sstep(E.word[0], E.word[0] + 0.06, tt)
          RW.u.uBlur.value = 1.6 * (1 - k) + e * 0.5
          RW.u.uGrad.value = 1 - sstep(0.4, 1, k); RW.u.uGradScale.value = 420; RW.u.uGradPhase.value = -(tt - 65) * 1.4
          draw(stage, RW.mesh)
        }
        RW.mesh.rotation.z = 0
      }
      // 切前一闪
      const fl = sstep(66.42, E.cut1, t)
      if (fl > 0) { glow.set(t, [0, 0, 0], 0, [{ x: 0, y: 0, r: 1100, k: 0.35 * fl, c: [0.95, 0.85, 0.85], halo: 0.2 }]); draw(stage, glow.mesh) }
      return
    }
    // ============ 2. 营销，一个就够。+ 两块悬浮屏（66.567–69.9）============
    if (t < E.cut2) {
      const lift = easeInOutCubic(inv(E.lift[0], E.lift[1], t))
      const ex = sstep(E.exit[0], E.exit[1], t)
      const lum = (0.55 + 0.45 * sstep(E.lift[0], E.lift[0] + 0.25, t)) * (1 - 0.75 * ex)
      bgF.set(t, [0.072 * lum, 0.068 * lum, 0.082 * lum], 0.4, [
        { x: 520 + 60 * Math.sin(t * 0.4), y: -420, r: 760, k: 0.10 * lum, c: WARM },
        { x: -620, y: 380 - 30 * Math.cos(t * 0.3), r: 820, k: 0.085 * lum, c: [0.36, 0.44, 0.66] },
        { x: 150, y: -560, r: 500, k: 0.06 * lum * sstep(E.screens[0], E.screens[1], t), c: AMBER },
      ])
      draw(stage, bgF.mesh)
      // 悬浮屏
      if (t >= E.screens[0]) {
        const c = screensCam(t)
        cam.position.set(c.x, c.y, c.z)
        cam.lookAt(c.x + Math.sin(c.yaw) * -c.z, c.y - 60, 0)
        cam.updateMatrixWorld()
        const rise = (d) => easeOutQuint(inv(E.screens[0] + d, E.screens[1] + d, t))
        const kL = rise(0), kK = rise(0.08)
        const o = (1 - sstep(E.exit[0] + 0.15, E.exit[1], t))
        // 后面那块：墨主题专家团
        scrK.group.position.set(330, -330 - 1100 * (1 - kK), -620)
        scrK.group.rotation.set(-0.06, 0.52 - 0.12 * (1 - kK), 0.015)
        scrK.u.uOpacity.value = o * sstep(0, 0.3, kK); scrK.shadow.material.uniforms.uOpacity.value = 0.5 * o
        scrK.u.uFocus.value = cam.position.distanceTo(new THREE.Vector3(-400, -400, 140)); scrK.u.uT.value = t
        draw(stage, scrK.group, cam)
        // 前面那块：亮主题工作台
        scrL.group.position.set(-440, -390 - 1000 * (1 - kL), 140)
        scrL.group.rotation.set(-0.05, 0.36 - 0.16 * (1 - kL), 0.02)
        scrL.u.uOpacity.value = o * sstep(0, 0.3, kL); scrL.shadow.material.uniforms.uOpacity.value = 0.5 * o
        scrL.u.uFocus.value = scrK.u.uFocus.value; scrL.u.uT.value = t
        draw(stage, scrL.group, cam)
        drawText(NOTE, NOTE.mesh.position.x, NOTE.mesh.position.y, 1, 0.85 * sstep(E.screens[0], E.screens[1], t) * (1 - ex), 0)
        NOTE.place(-960 + 40 + inkW(NOTE) / 2, -540 + 34)
      }
      // 标题
      const s = lerp(lerp(1.06, 1.0, easeOutCubic(inv(E.title[0], E.title[1], t))), 0.6, lift)
      const y = lerp(10, 392, lift) - 40 * easeInCubic(ex) * 0
      const a = sstep(E.cut1, E.cut1 + 0.08, t) * (1 - sstep(E.exit[0] + 0.1, E.exit[1], t))
      const xo = -260 * easeInCubic(ex)
      drawText(T3a, t3aX * s + xo, y, s, a, 1.5 * (1 - sstep(E.cut1, E.cut1 + 0.12, t)))
      T3b.u.uGradPhase.value = -(t - E.cut1) * 0.35
      drawText(T3b, t3bX * s + xo, y, s, a, 1.5 * (1 - sstep(E.cut1, E.cut1 + 0.12, t)))
      drawText(SUB, xo, y - 62, 1, a * sstep(E.lift[0] + 0.2, E.lift[1] + 0.1, t), 0)
      return
    }
    // ============ 3. 光点 → 粒子 → 风车 → Helabogen → 黑场（69.9–73.84）============
    const [b0, b1, b2] = E.bloom
    const bl = sstep(b0, b1, t) * (1 - sstep(b1, b2, t))
    const ok = outK(t)
    bgF.set(t, [0, 0, 0], 0, [
      { x: -640, y: 400, r: 820, k: 0.17 * bl, c: WARM },
      { x: -460, y: -440, r: 780, k: 0.11 * bl, c: AMBER },
      { x: 640, y: -160, r: 950, k: 0.24 * bl, c: [0.40, 0.50, 0.80] },
      { x: 260, y: 460, r: 700, k: 0.10 * bl, c: [0.55, 0.58, 0.74] },
    ])
    draw(stage, bgF.mesh)
    // 光点：69.9 出现，70.0 炸开后缩小，拼字后变成风车背后的一团暖光，最后收掉
    const pt = sstep(E.cut2, E.cut2 + 0.05, t)
    const burst = sstep(E.burst - 0.02, E.burst + 0.25, t)
    const coreK = pt * (1 + 0.6 * Math.sin((t - E.cut2) * 40) * (1 - burst)) * (1 - 0.85 * burst)
    const halo = lerp(0, 1, sstep(a0, a1 + 0.4, t)) * ok
    const gc = millAt(t)
    glow.set(t, [0, 0, 0], 0, [
      { x: formC.x, y: formC.y, r: 7, k: 1.4 * coreK, c: [1, 0.92, 0.88], halo: 0.6 },
      { x: formC.x, y: formC.y, r: 60, k: 0.35 * coreK, c: WARM, halo: 0.4 },
      { x: gc.x, y: gc.y, r: lerp(260, 200, sstep(E.out[0], E.out[1], t)) * lerp(1, 0.7, sstep(E.slide[0], E.slide[1], t)), k: 0.07 * halo, c: WARM, halo: 0.25 },
      { x: (gc.x + X1) / 2, y: LY, r: 520, k: 0.03 * halo * sstep(E.slide[0], E.slide[1], t), c: [0.42, 0.50, 0.72] },
    ])
    draw(stage, glow.mesh)
    if (t >= E.burst - 0.03 && t < a1 + dA + 0.35) {
      pu.uFocus.value = D
      pu.uGradPhase.value = gradPhase(t)
      parts.render(stage, t, { sub, shutter: SHUTTER })
    }
    // 清晰风车
    if (t >= E.crisp[0] && ok > 0) {
      mill.u.uOpacity.value = sstep(E.crisp[0], E.crisp[1], t) * ok
      mill.u.uGradPhase.value = gradPhase(t)
      mill.u.uBlur.value = 2.5 * sstep(E.out[0], E.out[1], t)
      mill.update(millAt, t, SHUTTER * 0.5)
      draw(stage, mill.mesh)
    }
    // 字标从左往右出（跟着风车滑开），最后从右往左收
    if (t >= E.slide[0] + 0.1 && ok > 0) {
      const ks = easeInOutCubic(inv(E.slide[0] + 0.1, E.slide[1] + 0.15, t))
      // 字标跟着风车走：始终在风车右侧，从风车边缘往右展开
      const m = millAt(t), mInk = m.size * (1 - 2 * mask.padFrac)
      const left = m.x + mInk / 2 + gapM
      wm.place(left + textW / 2, LY)
      wm.u.uShowX.value = left - 30 + (textW + 90) * ks - (textW + 120) * easeInCubic(inv(E.out[0], E.out[1] - 0.1, t)) * 0.6
      wm.u.uGradPhase.value = gradPhase(t)
      wm.u.uOpacity.value = ok
      wm.u.uBlur.value = 1.5 * (1 - ks) + 2.5 * sstep(E.out[0], E.out[1], t)
      draw(stage, wm.mesh)
    }
  }
  return { render }
}
