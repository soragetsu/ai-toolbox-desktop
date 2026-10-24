/** 成人版寻路：0.25 格的网格 A*（8 方向，不穿墙角），再做视线拉直 */
import type { SceneNav, NavPoint } from '../shared/actors'
import { BUILDING, IDLE_SPOTS, ITEMS, WALLS, WORLD, WP } from './layout'

const R = 4 // 每格 4 个网格
const W = (WORLD.x1 - WORLD.x0) * R
const H = (WORLD.y1 - WORLD.y0) * R
const grid = new Uint8Array(W * H) // 1 = 不可走
const center = (i: number, j: number) => ({ x: WORLD.x0 + (i + 0.5) / R, y: WORLD.y0 + (j + 0.5) / R })
const cell = (x: number, y: number) => [Math.floor((x - WORLD.x0) * R), Math.floor((y - WORLD.y0) * R)] as const
const blockRect = (x0: number, y0: number, x1: number, y1: number) => {
  const [a, b] = cell(x0, y0), [c, d] = cell(x1, y1)
  for (let j = Math.max(0, b); j <= Math.min(H - 1, d); j++) for (let i = Math.max(0, a); i <= Math.min(W - 1, c); i++) grid[j * W + i] = 1
}
/** 格子中心落在框里才算占（家具按仓仓的身宽外扩，走路时脚不会踩进桌子） */
const blockCenters = (x0: number, y0: number, x1: number, y1: number, mark: (k: number) => void) => {
  const [a, b] = cell(x0, y0), [c, d] = cell(x1, y1)
  for (let j = Math.max(0, b); j <= Math.min(H - 1, d); j++) for (let i = Math.max(0, a); i <= Math.min(W - 1, c); i++) {
    const p = center(i, j)
    if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) mark(j * W + i)
  }
}
for (const w of WALLS) blockRect(Math.min(w.x0, w.x1) - 0.12, Math.min(w.y0, w.y1) - 0.12, Math.max(w.x0, w.x1) + 0.08, Math.max(w.y0, w.y1) + 0.08)
/** 仓仓脚下的半径：大件（桌、柜、沙发、长凳）按这个外扩；椅子、凳子只外扩一点（工位椅本身就是座位） */
export const BODY_R = 0.24
const SEAT = /^(chair|stool)/
export const OBSTACLES = ITEMS.filter((it) => !it.floor && (it.block || SEAT.test(it.key)))
export const inflateOf = (it: (typeof ITEMS)[number]) => (SEAT.test(it.key) ? 0.2 : /^(pottedPlant|lamp|trashcan|speaker|cardboard|coatRack)/.test(it.key) ? 0.18 : BODY_R)
/** 原始占地（不外扩）属于哪件家具：给座位开通道时不许穿过别的家具 */
const owner = new Int16Array(W * H).fill(-1)
OBSTACLES.forEach((it, n) => {
  const r = inflateOf(it)
  blockCenters(it.x0 - r, it.y0 - r, it.x1 + r, it.y1 + r, (k) => { grid[k] = 1 })
  blockCenters(it.x0, it.y0, it.x1, it.y1, (k) => { owner[k] = n })
})
// 只有室内：楼板外一律不可走
blockRect(WORLD.x0, WORLD.y0, WORLD.x1, BUILDING.y0 + 0.1); blockRect(WORLD.x0, BUILDING.y1 - 0.1, WORLD.x1, WORLD.y1)
blockRect(WORLD.x0, WORLD.y0, BUILDING.x0 + 0.1, WORLD.y1); blockRect(BUILDING.x1 - 0.1, WORLD.y0, WORLD.x1, WORLD.y1)
// 路点（椅子、沙发座位、排队位）：从路点往四个方向里最短、且不穿过别的家具的那条开一条 1 格宽的通道
{
  const blocked = grid.slice()
  for (const p of Object.values(WP)) {
    const [i, j] = cell(p.x, p.y), home = owner[j * W + i]
    let best: number[] | null = null, bestCost = Infinity
    for (const [di, dj] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const ks: number[] = [], k0 = j * W + i
      let cost = 0, ok = false
      for (let s = 1; s <= 7; s++) {
        const ni = i + di * s, nj = j + dj * s
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) break
        const k = nj * W + ni
        if (!blocked[k]) { ok = true; break }
        if (owner[k] >= 0 && owner[k] !== home) cost += 50
        cost += 1; ks.push(k)
      }
      if (ok && cost < bestCost) { bestCost = cost; best = [k0, ...ks] }
    }
    for (const k of best ?? [j * W + i]) grid[k] = 0
  }
}

const free = (i: number, j: number) => i >= 0 && j >= 0 && i < W && j < H && !grid[j * W + i]

function nearestFree(i: number, j: number): [number, number] {
  if (free(i, j)) return [i, j]
  for (let r = 1; r < 12; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if (free(i + di, j + dj)) return [i + di, j + dj]
  return [i, j]
}

function lineFree(a: { x: number; y: number }, b: { x: number; y: number }) {
  const d = Math.hypot(b.x - a.x, b.y - a.y)
  const n = Math.ceil(d * R * 2)
  for (let k = 1; k < n; k++) {
    const t = k / n
    const [i, j] = cell(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
    if (!free(i, j)) return false
  }
  return true
}

// 二叉堆
class Heap { a: number[] = []; f: Float32Array; constructor(f: Float32Array) { this.f = f }
  push(v: number) { const a = this.a; a.push(v); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (this.f[a[p]] <= this.f[a[i]]) break; [a[p], a[i]] = [a[i], a[p]]; i = p } }
  pop() { const a = this.a; const top = a[0]; const last = a.pop()!; if (a.length) { a[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < a.length && this.f[a[l]] < this.f[a[m]]) m = l; if (r < a.length && this.f[a[r]] < this.f[a[m]]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m } } return top }
  get size() { return this.a.length } }

const g = new Float32Array(W * H), f = new Float32Array(W * H), from = new Int32Array(W * H), seen = new Uint8Array(W * H)

export function findPath(a: { x: number; y: number }, b: { x: number; y: number }) {
  const [si, sj] = nearestFree(...cell(a.x, a.y)), [ti, tj] = nearestFree(...cell(b.x, b.y))
  const s = sj * W + si, t = tj * W + ti
  g.fill(Infinity); seen.fill(0)
  const heap = new Heap(f)
  g[s] = 0; f[s] = Math.hypot(ti - si, tj - sj); from[s] = -1; heap.push(s)
  let found = false, iter = 0
  while (heap.size && iter++ < 60000) {
    const c = heap.pop()
    if (c === t) { found = true; break }
    if (seen[c]) continue
    seen[c] = 1
    const ci = c % W, cj = (c / W) | 0
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue
      const ni = ci + di, nj = cj + dj
      if (!free(ni, nj)) continue
      if (di && dj && (!free(ci + di, cj) || !free(ci, cj + dj))) continue
      const n = nj * W + ni
      const ng = g[c] + (di && dj ? 1.4142 : 1)
      if (ng < g[n]) { g[n] = ng; f[n] = ng + Math.hypot(ti - ni, tj - nj); from[n] = c; heap.push(n) }
    }
  }
  if (!found) return [b]
  const raw: { x: number; y: number }[] = []
  for (let c = t; c !== -1; c = from[c]) raw.push(center(c % W, (c / W) | 0))
  raw.reverse()
  raw[0] = { x: a.x, y: a.y }
  raw.push({ x: b.x, y: b.y })
  // 视线拉直
  const out = [raw[0]]
  let k = 0
  while (k < raw.length - 1) {
    let m = raw.length - 1
    while (m > k + 1 && !lineFree(raw[k], raw[m])) m--
    out.push(raw[m]); k = m
  }
  return out.slice(1)
}

export const studioNav: SceneNav = {
  waypoint: (id: string): NavPoint | null => WP[id] ?? null,
  path: findPath,
  idleSpots: IDLE_SPOTS,
}
export const insideBuilding = (x: number, y: number) => x >= BUILDING.x0 && x <= BUILDING.x1 && y >= BUILDING.y0 && y <= BUILDING.y1
