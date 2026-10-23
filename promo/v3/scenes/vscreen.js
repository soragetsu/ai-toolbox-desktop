// T5 竖版悬浮屏（30.333–46.10s，对照参考片 30.3–46.1 手机竖屏那几镜；时间常量 lib/timing.js 的 T5）
// 竖屏甩入（V1 首帧 = A0）→ 切近景 V1 播放「动起来」→ 快转大斜角露出薄板侧边 → 放倒沉下，「一份素材，」
// → 屏甩回，背后滑出多块竖屏播 V2 → 多屏悬浮横移、换焦 → V2 大标题字幕特写、横移到相邻一块
// → 整墙 100 块小屏 +「一份素材，100 条成片」计数（小屏随数字铺满）→「一百」→ 换机位 → 整墙甩出，留亮场背景给 T6。
//
// 视频一律用 tools/t5-frames.sh 抽好的 JPEG 序列按 t 取帧（不用 <video> seek）。图片解码是异步的，
// 所以本场景给 window.__seek 包了一层：落在 T5 区间里的 t 先 await prepare(t)（把这一帧要用的帧图解码好）再交给原来的 seek。
// render.js 用 page.evaluate(() => window.__seek(t)) 会等这个 Promise，逐帧结果完全确定。
import * as THREE from 'three'
import { draw, D, FS_VERT, fsGeo, ADD, PREMUL } from '../lib/stage.js'
import { T5 } from '../lib/timing.js'
import { rasterText, textSprite, FONT_ZH, FONT_EN } from '../lib/text.js'
import { loadTexture } from '../lib/uiplane.js'
import { clamp, lerp, inv, sstep, easeInOutCubic, easeOutCubic, easeInCubic, easeInOutSine, easeOutQuint } from '../lib/util.js'
import { slab } from './t5/slab.js'

const FR = './scenes/t5/frames/'
const SHUTTER = 1 / 120                      // 180° 快门
const outExpo = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x))
const pad2 = (n) => String(n).padStart(2, '0'), pad4 = (n) => String(n).padStart(4, '0')
const DEG = Math.PI / 180
const INK = [0.205, 0.195, 0.185]

// —— 帧图：按 URL 缓存解码好的 Image（LRU，按像素数限额约 300MB，图集一张就 22MB，不能按张数算）——
const cache = new Map()
let cachePx = 0
const BUDGET = 75e6                                  // 像素（×4 字节 ≈ 300MB）
function getImg(url) {
  let e = cache.get(url)
  if (!e) {
    const img = new Image()
    e = { img, px: 0, ok: false }
    img.src = url
    e.p = img.decode().then(() => { e.ok = true; e.px = img.naturalWidth * img.naturalHeight; cachePx += e.px; trim(); return img })
    e.p.catch(() => console.error('T5 缺帧：' + url + '（先运行 bash tools/t5-frames.sh）'))
    cache.set(url, e)
  } else { cache.delete(url); cache.set(url, e) }
  return e
}
function trim() {
  for (const [k, e] of cache) {
    if (cachePx <= BUDGET || cache.size <= 16) break
    if (!e.ok) continue
    cache.delete(k); cachePx -= e.px
  }
}
function vtex() {
  const tex = new THREE.Texture()
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter
  return { tex, url: '' }
}
function setFrame(v, url) {
  if (v.url === url) return
  const e = cache.get(url)
  if (!e || !e.ok) return
  v.tex.image = e.img; v.tex.needsUpdate = true; v.url = url
}

// 帧号
const v1Url = (t) => FR + 'v1/' + pad4(clamp(Math.floor((t - T5.play) * 24), 0, 123) + 1) + '.jpg'
const v2Url = (tier, c, ct) => FR + `${tier}/${pad2(c)}/` + pad4(clamp(Math.floor(ct * 30), 0, tier === 'v2h' ? 134 : 119) + 1) + '.jpg'
const atlasUrl = (ct) => FR + 'atlas/' + pad4(clamp(Math.floor(ct * 30), 0, 119) + 1) + '.jpg'

// —— 姿态：位置（逻辑单位，z 朝镜头）+ 欧拉角（度，YXZ）+ 缩放 ——
const P = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) => ({ x, y, z, rx, ry, rz, s })
const mixP = (a, b, k) => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k), rx: lerp(a.rx, b.rx, k), ry: lerp(a.ry, b.ry, k), rz: lerp(a.rz, b.rz, k), s: lerp(a.s, b.s, k) })
const addP = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z, rx: a.rx + b.rx, ry: a.ry + b.ry, rz: a.rz + b.rz, s: a.s * b.s })
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _v = new THREE.Vector3(), _s = new THREE.Vector3()
function poseMatrix(p, out = new THREE.Matrix4()) {
  _e.set(p.rx * DEG, p.ry * DEG, p.rz * DEG, 'YXZ'); _q.setFromEuler(_e)
  return out.compose(_v.set(p.x, p.y, p.z), _q, _s.set(p.s, p.s, p.s))
}

// —— V2 片号安排（1–24，相邻不重复）——
const SPLIT_CLIPS = [3, 16, 7, 20, 11, 22]          // 从 V1 屏背后滑出的 6 块
const CONST = [                                      // 多屏悬浮（参考 37.6–39.4）：位置、朝向、片号；留足空隙
  { p: P(-1500, 330, -3300, 0, 16, -3), c: 5 },
  { p: P(-430, -120, -1150, 0, 12, -2), c: 1 },      // 前景焦点（参考 37.6 近处手机）
  { p: P(520, 380, -3600, 0, 8, 2), c: 18 },
  { p: P(1250, -200, -2100, 0, -12, 3), c: 9 },      // 38.5 换焦到这块
  { p: P(2500, 300, -3800, 0, -16, 1), c: 13 },
  { p: P(-2700, -380, -4200, 0, 19, 0), c: 24 },
  { p: P(3400, -420, -4600, 0, -19, -2), c: 2 },
]
// 整墙：25 列 × 4 行 = 100 块，中间留一条字带；片号 (5·列 + 11·行) mod 24，左右上下都不重复
const WALL = []
for (let r = 0; r < 4; r++) for (let c = 0; c < 25; c++) WALL.push({ r, c, clip: ((c * 5 + r * 11) % 24) + 1 })

export async function createVScreenScene(stage, { bg }) {
  const scale = stage.scale
  const layout = await (await fetch('./scenes/t5/layout.json')).json()
  const chrome = await loadTexture('./scenes/t5/screen-v1.jpg')
  const kk = 900 / layout.size[0]                          // 界面 CSS 像素 → 逻辑单位（= 2）
  const cam = new THREE.PerspectiveCamera(40, 16 / 9, 5, 80000)
  cam.position.set(0, 0, D); cam.lookAt(0, 0, 0); cam.updateMatrixWorld()

  // 屏
  const mkScreen = (o = {}) => { const s = slab({ scale, ...o }); s.v = vtex(); return s }
  const v1 = mkScreen({ thick: 24, layers: 14 })
v1.u.uDof.value = 1.6; v1.u.uMaxBlur.value = 3
  v1.u.map.value = chrome.tex; v1.u.uChrome.value = 1; v1.u.vid.value = v1.v.tex
  v1.u.uVidRect.value.set(...layout.vid.map((x) => x * kk)); v1.u.uVidR.value = layout.vidRadius * kk
  v1.u.uTrack.value.set(...layout.track.map((x) => x * kk))
  const mids = Array.from({ length: 8 }, () => { const s = mkScreen(); s.u.map.value = s.v.tex; return s })
  const heros = [14, 9].map((c) => { const s = mkScreen(); s.u.map.value = s.v.tex; s.clip = c; return s })
  const atlas = vtex()
  const walls = WALL.map((w) => { const s = slab({ scale, w: 450, h: 800, radius: 30, thick: 9, layers: 3, shadow: false }); s.u.map.value = atlas.tex
    s.u.uTile.value.set(((w.clip - 1) % 6) / 6, 1 - (Math.floor((w.clip - 1) / 6) + 1) / 4, 1 / 6, 1 / 4); s.u.uRim.value = 0.8; s.u.uDof.value = 0; return s })

  // 字（k 随 scale 超采样，2K 下矢量清晰）
  const tk = 2 * Math.max(1, scale)
  const T = (s, o = {}) => { const sp = textSprite(rasterText(s, { family: FONT_ZH, weight: 300, size: 76, k: tk, ...o })); sp.u.uColor.value.setRGB(...INK); return sp }
  const wYi = T('一份'), wSu = T('素材，')
  wSu.u.uGrad.value = 1; wSu.u.uGradScale.value = 520
  const cntCache = new Map()
  const num = (n) => { let s = cntCache.get(n); if (!s) { s = textSprite(rasterText(String(n), { family: FONT_EN, weight: 400, size: 70, k: tk })); s.u.uGrad.value = 1; s.u.uGradScale.value = 420; cntCache.set(n, s) } return s }
  const lineA = T('一份素材，', { size: 60 }), lineB = T('条成片', { size: 60 }), yibai = T('一百', { size: 60, weight: 400 })
  yibai.u.uGrad.value = 1; yibai.u.uGradScale.value = 420
  const note = textSprite(rasterText('画面经缩短与模拟', { family: FONT_ZH, weight: 400, size: 15, k: tk }))
  note.u.uColor.value.set(0.52, 0.5, 0.48); note.u.uOpacity.value = 0.85; note.place(-960 + 40 + 60, -540 + 34)
  const drawText = (sp, x, y, s, o, blur = 0, phase = 0) => {
    if (o <= 0.002) return
    sp.place(x, y, s); sp.u.uOpacity.value = o; sp.u.uBlur.value = blur + (blur > 0 ? Math.log2(Math.max(1, scale)) : 0); sp.u.uGradPhase.value = phase
    draw(stage, sp.mesh)
  }
  // 墨迹宽（逻辑像素）
  const inkW = (sp) => sp.r.ink.x1 - sp.r.ink.x0

  // —— 每个镜头：返回要画的屏 [{ s, p(姿态), o, focus? }] ——
  const rig = (list, rp) => list.map((it) => ({ ...it, rig: rp }))

  function v1Pose(t) {
    if (t < T5.play) {                                  // A 甩入
      const k = outExpo(inv(T5.whoosh[0], T5.whoosh[1] + 0.25, t))
      const d = t - T5.whoosh[0]
      return addP(mixP(P(560, -980, 640, -12, -24, -34), P(110, -400, 230, -8, 12, -8), k), P(0, 22 * d, 0, 0, -2 * d, 1.4 * d))
    }
    if (t < T5.swing1[0]) {                             // B 近景播放，慢慢拉开露出提示词
      const k = easeInOutSine(inv(T5.play, T5.swing1[0], t))
      return mixP(P(10, -419, 640, 4, -6, 2), P(-20, -230, 260, 7, -15, 3), k)
    }
    if (t < T5.swing2[0]) {                             // 快转大斜角 → 慢漂
      const k = easeInOutCubic(inv(T5.swing1[0], T5.swing1[1], t))
      const d = inv(T5.swing1[1], T5.swing2[0], t)
      return addP(mixP(P(-20, -230, 260, 7, -15, 3), P(-120, -40, 380, -18, 64, -24), k), P(-60 * d, 20 * d, 0, 0, -7 * d, 2 * d))
    }
    if (t < T5.cut2) {                                  // 放倒到下方 → 沉出画面
      const k = easeInOutCubic(inv(T5.swing2[0], T5.swing2[1], t))
      const a = addP(P(-120, -40, 380, -18, 64, -24), P(-60, 20, 0, 0, -7, 2))
      const lay = mixP(a, P(0, -430, 520, -74, 0, 0), k)
      const sk = easeInCubic(inv(T5.sink[0] + 0.05, T5.sink[1], t))
      return addP(lay, P(0, -950 * sk, 0, -6 * sk, 0, 0))
    }
    // D 甩回
    const k = outExpo(inv(T5.cut2, T5.cut2 + 0.7, t))
    const d = t - T5.cut2
    return addP(mixP(P(1900, 120, -400, 8, -72, 26), P(-150, 0, -900, 5, 15, -7), k), P(-14 * d, 0, 0, 0, -3 * d, 1 * d))
  }
  // D 段整体后拉（拉开成多块）
  const splitRig = (t) => { const k = easeInOutCubic(inv(T5.split[0] - 0.15, T5.cut3, t)); return P(0, 0, lerp(0, -1500, k), 0, lerp(0, -6, k), 0) }

  function shot(t) {
    const out = []
    if (t < T5.cut3) {
      const p1 = v1Pose(t)
      const prog = t < T5.play ? 0 : clamp((t - T5.play) / 5.167)
      const vis = t < T5.cut2 ? 1 - sstep(T5.sink[1] - 0.12, T5.sink[1], t) : 1
      if (t >= T5.cut2) {
        const r = splitRig(t)
        SPLIT_CLIPS.forEach((c, i) => {
          const side = i % 2 ? 1 : -1, n = Math.floor(i / 2) + 1         // 左右交替，一层层往外
          const k = easeOutCubic(inv(T5.split[0] + (n - 1) * 0.1, T5.split[0] + (n - 1) * 0.1 + 0.62, t))
          if (k <= 0) return
          const slot = P(side * n * 1040, (n % 2 ? -1 : 1) * 40 * n, -120 * n, 0, -side * (5 + 4 * n), side * -1.5)
          const from = P(side * 60, 0, -60, 5, 15, -7)
          out.push({ s: mids[i], p: addP(mixP(from, slot, k), P(0, 0, 0, 0, 0, 0)), rig: r, o: sstep(0, 0.25, k), src: ['v2m', c, Math.max(0, t - T5.split[0] - (n - 1) * 0.1)] })
        })
        out.push({ s: v1, p: p1, rig: r, o: 1, prog, focus: true })
      } else out.push({ s: v1, p: p1, rig: P(), o: vis, prog, focus: true })
      return out
    }
    if (t < T5.cut4) {                                   // E 多屏悬浮：镜头右→左横移，38.5 换焦
      const d = (t - T5.cut3) / (T5.cut4 - T5.cut3)
      const r = P(lerp(420, -520, easeInOutSine(d)), lerp(-30, 40, d), lerp(0, 380, d), 0, lerp(-4, 5, d), 0)
      const f = easeInOutCubic(inv(T5.refocus - 0.15, T5.refocus + 0.35, t))
      CONST.forEach((it, i) => {
        const bob = P(0, 18 * Math.sin(t * 0.9 + i * 1.7), 0, 1.2 * Math.sin(t * 0.7 + i), 2 * Math.sin(t * 0.5 + i * 2.1), 0)
        out.push({ s: mids[i], p: addP(it.p, bob), rig: r, o: 1, src: ['v2m', it.c, 0.4 + (t - T5.cut3) + i * 0.37], focusMix: i === 1 ? 1 - f : i === 3 ? f : 0 })
      })
      return out
    }
    if (t < T5.cut5) {                                   // F 大标题字幕特写 → 横移到相邻一块
      const k = easeInOutCubic(inv(T5.pan[0], T5.pan[1], t))
      const d = t - T5.cut4
      const r = P(lerp(0, -1280, k) - 22 * d, lerp(0, 40, k), 0, 0, lerp(0, -3, k), 0)
      out.push({ s: heros[1], p: P(1280, -330, -330, 4, -12, 2.5), rig: r, o: 1, src: ['v2h', 9, 0.35 + Math.max(0, t - T5.pan[0])], focusMix: sstep(0.3, 0.7, k) })
      out.push({ s: heros[0], p: P(0, -300, -200, 5, -20, 3), rig: r, o: 1, src: ['v2h', 14, 0.3 + d], focusMix: 1 - sstep(0.3, 0.7, k) })
      return out
    }
    // G / H 整墙
    const ct = t - T5.cut5
    const exitK = easeInCubic(inv(T5.exit[0], T5.exit[1], t))
    const r = t < T5.cut6
      ? P(0, 0, lerp(-2500, -2250, easeInOutSine(inv(T5.cut5, T5.cut6, t))), 0, lerp(5, -1, inv(T5.cut5, T5.cut6, t)), 0)
      : addP(P(lerp(-300, -80, inv(T5.cut6, T5.exit[1], t)), 0, -2050, 0, lerp(-24, -20, inv(T5.cut6, T5.exit[1], t)), 1.5), P(-3600 * exitK, 0, 400 * exitK, 0, 75 * exitK, 0))
    const n = count(t)
    WALL.forEach((w, i) => {
      const x = (w.c - 12) * 510, y = (w.r < 2 ? 1 : -1) * (w.r === 0 || w.r === 3 ? 1480 : 620)
      const curve = -Math.pow(Math.abs(w.c - 12) / 12, 2) * 900
      const ord = wallOrder[i]
      const born = ord < n ? 1 : 0
      const ka = born ? clamp((t - bornAt(ord)) / 0.22) : 0
      if (ka <= 0) return
      out.push({ s: walls[i], p: P(x, y, curve - 200 * (1 - easeOutCubic(ka)), 0, (w.c - 12) * 1.6, 0, lerp(0.86, 1, easeOutCubic(ka))), rig: r, o: sstep(0, 1, ka), wall: true })
    })
    return out
  }
  // 计数：1 → 100，越数越快（ease-in），43.595 落到 100
  const count = (t) => t < T5.cut5 ? 0 : Math.max(1, Math.min(100, Math.round(1 + 99 * Math.pow(inv(T5.count[0], T5.count[1], t), 2.2))))
  const bornAt = (ord) => T5.count[0] + (T5.count[1] - T5.count[0]) * Math.pow(ord / 99, 1 / 2.2)
  // 小屏出现顺序：离字带中心由近到远
  const wallOrder = (() => {
    const idx = WALL.map((w, i) => ({ i, d: Math.hypot((w.c - 12) * 1.0, (w.r - 1.5) * 1.6) + (w.r * 7 + w.c * 13) % 5 * 0.07 }))
    idx.sort((a, b) => a.d - b.d)
    const o = new Array(WALL.length); idx.forEach((e, k) => { o[e.i] = k }); return o
  })()

  // —— 本帧要用的帧图 ——
  function urlsAt(t) {
    const list = shot(t), u = []
    for (const it of list) {
      if (it.s === v1) u.push(v1Url(t))
      if (it.src) u.push(v2Url(it.src[0], it.src[1], it.src[2]))
      if (it.wall) { u.push(atlasUrl(t - T5.cut5)); }
    }
    return [...new Set(u)]
  }
  async function prepare(t) { await Promise.all(urlsAt(t).map((u) => getImg(u).p.catch(() => {}))) }

  // 包一层 window.__seek（index.html 在 boot 完成后才赋值）
  let realSeek = null, wrapped = null
  Object.defineProperty(window, '__seek', { configurable: true, enumerable: true,
    get: () => wrapped,
    set: (f) => { realSeek = f; wrapped = (t) => (t >= T5.t0 - 1e-6 && t < T5.end ? prepare(t).then(() => realSeek(t)) : realSeek(t)) } })

  // —— 合成：快的时候按快门取子帧累积（运动模糊）——
  const rtOpt = { type: THREE.HalfFloatType, depthBuffer: false }
  const layer = new THREE.WebGLRenderTarget(stage.w, stage.h, rtOpt), acc = new THREE.WebGLRenderTarget(stage.w, stage.h, rtOpt)
  const blit = (tex, blend, w = 1) => {
    const m = new THREE.Mesh(fsGeo, new THREE.ShaderMaterial({ vertexShader: FS_VERT, ...blend, uniforms: { src: { value: tex }, uW: { value: w } },
      fragmentShader: 'uniform sampler2D src; uniform float uW; varying vec2 vUv; void main() { gl_FragColor = texture2D(src, vUv) * uW; }' }))
    m.frustumCulled = false; return m
  }
  const addLayer = blit(layer.texture, ADD), compAcc = blit(acc.texture, PREMUL)
  const sc = new THREE.Scene()
  const _w = new THREE.Matrix4(), _r = new THREE.Matrix4(), _c = new THREE.Vector3(), _ndc = new THREE.Vector3()

  function placeAll(list, t, wgt) {
    // 世界矩阵 + 对焦距离
    let focusD = 0, fw = 0
    for (const it of list) {
      poseMatrix(it.rig || P(), _r); poseMatrix(it.p, _w); _w.premultiply(_r)
      it.s.group.matrixAutoUpdate = false; it.s.group.matrix.copy(_w); it.s.group.updateMatrixWorld(true)
      _c.setFromMatrixPosition(_w); it.dist = cam.position.distanceTo(_c)
      const f = it.focus ? 1 : it.focusMix || 0
      if (f > 0) { focusD += it.dist * f; fw += f }
    }
    focusD = fw > 0 ? focusD / fw : D + 600
    list.sort((a, b) => b.dist - a.dist)
    for (const it of list) {
      const u = it.s.u
      u.uFocus.value = focusD
      if (it.s === v1) { u.uProg.value = it.prog ?? -1; setFrame(v1.v, v1Url(t)) }
      if (it.src) setFrame(it.s.v, v2Url(it.src[0], it.src[1], it.src[2]))
      _e.setFromRotationMatrix(it.s.group.matrixWorld, 'YXZ')
      u.uSheen.value = clamp(0.5 + _e.y / 1.2 + _e.x / 2.0, -0.5, 2.0)
      it.s.set({ opacity: it.o ?? 1, t, wgt })
    }
    if (list.some((it) => it.wall)) setFrame(atlas, atlasUrl(t - T5.cut5))
  }
  function drawList(list, target) {
    for (const it of list) { sc.children.length = 0; sc.add(it.s.group); stage.renderer.setRenderTarget(target); stage.renderer.render(sc, cam) }
    sc.children.length = 0
  }
  // 屏角屏幕速度（逻辑像素 / 快门）→ 子帧数
  function speed(t) {
    const a = shot(t - SHUTTER / 2), b = shot(t + SHUTTER / 2)
    let m = 0
    const n = Math.min(a.length, b.length, 12)
    for (let i = 0; i < n; i++) {
      for (const [cx, cy] of [[-0.5, -0.5], [0.5, 0.5], [0.5, -0.5]]) {
        const pa = proj(a[i], cx, cy), pb = proj(b[i], cx, cy)
        m = Math.max(m, Math.hypot(pa.x - pb.x, pa.y - pb.y))
      }
    }
    return m
  }
  function proj(it, cx, cy) {
    poseMatrix(it.rig || P(), _r); poseMatrix(it.p, _w); _w.premultiply(_r)
    _ndc.set(cx * it.s.w, cy * it.s.h, 0).applyMatrix4(_w).project(cam)
    return { x: _ndc.x * 960, y: _ndc.y * 540 }
  }

  function render(t) {
    bg.set(t, 1); draw(stage, bg.mesh)
    const r = stage.renderer
    const n = clamp(Math.ceil(speed(t) / 7), 1, 10)
    if (n === 1) {
      const list = shot(t); placeAll(list, t, 1); drawList(list, null)
    } else {
      r.setRenderTarget(acc); r.setClearColor(0x000000, 0); r.clear(true, false, false)
      for (let i = 0; i < n; i++) {
        const ts = t + ((i + 0.5) / n - 0.5) * SHUTTER
        const list = shot(ts); placeAll(list, t, 1)
        r.setRenderTarget(layer); r.setClearColor(0x000000, 0); r.clear(true, false, false)
        drawList(list, layer)
        addLayer.material.uniforms.uW.value = 1 / n; draw(stage, addLayer, stage.ortho, acc)
      }
      draw(stage, compAcc, stage.ortho, null)
    }
    drawWords(t)
    draw(stage, note.mesh)
  }

  function drawWords(t) {
    // 「一份素材，」（34.27–35.95）
    if (t >= T5.words[0] && t < T5.cut2) {
      const rise = easeInOutCubic(inv(T5.words[0], T5.sink[1] + 0.15, t))
      const y = lerp(250, 10, rise)
      const fade = 1 - sstep(T5.textOut[0], T5.textOut[1], t) * 0.88
      const sc0 = lerp(1, 0.94, sstep(T5.textOut[0], T5.textOut[1], t))
      const wa = inkW(wYi) * sc0, wb = inkW(wSu) * sc0, gap = 8 * sc0, x0 = -(wa + wb + gap) / 2
      const ap = (t0) => { const k = easeOutCubic(inv(t0, t0 + 0.28, t)); return { o: k, b: (1 - k) * 3, dy: (1 - k) * -14 } }
      const A = ap(T5.words[0]), B = ap(T5.words[1])
      drawText(wYi, x0 + wa / 2, y + A.dy, sc0, A.o * fade, A.b)
      drawText(wSu, x0 + wa + gap + wb / 2, y + B.dy, sc0, B.o * fade, B.b, (t - T5.words[1]) * 0.35)
    }
    // 「一份素材，100 条成片」→「一百」
    if (t >= T5.cut5 && t < T5.end) {
      const n = count(t)
      const sw = easeInOutCubic(inv(T5.swap[0], T5.swap[1], t))
      const ex = easeInCubic(inv(T5.exit[0] - 0.05, T5.exit[1] - 0.02, t))
      const s = 1 - 0.04 * sstep(T5.cut6, T5.exit[0], t)
      const numSp = num(n)
      const wn = lerp(inkW(numSp), inkW(yibai), sw) * s
      const wa = inkW(lineA) * s, wb = inkW(lineB) * s, g1 = 26 * s, g2 = 16 * s
      const tot = wa + g1 + wn + g2 + wb, x0 = -tot / 2 - 900 * ex
      const o = (1 - ex) * sstep(T5.cut5, T5.cut5 + 0.12, t), bl = ex * 4
      const ph = (t - T5.cut5) * 0.3
      drawText(lineA, x0 + wa / 2, 0, s, o, bl)
      const xc = x0 + wa + g1 + wn / 2
      const pop = 1 + 0.06 * Math.exp(-Math.pow((t - T5.count[1]) / 0.08, 2))
      drawText(numSp, xc, 2, s * pop, o * (1 - sw), bl + sw * 2.5, ph)
      drawText(yibai, xc, 0, s, o * sw, bl + (1 - sw) * 2.5, ph)
      drawText(lineB, x0 + wa + g1 + wn + g2 + wb / 2, 0, s, o, bl)
    }
  }
  return { render, prepare }
}

/** film.js 用的一行：{ t0, t1, s } */
export async function t5Entry(stage, opts) { return { t0: T5.t0, t1: T5.end, s: await createVScreenScene(stage, opts) } }
