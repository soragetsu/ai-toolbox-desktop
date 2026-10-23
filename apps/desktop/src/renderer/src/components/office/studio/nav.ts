/** 成人版寻路：0.25 格的网格 A*（8 方向，不穿墙角），再做视线拉直 */
import type { SceneNav, NavPoint } from '../shared/actors'
import { BUILDING, IDLE_SPOTS, ITEMS, WALLS, WORLD, WP, PATCH } from './layout'

const R = 4 // 每格 4 个网格
const W = (WORLD.x1 - WORLD.x0) * R
const H = (WORLD.y1 - WORLD.y0) * R
const grid = new Uint8Array(W * H) // 1 = 不可走
const cell = (x: number, y: number) => [Math.floor((x - WORLD.x0) * R), Math.floor((y - WORLD.y0) * R)] as const
const blockRect = (x0: number, y0: number, x1: number, y1: number) => {
  const [a, b] = cell(x0, y0), [c, d] = cell(x1, y1)
  for (let j = Math.max(0, b); j <= Math.min(H - 1, d); j++) for (let i = Math.max(0, a); i <= Math.min(W - 1, c); i++) grid[j * W + i] = 1
}
for (const w of WALLS) blockRect(Math.min(w.x0, w.x1) - 0.12, Math.min(w.y0, w.y1) - 0.12, Math.max(w.x0, w.x1) + 0.08, Math.max(w.y0, w.y1) + 0.08)
for (const it of ITEMS) if (it.block) blockRect(it.x0 + 0.04, it.y0 + 0.04, it.x1 - 0.06, it.y1 - 0.06)
blockRect(PATCH.x0, PATCH.y0, PATCH.x1, PATCH.y1)
// 世界边缘
blockRect(WORLD.x0, WORLD.y0, WORLD.x1, WORLD.y0 + 0.5); blockRect(WORLD.x0, WORLD.y1 - 0.5, WORLD.x1, WORLD.y1)
blockRect(WORLD.x0, WORLD.y0, WORLD.x0 + 0.5, WORLD.y1); blockRect(WORLD.x1 - 0.5, WORLD.y0, WORLD.x1, WORLD.y1)
// 路点所在格一定可走（椅子、沙发座位）
for (const p of Object.values(WP)) { const [i, j] = cell(p.x, p.y); for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const k = (j + dj) * W + i + di; if (k >= 0 && k < grid.length && Math.abs(di) + Math.abs(dj) < 2) grid[k] = 0 } }

const free = (i: number, j: number) => i >= 0 && j >= 0 && i < W && j < H && !grid[j * W + i]
const center = (i: number, j: number) => ({ x: WORLD.x0 + (i + 0.5) / R, y: WORLD.y0 + (j + 0.5) / R })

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
