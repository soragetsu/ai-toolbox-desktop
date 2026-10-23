// 粒子转场段（参考片 12–17s）：
// 整页纸翻飞离场 → 黑场大号「全部」渐变流动 → 收成一行小字「全部交给 Helabogen」（逐词出现，Helabogen 为渐变关键词）
// → 关键词从右往左碎成粒子，被风吹成一缕 → 冷暖两色的带状漩涡扫进来 → 背景黑转宣
// → 粒子从左往右拼出 Helabogen，小风车带路 → 字标渐变流动 → 褪成灰（随后匹配切进 U1，见 scenes/u1.js）
import * as THREE from 'three'
import { draw, D } from '../lib/stage.js'
import { PARTICLE as P } from '../lib/timing.js'
import { rasterText, textSprite, FONT_ZH, FONT_EN } from '../lib/text.js'
import { createParticles } from '../lib/particles.js'
import { loadSvgMask, motionSprite } from '../lib/msprite.js'
import { createPage } from '../lib/page.js'
import { rng, clamp, lerp, inv, sstep, smooth, easeInOutCubic, easeInCubic, easeOutCubic, bez } from '../lib/util.js'

const SHUTTER = 1 / 60

export async function createParticleScene(stage, { bg, n = 12000, seed = 11, sub = 4, pageContent = null } = {}) {
  const scale = stage.scale
  const page = createPage(scale)
  // 前一镜的纸页文字
  const prevText = textSprite(rasterText('如果，只用一个', { family: FONT_ZH, weight: 300, size: 34 }))
  prevText.u.uColor.value.set(0.094, 0.094, 0.106)
  prevText.place(0, 0)

  // —— 一行字：「全部」「交给」「Helabogen」 ——
  const BIG = 190, SMALL = 66
  const WHITE = [0.949, 0.929, 0.894]
  const mk = (text, family, weight, size) => {
    const sp = textSprite(rasterText(text, { family, weight, size, k: 2 }))
    sp.u.uLight.value = 0; sp.u.uColor.value.setRGB(...WHITE)
    return sp
  }
  const wAll = mk('全部', FONT_ZH, 400, BIG)            // 大号渐变 → 缩成小字（同一张贴图缩放）
  const wTo = mk('交给', FONT_ZH, 400, SMALL)
  const wKey = mk('Helabogen', FONT_EN, 500, SMALL)
  wAll.u.uGradScale.value = 560
  // 版面（小字尺寸）：全部交给␣Helabogen，整行居中
  const allW = (wAll.r.ink.x1 - wAll.r.ink.x0) * SMALL / BIG
  const toW = wTo.r.ink.x1 - wTo.r.ink.x0, keyW = wKey.r.ink.x1 - wKey.r.ink.x0
  const g0 = SMALL * 0.04, g1 = SMALL * 0.42
  const lineW = allW + g0 + toW + g1 + keyW
  const L0 = -lineW / 2
  const allCx = L0 + allW / 2, toCx = L0 + allW + g0 + toW / 2, keyX0 = L0 + allW + g0 + toW + g1, keyCx = keyX0 + keyW / 2
  const zhCy = 0, keyCy = 0                              // 墨迹中心都放在 y=0（中英文视觉对齐再微调）
  const keyInkH = wKey.r.ink.y1 - wKey.r.ink.y0
  wKey.u.uGrad.value = 1; wKey.u.uGradScale.value = keyW * 1.25
  const keyPhase = (t) => -(t - 13.4) * 0.55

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

  // —— 采样粒子起点（关键词像素）/ 终点（字标像素）——
  const r = rng(seed * 31 + 5)
  const kc = wKey.r.canvas, kk = wKey.r.k
  const kd = kc.getContext('2d').getImageData(0, 0, kc.width, kc.height).data
  const cand = []
  for (let i = 0, q = 0; i < kd.length; i += 4, q++) if (kd[i + 3] > 90) cand.push(q)
  const keyLeft = keyCx - (wKey.r.ink.x0 + wKey.r.ink.x1) / 2, keyTop = keyCy + (wKey.r.ink.y0 + wKey.r.ink.y1) / 2
  const tdata = wmR.canvas.getContext('2d').getImageData(0, 0, wmR.canvas.width, wmR.canvas.height)
  const tc = []
  for (let i = 0, p = 0; i < tdata.data.length; i += 4, p++) if (tdata.data[i + 3] > 140) tc.push(p)
  const start = new Float32Array(n * 3), target = new Float32Array(n * 4), rand = new Float32Array(n * 4)
  const [s0, s1] = P.shatter, [a0, a1] = P.assemble, dA = 0.4
  for (let i = 0; i < n; i++) {
    const p = cand[Math.floor(r() * cand.length)]
    const x = keyLeft + (p % kc.width + r()) / kk, y = keyTop - (Math.floor(p / kc.width) + r()) / kk
    start[i * 3] = x; start[i * 3 + 1] = y
    start[i * 3 + 2] = s0 + (1 - (x - keyX0) / keyW) * (s1 - s0 - 0.04) + r() * 0.04
    const kind = r() < 0.5 ? 1 : 0
    const q = tc[Math.floor(r() * tc.length)]
    const qx = (q % wmR.canvas.width + r()) / wmR.k, qy = (Math.floor(q / wmR.canvas.width) + r()) / wmR.k
    const tx = wmLeft + qx, ty = wmTop - qy
    target[i * 4] = tx; target[i * 4 + 1] = ty; target[i * 4 + 3] = kind
    target[i * 4 + 2] = kind ? a0 + clamp((tx - X0) / (X1 - X0)) * (a1 - dA - a0 - 0.05) + r() * 0.05 : lerp(14.3, 14.65, r())   // 无目标的粒子在拼字前散掉，拼字时周围不留太多散粒子
    rand[i * 4] = r(); rand[i * 4 + 1] = r(); rand[i * 4 + 2] = r(); rand[i * 4 + 3] = r()
  }
  target.rand = rand
  const parts = createParticles({ n, start, target, scale })
  parts.uniforms.uAssDur.value = dA
  parts.uniforms.uGradScale.value = gradScale
  parts.uniforms.uKeyScale.value = keyW * 1.25
  parts.uniforms.uBand.value.set(textCx + 160, LY)

  // —— 时间函数 ——
  const light = (t) => t < P.bgFlip[0] ? 0 : t < P.bgFlip[1] ? 0.85 * smooth(inv(P.bgFlip[0], P.bgFlip[1], t)) : lerp(0.85, 1, smooth(inv(P.bgFlip[1], P.bgFlip[2], t)))
  const gradPhase = (t) => (t - 14.6) * 0.32
  const showX = (t) => X0 + (t - (a0 + dA * 0.97)) / (a1 - dA - a0 - 0.05) * (X1 - X0)
  const frontX = (t) => X0 + (t - (a0 + dA * 0.8)) / (a1 - dA - a0 - 0.05) * (X1 - X0)
  const [h0, h1] = P.markHome
  const W0 = 4.5
  const spin = (t) => t >= h1 ? 0 : t >= h0 ? -W0 * (h1 - t) * (h1 - t) / (2 * (h1 - h0)) : -W0 * ((h1 - h0) / 2 + (h0 - t))
  const fly = (t) => ({ x: frontX(t) + markInk * 0.75, y: LY + cap * 0.95 + cap * 0.12 * Math.sin((t - 14.55) * 8) })   // 在拼字前沿的右上方带路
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
    const fv = D + 300                        // 漩涡期间对焦推远一点，盘的前缘化成光斑
    if (t < 14.05) return D
    if (t < 14.3) return lerp(D, fv, smooth(inv(14.05, 14.3, t)))
    return lerp(fv, D, smooth(inv(14.5, 14.95, t)))
  }
  const gray = (t) => smooth(inv(P.gray[0], P.gray[1], t))
  const eraseX = (t) => keyX0 + keyW * (1 - (t - s0) / (s1 - s0 - 0.04))   // 碎裂前沿（屏幕 x），右侧已经碎掉

  function render(t) {
    const R = stage.renderer
    R.setRenderTarget(null)
    const L = light(t)
    // 1. 整页纸翻飞离场
    if (t < P.curl[1]) {
      // 纸面内容 = T3 开场最后一帧（pageContent 由 film.js 传入 intro.render），没有时退回 prevText
      if (pageContent) pageContent(t, page.rt)
      else { bg.set(t, 1); draw(stage, bg.mesh, stage.ortho, page.rt); draw(stage, prevText.mesh, stage.ortho, page.rt) }
      bg.set(t, 0); draw(stage, bg.mesh)
      // 翻页必须在 P.curl[1] 之前完整离开画面（不能翻到一半就切）：k=0.93 时纸已完全出画，最后几帧是纯黑场
      page.render(stage, (tt) => {
        const k = inv(P.curl[0], P.curl[1] - 0.04, tt), e = k * k, c = k * k * k
        const u = page.u
        u.uPush.value = 120 * e + 160 * c
        u.uYaw.value = 0.22 * k + 0.95 * Math.pow(k, 2.2)
        u.uRoll.value = 0.30 * e + 0.25 * c
        u.uBend.value = 300 * e
        u.uShift.value.set(-30 * e + 3200 * Math.pow(k, 2.8), -50 * e - 1100 * Math.pow(k, 2.8))
      }, t, SHUTTER * 0.5, 24)   // 180° 快门，24 个子帧才不会出现分层残影
      return
    }
    bg.set(t, L); draw(stage, bg.mesh)
    // 2. 一行字
    if (t < 14.45) {
      const [b0, b1] = P.bigText, [k0, k1] = P.shrink
      const ks = easeInOutCubic(inv(k0, k1, t))
      const dim = lerp(1, 0.42, sstep(13.92, 14.1, t)) * (1 - sstep(14.18, 14.42, t))   // 关键词碎开后整行压暗，漩涡扫进来时淡出
      const blurOut = 2.5 * sstep(14.15, 14.42, t)
      // 整行位置：「全部」先单独居中，「交给」出现前滑到最终版面
      const slide = easeOutCubic(inv(13.1, 13.32, t))
      const dx = lerp(-allCx, 0, slide)
      wAll.place(lerp(0, allCx, ks) + dx * ks, zhCy, lerp(1, SMALL / BIG, ks))
      wAll.u.uGrad.value = 1 - sstep(b1 - 0.05, k1 + 0.04, t)
      wAll.u.uGlow.value = 0.5 * (1 - sstep(b1 - 0.1, k1, t))
      wAll.u.uGradPhase.value = -(t - b0) * 0.95
      wAll.u.uBlur.value = 3.0 * (1 - sstep(b0, b0 + 0.2, t)) + blurOut
      wAll.u.uOpacity.value = sstep(b0, b0 + 0.12, t) * dim
      draw(stage, wAll.mesh)
      const pop = (sp, t0, x, y) => {
        if (t < t0) return
        const a = sstep(t0, t0 + 0.16, t)
        sp.place(x + dx - 0 * a, y)
        sp.u.uBlur.value = 2.2 * (1 - a) + blurOut
        sp.u.uOpacity.value = a * dim
        draw(stage, sp.mesh)
      }
      pop(wTo, P.words[0], toCx, zhCy)
      wKey.u.uGradPhase.value = keyPhase(t)
      wKey.u.uCutX.value = t >= s0 ? eraseX(t) : 1e5
      wKey.u.uCutSoft.value = 10
      if (t < s1 + 0.05) pop(wKey, P.words[1], keyCx, keyCy)
    }
    // 4. 粒子
    if (t >= P.shatter[0] && t < P.assemble[1] + 0.3) {
      const u = parts.uniforms
      u.uLight.value = L
      u.uFocus.value = focus(t)
      u.uGradPhase.value = gradPhase(t)
      u.uKeyPhase.value = keyPhase(t)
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
      mill.update(millAt, t, SHUTTER * 0.5)   // 带路时运动模糊收一半
      draw(stage, mill.mesh)
    }
  }
  return { render, hela, wmR, lockup: { LX, LY, cap, markInk, home, X0, X1 } }
}
