// T3 开场亮场文字（参考片 0–11.9s）：
// 「做营销，你每天要」逐词出现（「每天」波浪渐变入场）→ 景别跳一档 → 「要|」退格 → 逐字打出「写文案」
// → 「文案」被选中高亮 → 字按笔画块散开飘走，另一批笔画块飞进来拼成「做海报」→ 快速重组「剪视频」
// → 词云越堆越乱、镜头往里穿 → 「找客户」落在正中 → 猛推进字里 → 「如果，只用一个」（交给 T1 翻页）
//
// 画法：每个字（或笔画块）都是一张贴图，由同一个 painter 网格逐个画；每帧先算出整幅画面的 op 列表（含镜头），
// 再用 t-快门 时刻的 op 列表做逐 op 运动模糊（位移大的拖出多份残影，残影带一点品牌渐变色，对照参考的彩色拖影）。
import * as THREE from 'three'
import { draw, PREMUL, ADD, quadGeo, FS_VERT, fsGeo } from '../lib/stage.js'
import { INTRO as I } from '../lib/timing.js'
import { rasterText, FONT_ZH } from '../lib/text.js'
import { GLSL_PALETTE } from '../lib/palette.js'
import { rng, clamp, lerp, inv, sstep, smooth, easeOutCubic, easeInOutCubic, easeInCubic } from '../lib/util.js'

const INK = [0.094, 0.094, 0.106]
const SHUTTER = 0.75 / 60
const WEIGHT = 350
const VEIL = 0.5
// 分辨率无关：贴图超采样倍数随输出 scale 增大（2K = 4/3、4K = 2），保证每个屏幕像素至少 1.5–2 个贴图像素
let KS = 1

/** 交接给 T1 翻页的最后一帧：整行墨色、居中（y=0）。T1 的纸页可直接调用 render(t, rt) 把这一帧画进纸面 */
export const HANDOFF = { text: '如果，只用一个', size: 80, weight: WEIGHT, color: INK, y: 0 }

const VERT = /* glsl */ `
varying vec2 vUv; varying vec2 vScr;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vScr = wp.xy;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`
// 开场用的渐变：朱砂 → 珊瑚 → 淡紫 → 灰蓝 → 朱砂（与 T1 漩涡的冷暖两色同源，对照参考片粉→蓝的流动渐变）
const INTRO_GRAD = /* glsl */ `
vec3 introGrad(float x) {
  x = fract(x);
  const vec3 A = vec3(0.722, 0.263, 0.169), B = vec3(0.878, 0.404, 0.294), C = vec3(0.60, 0.48, 0.70), Dd = vec3(0.34, 0.42, 0.62);
  if (x < 0.25) return mix(A, B, smoothstep(0.0, 1.0, x / 0.25));
  if (x < 0.5) return mix(B, C, smoothstep(0.0, 1.0, (x - 0.25) / 0.25));
  if (x < 0.75) return mix(C, Dd, smoothstep(0.0, 1.0, (x - 0.5) / 0.25));
  return mix(Dd, A, smoothstep(0.0, 1.0, (x - 0.75) / 0.25));
}
`
const GLYPH_FRAG = /* glsl */ `
${GLSL_PALETTE}
${INTRO_GRAD}
uniform sampler2D map;
uniform vec3 uColor, uSelColor;
uniform float uOpacity, uGrad, uGradScale, uGradPhase, uBlur, uTint, uTintPhase, uDisc;
uniform vec2 uTexel;
uniform vec2 uSel;
varying vec2 vUv; varying vec2 vScr;
void main() {
  float a;
  if (uDisc > 0.5) {
    // 焦外：12 点圆盘采样 + 对应 mip，比单纯取高层 mip 圆润（不会出方块）
    vec2 R = uDisc * uTexel;
    float b = max(0.0, log2(uDisc / 3.0));
    a = 0.0;
    for (int i = 0; i < 12; i++) {
      float fi = float(i);
      float r = sqrt((fi + 0.5) / 12.0);
      float th = fi * 2.39996;
      a += texture2D(map, vUv + R * r * vec2(cos(th), sin(th)), b).a;
    }
    a /= 12.0;
  } else a = texture2D(map, vUv, uBlur).a;
  vec3 c = mix(uColor, introGrad(vScr.x / uGradScale - uGradPhase), uGrad);
  float s = smoothstep(uSel.x - 0.6, uSel.x + 0.6, vScr.x) * (1.0 - smoothstep(uSel.y - 0.6, uSel.y + 0.6, vScr.x));
  c = mix(c, uSelColor, s);
  // 运动残影：偏向浅一点的品牌暖色（参考片的彩色拖影）
  c = mix(c, mix(introGrad(vScr.x / 520.0 + uTintPhase), vec3(0.96, 0.94, 0.95), 0.2), uTint);
  a *= uOpacity;
  gl_FragColor = vec4(c * a, a);
}
`
// 实心矩形：选中高亮块（品牌渐变流动）/ 光标
const RECT_FRAG = /* glsl */ `
${INTRO_GRAD}
uniform vec3 uColor; uniform float uOpacity, uGrad, uGradScale, uGradPhase;
varying vec2 vUv; varying vec2 vScr;
void main() {
  vec3 g = introGrad(vScr.x / uGradScale - uGradPhase) * 0.92;   // 压深一点，白字更清楚
  vec3 c = mix(uColor, g, uGrad);
  gl_FragColor = vec4(c * uOpacity, uOpacity);
}
`

function makeTex(canvas) {
  const tex = new THREE.CanvasTexture(canvas)
  tex.generateMipmaps = true
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.premultiplyAlpha = true
  return tex
}

/** 把一个汉字按笔画连通块拆开（相邻笔画先膨胀再连通，最多 maxP 块，太碎的并到最近的块） */
export function splitPieces(r, maxP = 3) {
  const c = r.canvas, W = c.width, H = c.height, k = r.k
  const src = c.getContext('2d').getImageData(0, 0, W, H)
  const A = src.data
  const m = new Uint8Array(W * H)
  for (let i = 0; i < W * H; i++) m[i] = A[i * 4 + 3] > 50 ? 1 : 0
  // 膨胀（方形，可分离）
  const rad = Math.max(1, Math.round(r.size * k * 0.012))
  const tmp = new Uint8Array(W * H), dil = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    let run = -1e9
    for (let x = 0; x < W; x++) { if (m[y * W + x]) run = x; if (x - run <= rad) tmp[y * W + x] = 1 }
    run = 1e9
    for (let x = W - 1; x >= 0; x--) { if (m[y * W + x]) run = x; if (run - x <= rad) tmp[y * W + x] = 1 }
  }
  for (let x = 0; x < W; x++) {
    let run = -1e9
    for (let y = 0; y < H; y++) { if (tmp[y * W + x]) run = y; if (y - run <= rad) dil[y * W + x] = 1 }
    run = 1e9
    for (let y = H - 1; y >= 0; y--) { if (tmp[y * W + x]) run = y; if (run - y <= rad) dil[y * W + x] = 1 }
  }
  const lab = new Int32Array(W * H).fill(-1)
  const comps = []
  const stack = new Int32Array(W * H)
  for (let i = 0; i < W * H; i++) {
    if (!dil[i] || lab[i] >= 0) continue
    const id = comps.length
    let sp = 0; stack[sp++] = i; lab[i] = id
    let mass = 0, sx = 0, sy = 0
    while (sp) {
      const p = stack[--sp], x = p % W, y = (p / W) | 0
      const a = A[p * 4 + 3]; mass += a; sx += x * a; sy += y * a
      if (x > 0 && dil[p - 1] && lab[p - 1] < 0) { lab[p - 1] = id; stack[sp++] = p - 1 }
      if (x < W - 1 && dil[p + 1] && lab[p + 1] < 0) { lab[p + 1] = id; stack[sp++] = p + 1 }
      if (y > 0 && dil[p - W] && lab[p - W] < 0) { lab[p - W] = id; stack[sp++] = p - W }
      if (y < H - 1 && dil[p + W] && lab[p + W] < 0) { lab[p + W] = id; stack[sp++] = p + W }
    }
    comps.push({ id, mass, sx, sy, to: id })
  }
  const root = (i) => { while (comps[i].to !== i) i = comps[i].to; return i }
  const live = () => comps.filter((q) => q.to === q.id && q.mass > 0)
  const total = comps.reduce((s, q) => s + q.mass, 0)
  for (;;) {
    const L = live()
    const small = L.slice().sort((a, b) => a.mass - b.mass)[0]
    if (!(L.length > maxP || (L.length > 1 && small.mass < total * 0.035))) break
    const cx = small.sx / small.mass, cy = small.sy / small.mass
    let best = null, bd = 1e18
    for (const q of L) if (q !== small) { const d = (q.sx / q.mass - cx) ** 2 + (q.sy / q.mass - cy) ** 2; if (d < bd) { bd = d; best = q } }
    best.mass += small.mass; best.sx += small.sx; best.sy += small.sy; small.to = best.id
  }
  return live().map((q) => {
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H
    const g = cv.getContext('2d'), img = g.createImageData(W, H)
    for (let i = 0; i < W * H; i++) if (lab[i] >= 0 && root(lab[i]) === q.id) {
      img.data[i * 4] = A[i * 4]; img.data[i * 4 + 1] = A[i * 4 + 1]; img.data[i * 4 + 2] = A[i * 4 + 2]; img.data[i * 4 + 3] = A[i * 4 + 3]
    }
    g.putImageData(img, 0, 0)
    // 枢轴 = 块的质心，相对笔位（基线左端，y 向上）
    return { tex: makeTex(cv), size: r.size, w: r.w, h: r.h, px: q.sx / q.mass / k - r.ox, py: r.oy - q.sy / q.mass / k, cdx: r.w / 2 - r.ox, cdy: r.oy - r.h / 2 }
  })
}

/** 一个字：整字贴图 + 可选的笔画块。枢轴 = 墨迹中心 */
function glyph(ch, size, { weight = WEIGHT, k = 2, pieces = false } = {}) {
  const r = rasterText(ch, { family: FONT_ZH, weight, size, k: k * KS })
  const it = { tex: r.tex, w: r.w, h: r.h, cdx: r.w / 2 - r.ox, cdy: r.oy - r.h / 2,
    px: (r.ink.x0 + r.ink.x1) / 2 - r.ox, py: r.oy - (r.ink.y0 + r.ink.y1) / 2, adv: r.advance, size, ch }
  if (pieces) it.pieces = splitPieces(r, 4)
  return it
}

/** 一行字的笔位：居中排版，返回每个字的笔位 x（基线左端），基线 y 使汉字视觉居中于 cy */
function layout(glyphs, cy = 0, gap = 0) {
  const w = glyphs.reduce((s, g) => s + g.adv, 0) + gap * (glyphs.length - 1)
  let x = -w / 2
  const size = glyphs[0].size
  return { w, base: cy - size * 0.36, xs: glyphs.map((g) => { const v = x; x += g.adv + gap; return v }) }
}

export async function createIntroScene(stage, { bg, seed = 3 } = {}) {
  KS = Math.max(1, stage.scale)
  const MIPK = Math.log2(KS)   // mip 偏移按逻辑像素算：贴图变密后同样的逻辑模糊要多偏 log2(KS) 级
  // —— painter：一张网格，逐个换贴图 / uniform 画 ——
  const gm = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: GLYPH_FRAG, ...PREMUL, uniforms: {
    map: { value: null }, uColor: { value: new THREE.Color() }, uSelColor: { value: new THREE.Color(1, 0.985, 0.965) },
    uOpacity: { value: 1 }, uGrad: { value: 0 }, uGradScale: { value: 600 }, uGradPhase: { value: 0 }, uBlur: { value: 0 },
    uSel: { value: new THREE.Vector2(1e5, -1e5) }, uTint: { value: 0 }, uTintPhase: { value: 0 }, uDisc: { value: 0 }, uTexel: { value: new THREE.Vector2() } } })
  const gmAdd = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: GLYPH_FRAG, ...ADD, uniforms: gm.uniforms })
  const gmesh = new THREE.Mesh(quadGeo, gm); gmesh.frustumCulled = false
  // 运动模糊累积缓冲：移动中的字把快门内的 N 份以 1/N 权重相加，再整体盖到画面上（= 真正的时间平均）
  const acc = new THREE.WebGLRenderTarget(stage.w, stage.h, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false })
  const comp = new THREE.Mesh(fsGeo, new THREE.ShaderMaterial({ vertexShader: FS_VERT, ...PREMUL, uniforms: { map: { value: acc.texture } },
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; void main() { vec4 c = texture2D(map, vUv); if (c.a > 1.0) c /= c.a; gl_FragColor = c; }` }))
  comp.frustumCulled = false
  const rm = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: RECT_FRAG, ...PREMUL, uniforms: {
    uColor: { value: new THREE.Color() }, uOpacity: { value: 1 }, uGrad: { value: 0 }, uGradScale: { value: 400 }, uGradPhase: { value: 0 } } })
  const rmesh = new THREE.Mesh(quadGeo, rm); rmesh.frustumCulled = false
  let target = null

  function paint(o, x, y, s, rot, op, tint = 0, blurAdd = 0, accum = false) {
    const it = o.it, u = gm.uniforms
    const c = Math.cos(rot), sn = Math.sin(rot)
    const qx = (it.cdx - it.px) * s, qy = (it.cdy - it.py) * s
    gmesh.position.set(x + c * qx - sn * qy, y + sn * qx + c * qy, 0)
    gmesh.scale.set(it.w * s, it.h * s, 1)
    gmesh.rotation.z = rot
    u.map.value = it.tex
    const col = o.color || INK
    u.uColor.value.setRGB(col[0], col[1], col[2])
    u.uGrad.value = o.grad || 0
    u.uGradScale.value = o.gscale || 600
    u.uGradPhase.value = o.phase || 0
    const bb = (o.blur || 0) + blurAdd
    u.uBlur.value = bb > 0 ? bb + MIPK : 0
    u.uTint.value = tint; u.uTintPhase.value = o.tph || 0
    // disc：焦外半径（屏幕像素）→ 贴图 uv
    u.uDisc.value = o.disc ? o.disc / s * it.tex.image.width / it.w : 0
    u.uTexel.value.set(1 / it.tex.image.width, 1 / it.tex.image.height)
    u.uOpacity.value = op
    if (o.sel) u.uSel.value.set(o.sel[0], o.sel[1]); else u.uSel.value.set(1e5, -1e5)
    gmesh.material = accum ? gmAdd : gm
    draw(stage, gmesh, stage.ortho, accum ? acc : target)
  }
  function rect(x0, y0, x1, y1, { color = INK, op = 1, grad = 0, phase = 0, gscale = 400 } = {}) {
    if (x1 - x0 <= 0.01 || op <= 0) return
    rmesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0); rmesh.scale.set(x1 - x0, y1 - y0, 1)
    const u = rm.uniforms
    u.uColor.value.setRGB(color[0], color[1], color[2]); u.uOpacity.value = op; u.uGrad.value = grad; u.uGradPhase.value = phase; u.uGradScale.value = gscale
    draw(stage, rmesh, stage.ortho, target)
  }

  // —— 文字素材 ——
  const S1 = 74, S2 = 92, S3 = 96, SF = HANDOFF.size
  const L1 = ['做', '营', '销', '，', '你', '每', '天', '要'].map((c) => glyph(c, S1))
  const L1word = [0, 0, 0, 0, 1, 2, 2, 3]                     // 每个字属于第几个词
  const lay1 = layout(L1)
  const lay1w = [0, 1, 2, 3].map((w) => layout(L1.filter((_, i) => L1word[i] <= w)))
  const yao = glyph('要', S2)
  const TY = ['写', '文', '案'].map((c) => glyph(c, S2, { pieces: true }))
  const HB = ['做', '海', '报'].map((c) => glyph(c, S2, { pieces: true }))
  const JS = ['剪', '视', '频'].map((c) => glyph(c, S2, { pieces: true }))
  const KH = ['找', '客', '户'].map((c) => glyph(c, S3, { k: 6 }))
  const LF = [...'如果，只用一个'].map((c) => glyph(c, SF))
  const layTY = layout(TY), layHB = layout(HB), layJS = layout(JS), layKH = layout(KH)
  const layF = layout(LF), layF5 = layout(LF.slice(0, 5)), layF3 = layout(LF.slice(0, 3)), layF6 = layout(LF.slice(0, 6))
  const CLOUD_WORDS = ['写文案', '做海报', '剪视频', '配字幕', '回评论', '找客户', '写脚本', '投广告', '做直播', '回私信', '改标题', '做选题',
    '拍素材', '出图', '写周报', '盯数据', '追热点', '做排版', '写卖点', '搭页面', '约达人', '做复盘']
  const cloudIt = CLOUD_WORDS.map((w) => glyph(w, 70, { weight: 400 }))

  // —— 散开 / 重组的路径 ——
  const R = rng(seed * 977 + 13)
  // 关键帧路径：在相邻关键帧之间先停（慢漂），最后 hop 秒快速跳过去
  function pathAt(kf, t) {
    if (t <= kf[0].t) return kf[0]
    for (let i = 0; i < kf.length - 1; i++) {
      const a = kf[i], b = kf[i + 1]
      if (t > b.t) continue
      const hop = b.hop ?? 0.2
      const hs = Math.max(a.t, b.t - hop)
      const dr = (t - a.t)
      const ax = a.x + (a.vx || 0) * dr, ay = a.y + (a.vy || 0) * dr
      if (t < hs) return { x: ax, y: ay, r: a.r, s: a.s ?? 1 }
      const hx = a.x + (a.vx || 0) * (hs - a.t), hy = a.y + (a.vy || 0) * (hs - a.t)
      const k = (b.ease || easeInOutCubic)(inv(hs, b.t, t))
      return { x: lerp(hx, b.x, k), y: lerp(hy, b.y, k), r: lerp(a.r, b.r, k), s: lerp(a.s ?? 1, b.s ?? 1, k) }
    }
    const z = kf[kf.length - 1], dr = t - z.t
    return { x: z.x + (z.vx || 0) * dr, y: z.y + (z.vy || 0) * dr, r: z.r, s: z.s ?? 1 }
  }
  const homeOf = (lay, gs, i, p) => ({ x: lay.xs[i] + p.px, y: lay.base + p.py })
  const sgn = () => (R() < 0.5 ? -1 : 1)
  // 参考片 5.2–6.5 的字母散开重组：字母始终正立、不翻滚，按八分 / 十六分音符一跳一跳地挪到附近的空位（横跳或竖跳为主），
  // 少数块跳得「更近镜头」（放大 + 微虚）；某一刻整批换成新词的块，再一跳一跳落回各自的位置
  const hopTo = (h, sp, big) => {
    const horiz = R() < 0.62
    const dx = horiz ? sgn() * (90 + R() * sp[0]) : (R() - 0.5) * 120
    const dy = horiz ? (R() - 0.5) * 70 : sgn() * (60 + R() * sp[1])
    return { x: h.x + dx, y: h.y + dy, s: big ? 1.3 + R() * 0.45 : 0.9 + R() * 0.2 }
  }
  // 旧词：块在 [t0,t1] 间陆续离开原位，跳 1–2 下，tSwap 时消失（约三成块直到换词都不动）
  function scatterOut(lay, gs, [t0, t1], tSwap, sp = [380, 200]) {
    const out = []
    gs.forEach((g, i) => g.pieces.forEach((p) => {
      const h = homeOf(lay, gs, i, p)
      const kf = [{ t: 0, x: h.x, y: h.y, r: 0, s: 1 }]
      if (R() > 0.28) {
        let ta = t0 + 0.11 + R() * (t1 - t0)
        let q = h
        const n = R() < 0.45 ? 2 : 1
        for (let k = 0; k < n && ta < tSwap - 0.03; k++) {
          q = hopTo(h, sp, k === n - 1 && R() < 0.22)
          kf.push({ t: ta, x: q.x, y: q.y, r: 0, s: q.s, hop: 0.11 + R() * 0.04 })
          ta += 0.16 + R() * 0.14
        }
      }
      out.push({ it: p, kf, vis: [-1, tSwap] })
    }))
    return out
  }
  // 新词：tSwap 时出现在散点上（更散、更多放大块），中间可能再跳一下，在 land 区间内陆续跳回原位
  function scatterIn(lay, gs, tSwap, [l0, l1], sp = [420, 210]) {
    const out = []
    gs.forEach((g, i) => g.pieces.forEach((p) => {
      const h = homeOf(lay, gs, i, p)
      const q0 = R() < 0.25 ? { x: h.x, y: h.y, s: 1 } : hopTo(h, sp, R() < 0.3)
      const tl = l0 + Math.pow(R(), 1.5) * (l1 - l0)
      const kf = [{ t: tSwap, x: q0.x, y: q0.y, r: 0, s: q0.s }]
      if (tl - tSwap > 0.36 && R() < 0.55) {
        const q1 = hopTo(h, [sp[0] * 0.45, sp[1] * 0.45], false)
        kf.push({ t: lerp(tSwap, tl, 0.5), x: q1.x, y: q1.y, r: 0, s: q1.s, hop: 0.12 })
      }
      kf.push({ t: tl, x: h.x, y: h.y, r: 0, s: 1, hop: 0.13 })
      out.push({ it: p, kf, vis: [tSwap, 1e9], fade: tSwap })
    }))
    return out
  }
  const swap1 = I.land1[0] - 0.07
  const outTY = scatterOut(layTY, TY, [I.scatter, swap1 - 0.12], swap1)
  const inHB = scatterIn(layHB, HB, swap1, I.land1)
  const [m0, m1] = I.morph2
  const swap2 = m0 + 0.14
  const outHB = scatterOut(layHB, HB, [m0, m0 + 0.06], swap2, [260, 140])
  const inJS = scatterIn(layJS, JS, swap2, [m0 + 0.24, m1], [380, 200])
  for (const p of inHB) p.vis[1] = m0
  for (const p of outHB) p.vis[0] = m0

  // 词云：三维散布，镜头往里穿
  const D0 = 1480
  const KEY6 = [0, 1, 2, 3, 4, 5]   // 写文案 做海报 剪视频 配字幕 回评论 找客户
  const NC = 20
  const cloud = Array.from({ length: NC }, (_, i) => {
    const z = -1100 + R() * 1450
    const d = D0 - z
    // 抖动网格 5×4：屏幕上初始位置互不重叠
    const gx = i % 5, gy = Math.floor(i / 5) % 4
    const u = ((gx + 0.5 + (R() - 0.5) * 0.55) / 5 - 0.5) * 1.8, v = ((gy + 0.5 + (R() - 0.5) * 0.5) / 4 - 0.5) * 1.3
    // 参考片的词云只反复出现两三个词：这里六成用 T1 要碎掉的六个关键词，其余随机
    const wi = R() < 0.6 ? KEY6[i % 6] : Math.floor(R() * CLOUD_WORDS.length)
    return { it: cloudIt[wi], x: u * 960 * d / D0, y: v * 540 * d / D0, z, ts: I.cloud[0] - 0.1 + Math.pow(R(), 1.3) * 0.62,
      grad: R() < 0.8 ? 1 : 0, phase: R(), gray: 0.25 + R() * 0.45 }
  }).sort((a, b) => a.z - b.z)
  // 「找客户」落定后留在周围的几片焦外词（参考 7.87–8.5 的 ideas 虚影）
  const halo = [[-600, 260, 1.5], [470, -250, 1.2], [-160, -320, 0.9], [680, 230, 1.1], [-780, -150, 0.85], [170, 360, 0.8]].map(([x, y, sz], i) => ({
    it: cloudIt[(i * 7 + 3) % CLOUD_WORDS.length], x, y, sz, grad: i % 3 ? 1 : 0, phase: R(), vx: (R() - 0.5) * 30, vy: (R() - 0.5) * 20 }))
  const camZ = (t) => {           // 镜头往前推的距离
    const [c0, c1] = I.cloud
    let z = 360 * (t - c0)
    z += 760 * easeInCubic(inv(c1 - 0.22, c1 + 0.02, t))   // 落「找客户」前猛冲一下
    if (t > c1) z += 260 * (t - c1)
    return z
  }

  // —— 整幅画面在时刻 t 的 op 列表 ——
  function frame(t) {
    const ops = []
    const cam = { Z: 1, x: 0, y: 0 }
    const add = (id, o, x, y, s = 1, r = 0, op = 1) => ops.push({ id, o, x, y, s, r, op })
    const rects = []
    if (t < I.cutType) {
      // 1. 「做营销，你每天要」
      cam.Z = t >= I.step1 ? 1.2 + 0.02 * (t - I.step1) : 1 + 0.015 * t
      const w = Math.max(0, I.line1.filter((x) => t >= x).length - 1)
      const wPrev = Math.max(0, w - 1)
      const ke = easeOutCubic(inv(I.line1[w], I.line1[w] + 0.14, t))
      const cx0 = lay1w[wPrev].xs[0], cx1 = lay1w[w].xs[0]
      const shift = lerp(cx0, cx1, w === 0 ? 1 : ke) - lay1.xs[0]
      const [w0, w1] = I.wave
      L1.forEach((g, i) => {
        const wi = L1word[i]
        if (wi > w) return
        const ta = I.line1[wi] + (wi === 2 ? (i - 5) * 0.06 : 0)
        if (t < ta) return
        const a = sstep(ta, ta + 0.07, t)
        let x = lay1.xs[i] + shift + g.px, y = lay1.base + g.py, r = 0
        const o = { it: g }
        if (wi >= 2) {
          // 波浪：从右侧抬起滑入，振幅衰减，字之间相位错开
          const A = (1 - sstep(w0 + 0.1, w1, t)) * (wi === 2 ? 1 : 0.55)
          const ph = (t - w0) * 7.5 - (i - 5) * 1.25
          const inn = 1 - easeOutCubic(inv(ta, ta + 0.28, t))
          x += inn * 70
          y += A * Math.sin(ph) * S1 * 0.32 - inn * S1 * 0.5
          r = A * 0.16 * Math.cos(ph)
          o.grad = 1 - sstep(1.45, w1, t); o.gscale = 260; o.phase = -(t - w0) * 1.1 + (wi === 3 ? 0.2 : 0)
        }
        // 波浪中的字带两道错开的彩色残影（参考 experimenting 的蓝 / 粉重影）
        if (o.grad && wi >= 2) {
          const A = (1 - sstep(w0 + 0.1, w1, t)) * a
          const dy = Math.cos((t - w0) * 7.5 - (i - 5) * 1.25) * S1 * 0.06
          if (A > 0.02) {
            add('l1ga' + i, { it: g, grad: 1, gscale: 260, phase: o.phase + 0.5 }, x - 5, y - dy, 1, r, A * 0.45)
            add('l1gb' + i, { it: g, grad: 1, gscale: 260, phase: o.phase + 0.25 }, x + 4, y + dy, 1, r, A * 0.35)
          }
        }
        add('l1' + i, o, x, y, 1, r, a)
      })
    } else if (t < I.scatter) {
      // 2. 「要|」→ 退格 → 打出「写文案」→ 选中「文案」
      cam.Z = t >= I.step2 ? 1.22 + 0.03 * (t - I.step2) : 1 + 0.02 * (t - I.cutType)
      let curX
      const h = S2 * 0.56
      const base = layTY.base
      if (t < I.backspace) {
        const ly = layout([yao])
        add('yao', { it: yao }, ly.xs[0] + yao.px, ly.base + yao.py)
        curX = ly.xs[0] + yao.adv + 4
      } else {
        const n = I.type.filter((x) => t >= x).length
        // 打字时整行保持居中：按已打出的字重新排
        const ly = n ? layout(TY.slice(0, n)) : { xs: [0], base }
        const kk = n ? easeOutCubic(inv(I.type[n - 1], I.type[n - 1] + 0.1, t)) : 1
        const lyPrev = n > 1 ? layout(TY.slice(0, n - 1)) : null
        const sh = lyPrev ? lerp(lyPrev.xs[0] - ly.xs[0], 0, kk) : 0
        const black = sstep(I.select[0] - 0.04, I.select[0] + 0.04, t)
        const [s0, s1] = I.select, [d0, d1] = I.deselect
        const selA = layTY.xs[1] - 3, selB = layTY.xs[2] + TY[2].adv + 3
        let sx0 = selA, sx1 = lerp(selA, selB, easeInOutCubic(inv(s0, s1, t)))
        if (t > d0) sx0 = lerp(selA, selB, easeInOutCubic(inv(d0, d1, t)))
        const selOn = t >= s0 && sx1 - sx0 > 0.5
        for (let i = 0; i < n; i++) {
          const g = TY[i]
          const a = sstep(I.type[i], I.type[i] + 0.05, t)
          add('ty' + i, { it: g, grad: 1 - black, gscale: 300, phase: -(t - 3.2) * 0.9, sel: selOn ? [(sx0 - cam.x) * cam.Z, (sx1 - cam.x) * cam.Z] : null },
            ly.xs[i] + sh + g.px, ly.base + g.py, 1, 0, a)
        }
        if (selOn) rects.push({ x0: sx0, x1: sx1, y0: base - S2 * 0.16, y1: base + S2 * 0.95, grad: 1, phase: -(t - s0) * 0.8, gscale: 260 })
        curX = n ? ly.xs[n - 1] + sh + TY[n - 1].adv + 4 : -1
        if (t > d1) curX = layTY.xs[2] + TY[2].adv + 4
      }
      // 光标：打字 / 退格后 0.35s 内常亮，其余按半拍闪
      const lastKey = [I.cutType, I.backspace, ...I.type, I.step2].filter((x) => x <= t).pop()
      const blinkOn = t - lastKey < 0.35 || ((t - lastKey - 0.35) % 0.6) < 0.36
      const inSel = t >= I.select[0] && t < I.deselect[1]
      if (blinkOn && !inSel) rects.push({ x0: curX, x1: curX + 2.6, y0: base - S2 * 0.14, y1: base + S2 * 0.93, color: INK })
    } else if (t < I.cloud[0]) {
      // 3. 散开 → 「做海报」→「剪视频」
      const [p0, p1, p2] = I.pulse
      const Zb = 1.22 + 0.03 * (t - I.step2)
      cam.Z = Zb * (1 + 0.16 * easeOutCubic(inv(p0, p1, t)) * (1 - easeInOutCubic(inv(p1, p2, t))))
      const put = (arr, tag) => arr.forEach((p, i) => {
        if (t < p.vis[0] || t >= p.vis[1]) return
        const q = pathAt(p.kf, t)
        const big = Math.max(0, q.s - 1.1)
        const a = p.fade !== undefined ? sstep(p.fade - 0.01, p.fade + 0.035, t) : 1
        add(tag + i, { it: p.it, tph: i * 0.137, blur: big * 3.2 }, q.x, q.y, q.s, 0, a)
      })
      put(outTY, 'oty'); put(inHB, 'ihb'); put(outHB, 'ohb'); put(inJS, 'ijs')
      // 「剪视频」落定后轻轻往下沉（参考 6.8 Solve problems 下沉）
      if (t > m1) for (const o of ops) if (o.id.startsWith('ijs')) o.y -= 60 * easeInCubic(inv(m1 + 0.05, I.cloud[0], t))
    } else if (t < I.slam[1]) {
      // 4. 词云 → 「找客户」→ 猛推
      const [c0, c1] = I.cloud
      const cz = camZ(t)
      const fade = 1
      cloud.forEach((w, i) => {
        if (t < w.ts) return
        const d = D0 - w.z - cz
        if (d < 260) return
        const s = D0 / d
        const disc = clamp(Math.abs(d - D0 * 0.9) / D0 * 62, 0, 40) * s
        const op = sstep(w.ts, w.ts + 0.12, t) * clamp((d - 260) / 420) * fade * sstep(c1 + 0.1, c1 - 0.08, t)
        const o = { it: w.it, grad: w.grad, phase: w.phase + (t - c0) * 0.3, gscale: 700, color: w.grad ? INK : [lerp(INK[0], 0.95, w.gray), lerp(INK[1], 0.93, w.gray), lerp(INK[2], 0.9, w.gray)], disc }
        add('cw' + i, o, w.x * s, w.y * s, s, 0, op)
      })
      if (t >= I.land3 - 0.04) {
        halo.forEach((h, i) => {
          const dt = t - I.land3
          const op = sstep(I.land3 - 0.04, I.land3 + 0.1, t) * 0.5
          add('ha' + i, { it: h.it, grad: h.grad, phase: h.phase + dt * 0.3, gscale: 700, color: h.grad ? INK : [0.6, 0.58, 0.57], disc: 18 * h.sz + 6 },
            h.x + h.vx * dt, h.y + h.vy * dt, h.sz * (1 + 0.05 * dt), 0, op)
        })
      }
      if (t >= I.land3) {
        const [k0, k1] = I.slam
        const grow = 1 + 0.06 * (t - I.land3) / (k0 - I.land3)
        // 参考 8.53–8.60：一下推到字铺满画面宽，推到位就是清楚的（不是一路冲进字里）
        // 再接一段加速冲进字里（参考 8.60–8.70，「torm」糊满屏），然后切到下一句
        const kk = easeOutCubic(inv(k0, k0 + 0.1, t))
        const k2 = easeInCubic(inv(k0 + 0.1, k1, t))
        cam.Z = grow * (1 + kk * 4.4) * (1 + k2 * 3.2)
        cam.x = (layKH.xs[1] + KH[1].adv * 0.5) * k2
        const land = easeOutCubic(inv(I.land3 - 0.06, I.land3 + 0.1, t))
        KH.forEach((g, i) => add('kh' + i, { it: g, blur: (1 - land) * 3 + k2 * 2.5, tintK: 0.1 }, layKH.xs[i] + g.px, layKH.base + g.py, lerp(1.6, 1, land), 0, land))
      }
    } else {
      // 5. 「如果，只用一个」
      const [f0, f1] = I.line2, [h0, h1] = I.shrink, [y0, y1] = I.type2
      cam.Z = t < h1 ? 1 + 0.02 * (t - f0) - 0.07 * easeInOutCubic(inv(h0, h1, t)) : 1 + 0.008 * (t - h1)
      const n = t < f1 ? 3 : t < y0 ? 5 : t < y1 ? 6 : 7
      const ly = [null, null, null, layF3, null, layF5, layF6, layF][n]
      const prev = n === 5 ? layF3 : n === 6 ? layF5 : n === 7 ? layF6 : layF3
      const tk = n === 5 ? f1 : n === 6 ? y0 : n === 7 ? y1 : f0
      const kk = easeOutCubic(inv(tk, tk + 0.12, t))
      const sh = lerp(prev.xs[0] - ly.xs[0], 0, kk)
      const ink = sstep(I.ink2[0], I.ink2[1], t)
      for (let i = 0; i < n; i++) {
        const g = LF[i]
        let a = 1
        if (i < 3) a = sstep(f0, f0 + 0.16, t)
        else if (i < 5) a = sstep(f1, f1 + 0.05, t)
        else a = sstep(i === 5 ? y0 : y1, (i === 5 ? y0 : y1) + 0.04, t)
        const o = { it: g }
        if (i >= 5) { o.grad = 1 - ink; o.gscale = 240; o.phase = -(t - y0) * 0.9 }
        add('lf' + i, o, ly.xs[i] + sh + g.px, ly.base + g.py, 1, 0, a)
      }
    }
    // 镜头 → 屏幕
    for (const o of ops) { o.x = (o.x - cam.x) * cam.Z; o.y = (o.y - cam.y) * cam.Z; o.s *= cam.Z; if (o.o.disc) o.o.disc *= cam.Z }
    for (const r of rects) { r.x0 = (r.x0 - cam.x) * cam.Z; r.x1 = (r.x1 - cam.x) * cam.Z; r.y0 = (r.y0 - cam.y) * cam.Z; r.y1 = (r.y1 - cam.y) * cam.Z }
    return { ops, rects }
  }

  function render(t, rt = null) {
    target = rt
    const R0 = stage.renderer
    bg.set(t, 1); draw(stage, bg.mesh, stage.ortho, rt)
    // 近白纱：参考片开场底色几乎是白的，光团更淡（只作用于开场，T1 翻页纸面也走这里，接缝一致）
    target = rt; rect(-960, -540, 960, 540, { color: [0.992, 0.986, 0.975], op: VEIL })
    const cur = frame(t)
    const prevMap = new Map(frame(t - SHUTTER).ops.map((o) => [o.id, o]))
    for (const r of cur.rects) rect(r.x0, r.y0, r.x1, r.y1, r)
    let used = false
    for (const o of cur.ops) {
      if (o.op <= 0.002) continue
      const p = prevMap.get(o.id)
      const ext = (o.o.it.size || 60) * o.s
      const disp = p ? Math.hypot(o.x - p.x, o.y - p.y) + Math.abs(o.s - p.s) * ext * 0.6 + Math.abs(o.r - p.r) * ext * 0.5 : 0
      // 焦外越虚，需要的运动模糊份数越少（圆盘模糊已经把残影糊开了；也避免冲镜头时大字 × 32 份把渲染拖死）
      const dsc = o.o.disc || 0
      const N = p ? clamp(Math.ceil(disp / (1.5 + dsc * 0.6)), 1, dsc > 4 ? 10 : 32) : 1
      if (N === 1) { paint(o.o, o.x, o.y, o.s, o.r, o.op); continue }
      if (!used) { used = true; R0.setRenderTarget(acc); R0.setClearColor(0x000000, 0); R0.clear() }
      const tint = clamp(disp / 60) * 0.9 * (o.o.tintK ?? 1)
      const bl = Math.min(1.5, Math.log2(1 + disp / 60))
      for (let j = 0; j < N; j++) {
        const k = j / (N - 1)            // 0 = 当前，1 = 快门起点
        paint(o.o, lerp(o.x, p.x, k), lerp(o.y, p.y, k), lerp(o.s, p.s, k), lerp(o.r, p.r, k), o.op / N, tint * Math.pow(k, 0.7), bl, true)
      }
    }
    if (used) draw(stage, comp, stage.ortho, rt)
    target = null
  }
  return { render }
}
