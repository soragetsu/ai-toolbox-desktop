// 粒子转场段（参考片 12–17s）：
// 纸页卷走 → 黑场「全部交给」渐变流动 → 满屏的词涌进来 → 从右往左碎成粒子 → 漩涡 → 背景黑转宣
// → 粒子从左往右拼出 Helabogen，小风车带路 → 字标渐变流动 → 褪成灰（随后匹配切进 U1，见 scenes/u1.js）
import * as THREE from 'three'
import { draw, D } from '../lib/stage.js'
import { PARTICLE as P } from '../lib/timing.js'
import { rasterText, textSprite, FONT_ZH, FONT_EN } from '../lib/text.js'
import { createParticles } from '../lib/particles.js'
import { loadSvgMask, motionSprite } from '../lib/msprite.js'
import { createCurl } from '../lib/curl.js'
import { rng, clamp, lerp, inv, sstep, smooth, easeInOutCubic, easeInCubic, easeOutCubic, bez } from '../lib/util.js'

const WORDS = ['写文案', '做海报', '剪视频', '配字幕', '回评论', '找客户']
const SHUTTER = 1 / 60

// —— 满屏的词：可复现的版面 ——
function layoutFlood(seed = 7) {
  const r = rng(seed)
  const steps = [2, 2, 3, 3, 4, 5, 6, 8, 10, 12]          // 13.0 起每 0.1s（十六分音符）一批，越来越密
  const words = []
  const [f0, f1] = P.flood
  const [s0, s1] = P.shatter
  const front = (x) => s0 + (1 - x / 1920) * (s1 - s0 - 0.06)   // 碎裂前沿经过 canvas x 的时刻
  const center = { x0: 960 - 120, x1: 960 + 120, y0: 540 - 34, y1: 540 + 34 }
  let n = 0
  steps.forEach((cnt, k) => {
    const ta = f0 + k * 0.1
    for (let j = 0; j < cnt; j++) {
      for (let tries = 0; tries < 200; tries++) {
        const roll = r()
        const size = roll < 0.68 ? lerp(20, 34, r()) : roll < 0.9 ? lerp(40, 58, r()) : lerp(76, 120, r())
        const text = WORDS[(n + Math.floor(r() * 2)) % WORDS.length]
        const w = size * 3.05, h = size * 1.1
        const x = lerp(30, 1890 - w, r()), y = lerp(40 + h, 1050, r())     // y = 基线
        const xm = x + w / 2
        if (ta + 0.14 > front(x + w)) continue                // 必须在前沿到达前完整出现
        const box = { x0: x - 8, x1: x + w + 8, y0: y - h - 4, y1: y + 8 }
        if (box.x1 > center.x0 && box.x0 < center.x1 && box.y1 > center.y0 && box.y0 < center.y1) continue
        const big = size > 70
        words.push({
          text, x, y, size, ta,
          weight: r() < 0.6 ? 300 : 400,
          alpha: big ? lerp(0.25, 0.45, r()) : lerp(0.45, 1, r()),
          blur: big ? lerp(2, 3.5, r()) : size < 26 ? lerp(0, 1.0, r()) : 0,
          style: 'plain', xm,
        })
        n++
        break
      }
    }
  })
  // 「被选中」高亮和渐变字各挑几个中号词
  const mids = words.filter((w) => w.size >= 26 && w.size <= 60)
  for (let i = 0; i < Math.min(4, mids.length); i++) mids[Math.floor(i * mids.length / 4)].style = 'select'
  for (let i = 0; i < Math.min(6, mids.length); i++) { const w = mids[Math.floor((i + 0.5) * mids.length / 6)]; if (w.style === 'plain') w.style = 'grad' }
  return { words, front }
}

// 每个词预先画成小 canvas（清晰版 + 出现时用的虚化版），逐帧只做 drawImage，避免每帧跑 canvas 模糊滤镜
function wordSprite(w, extraBlur) {
  const blur = w.blur + extraBlur
  const g0 = document.createElement('canvas').getContext('2d')
  g0.font = `${w.weight} ${w.size}px ${FONT_ZH}`
  const tw = g0.measureText(w.text).width
  const pad = Math.ceil(blur * 2.5 + w.size * 0.4)
  const c = document.createElement('canvas')
  c.width = Math.ceil(tw + pad * 2); c.height = Math.ceil(w.size * 1.4 + pad * 2)
  const g = c.getContext('2d')
  const ox = pad, oy = pad + w.size * 1.05          // 基线
  if (blur > 0.05) g.filter = `blur(${blur.toFixed(2)}px)`
  g.font = `${w.weight} ${w.size}px ${FONT_ZH}`
  if (w.style === 'select') {
    g.fillStyle = 'rgba(224,103,75,0.92)'
    const px = w.size * 0.22
    g.beginPath(); g.roundRect(ox - px, oy - w.size * 0.98, tw + px * 2, w.size * 1.28, w.size * 0.16); g.fill()
    g.fillStyle = '#FDFAF4'
  } else if (w.style === 'grad') {
    const gr = g.createLinearGradient(ox, 0, ox + tw, 0)
    gr.addColorStop(0, '#DB5A40'); gr.addColorStop(0.5, '#E0674B'); gr.addColorStop(1, '#E8A54A')
    g.fillStyle = gr
  } else g.fillStyle = '#F2EDE4'
  g.fillText(w.text, ox, oy)
  return { c, ox, oy, tw }
}

function drawFlood(g, words, t, erase) {
  g.clearRect(0, 0, 1920, 1080)
  for (const w of words) {
    const k = clamp((t - w.ta) / 0.14)
    if (k <= 0) continue
    if (erase != null && w.x - 40 > erase) continue       // 已经整个碎掉
    if (!w.spr) { w.spr = wordSprite(w, 0); w.sprB = wordSprite(w, 6) }
    const e = easeOutCubic(k)
    const s = lerp(1.12, 1, e)
    const cx = w.x + w.spr.tw / 2, cy = w.y - w.size * 0.4 + (1 - e) * 10
    for (const [sp, a] of [[w.sprB, e * (1 - e) * 1.6], [w.spr, e * e]]) {
      if (a <= 0.001) continue
      g.globalAlpha = Math.min(1, w.alpha * a)
      const dx = cx - (sp.tw / 2 + sp.ox) * s, dy = cy - (sp.oy - w.size * 0.4) * s
      g.drawImage(sp.c, dx, dy, sp.c.width * s, sp.c.height * s)
    }
  }
  g.globalAlpha = 1
  if (erase != null && erase < 1920 + 40) {
    g.save()
    g.globalCompositeOperation = 'destination-out'
    const gr = g.createLinearGradient(erase - 26, 0, erase + 26, 0)
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,1)')
    g.fillStyle = gr
    g.fillRect(erase - 26, 0, 1920 - erase + 60, 1080)
    g.restore()
  }
}

export async function createParticleScene(stage, { bg, n = 12000, seed = 11, sub = 4 } = {}) {
  const scale = stage.scale
  const curl = createCurl(scale)
  // 前一镜的纸页文字
  const prevText = textSprite(rasterText('如果，只用一个', { family: FONT_ZH, weight: 300, size: 34 }))
  prevText.u.uColor.value.set(0.094, 0.094, 0.106)
  prevText.place(0, 0)

  // 「全部交给」：大号渐变 → 缩成小白字
  const BIG = 96, SMALL = 32
  const allTo = textSprite(rasterText('全部交给', { family: FONT_ZH, weight: 400, size: BIG, k: 2 }))
  allTo.u.uLight.value = 0
  allTo.u.uGradScale.value = 520
  allTo.u.uColor.value.set(0.949, 0.929, 0.894)

  // 满屏的词
  const { words, front } = layoutFlood(seed)
  const fc = document.createElement('canvas'); fc.width = 1920 * scale; fc.height = 1080 * scale
  const fg = fc.getContext('2d')
  const floodTex = new THREE.CanvasTexture(fc); floodTex.premultiplyAlpha = true; floodTex.generateMipmaps = false; floodTex.minFilter = THREE.LinearFilter
  const floodMesh = new THREE.Mesh(new THREE.PlaneGeometry(1920, 1080), new THREE.MeshBasicMaterial({ map: floodTex, transparent: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, depthTest: false, depthWrite: false }))
  floodMesh.frustumCulled = false

  // 字标 Helabogen + 风车
  const WM = 150
  const wmR = rasterText('Helabogen', { family: FONT_EN, weight: 500, size: WM, spacing: -2.5, k: 2 })
  const wm = textSprite(wmR)
  const cap = wmR.asc                              // H 的高度 ≈ 墨迹上沿到基线
  const markInk = cap * 1.32, gap = cap * 0.46
  const textW = wmR.ink.x1 - wmR.ink.x0
  const total = markInk + gap + textW
  const LX = -total / 2, LY = 18                    // 锁定组合左端 x、文字墨迹中心 y
  const textCx = LX + markInk + gap + textW / 2
  wm.place(textCx, LY)
  const wmLeft = wm.mesh.position.x - wmR.w / 2, wmTop = wm.mesh.position.y + wmR.h / 2
  const X0 = textCx - textW / 2, X1 = textCx + textW / 2
  const baseY = wmTop - wmR.oy                       // 基线（屏幕坐标）
  // 「Hela」在屏幕上的位置（匹配切用）
  const g2 = document.createElement('canvas').getContext('2d'); g2.font = `500 ${WM}px ${FONT_EN}`; g2.letterSpacing = '-2.5px'
  const helaW = g2.measureText('Hela').width
  const hela = { x: X0 + helaW / 2 - 2, y: baseY + cap / 2, cap }
  const gradScale = textW * 1.15
  wm.u.uGradScale.value = gradScale; wm.u.uGrad.value = 1; wm.u.uShowSoft.value = 34

  const mask = await loadSvgMask('../v2/assets/mark.svg', 512)
  const mill = motionSprite(mask)
  mill.u.uGradScale.value = gradScale
  const markSize = markInk / (1 - 2 * mask.padFrac)
  const home = { x: LX + markInk / 2, y: LY }

  // —— 采样粒子起点 / 终点 ——
  const r = rng(seed * 31 + 5)
  const sc = document.createElement('canvas'); sc.width = 1920; sc.height = 1080
  const sg = sc.getContext('2d')
  drawFlood(sg, words, 99, null)
  sg.font = `300 ${SMALL}px ${FONT_ZH}`; sg.fillStyle = '#fff'; sg.textAlign = 'center'; sg.textBaseline = 'middle'
  sg.fillText('全部交给', 960, 540 + SMALL * 0.06)
  const sd = sg.getImageData(0, 0, 1920, 1080).data
  const cand = []
  for (let i = 0, p = 0; i < sd.length; i += 4, p++) if (sd[i + 3] > 90) cand.push(p)
  const tdata = wmR.canvas.getContext('2d').getImageData(0, 0, wmR.canvas.width, wmR.canvas.height)
  const tc = []
  for (let i = 0, p = 0; i < tdata.data.length; i += 4, p++) if (tdata.data[i + 3] > 140) tc.push(p)
  const start = new Float32Array(n * 3), target = new Float32Array(n * 4), rand = new Float32Array(n * 4)
  const [s0, s1] = P.shatter, [a0, a1] = P.assemble, dA = 0.4
  for (let i = 0; i < n; i++) {
    const p = cand[Math.floor(r() * cand.length)]
    const cx = (p % 1920) + r(), cy = Math.floor(p / 1920) + r()
    const x = cx - 960, y = 540 - cy
    start[i * 3] = x; start[i * 3 + 1] = y
    start[i * 3 + 2] = s0 + (1 - cx / 1920) * (s1 - s0 - 0.06) + r() * 0.06
    const kind = r() < 0.5 ? 1 : 0
    const q = tc[Math.floor(r() * tc.length)]
    const qx = (q % wmR.canvas.width + r()) / wmR.k, qy = (Math.floor(q / wmR.canvas.width) + r()) / wmR.k
    const tx = wmLeft + qx, ty = wmTop - qy
    target[i * 4] = tx; target[i * 4 + 1] = ty; target[i * 4 + 3] = kind
    target[i * 4 + 2] = kind ? a0 + clamp((tx - X0) / (X1 - X0)) * (a1 - dA - a0 - 0.05) + r() * 0.05 : lerp(14.3, 14.75, r())
    rand[i * 4] = r(); rand[i * 4 + 1] = r(); rand[i * 4 + 2] = r(); rand[i * 4 + 3] = r()
  }
  target.rand = rand
  const parts = createParticles({ n, start, target, scale })
  parts.uniforms.uAssDur.value = dA
  parts.uniforms.uGradScale.value = gradScale
  parts.uniforms.uBand.value.set(textCx + 160, LY)

  // —— 时间函数 ——
  const light = (t) => t < P.bgFlip[0] ? 0 : t < P.bgFlip[1] ? 0.85 * smooth(inv(P.bgFlip[0], P.bgFlip[1], t)) : lerp(0.85, 1, smooth(inv(P.bgFlip[1], P.bgFlip[2], t)))
  const gradPhase = (t) => (t - 14.6) * 0.32
  const showX = (t) => X0 + (t - (a0 + dA * 0.97)) / (a1 - dA - a0 - 0.05) * (X1 - X0)
  const frontX = (t) => X0 + (t - (a0 + dA * 0.8)) / (a1 - dA - a0 - 0.05) * (X1 - X0)
  const [h0, h1] = P.markHome
  const W0 = 9
  const spin = (t) => t >= h1 ? 0 : t >= h0 ? -W0 * (h1 - t) * (h1 - t) / (2 * (h1 - h0)) : -W0 * ((h1 - h0) / 2 + (h0 - t))
  const fly = (t) => ({ x: frontX(t) + markInk * 0.9, y: LY + cap * 0.12 * Math.sin((t - 14.55) * 8) })
  const millAt = (t) => {
    const alpha = sstep(14.5, 14.66, t)
    let x, y
    if (t < h0) ({ x, y } = fly(t))
    else {
      const p0 = fly(h0), p1 = fly(h0 + 0.02)
      const vx = (p1.x - p0.x) / 0.02
      const k = smooth(inv(h0, h1, t)) * 0.65 + inv(h0, h1, t) * 0.35
      x = bez(p0.x, p0.x + vx * (h1 - h0) / 3, home.x + 260, home.x, k)
      y = bez(p0.y, p0.y + cap * 2.0, home.y + cap * 2.3, home.y, k)
    }
    const sz = markSize * lerp(0.55, 1, easeOutCubic(inv(14.5, 14.75, t)))
    return { x, y, angle: spin(t), size: sz, alpha }
  }
  const focus = (t) => {
    const fv = D + 300
    if (t < 14.1) return D
    if (t < 14.4) return lerp(D, fv, smooth(inv(14.1, 14.4, t)))
    return lerp(fv, D, smooth(inv(14.55, 15.0, t)))
  }
  const gray = (t) => smooth(inv(P.gray[0], P.gray[1], t))
  const eraseX = (t) => 1920 * (1 - (t - s0) / (s1 - s0 - 0.06))     // 碎裂前沿（canvas x），x 右侧已经碎掉

  function render(t) {
    const R = stage.renderer
    R.setRenderTarget(null)
    const L = light(t)
    // 1. 纸页卷走
    if (t < P.curl[1]) {
      bg.set(t, 1); draw(stage, bg.mesh, stage.ortho, curl.rt)
      draw(stage, prevText.mesh, stage.ortho, curl.rt)
      bg.set(t, 0); draw(stage, bg.mesh)
      const k = easeInCubic(inv(P.curl[0], P.curl[1], t)) * 0.85 + inv(P.curl[0], P.curl[1], t) * 0.15
      curl.u.uLine.value = lerp(1110, -1150 - Math.PI * 210, k)
      draw(stage, curl.mesh, stage.persp)
      return
    }
    bg.set(t, L); draw(stage, bg.mesh)
    // 2. 「全部交给」
    if (t < P.shatter[1] + 0.05) {
      const ks = easeInOutCubic(inv(P.shrink[0], P.shrink[1], t))
      allTo.place(0, 0, lerp(1, SMALL / BIG, ks))
      allTo.u.uGrad.value = 1 - ks
      allTo.u.uGlow.value = 0.55 * (1 - ks)
      allTo.u.uGradPhase.value = -(t - 12.4) * 0.9
      allTo.u.uBlur.value = 3.2 * (1 - sstep(12.4, 12.58, t)) + ks * 0.0
      allTo.u.uOpacity.value = sstep(12.4, 12.52, t)
      allTo.u.uCutX.value = eraseX(t) - 960
      draw(stage, allTo.mesh)
    }
    // 3. 满屏的词
    if (t >= P.flood[0] && t < P.shatter[1] + 0.05) {
      fg.setTransform(scale, 0, 0, scale, 0, 0)
      drawFlood(fg, words, t, t >= s0 ? eraseX(t) : null)
      floodTex.needsUpdate = true
      draw(stage, floodMesh)
    }
    // 4. 粒子
    if (t >= P.shatter[0] && t < P.assemble[1] + 0.3) {
      const u = parts.uniforms
      u.uLight.value = L
      u.uFocus.value = focus(t)
      u.uGradPhase.value = gradPhase(t)
      parts.render(stage, t, { sub, shutter: SHUTTER })
    }
    // 5. 字标 + 风车
    if (t >= P.assemble[0]) {
      wm.u.uLight.value = L
      wm.u.uShowX.value = showX(t)
      wm.u.uGradPhase.value = gradPhase(t)
      wm.u.uGray.value = gray(t)
      draw(stage, wm.mesh)
    }
    if (t >= 14.5) {
      mill.u.uLight.value = L
      mill.u.uGray.value = gray(t)
      const mp = millAt(t)
      // 带路时固定成朱砂色（不让渐变里的墨色带扫到它身上），回到锁定位后跟字标渐变
      mill.u.uGradPhase.value = lerp(mp.x / gradScale - 0.04, gradPhase(t), smooth(inv(h0, h1, t)))
      mill.update(millAt, t, SHUTTER)
      draw(stage, mill.mesh)
    }
  }
  return { render, hela, words, wmR, lockup: { LX, LY, cap, markInk, home, X0, X1 } }
}
