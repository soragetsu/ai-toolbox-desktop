/**
 * 小屏仔（BRIEF §5.2 B，原创角色）的体素版：带屏幕的方块身体、屏幕上显示表情，两条短腿、两条短手臂、侧面一根数据线尾巴。
 * 用和场景同一套等距投影画小方块（顶面亮、左面中、右面暗），配饰是独立图层（帽 / 脸 / 颈 / 手持）。
 */
import type { Decor } from '@toolbox/office'
import type { Act, Dir, Face } from '../shared/actors'
import { iso, wallPlane } from './iso'

export interface BuddyPose {
  gx: number; gy: number; lift: number; dir: Dir
  act: Act; t: number // 动作已进行的秒数
  stride: number
  face: Face
  color: string
  decor: Decor
  prop: string | null
  now: number
  highlight?: boolean
  ghost?: boolean
}

type Box = { f0: number; f1: number; r0: number; r1: number; u0: number; u1: number; c: string; tag?: 'body' }

const shade = (hex: string, k: number) => {
  const n = parseInt(hex.slice(1), 16)
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255
  if (k > 0) { r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k } else { r *= 1 + k; g *= 1 + k; b *= 1 + k }
  return `rgb(${r | 0},${g | 0},${b | 0})`
}
const FWD: Record<Dir, [number, number]> = { 0: [1, 0], 1: [0, 1], 2: [-1, 0], 3: [0, -1] }

/** 身体尺寸（格） */
export const BODY = { w: 0.34, d: 0.27, h: 0.3, leg: 0.09 }
export const BUDDY_TOP = BODY.leg + BODY.h + 0.02

const HAT: Record<string, (c: string) => Box[]> = {
  tophat: () => [
    { f0: -0.13, f1: 0.13, r0: -0.14, r1: 0.14, u0: 0.39, u1: 0.41, c: '#23242b' },
    { f0: -0.085, f1: 0.085, r0: -0.09, r1: 0.09, u0: 0.41, u1: 0.57, c: '#2b2c35' },
    { f0: -0.087, f1: 0.087, r0: -0.092, r1: 0.092, u0: 0.43, u1: 0.46, c: '#6f7fd8' },
  ],
  beret: () => [
    { f0: -0.14, f1: 0.12, r0: -0.16, r1: 0.12, u0: 0.39, u1: 0.445, c: '#c8455e' },
    { f0: -0.02, f1: 0.02, r0: -0.03, r1: 0.01, u0: 0.445, u1: 0.48, c: '#a8364c' },
  ],
  headphones: () => [
    { f0: -0.025, f1: 0.025, r0: -0.2, r1: 0.2, u0: 0.39, u1: 0.43, c: '#3b3550' },
    { f0: -0.06, f1: 0.06, r0: 0.17, r1: 0.215, u0: 0.24, u1: 0.37, c: '#2f2a42' },
    { f0: -0.06, f1: 0.06, r0: -0.215, r1: -0.17, u0: 0.24, u1: 0.37, c: '#2f2a42' },
  ],
  cap: () => [
    { f0: -0.13, f1: 0.12, r0: -0.15, r1: 0.15, u0: 0.39, u1: 0.455, c: '#2f6fb0' },
    { f0: 0.12, f1: 0.23, r0: -0.11, r1: 0.11, u0: 0.39, u1: 0.405, c: '#255d96' },
  ],
  headset: () => [
    { f0: -0.025, f1: 0.025, r0: -0.2, r1: 0.2, u0: 0.39, u1: 0.42, c: '#40404a' },
    { f0: -0.05, f1: 0.05, r0: 0.17, r1: 0.21, u0: 0.25, u1: 0.35, c: '#33333c' },
    { f0: 0.02, f1: 0.16, r0: 0.18, r1: 0.205, u0: 0.2, u1: 0.22, c: '#33333c' },
    { f0: 0.15, f1: 0.18, r0: 0.17, r1: 0.2, u0: 0.19, u1: 0.23, c: '#e65a7a' },
  ],
}
const NECK: Record<string, (c: string) => Box[]> = {
  scarf: () => [
    // 围成一圈的四条薄带（整块盒子的顶面会盖住屏幕脸）
    { f0: 0.135, f1: 0.155, r0: -0.19, r1: 0.19, u0: 0.085, u1: 0.135, c: '#d4583c' },
    { f0: -0.155, f1: -0.135, r0: -0.19, r1: 0.19, u0: 0.085, u1: 0.135, c: '#d4583c' },
    { f0: -0.135, f1: 0.135, r0: 0.17, r1: 0.19, u0: 0.085, u1: 0.135, c: '#d4583c' },
    { f0: -0.135, f1: 0.135, r0: -0.19, r1: -0.17, u0: 0.085, u1: 0.135, c: '#d4583c' },
    { f0: 0.12, f1: 0.16, r0: 0.06, r1: 0.11, u0: 0.0, u1: 0.1, c: '#c24a30' },
  ],
}
/** 手持道具：挂在右手末端 */
const PROP: Record<string, { box: Omit<Box, 'f0' | 'f1' | 'r0' | 'r1' | 'u0' | 'u1'> & { w: number; d: number; h: number }; extra?: Box[] }> = {
  pencil: { box: { c: '#f0c24a', w: 0.03, d: 0.15, h: 0.03 } },
  brush: { box: { c: '#9b6b3e', w: 0.03, d: 0.15, h: 0.03 } },
  megaphone: { box: { c: '#f2f2f2', w: 0.08, d: 0.12, h: 0.08 } },
  clapper: { box: { c: '#30303a', w: 0.1, d: 0.03, h: 0.08 } },
  phone: { box: { c: '#2d3240', w: 0.06, d: 0.02, h: 0.1 } },
  file: { box: { c: '#fbf7ee', w: 0.13, d: 0.02, h: 0.16 } },
  coffee: { box: { c: '#f4efe6', w: 0.06, d: 0.06, h: 0.07 } },
  frame: { box: { c: '#b98552', w: 0.2, d: 0.02, h: 0.14 } },
  can: { box: { c: '#5aa874', w: 0.07, d: 0.1, h: 0.07 } },
}

export function drawBuddy(ctx: CanvasRenderingContext2D, base: DOMMatrix, p: BuddyPose) {
  const [fx, fy] = FWD[p.dir]
  const rx = -fy, ry = fx
  const t = p.t
  let bob = 0
  let lean = 0
  const boxes: Box[] = []
  const col = p.color
  // 腿
  let legL = { f: 0, u: 0 }, legR = { f: 0, u: 0 }
  const seated = p.lift > 0.15 && p.act !== 'jump'
  if (p.act === 'walk') {
    const s = Math.sin(p.stride)
    legL = { f: s * 0.05, u: Math.max(0, s) * 0.03 }; legR = { f: -s * 0.05, u: Math.max(0, -s) * 0.03 }
    bob = Math.abs(Math.cos(p.stride)) * 0.025
  } else if (p.act === 'tap') {
    legR = { f: 0, u: Math.max(0, Math.sin(t * 9)) * 0.035 }
    bob = 0.004 * Math.sin(t * 9)
  } else if (p.act === 'jump') {
    bob = Math.abs(Math.sin(t * 5.2)) * 0.22
  } else if (p.ghost) {
    const s = Math.sin(p.now / 70)
    legL = { f: s * 0.06, u: 0.02 + s * 0.02 }; legR = { f: -s * 0.06, u: 0.02 - s * 0.02 }
  } else {
    bob = Math.sin(p.now / 520) * 0.006 // 待机呼吸
  }
  if (p.act === 'sad') lean = -0.015
  const legH = BODY.leg
  if (seated) {
    boxes.push({ f0: 0.02, f1: 0.17, r0: -0.12, r1: -0.04, u0: 0.0, u1: 0.06, c: shade(col, -0.25) })
    boxes.push({ f0: 0.02, f1: 0.17, r0: 0.04, r1: 0.12, u0: 0.0, u1: 0.06, c: shade(col, -0.25) })
  } else {
    boxes.push({ f0: -0.04 + legL.f, f1: 0.04 + legL.f, r0: -0.12, r1: -0.045, u0: legL.u, u1: legH + legL.u * 0.5, c: shade(col, -0.25) })
    boxes.push({ f0: -0.04 + legR.f, f1: 0.04 + legR.f, r0: 0.045, r1: 0.12, u0: legR.u, u1: legH + legR.u * 0.5, c: shade(col, -0.25) })
  }
  const by = seated ? 0.04 : legH
  const B = { f0: -BODY.d / 2, f1: BODY.d / 2, r0: -BODY.w / 2, r1: BODY.w / 2, u0: by, u1: by + BODY.h }
  boxes.push({ ...B, c: col, tag: 'body' })
  // 数据线尾巴（背后）
  boxes.push({ f0: -0.2, f1: -0.135, r0: 0.07, r1: 0.1, u0: by + 0.03, u1: by + 0.055, c: '#3d4150' })
  boxes.push({ f0: -0.23, f1: -0.195, r0: 0.07, r1: 0.1, u0: by - 0.01, u1: by + 0.055, c: '#3d4150' })
  // 手臂
  const arm = (side: 1 | -1, mode: 'down' | 'fwd' | 'up' | 'hip', k = 0) => {
    const r0 = side > 0 ? BODY.w / 2 : -BODY.w / 2 - 0.05
    const r1 = r0 + 0.05
    const c = shade(col, -0.12)
    if (mode === 'down') return { f0: -0.03, f1: 0.03, r0, r1, u0: by + 0.06 + k, u1: by + 0.2 + k, c }
    if (mode === 'up') return { f0: -0.03 + k * 0.3, f1: 0.03 + k * 0.3, r0, r1, u0: by + 0.22, u1: by + 0.4 + k, c }
    if (mode === 'hip') return { f0: -0.02, f1: 0.05, r0, r1, u0: by + 0.12, u1: by + 0.2, c }
    return { f0: 0.04, f1: 0.21 + k * 0.4, r0: side > 0 ? r0 - 0.02 : r0 + 0.02, r1: side > 0 ? r1 - 0.02 : r1 + 0.02, u0: by + 0.13 + k, u1: by + 0.18 + k, c }
  }
  const act = p.act
  let L: Box, R: Box
  const sw = Math.sin(p.stride) * 0.04
  if (p.ghost) { L = arm(-1, 'up', 0.02 * Math.sin(p.now / 90)); R = arm(1, 'up', -0.02 * Math.sin(p.now / 90)) }
  else if (act === 'walk') { L = arm(-1, 'down'); R = arm(1, 'down'); L.f0 += sw; L.f1 += sw; R.f0 -= sw; R.f1 -= sw; if (p.prop) R = arm(1, 'fwd', -0.06) }
  else if (act === 'type') { L = arm(-1, 'fwd', Math.max(0, Math.sin(t * 17)) * 0.03); R = arm(1, 'fwd', Math.max(0, Math.sin(t * 17 + 2)) * 0.03) }
  else if (act === 'stretch' || act === 'hang' || act === 'jump') { L = arm(-1, 'up'); R = arm(1, 'up') }
  else if (act === 'wave' || act === 'selfie') { L = arm(-1, 'down'); R = arm(1, 'up', act === 'wave' ? Math.sin(t * 14) * 0.04 : 0.02) }
  else if (act === 'scratch') { L = arm(-1, 'down'); R = arm(1, 'up', Math.sin(t * 20) * 0.015) }
  else if (act === 'coffee' || act === 'phone' || act === 'give' || act === 'water') { L = arm(-1, 'down'); R = arm(1, 'fwd', act === 'coffee' ? Math.max(0, Math.sin(t * 1.6)) * 0.08 : 0.02) }
  else if (act === 'talk') { L = arm(-1, 'fwd', Math.sin(t * 4) * 0.03); R = arm(1, 'down') }
  else if (act === 'tap') { L = arm(-1, 'hip'); R = arm(1, 'hip') }
  else if (act === 'think') { L = arm(-1, 'down'); R = arm(1, 'fwd', 0.12) }
  else { L = arm(-1, 'down'); R = arm(1, 'down') }
  boxes.push(L, R)
  // 手持道具
  const propName = p.prop ?? (act === 'coffee' ? 'coffee' : act === 'phone' || act === 'selfie' ? 'phone' : act === 'water' ? 'can' : act === 'give' ? 'file' : act === 'hang' ? 'frame' : null)
  if (propName && PROP[propName]) {
    const pr = PROP[propName].box
    const handF = R.f1, handU = (R.u0 + R.u1) / 2, handR = (R.r0 + R.r1) / 2
    const f0 = act === 'hang' || act === 'selfie' ? 0.05 : handF - 0.02
    const u0 = act === 'hang' ? by + 0.36 : act === 'selfie' ? by + 0.36 : handU - pr.h / 2
    const r0 = act === 'hang' ? -pr.w / 2 : handR - pr.w / 2
    boxes.push({ f0, f1: f0 + pr.d, r0, r1: r0 + pr.w, u0, u1: u0 + pr.h, c: pr.c })
  }
  // 配饰
  const top = by + BODY.h
  const off = top - 0.39
  const lift = (bs: Box[]) => bs.map((b) => ({ ...b, u0: b.u0 + off, u1: b.u1 + off }))
  if (p.decor.hat && HAT[p.decor.hat]) boxes.push(...lift(HAT[p.decor.hat](col)))
  if (p.decor.neck && NECK[p.decor.neck]) boxes.push(...NECK[p.decor.neck](col).map((b) => ({ ...b, u0: b.u0 + by - 0.08, u1: b.u1 + by - 0.08 })))

  // 投到世界坐标，按深度排序
  const H = p.lift + bob + lean
  const world = boxes.map((b) => {
    const xs = [b.f0 * fx + b.r0 * rx, b.f1 * fx + b.r0 * rx, b.f0 * fx + b.r1 * rx, b.f1 * fx + b.r1 * rx]
    const ys = [b.f0 * fy + b.r0 * ry, b.f1 * fy + b.r0 * ry, b.f0 * fy + b.r1 * ry, b.f1 * fy + b.r1 * ry]
    return { x0: p.gx + Math.min(...xs), x1: p.gx + Math.max(...xs), y0: p.gy + Math.min(...ys), y1: p.gy + Math.max(...ys), z0: H + b.u0, z1: H + b.u1, c: b.c, tag: b.tag }
  })
  world.sort((a, b) => (a.x1 + a.y1 + a.z0 * 0.01) - (b.x1 + b.y1 + b.z0 * 0.01) || a.z0 - b.z0)
  ctx.save()
  if (p.ghost) ctx.globalAlpha = 0.95
  for (const w of world) {
    drawBox(ctx, w, w.c, !!p.highlight && w.tag === 'body')
    if (w.tag === 'body') drawFaceAndBack(ctx, base, p, w, by + H)
  }
  ctx.restore()
}

function quad(ctx: CanvasRenderingContext2D, pts: [number, number, number][], fill: string) {
  ctx.beginPath()
  pts.forEach(([x, y, z], i) => { const q = iso(x, y, z); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y) })
  ctx.closePath(); ctx.fillStyle = fill; ctx.fill()
}

function drawBox(ctx: CanvasRenderingContext2D, b: { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }, c: string, hl: boolean) {
  const { x0, x1, y0, y1, z0, z1 } = b
  quad(ctx, [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], shadeAny(c, 0))
  quad(ctx, [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], shadeAny(c, -0.2))
  quad(ctx, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], shadeAny(c, 0.2))
  // 棱上的细高光，读起来像小圆角
  ctx.strokeStyle = hl ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.28)'
  ctx.lineWidth = hl ? 2.2 : 0.8
  const a = iso(x0, y1, z1), m = iso(x1, y1, z1), r = iso(x1, y0, z1)
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(m.x, m.y); ctx.lineTo(r.x, r.y); ctx.stroke()
  if (hl) {
    const q0 = iso(x0, y1, z0), q1 = iso(x1, y1, z0), q2 = iso(x1, y0, z0), t0 = iso(x0, y0, z1)
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(q0.x, q0.y); ctx.lineTo(q1.x, q1.y); ctx.lineTo(q2.x, q2.y); ctx.lineTo(r.x, r.y); ctx.lineTo(t0.x, t0.y); ctx.closePath(); ctx.stroke()
  }
}
function shadeAny(c: string, k: number) {
  if (c.startsWith('#')) return shade(c, k)
  const m = c.match(/\d+/g)!.map(Number)
  const hex = '#' + m.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')
  return shade(hex, k)
}

const SCREEN_BG: Record<Face, string> = {
  idle: '#bfe8e0', work: '#1f2a44', wait: '#f3b23c', fail: '#e2574c', done: '#57c27f', sleep: '#7f8aa3', sad: '#93a6c4', surprised: '#f2f4f7', think: '#cfd8f5', happy: '#ffd9e4',
}

function drawFaceAndBack(ctx: CanvasRenderingContext2D, base: DOMMatrix, p: BuddyPose, w: { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }, by: number) {
  const front = p.dir === 0 || p.dir === 1
  const axis = p.dir === 1 || p.dir === 3 ? 'x' : 'y'
  // 可见的那个竖面：dir 1 / 3 → y1 面（沿 x），dir 0 / 2 → x1 面（沿 -y）
  const ox = axis === 'x' ? w.x0 : w.x1, oy = axis === 'x' ? w.y1 : w.y1
  const width = axis === 'x' ? w.x1 - w.x0 : w.y1 - w.y0
  ctx.save()
  wallPlane(ctx, base, axis, ox, oy, w.z1)
  const W = width * 100, Hh = (w.z1 - w.z0) * 100
  if (front) {
    // 屏幕边框 + 屏幕
    const m = 3.2
    ctx.fillStyle = '#2a2f3d'
    rr(ctx, m, m, W - m * 2, Hh - m * 2.6, 3); ctx.fill()
    ctx.fillStyle = SCREEN_BG[p.face]
    rr(ctx, m + 2, m + 2, W - m * 2 - 4, Hh - m * 2.6 - 4, 2); ctx.fill()
    drawExpr(ctx, p, m + 2, m + 2, W - m * 2 - 4, Hh - m * 2.6 - 4)
    // 屏幕下沿的小指示灯
    ctx.fillStyle = p.face === 'work' ? '#7cf0b0' : 'rgba(255,255,255,.5)'
    ctx.fillRect(W / 2 - 1.5, Hh - m * 1.25, 3, 1.4)
    if (p.decor.neck === 'bowtie') {
      ctx.fillStyle = '#d94c6a'
      ctx.beginPath(); ctx.moveTo(W / 2, Hh - 1); ctx.lineTo(W / 2 - 6, Hh + 2.5); ctx.lineTo(W / 2 - 6, Hh - 4.5); ctx.closePath(); ctx.fill()
      ctx.beginPath(); ctx.moveTo(W / 2, Hh - 1); ctx.lineTo(W / 2 + 6, Hh + 2.5); ctx.lineTo(W / 2 + 6, Hh - 4.5); ctx.closePath(); ctx.fill()
    }
  } else {
    // 背面：散热格栅
    ctx.strokeStyle = 'rgba(0,0,0,.18)'; ctx.lineWidth = 1.2
    for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(W * 0.3, 7 + i * 3.2); ctx.lineTo(W * 0.7, 7 + i * 3.2); ctx.stroke() }
  }
  ctx.restore()
  void by
}

function drawExpr(ctx: CanvasRenderingContext2D, p: BuddyPose, x: number, y: number, w: number, h: number) {
  const cx = x + w / 2, cy = y + h / 2
  ctx.save()
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip()
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'
  const ink = '#25303f'
  const eyes = (fn: (ex: number) => void) => { fn(cx - w * 0.22); fn(cx + w * 0.22) }
  switch (p.face) {
    case 'work': {
      const cols = ['#7cf0b0', '#7fb8ff', '#ffd36e', '#ff9fb8']
      const off = (p.now / 90) % 4
      for (let i = -1; i < 6; i++) {
        const yy = y + 2 + (i - off + 4) % 6 * 3
        const len = ((i * 37 + 11) % 9) / 9
        ctx.fillStyle = cols[(i + 8) % 4]
        ctx.fillRect(x + 2 + (i % 2) * 2, yy, (w - 6) * (0.35 + len * 0.6), 1.6)
      }
      break
    }
    case 'wait':
      ctx.fillStyle = '#3b2600'
      ctx.fillRect(cx - 1.6, y + 2.5, 3.2, h - 8); ctx.fillRect(cx - 1.6, y + h - 4.2, 3.2, 2.6)
      break
    case 'fail':
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6
      eyes((ex) => { ctx.beginPath(); ctx.moveTo(ex - 2.5, cy - 4); ctx.lineTo(ex + 2.5, cy + 1); ctx.moveTo(ex + 2.5, cy - 4); ctx.lineTo(ex - 2.5, cy + 1); ctx.stroke() })
      ctx.beginPath(); ctx.moveTo(cx - 3, cy + 5); ctx.quadraticCurveTo(cx, cy + 2.5, cx + 3, cy + 5); ctx.stroke()
      break
    case 'done': {
      ctx.fillStyle = '#fff8c8'
      star(ctx, cx, cy, h * 0.36, h * 0.16)
      break
    }
    case 'sleep':
      ctx.strokeStyle = ink; ctx.lineWidth = 1.4
      eyes((ex) => { ctx.beginPath(); ctx.moveTo(ex - 2.6, cy - 1); ctx.lineTo(ex + 2.6, cy - 1); ctx.stroke() })
      break
    case 'sad':
      ctx.strokeStyle = ink; ctx.lineWidth = 1.4
      eyes((ex) => { ctx.beginPath(); ctx.moveTo(ex - 2.6, cy - 3.5); ctx.lineTo(ex + 2.6, cy - 2); ctx.stroke(); ctx.fillStyle = '#5f9bff'; ctx.fillRect(ex - 0.6, cy - 1, 1.3, 3) })
      ctx.beginPath(); ctx.moveTo(cx - 3, cy + 5); ctx.quadraticCurveTo(cx, cy + 2.6, cx + 3, cy + 5); ctx.stroke()
      break
    case 'surprised':
      ctx.strokeStyle = ink; ctx.lineWidth = 1.4
      eyes((ex) => { ctx.beginPath(); ctx.arc(ex, cy - 2, 2.2, 0, Math.PI * 2); ctx.stroke() })
      ctx.beginPath(); ctx.arc(cx, cy + 4, 1.6, 0, Math.PI * 2); ctx.stroke()
      break
    case 'think':
      ctx.fillStyle = ink
      ;[-4, 0, 4].forEach((d, i) => { ctx.globalAlpha = 0.35 + 0.65 * (((p.now / 260) | 0) % 3 >= i ? 1 : 0); ctx.beginPath(); ctx.arc(cx + d, cy, 1.3, 0, Math.PI * 2); ctx.fill() })
      ctx.globalAlpha = 1
      break
    default: {
      // idle / happy：^_^
      ctx.strokeStyle = ink; ctx.lineWidth = 1.5
      const blink = p.face === 'idle' && Math.floor(p.now / 140) % 28 === 0
      eyes((ex) => {
        ctx.beginPath()
        if (blink) { ctx.moveTo(ex - 2.4, cy - 2); ctx.lineTo(ex + 2.4, cy - 2) } else { ctx.moveTo(ex - 2.6, cy - 1); ctx.lineTo(ex, cy - 3.8); ctx.lineTo(ex + 2.6, cy - 1) }
        ctx.stroke()
      })
      ctx.beginPath(); ctx.moveTo(cx - 2.6, cy + 2.8); ctx.quadraticCurveTo(cx, cy + 5.6, cx + 2.6, cy + 2.8); ctx.stroke()
      if (p.face === 'happy') { ctx.fillStyle = 'rgba(255,120,150,.55)'; eyes((ex) => ctx.fillRect(ex - 2.4, cy + 1.5, 4.8, 1.8)) }
    }
  }
  if (p.decor.face === 'glasses' && p.face !== 'work' && p.face !== 'wait' && p.face !== 'done') {
    ctx.strokeStyle = '#3a2f22'; ctx.lineWidth = 1
    eyes((ex) => { ctx.beginPath(); ctx.arc(ex, cy - 2, 3.6, 0, Math.PI * 2); ctx.stroke() })
    ctx.beginPath(); ctx.moveTo(cx - w * 0.22 + 3.6, cy - 2); ctx.lineTo(cx + w * 0.22 - 3.6, cy - 2); ctx.stroke()
  }
  // 屏幕反光
  ctx.fillStyle = 'rgba(255,255,255,.16)'
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w * 0.45, y); ctx.lineTo(x, y + h * 0.7); ctx.closePath(); ctx.fill()
  ctx.restore()
}

function star(ctx: CanvasRenderingContext2D, cx: number, cy: number, R: number, r: number) {
  ctx.beginPath()
  for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const d = i % 2 ? r : R; ctx.lineTo(cx + Math.cos(a) * d, cy + Math.sin(a) * d) }
  ctx.closePath(); ctx.fill()
}
export function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath()
}
