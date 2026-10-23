/**
 * 成人版场景的 Canvas 渲染：地面 / 地板 / 墙用几何多边形，家具和树用 Kenney 等距渲染图，按深度排序遮挡；
 * 之后叠一层光照（multiply 环境色 + lighter 灯光），最后画和镜头一起缩放的气泡、名牌等。没有业务逻辑。
 */
import type { Employee, OfficeState } from '@toolbox/office'
import type { Actor, Director } from '../shared/actors'
import { bubbleFor, currentStep, STEP_TXT, TONE, type BubbleInfo } from '../shared/format'
import { BUDDY_TOP, drawBuddy, rr } from './buddy'
import { HH, HW, VV, floorPlane, groundPath, iso, toView, unIso, wallPlane, type Camera, type Pt } from './iso'
import { BLOCKS, BUILDING, CEILING_LIGHTS, CHALKBOARD, DESKS, FRAMES, ITEMS, OUTER_H, PATCH, ROADS, ROOMS, STREET_LIGHTS, WALLS, WHITEBOARD, WORLD, WP, roomAt, type Item, type Wall } from './layout'
import type { Light } from './lighting'
import { drawSprite, preload, spriteRect } from './sprites'

export type DropZone = 'desk' | 'board' | 'meeting' | 'door' | 'none'
export interface DropHint { zone: DropZone; id?: string; ok: boolean; label: string }

export interface Frame {
  state: OfficeState
  director: Director
  employees: Employee[]
  now: number
  hover: string | null
  selected: string | null
  drag: { id: string; hint: DropHint | null } | null
  light: Light
  reduced: boolean
  /** 被点过的物件（咖啡机、台灯、植物…）→ 点击时刻 */
  pokes: Map<string, number>
  lampsOff: Set<string>
}

type Hit = { id: string; x: number; y: number; w: number; h: number; poly?: Pt[] }
type Drawable = { key: number; draw: () => void }

const FLOOR: Record<string, [string, string]> = { wood: ['#ecd2a6', '#e2c393'], oak: ['#dcb98a', '#d1ab7a'], carpet: ['#d5d6d4', '#cbccca'], tile: ['#f1ece3', '#e3dccf'] }
const WALL_IN = '#f7f0e4', WALL_SIDE = '#e9dfcf', WALL_TOP = '#d9cbb6'

export class StudioRenderer {
  ctx: CanvasRenderingContext2D
  cam: Camera = { x: 0, y: 0, zoom: 1, w: 800, h: 600 }
  target = { x: 0, y: 0, zoom: 1 }
  dpr = 1
  hits: Hit[] = []
  private light = document.createElement('canvas')
  private lctx = this.light.getContext('2d')!
  private base = new DOMMatrix()

  constructor(public canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!
    preload(new Set(ITEMS.map((i) => i.key)))
    this.home(true)
  }

  resize(w: number, h: number, dpr: number) {
    this.dpr = dpr
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr)
    this.cam.w = w; this.cam.h = h
    this.light.width = Math.ceil(w / 2); this.light.height = Math.ceil(h / 2)
  }

  // ───── 镜头 ─────
  minZoom() {
    const a = iso(WORLD.x0, WORLD.y1), b = iso(WORLD.x1, WORLD.y0), c = iso(WORLD.x0, WORLD.y0), d = iso(WORLD.x1, WORLD.y1)
    return Math.max(0.2, Math.min(this.cam.w / (b.x - a.x), this.cam.h / (d.y - c.y)) * 1.02)
  }
  clamp() {
    const t = this.target
    t.zoom = Math.min(1.6, Math.max(this.minZoom(), t.zoom))
    const a = iso(WORLD.x0, WORLD.y1), b = iso(WORLD.x1, WORLD.y0), c = iso(WORLD.x0, WORLD.y0), d = iso(WORLD.x1, WORLD.y1)
    const hw = this.cam.w / 2 / t.zoom, hh = this.cam.h / 2 / t.zoom
    t.x = Math.min(b.x - hw, Math.max(a.x + hw, t.x)); if (b.x - a.x < hw * 2) t.x = (a.x + b.x) / 2
    t.y = Math.min(d.y - hh, Math.max(c.y + hh, t.y)); if (d.y - c.y < hh * 2) t.y = (c.y + d.y) / 2
  }
  /** 默认游玩视角：对准工作区和老板门口 */
  home(snap = false) { const p = iso(7.6, 7.6, 0.3); this.target = { x: p.x, y: p.y, zoom: 0.62 }; this.clamp(); if (snap) this.snap() }
  overview() { const p = iso((WORLD.x0 + WORLD.x1) / 2, (WORLD.y0 + WORLD.y1) / 2); this.target = { x: p.x, y: p.y, zoom: 0 }; this.clamp() }
  focus(gx: number, gy: number, zoom?: number) { const p = iso(gx, gy, 0.3); this.target = { x: p.x, y: p.y, zoom: zoom ?? Math.max(this.target.zoom, 0.85) }; this.clamp() }
  focusRoom(id: string) { const r = ROOMS.find((x) => x.id === id); if (r) this.focus((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, 0.95) }
  panBy(dx: number, dy: number) { this.target.x -= dx / this.target.zoom; this.target.y -= dy / this.target.zoom; this.clamp(); this.snap() }
  zoomAt(f: number, vx: number, vy: number) {
    const before = { x: (vx - this.cam.w / 2) / this.target.zoom + this.target.x, y: (vy - this.cam.h / 2) / this.target.zoom + this.target.y }
    this.target.zoom *= f; this.clamp()
    this.target.x = before.x - (vx - this.cam.w / 2) / this.target.zoom
    this.target.y = before.y - (vy - this.cam.h / 2) / this.target.zoom
    this.clamp()
  }
  snap() { this.cam.x = this.target.x; this.cam.y = this.target.y; this.cam.zoom = this.target.zoom }
  stepCamera(dt: number, reduced: boolean) {
    if (reduced) return this.snap()
    const k = 1 - Math.exp(-dt * 9)
    this.cam.x += (this.target.x - this.cam.x) * k; this.cam.y += (this.target.y - this.cam.y) * k
    this.cam.zoom += (this.target.zoom - this.cam.zoom) * k
  }
  project(gx: number, gy: number, h = 0) { return toView(this.cam, iso(gx, gy, h)) }
  ground(vx: number, vy: number) { const p = { x: (vx - this.cam.w / 2) / this.cam.zoom + this.cam.x, y: (vy - this.cam.h / 2) / this.cam.zoom + this.cam.y }; return unIso(p.x, p.y) }

  /** 浮层锚点（视图坐标） */
  anchor(target: string, f: Pick<Frame, 'director'>): Pt | null {
    if (target.startsWith('actor:')) { const a = f.director.actors.get(target.slice(6)); return a ? this.project(a.x, a.y, a.lift + BUDDY_TOP + 0.1) : null }
    if (target === 'board') return this.project(WHITEBOARD.gx + WHITEBOARD.w / 2, 0.3, WHITEBOARD.top - 0.2)
    if (target === 'chalk') return this.project(0.3, CHALKBOARD.gy - CHALKBOARD.w / 2, CHALKBOARD.top - 0.2)
    if (target === 'inbox' || target === 'bossDesk') return this.project(2.6, 8.7, 0.5)
    if (target === 'door') return this.project(WP['boss.door'].x, WP['boss.door'].y, 0.8)
    if (target.startsWith('gallery:')) { const fr = FRAMES[Number(target.slice(8)) - 1]; return fr ? this.project(fr.gx + fr.w / 2, 0.3, fr.top - fr.h) : null }
    if (target.startsWith('desk:')) { const d = DESKS[target.slice(5)]; return d ? this.project(d.x, d.y + 0.4, 0.6) : null }
    const it = ITEMS.find((i) => i.hit === target)
    if (it) return this.project((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2, it.top)
    return null
  }

  hitTest(vx: number, vy: number, skip?: string): string | null {
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i]
      if (skip && h.id === skip) continue
      if (h.poly ? inPoly(h.poly, vx, vy) : vx >= h.x && vx <= h.x + h.w && vy >= h.y && vy <= h.y + h.h) return h.id
    }
    const g = this.ground(vx, vy)
    const r = roomAt(g.x, g.y)
    return r ? `room:${r.id}` : null
  }

  // ───── 画 ─────
  draw(f: Frame) {
    const { ctx, cam } = this
    this.hits = []
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    const base = new DOMMatrix([this.dpr * cam.zoom, 0, 0, this.dpr * cam.zoom, this.dpr * (cam.w / 2 - cam.x * cam.zoom), this.dpr * (cam.h / 2 - cam.y * cam.zoom)])
    this.base = base
    ctx.setTransform(base)
    const L = f.light
    this.drawGround(L)
    this.drawFloors(L)
    this.drawShadows(f)
    this.drawBackWalls(f)

    const list: Drawable[] = []
    for (const it of ITEMS) if (!it.floor) list.push({ key: depthOf(it), draw: () => this.drawItem(it, f) })
    for (const w of WALLS) if (w.kind !== 'outer') for (const piece of split(w)) list.push({ key: (piece.x0 + piece.x1) / 2 + (piece.y0 + piece.y1) / 2 + 0.02, draw: () => this.drawWall(piece, w) })
    for (const r of ROOMS) if (r.plaque) { const pq = r.plaque; list.push({ key: pq.gx + pq.gy + 0.08, draw: () => this.drawPlaque(r.name, pq.axis, pq.gx, pq.gy, f.hover === `room:${r.id}`) }) }
    for (const b of BLOCKS) list.push({ key: b.x1 + b.y1 - 0.5, draw: () => this.drawBlock(b) })
    for (const [x, y] of STREET_LIGHTS) list.push({ key: x + y, draw: () => this.drawStreetLight(x, y, L) })
    // 每个工位上的个人小摆件（主色）
    for (const e of f.employees) { const d = DESKS[e.id]; if (d) list.push({ key: d.x + d.y + 1.4, draw: () => this.drawOrnament(d.x + 0.2, d.y + 0.33, e.color) }) }
    list.push({ key: 2.3 + 8.7 + 1.5, draw: () => this.drawInbox(f) })
    for (const a of f.director.actors.values()) {
      if (!a.visible) continue
      const e = f.employees.find((x) => x.id === a.id)
      if (!e) continue
      list.push({ key: a.x + a.y + (a.lift > 0.15 ? 0.2 : 0.12) + (a.dragging ? 3 : 0), draw: () => this.drawActor(a, e, f) })
    }
    list.sort((p, q) => p.key - q.key)
    for (const d of list) d.draw()

    this.drawLighting(f)
    this.drawWorldFx(f)
    if (f.drag) this.drawDropHints(f)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    this.drawBubbles(f)
  }

  private drawGround(L: Light) {
    const { ctx } = this
    groundPath(ctx, WORLD.x0, WORLD.y0, WORLD.x1, WORLD.y1)
    ctx.fillStyle = '#a8cf7c'; ctx.fill()
    // 割草条纹
    ctx.fillStyle = 'rgba(255,255,255,.07)'
    for (let x = WORLD.x0; x < WORLD.x1; x += 4) { groundPath(ctx, x, WORLD.y0, x + 2, WORLD.y1); ctx.fill() }
    // 世界边缘的土坡
    ctx.fillStyle = '#8c6b4a'
    const a = iso(WORLD.x0, WORLD.y1), b = iso(WORLD.x1, WORLD.y1), c = iso(WORLD.x1, WORLD.y0)
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(c.x, c.y + 0.5 * VV); ctx.lineTo(b.x, b.y + 0.5 * VV); ctx.lineTo(a.x, a.y + 0.5 * VV); ctx.closePath(); ctx.fill()
    for (const r of ROADS) {
      groundPath(ctx, r.x0, r.y0, r.x1, r.y1)
      ctx.fillStyle = r.kind === 'road' ? '#8f939b' : r.kind === 'walk' ? '#e4dccd' : '#e7d5b2'
      ctx.fill()
      if (r.kind === 'road') {
        ctx.fillStyle = 'rgba(255,255,255,.75)'
        const horiz = r.x1 - r.x0 > r.y1 - r.y0
        if (horiz) for (let x = r.x0; x < r.x1; x += 2) { groundPath(ctx, x, (r.y0 + r.y1) / 2 - 0.05, x + 1, (r.y0 + r.y1) / 2 + 0.05); ctx.fill() }
        else for (let y = r.y0; y < r.y1; y += 2) { groundPath(ctx, (r.x0 + r.x1) / 2 - 0.05, y, (r.x0 + r.x1) / 2 + 0.05, y + 1); ctx.fill() }
      }
      if (r.kind === 'path') { ctx.fillStyle = 'rgba(160,130,90,.25)'; for (let y = r.y0; y < r.y1; y += 0.6) { groundPath(ctx, r.x0 + 0.1, y, r.x1 - 0.1, y + 0.35); ctx.fill() } }
    }
    // 菜畦
    groundPath(ctx, PATCH.x0, PATCH.y0, PATCH.x1, PATCH.y1); ctx.fillStyle = '#8a6444'; ctx.fill()
    ctx.fillStyle = '#7a5538'
    for (let y = PATCH.y0 + 0.2; y < PATCH.y1; y += 0.5) { groundPath(ctx, PATCH.x0 + 0.1, y, PATCH.x1 - 0.1, y + 0.18); ctx.fill() }
    // 楼的地基
    groundPath(ctx, BUILDING.x0 - 0.15, BUILDING.y0 - 0.15, BUILDING.x1 + 0.15, BUILDING.y1 + 0.15, 0.04); ctx.fillStyle = '#d9ccb9'; ctx.fill()
    void L
  }

  private drawFloors(L: Light) {
    const { ctx, base } = this
    for (const r of ROOMS) {
      const [c1, c2] = FLOOR[r.floor]
      ctx.save()
      floorPlane(ctx, base, r.x0, r.y0, 0.05)
      const W = (r.x1 - r.x0) * 100, H = (r.y1 - r.y0) * 100
      ctx.fillStyle = c1; ctx.fillRect(0, 0, W, H)
      if (r.floor === 'wood' || r.floor === 'oak') {
        // 木地板：沿 gx 的长条，错缝
        for (let j = 0, y = 0; y < H; j++, y += 22) {
          ctx.fillStyle = j % 2 ? c2 : c1
          ctx.fillRect(0, y, W, 22)
          ctx.fillStyle = 'rgba(120,80,40,.12)'
          ctx.fillRect(0, y, W, 1.2)
          for (let x = (j * 57) % 160; x < W; x += 160) ctx.fillRect(x, y, 1.2, 22)
        }
      } else if (r.floor === 'tile') {
        ctx.strokeStyle = c2; ctx.lineWidth = 1.4
        for (let x = 0; x <= W; x += 50) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke() }
        for (let y = 0; y <= H; y += 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke() }
      } else {
        ctx.fillStyle = c2
        for (let y = 0; y < H; y += 8) for (let x = (y / 8) % 2 ? 4 : 0; x < W; x += 8) ctx.fillRect(x, y, 2, 2)
      }
      ctx.restore()
    }
    for (const it of ITEMS) if (it.floor) drawSprite(ctx, it.key, it.gx, it.gy, 0.05, it.scale, 0.92, it.tint)
    // 窗户投在地上的光斑
    if (L.sun > 0.05) {
      ctx.save()
      ctx.globalCompositeOperation = 'screen'
      const k = 0.55
      for (const w of WALLS) {
        if (w.kind !== 'outer' || !w.windows) continue
        for (const [a, b] of w.windows) {
          const lx = L.shadow.dx * k, ly = L.shadow.dy * k
          const poly: [number, number][] = w.x0 === w.x1
            ? [[0.08, a], [0.08, b], [0.08 + lx * 1.6, b + ly * 0.5], [0.08 + lx * 1.6, a + ly * 0.5]]
            : [[a, 0.08], [b, 0.08], [b + lx * 0.5, 0.08 + ly * 1.6], [a + lx * 0.5, 0.08 + ly * 1.6]]
          ctx.beginPath()
          poly.forEach(([x, y], i) => { const p = iso(x, y, 0.06); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y) })
          ctx.closePath()
          const p0 = iso(poly[0][0], poly[0][1]), p2 = iso(poly[2][0], poly[2][1])
          const g = ctx.createLinearGradient(p0.x, p0.y, p2.x, p2.y)
          g.addColorStop(0, hexA(L.sunColor, 0.42 * L.sun)); g.addColorStop(1, hexA(L.sunColor, 0))
          ctx.fillStyle = g; ctx.fill()
        }
      }
      ctx.restore()
    }
  }

  private drawShadows(f: Frame) {
    const { ctx } = this
    const S = f.light.shadow
    const blob = (cx: number, cy: number, rx: number, ry: number, h: number, alpha: number) => {
      const ox = cx + S.dx * h * 0.35, oy = cy + S.dy * h * 0.35
      const p = iso(ox, oy, 0.06)
      const r = Math.max(rx, ry) * HW * 1.1
      ctx.save()
      ctx.translate(p.x, p.y); ctx.scale(1, HH / HW)
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r)
      g.addColorStop(0, `rgba(70,45,20,${alpha})`); g.addColorStop(0.6, `rgba(70,45,20,${alpha * 0.6})`); g.addColorStop(1, 'rgba(70,45,20,0)')
      ctx.fillStyle = g
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill()
      ctx.restore()
    }
    for (const it of ITEMS) {
      if (it.floor || !it.shadow) continue
      const w = it.x1 - it.x0, d = it.y1 - it.y0
      blob((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2, w * 0.62, d * 0.62, it.top - it.h, S.alpha * 1.6 * it.shadow)
    }
    for (const a of f.director.actors.values()) if (a.visible) blob(a.x, a.y, 0.22, 0.2, 0.5, (S.alpha * 2.2) / (1 + a.lift * (a.dragging ? 3 : 0.5)))
    for (const b of BLOCKS) blob((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.x1 - b.x0) * 0.6, 1, b.h, S.alpha)
  }

  private drawBackWalls(f: Frame) {
    const { ctx, base } = this
    const L = f.light
    for (const w of WALLS) {
      if (w.kind !== 'outer') continue
      const t = 0.14
      if (w.x0 === w.x1) {
        // gx=0 的墙，看见朝 +gx 的内墙面
        quad(ctx, [[0, w.y0, 0], [0, w.y1, 0], [0, w.y1, w.h], [0, w.y0, w.h]], WALL_SIDE)
        quad(ctx, [[-t, w.y0 - t, w.h], [0, w.y0, w.h], [0, w.y1, w.h], [-t, w.y1, w.h]], WALL_TOP)
        // 踢脚线
        quad(ctx, [[0.01, w.y0, 0], [0.01, w.y1, 0], [0.01, w.y1, 0.07], [0.01, w.y0, 0.07]], '#cdb79a')
      } else {
        quad(ctx, [[w.x0, 0, 0], [w.x1, 0, 0], [w.x1, 0, w.h], [w.x0, 0, w.h]], WALL_IN)
        quad(ctx, [[w.x0 - t, -t, w.h], [w.x1, -t, w.h], [w.x1, 0, w.h], [w.x0, 0, w.h]], WALL_TOP)
        quad(ctx, [[w.x0, 0.01, 0], [w.x1, 0.01, 0], [w.x1, 0.01, 0.07], [w.x0, 0.01, 0.07]], '#cdb79a')
      }
      for (const [a, b] of w.windows ?? []) {
        ctx.save()
        if (w.x0 === w.x1) wallPlane(ctx, base, 'y', 0.012, b, 1.15)
        else wallPlane(ctx, base, 'x', a, 0.012, 1.15)
        const W = (b - a) * 100, H = 68
        const g = ctx.createLinearGradient(0, 0, 0, H)
        g.addColorStop(0, L.sky[0]); g.addColorStop(1, L.sky[1])
        ctx.fillStyle = '#fbf6ee'; ctx.fillRect(-4, -4, W + 8, H + 8)
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
        // 远处的树影
        ctx.fillStyle = L.lamps > 0.6 ? 'rgba(20,30,50,.6)' : 'rgba(110,160,100,.55)'
        for (let x = 0; x < W; x += 18) { ctx.beginPath(); ctx.arc(x + 6, H - 6, 10, 0, Math.PI * 2); ctx.fill() }
        ctx.fillStyle = 'rgba(255,255,255,.22)'
        ctx.beginPath(); ctx.moveTo(W * 0.15, 0); ctx.lineTo(W * 0.4, 0); ctx.lineTo(W * 0.1, H); ctx.lineTo(0, H); ctx.lineTo(0, H * 0.4); ctx.closePath(); ctx.fill()
        ctx.fillStyle = '#fbf6ee'; ctx.fillRect(W / 2 - 1.5, 0, 3, H); ctx.fillRect(0, H * 0.45, W, 3)
        ctx.fillStyle = '#e6dac7'; ctx.fillRect(-6, H + 4, W + 12, 5)
        ctx.restore()
      }
    }
    this.drawWhiteboard(f)
    this.drawChalkboard(f)
    this.drawFrames(f)
  }

  private wallHit(id: string, axis: 'x' | 'y', gx: number, gy: number, top: number, w: number, h: number) {
    const pts = axis === 'x'
      ? [iso(gx, gy, top), iso(gx + w, gy, top), iso(gx + w, gy, top - h), iso(gx, gy, top - h)]
      : [iso(gx, gy, top), iso(gx, gy - w, top), iso(gx, gy - w, top - h), iso(gx, gy, top - h)]
    const poly = pts.map((p) => toView(this.cam, p))
    this.hits.push({ id, x: 0, y: 0, w: 0, h: 0, poly })
  }

  /** 会议室白板：拆解出的步骤、负责人、状态（字写在白板上） */
  private drawWhiteboard(f: Frame) {
    const { ctx, base } = this
    const B = { ...WHITEBOARD, top: 1.34, h: 1.0 }
    const task = f.state.activeTaskId ? f.state.tasks[f.state.activeTaskId] : null
    ctx.save()
    wallPlane(ctx, base, 'x', B.gx, 0.015, B.top)
    const W = B.w * 100, H = B.h * 100
    ctx.fillStyle = '#b9bec7'; rr(ctx, -4, -4, W + 8, H + 8, 3); ctx.fill()
    ctx.fillStyle = f.hover === 'board' ? '#ffffff' : '#fbfcfd'; ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = '#9aa1ab'; ctx.fillRect(W * 0.1, H + 3, W * 0.8, 4)
    ctx.fillStyle = '#e0533d'; ctx.fillRect(W * 0.75, H + 1, 14, 3)
    ctx.fillStyle = '#2f5fb3'; ctx.fillRect(W * 0.8, H + 1, 14, 3)
    ctx.font = '600 12px "PingFang SC","Microsoft YaHei",sans-serif'
    ctx.fillStyle = '#2b3a55'
    ctx.textBaseline = 'top'
    if (!task) {
      ctx.fillText('任务白板', 10, 8)
      ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.fillStyle = '#7b8494'
      ctx.fillText('点老板桌下达任务，经理会在这里写下拆解出的步骤', 10, 30)
    } else {
      ctx.fillText(clip(ctx, `任务：${task.title}`, W - 20), 10, 6)
      ctx.font = '10.5px "PingFang SC","Microsoft YaHei",sans-serif'
      task.steps.forEach((s, i) => {
        const col = i < 4 ? 0 : 1
        const x = 10 + col * (W / 2), y = 24 + (i % 4) * 18.5
        const tone = s.status === 'done' ? TONE.done : s.status === 'failed' ? TONE.fail : s.status === 'waiting_approval' ? TONE.wait : s.status === 'running' ? TONE.work : s.status === 'skipped' || s.status === 'canceled' ? '#a7a29a' : '#c9c2b6'
        ctx.fillStyle = tone; ctx.beginPath(); ctx.arc(x + 4, y + 6, 3.6, 0, Math.PI * 2); ctx.fill()
        const name = f.employees.find((e) => e.id === s.expert)?.name ?? s.expert
        ctx.fillStyle = '#2b3a55'
        ctx.fillText(clip(ctx, `${i + 1}. ${s.title}`, W / 2 - 92), x + 12, y)
        ctx.fillStyle = '#7b8494'
        ctx.fillText(`${name} · ${s.status === 'running' ? s.note || Math.round(s.progress) + '%' : STEP_TXT[s.status]}`, x + W / 2 - 82, y)
      })
    }
    ctx.restore()
    this.wallHit('board', 'x', B.gx, 0.015, B.top, B.w, B.h)
  }

  /** 墙上小黑板：今日积分 / 自用 API 次数 / 产出数 */
  private drawChalkboard(f: Frame) {
    const { ctx, base } = this
    const C = CHALKBOARD
    ctx.save()
    wallPlane(ctx, base, 'y', 0.015, C.gy, C.top)
    const W = C.w * 100, H = C.h * 100
    ctx.fillStyle = '#8a5a3c'; ctx.fillRect(-4, -4, W + 8, H + 8)
    ctx.fillStyle = f.hover === 'chalk' ? '#3f5a4c' : '#36503f'; ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = 'rgba(255,255,255,.9)'
    ctx.font = '600 12px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.textBaseline = 'top'
    ctx.fillText('今日', 10, 7)
    const t = f.state.today
    ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif'
    const rows: [string, string][] = [['积分', t.credits ? String(t.credits) : '0（暂不计）'], ['自用 API', `${t.ownCalls} 次`], ['云端', `${t.cloudCalls} 次`], ['产出', `${t.outputs} 件`]]
    rows.forEach(([k, v], i) => { ctx.fillStyle = 'rgba(255,255,255,.62)'; ctx.fillText(k, 10 + (i % 2) * 92, 26 + Math.floor(i / 2) * 22); ctx.fillStyle = '#fff6c8'; ctx.fillText(v, 10 + (i % 2) * 92 + 38, 26 + Math.floor(i / 2) * 22) })
    ctx.fillStyle = 'rgba(255,255,255,.8)'; ctx.fillRect(W - 26, H - 5, 14, 3)
    ctx.restore()
    this.wallHit('chalk', 'y', 0.015, C.gy, C.top, C.w, C.h)
  }

  /** 成果墙：交付的成果上墙 */
  private drawFrames(f: Frame) {
    const { ctx, base } = this
    const outs = f.state.outputs
    FRAMES.forEach((fr, i) => {
      const o = outs[i]
      ctx.save()
      wallPlane(ctx, base, 'x', fr.gx, 0.015, fr.top)
      const W = fr.w * 100, H = fr.h * 100
      ctx.fillStyle = o ? '#9b6b45' : 'rgba(155,107,69,.35)'; ctx.fillRect(-3, -3, W + 6, H + 6)
      if (o) {
        const g = ctx.createLinearGradient(0, 0, W, H)
        const [c1, c2] = OUT_COL[o.kind] ?? OUT_COL.file
        g.addColorStop(0, c1); g.addColorStop(1, c2)
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
        ctx.fillStyle = 'rgba(255,255,255,.92)'
        ctx.font = '600 9px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.textBaseline = 'middle'
        ctx.fillText(clip(ctx, o.name, W - 8), 4, H / 2)
        if (f.hover === `gallery:${i + 1}`) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.strokeRect(0, 0, W, H) }
      } else { ctx.fillStyle = '#f3ede3'; ctx.fillRect(0, 0, W, H) }
      ctx.restore()
      if (o) this.wallHit(`gallery:${i + 1}`, 'x', fr.gx, 0.015, fr.top, fr.w, fr.h)
    })
    // 墙上的标题木牌
    this.drawPlaque('成果墙 · 交付的成果', 'x', 11.85, 0.02, false, 1.42)
  }

  private drawPlaque(text: string, axis: 'x' | 'y', gx: number, gy: number, hl: boolean, top = GLASS_TOP) {
    const { ctx, base } = this
    ctx.save()
    ctx.font = '700 22px "PingFang SC","Microsoft YaHei",sans-serif'
    const tw = ctx.measureText(text).width + 32
    const off = tw / 200
    if (axis === 'x') wallPlane(ctx, base, 'x', gx - (top === GLASS_TOP ? off : 0), gy + 0.06, top)
    else wallPlane(ctx, base, 'y', gx + 0.06, gy + off, top)
    ctx.font = '700 22px "PingFang SC","Microsoft YaHei",sans-serif'
    ctx.fillStyle = 'rgba(60,35,15,.25)'; rr(ctx, 3, 4, tw, 34, 6); ctx.fill()
    ctx.fillStyle = hl ? '#9d6a46' : '#86583a'; rr(ctx, 0, 0, tw, 34, 6); ctx.fill()
    ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(4, 3, tw - 8, 4)
    ctx.fillStyle = '#fff4e2'; ctx.textBaseline = 'middle'; ctx.fillText(text, 16, 18)
    ctx.restore()
  }

  private drawWall(p: Wall, w: Wall) {
    const { ctx } = this
    const t = w.kind === 'low' ? 0.12 : 0.08
    const solid = w.kind === 'glass' ? 0.3 : w.h
    const along = p.x0 !== p.x1
    // 实墙部分
    if (along) {
      const y = p.y0
      quad(ctx, [[p.x0, y + t / 2, 0], [p.x1, y + t / 2, 0], [p.x1, y + t / 2, solid], [p.x0, y + t / 2, solid]], WALL_IN)
      quad(ctx, [[p.x0, y - t / 2, solid], [p.x1, y - t / 2, solid], [p.x1, y + t / 2, solid], [p.x0, y + t / 2, solid]], WALL_TOP)
      if (p.x1 === w.x1) quad(ctx, [[p.x1, y - t / 2, 0], [p.x1, y + t / 2, 0], [p.x1, y + t / 2, solid], [p.x1, y - t / 2, solid]], WALL_SIDE)
    } else {
      const x = p.x0
      quad(ctx, [[x + t / 2, p.y0, 0], [x + t / 2, p.y1, 0], [x + t / 2, p.y1, solid], [x + t / 2, p.y0, solid]], WALL_SIDE)
      quad(ctx, [[x - t / 2, p.y0, solid], [x + t / 2, p.y0, solid], [x + t / 2, p.y1, solid], [x - t / 2, p.y1, solid]], WALL_TOP)
      if (p.y1 === w.y1) quad(ctx, [[x - t / 2, p.y1, 0], [x + t / 2, p.y1, 0], [x + t / 2, p.y1, solid], [x - t / 2, p.y1, solid]], WALL_IN)
    }
    if (w.kind === 'glass' || w.kind === 'low') {
      const g0 = solid, g1 = w.kind === 'glass' ? w.h : 0.72
      const tint = w.kind === 'glass' ? 'rgba(206,232,240,.30)' : 'rgba(206,232,240,.18)'
      if (along) {
        const y = p.y0
        quad(ctx, [[p.x0, y, g0], [p.x1, y, g0], [p.x1, y, g1], [p.x0, y, g1]], tint)
        quad(ctx, [[p.x0, y - 0.02, g1], [p.x1, y - 0.02, g1], [p.x1, y + 0.03, g1 + 0.035], [p.x0, y + 0.03, g1 + 0.035]], '#c8bba6')
        for (let k = Math.ceil(p.x0); k <= p.x1; k++) if (k - p.x0 > 0.05 && p.x1 - k > 0.05) quad(ctx, [[k - 0.015, y + 0.02, g0], [k + 0.015, y + 0.02, g0], [k + 0.015, y + 0.02, g1], [k - 0.015, y + 0.02, g1]], '#d7cbb8')
        if (p.x1 === w.x1 || p.x0 === w.x0) for (const k of [p.x0 === w.x0 ? p.x0 : null, p.x1 === w.x1 ? p.x1 : null]) if (k !== null) quad(ctx, [[k - 0.02, y + 0.03, g0], [k + 0.02, y + 0.03, g0], [k + 0.02, y + 0.03, g1], [k - 0.02, y + 0.03, g1]], '#cbbda8')
        // 玻璃反光
        ctx.save(); ctx.globalAlpha = 0.5
        quad(ctx, [[p.x0 + 0.1, y, g0 + 0.1], [p.x0 + 0.25, y, g0 + 0.1], [p.x0 + 0.45, y, g1 - 0.05], [p.x0 + 0.3, y, g1 - 0.05]], 'rgba(255,255,255,.35)')
        ctx.restore()
      } else {
        const x = p.x0
        quad(ctx, [[x, p.y0, g0], [x, p.y1, g0], [x, p.y1, g1], [x, p.y0, g1]], tint)
        quad(ctx, [[x - 0.02, p.y0, g1], [x + 0.03, p.y0, g1 + 0.035], [x + 0.03, p.y1, g1 + 0.035], [x - 0.02, p.y1, g1]], '#c8bba6')
        for (let k = Math.ceil(p.y0); k <= p.y1; k++) if (k - p.y0 > 0.05 && p.y1 - k > 0.05) quad(ctx, [[x + 0.02, k - 0.015, g0], [x + 0.02, k + 0.015, g0], [x + 0.02, k + 0.015, g1], [x + 0.02, k - 0.015, g1]], '#cfc2ae')
        for (const k of [p.y0 === w.y0 ? p.y0 : null, p.y1 === w.y1 ? p.y1 : null]) if (k !== null) quad(ctx, [[x + 0.03, k - 0.02, g0], [x + 0.03, k + 0.02, g0], [x + 0.03, k + 0.02, g1], [x + 0.03, k - 0.02, g1]], '#cbbda8')
      }
    }
  }

  private drawItem(it: Item, f: Frame) {
    const { ctx } = this
    const hov = it.hit && f.hover === it.hit
    const poke = it.hit ? f.pokes.get(it.hit) : undefined
    const age = poke ? (f.now - poke) / 1000 : 99
    ctx.save()
    if (age < 0.8 && (it.hit === 'plant' || it.hit === 'tree')) {
      // 植物被点：晃两下
      const p = iso((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2)
      ctx.translate(p.x, p.y); ctx.transform(1, 0, Math.sin(age * 22) * 0.12 * (1 - age / 0.8), 1, 0, 0); ctx.translate(-p.x, -p.y)
    }
    if (hov) ctx.filter = 'brightness(1.1) drop-shadow(0 0 3px rgba(255,255,255,.95))'
    if (it.hit === 'bossDesk' && f.state.inbox.some((i) => i.type === 'approval' && i.state === 'pending')) ctx.filter = 'brightness(1.06) drop-shadow(0 0 4px rgba(245,170,40,.9))'
    drawSprite(ctx, it.key, it.gx, it.gy, it.h, it.scale, 1, it.tint)
    ctx.restore()
    if (it.light === 'screen') {
      // 显示器亮屏：主人在工位上工作时亮，蓝光
      const working = it.owner && f.director.actors.get(it.owner)?.act === 'type'
      if (working || (it.owner === 'boss' && f.light.lamps > 0.5)) {
        ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = 0.35 + Math.sin(f.now / 160) * 0.08
        drawSprite(ctx, it.key, it.gx, it.gy, it.h, it.scale, 1, it.tint)
        ctx.restore()
      }
    }
    if (it.hit) {
      const r = spriteRect(it.key, it.gx, it.gy, it.h, it.scale)
      const a = toView(this.cam, { x: r.x, y: r.y })
      this.hits.push({ id: it.hit, x: a.x, y: a.y, w: r.w * this.cam.zoom, h: r.h * this.cam.zoom })
    }
  }

  private drawOrnament(gx: number, gy: number, color: string) {
    const h = 0.384
    box(this.ctx, gx, gy, gx + 0.07, gy + 0.07, h, h + 0.07, color)
    box(this.ctx, gx + 0.015, gy + 0.015, gx + 0.055, gy + 0.055, h + 0.07, h + 0.11, '#5fae6a')
  }

  private drawInbox(f: Frame) {
    const { ctx } = this
    const n = f.state.inbox.filter((i) => i.type === 'approval' && i.state === 'pending').length
    box(ctx, 2.7, 8.62, 2.95, 8.8, 0.384, 0.43, '#c79a6b')
    box(ctx, 2.72, 8.64, 2.93, 8.78, 0.43, 0.43 + 0.015 * Math.min(n + 1, 4), '#fbf7ee')
    const p = toView(this.cam, iso(2.82, 8.7, 0.45))
    const s = this.cam.zoom
    this.hits.push({ id: 'inbox', x: p.x - 26 * s, y: p.y - 26 * s, w: 52 * s, h: 40 * s })
    if (n) {
      const q = iso(2.82, 8.7, 0.62)
      ctx.save()
      ctx.fillStyle = TONE.wait; ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke()
      ctx.fillStyle = '#fff'; ctx.font = '700 12px "PingFang SC",sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(n), q.x, q.y + 0.5)
      ctx.restore()
    }
  }

  private drawBlock(b: typeof BLOCKS[number]) {
    box(this.ctx, b.x0, b.y0, b.x1, b.y1, 0, b.h, b.color)
    box(this.ctx, b.x0 - 0.1, b.y0 - 0.1, b.x1 + 0.1, b.y1 + 0.1, b.h, b.h + 0.18, b.roof)
    const { ctx } = this
    // 窗格
    ctx.fillStyle = 'rgba(120,150,180,.55)'
    for (let z = 0.5; z < b.h - 0.3; z += 0.7) for (let x = b.x0 + 0.4; x < b.x1 - 0.3; x += 0.8) quad(ctx, [[x, b.y1 + 0.01, z], [x + 0.4, b.y1 + 0.01, z], [x + 0.4, b.y1 + 0.01, z + 0.35], [x, b.y1 + 0.01, z + 0.35]], 'rgba(120,150,180,.55)')
  }

  private drawStreetLight(x: number, y: number, L: Light) {
    box(this.ctx, x - 0.04, y - 0.04, x + 0.04, y + 0.04, 0, 1.6, '#5d6470')
    box(this.ctx, x - 0.1, y - 0.1, x + 0.1, y + 0.1, 1.6, 1.68, L.lamps > 0.3 ? '#fff1c4' : '#d9dde3')
  }

  private drawActor(a: Actor, e: Employee, f: Frame) {
    const t = (f.now - a.actAt) / 1000
    drawBuddy(this.ctx, this.base, {
      gx: a.x, gy: a.y, lift: a.lift, dir: a.act === 'spin' || a.flash?.act === 'spin' ? (Math.floor(f.now / 120) % 4) as 0 : a.dir,
      act: a.flash && !a.path.length ? a.flash.act : a.act, t, stride: a.stride, face: a.face, color: e.color, decor: e.decor, prop: a.prop,
      now: f.now, highlight: f.hover === `actor:${a.id}` || f.selected === a.id, ghost: a.dragging,
    })
    const p = toView(this.cam, iso(a.x, a.y, a.lift))
    const s = this.cam.zoom
    this.hits.push({ id: `actor:${a.id}`, x: p.x - 0.36 * HW * s, y: p.y - (BUDDY_TOP + 0.12) * VV * s, w: 0.72 * HW * s, h: (BUDDY_TOP + 0.24) * VV * s })
  }

  private drawLighting(f: Frame) {
    const L = f.light
    const lc = this.lctx
    const k = 0.5
    const [r, g, b] = L.ambient
    if (r > 250 && g > 250 && b > 245 && L.lamps < 0.02) return
    lc.setTransform(1, 0, 0, 1, 0, 0)
    lc.globalCompositeOperation = 'source-over'
    lc.fillStyle = `rgb(${r},${g},${b})`; lc.fillRect(0, 0, this.light.width, this.light.height)
    lc.globalCompositeOperation = 'lighter'
    const glow = (gx: number, gy: number, h: number, rad: number, col: [number, number, number], a: number) => {
      if (a <= 0.01) return
      const p = toView(this.cam, iso(gx, gy, h))
      const R = rad * HW * this.cam.zoom * k
      lc.save(); lc.translate(p.x * k, p.y * k); lc.scale(1, HH / HW)
      const gr = lc.createRadialGradient(0, 0, 0, 0, 0, R)
      gr.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${a})`); gr.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`)
      lc.fillStyle = gr; lc.beginPath(); lc.arc(0, 0, R, 0, Math.PI * 2); lc.fill(); lc.restore()
    }
    const lamps = L.lamps
    for (const [x, y] of CEILING_LIGHTS) glow(x, y, 0, 3.4, [255, 214, 165], 0.62 * lamps)
    for (const it of ITEMS) {
      if (it.light === 'lamp' && !(it.hit && f.lampsOff.has(it.hit))) glow((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2, 0, 1.6, [255, 196, 120], 0.7 * lamps)
      if (it.light === 'screen') {
        const on = it.owner && f.director.actors.get(it.owner)?.act === 'type'
        if (on || (it.owner === 'boss' && lamps > 0.5)) glow(it.x0, it.y0, 0.4, 1.1, [140, 185, 255], 0.55 * Math.max(0.35, lamps))
      }
    }
    for (const [x, y] of STREET_LIGHTS) glow(x, y, 0, 3, [255, 220, 160], 0.75 * lamps)
    // 夜里窗户透出的暖光（院子里）
    for (let x = 1; x < 16; x += 2.5) glow(x, 13.6, 0, 1.4, [255, 210, 150], 0.35 * lamps)
    const ctx = this.ctx
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = 'multiply'
    ctx.drawImage(this.light, 0, 0, this.canvas.width, this.canvas.height)
    ctx.restore()
    // 灯泡和屏幕的光晕
    if (lamps > 0.2) {
      ctx.save(); ctx.globalCompositeOperation = 'screen'
      const halo = (gx: number, gy: number, h: number, rad: number, col: string) => {
        const p = iso(gx, gy, h)
        const gr = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad)
        gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, Math.PI * 2); ctx.fill()
      }
      for (const it of ITEMS) if (it.light === 'lamp' && !(it.hit && f.lampsOff.has(it.hit))) halo((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2, it.top - 0.08, 34, `rgba(255,190,110,${0.55 * lamps})`)
      for (const [x, y] of STREET_LIGHTS) halo(x, y, 1.62, 40, `rgba(255,220,150,${0.6 * lamps})`)
      ctx.restore()
    }
  }

  private drawWorldFx(f: Frame) {
    const { ctx } = this
    for (const a of f.director.actors.values()) {
      if (!a.visible) continue
      const head = iso(a.x, a.y, a.lift + BUDDY_TOP + 0.12)
      const act = a.flash?.act ?? a.act
      if (!f.reduced && act === 'nap') {
        ctx.save(); ctx.fillStyle = '#6b7690'; ctx.font = '700 14px sans-serif'
        for (let i = 0; i < 3; i++) { const t = ((f.now / 1400 + i / 3) % 1); ctx.globalAlpha = 1 - t; ctx.fillText('z', head.x + 10 + t * 16, head.y - t * 30) }
        ctx.restore()
      }
      if (act === 'think') { ctx.save(); ctx.font = '18px "Noto Color Emoji",sans-serif'; ctx.fillText('💡', head.x + 6, head.y - 8 - Math.sin(f.now / 200) * 2); ctx.restore() }
      if (!f.reduced && a.fxAt && f.now - a.fxAt < 2600) confetti(ctx, head, (f.now - a.fxAt) / 1000, a.id)
    }
    // 咖啡机出咖啡：冒热气
    const cup = f.pokes.get('coffee')
    if (cup && f.now - cup < 3000) {
      const p = iso(8.8, 0.24, 0.7)
      ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 2
      for (let i = 0; i < 3; i++) { const t = ((f.now - cup) / 900 + i / 3) % 1; ctx.globalAlpha = 1 - t; ctx.beginPath(); ctx.moveTo(p.x - 6 + i * 6, p.y - t * 26); ctx.quadraticCurveTo(p.x - 2 + i * 6, p.y - 8 - t * 26, p.x - 6 + i * 6, p.y - 16 - t * 26); ctx.stroke() }
      ctx.restore()
    }
  }

  private drawDropHints(f: Frame) {
    const { ctx } = this
    const h = f.drag?.hint
    const zone = (x0: number, y0: number, x1: number, y1: number, on: boolean, ok: boolean) => {
      groundPath(ctx, x0, y0, x1, y1, 0.07)
      ctx.fillStyle = on ? (ok ? 'rgba(60,190,110,.38)' : 'rgba(220,70,60,.32)') : 'rgba(90,160,240,.16)'
      ctx.fill()
      ctx.strokeStyle = on ? (ok ? 'rgba(40,160,90,.95)' : 'rgba(210,60,50,.9)') : 'rgba(90,160,240,.5)'
      ctx.setLineDash([8, 6]); ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([])
    }
    for (const e of f.employees) { const d = DESKS[e.id]; if (d) zone(d.x - 0.45, d.y - 0.35, d.x + 0.45, d.y + 0.75, h?.zone === 'desk' && h.id === e.id, !!h?.ok) }
    zone(1.0, 0.6, 6.6, 4.6, h?.zone === 'meeting', !!h?.ok)
    zone(5.2, 5.6, 6.6, 9.0, h?.zone === 'door', !!h?.ok)
  }

  private drawBubbles(f: Frame) {
    const { ctx } = this
    const z = this.cam.zoom
    const k = Math.min(1.15, Math.max(0.8, z * 0.85))
    const items: { p: Pt; b: BubbleInfo; a: Actor; hover: boolean }[] = []
    for (const a of f.director.actors.values()) {
      if (!a.visible) continue
      const e = f.employees.find((x) => x.id === a.id)
      if (!e) continue
      let b = bubbleFor(a, e, f.state)
      const hover = f.hover === `actor:${a.id}` || f.selected === a.id
      if (!b && hover) {
        const es = f.state.employees[a.id]
        const step = currentStep(f.state, a.id)
        b = { tone: 'idle', name: e.name, color: e.color, text: es?.activity || step?.title || ({ idle: '摸鱼中', toDesk: '去工位', working: '工作中', waiting: '等审批', handoff: '交接', celebrate: '庆祝', offline: '' } as const)[a.state] || e.role }
      }
      // 拖动中：气泡改成「能不能放、放下会怎样」
      if (f.drag?.id === a.id) b = { tone: f.drag.hint ? (f.drag.hint.ok ? 'done' : 'fail') : 'idle', name: e.name, color: e.color, text: f.drag.hint ? (f.drag.hint.ok ? '放下：' : '') + f.drag.hint.label : '拖到工位 / 白板 / 会议室 / 老板门口' }
      if (!b) continue
      items.push({ p: toView(this.cam, iso(a.x, a.y, a.lift + BUDDY_TOP + (a.dragging ? 0.45 : 0.14))), b, a, hover })
    }
    if (z < 0.5) {
      // 缩到很小：只留状态点和「!」
      for (const it of items) {
        ctx.fillStyle = TONE[it.b.tone]; ctx.beginPath(); ctx.arc(it.p.x, it.p.y - 6, it.b.bang ? 7 : 4, 0, Math.PI * 2); ctx.fill()
        if (it.b.bang) { ctx.fillStyle = '#fff'; ctx.font = '700 10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(it.b.bang.label, it.p.x, it.p.y - 6); ctx.textAlign = 'left'; this.hits.push({ id: `approval:${it.b.bang.approvalId}`, x: it.p.x - 9, y: it.p.y - 15, w: 18, h: 18 }) }
      }
      return
    }
    // 避免互相压住：按 y 排序后上下错开
    items.sort((p, q) => p.p.y - q.p.y)
    const placed: { x: number; y: number; w: number; h: number }[] = []
    for (const it of items) {
      const font = `${12.5 * k}px "PingFang SC","Microsoft YaHei",sans-serif`
      const bold = `600 ${11.5 * k}px "PingFang SC","Microsoft YaHei",sans-serif`
      ctx.font = bold
      const nw = ctx.measureText(it.b.name).width + 12 * k
      ctx.font = font
      const text = clip(ctx, it.b.text, 260 * k)
      const tw = ctx.measureText(text).width
      const bang = it.b.bang ? 26 * k : 0
      const w = nw + tw + 20 * k + bang, h = 26 * k
      let x = it.p.x - w / 2, y = it.p.y - h - 10 * k
      for (const r of placed) if (Math.abs(r.x + r.w / 2 - (x + w / 2)) < (r.w + w) / 2 && Math.abs(r.y - y) < h + 2) y = r.y - h - 4
      placed.push({ x, y, w, h })
      const tone = TONE[it.b.tone]
      ctx.save()
      ctx.shadowColor = 'rgba(70,45,20,.22)'; ctx.shadowBlur = 8 * k; ctx.shadowOffsetX = 2 * k; ctx.shadowOffsetY = 4 * k
      ctx.fillStyle = 'rgba(255,252,246,.97)'
      rr(ctx, x, y, w, h, h / 2); ctx.fill()
      ctx.restore()
      // 尾巴
      ctx.fillStyle = 'rgba(255,252,246,.97)'
      ctx.beginPath(); ctx.moveTo(it.p.x - 6 * k, y + h - 1); ctx.lineTo(it.p.x, Math.min(it.p.y - 3, y + h + 8 * k)); ctx.lineTo(it.p.x + 6 * k, y + h - 1); ctx.closePath(); ctx.fill()
      ctx.strokeStyle = it.b.tone === 'idle' ? 'rgba(120,100,80,.25)' : tone; ctx.lineWidth = it.b.tone === 'idle' ? 1 : 1.6
      rr(ctx, x, y, w, h, h / 2); ctx.stroke()
      // 名牌
      ctx.fillStyle = it.b.color
      rr(ctx, x + 4 * k + bang, y + 4 * k, nw, h - 8 * k, (h - 8 * k) / 2); ctx.fill()
      ctx.fillStyle = '#fff'; ctx.font = bold; ctx.textBaseline = 'middle'
      ctx.fillText(it.b.name, x + 4 * k + bang + 6 * k, y + h / 2 + 0.5)
      ctx.fillStyle = it.b.tone === 'fail' ? TONE.fail : '#3a3128'; ctx.font = font
      ctx.fillText(text, x + 10 * k + bang + nw, y + h / 2 + 0.5)
      if (it.b.bang) {
        const cx = x + 4 * k + 10 * k, cy = y + h / 2
        const pulse = f.reduced ? 0 : Math.sin(f.now / 180) * 1.5
        ctx.fillStyle = TONE.wait; ctx.beginPath(); ctx.arc(cx, cy, 10 * k + pulse, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#fff'; ctx.font = `800 ${13 * k}px sans-serif`; ctx.textAlign = 'center'; ctx.fillText(it.b.bang.label, cx, cy + 1); ctx.textAlign = 'left'
        this.hits.push({ id: `approval:${it.b.bang.approvalId}`, x, y, w, h })
      } else this.hits.push({ id: `actor:${it.a.id}`, x, y, w, h })
    }
  }

  /** 小地图上的点 → 镜头对准 */
  minimapTo(mx: number, my: number, W: number, H: number) {
    const a = iso(WORLD.x0, WORLD.y1), b = iso(WORLD.x1, WORLD.y0), c = iso(WORLD.x0, WORLD.y0), d = iso(WORLD.x1, WORLD.y1)
    const s = Math.min(W / (b.x - a.x), H / (d.y - c.y))
    const ox = W / 2 - ((a.x + b.x) / 2) * s, oy = H / 2 - ((c.y + d.y) / 2) * s
    this.target.x = (mx - ox) / s; this.target.y = (my - oy) / s; this.clamp()
  }
  /** 小地图 */
  drawMinimap(m: CanvasRenderingContext2D, W: number, H: number, f: Frame) {
    const a = iso(WORLD.x0, WORLD.y1), b = iso(WORLD.x1, WORLD.y0), c = iso(WORLD.x0, WORLD.y0), d = iso(WORLD.x1, WORLD.y1)
    const s = Math.min(W / (b.x - a.x), H / (d.y - c.y))
    const ox = W / 2 - ((a.x + b.x) / 2) * s, oy = H / 2 - ((c.y + d.y) / 2) * s
    m.setTransform(1, 0, 0, 1, 0, 0); m.clearRect(0, 0, W, H)
    m.setTransform(s, 0, 0, s, ox, oy)
    groundPath(m, WORLD.x0, WORLD.y0, WORLD.x1, WORLD.y1); m.fillStyle = '#a8cf7c'; m.fill()
    for (const r of ROADS) { groundPath(m, r.x0, r.y0, r.x1, r.y1); m.fillStyle = r.kind === 'road' ? '#8f939b' : '#e4dccd'; m.fill() }
    for (const r of ROOMS) { groundPath(m, r.x0, r.y0, r.x1, r.y1); m.fillStyle = FLOOR[r.floor][0]; m.fill(); m.strokeStyle = '#b9a88f'; m.lineWidth = 2 / s * 0.8; m.stroke() }
    for (const bl of BLOCKS) { groundPath(m, bl.x0, bl.y0, bl.x1, bl.y1); m.fillStyle = bl.roof; m.fill() }
    for (const ac of f.director.actors.values()) {
      if (!ac.visible) continue
      const e = f.employees.find((x) => x.id === ac.id)
      const p = iso(ac.x, ac.y)
      m.fillStyle = e?.color ?? '#333'; m.beginPath(); m.arc(p.x, p.y, 3.2 / s, 0, Math.PI * 2); m.fill()
      if (ac.state === 'waiting') { m.strokeStyle = TONE.wait; m.lineWidth = 1.6 / s; m.stroke() }
    }
    const cam = this.cam
    m.strokeStyle = '#2f6fd0'; m.lineWidth = 1.6 / s
    m.strokeRect(cam.x - cam.w / 2 / cam.zoom, cam.y - cam.h / 2 / cam.zoom, cam.w / cam.zoom, cam.h / cam.zoom)
    return { s, ox, oy }
  }
}

const GLASS_TOP = 1.02

const OUT_COL: Record<string, [string, string]> = {
  card: ['#6f7fd8', '#a5b1f0'], text: ['#4fb894', '#9fdcc5'], image: ['#e3bd52', '#f19a7a'], video: ['#9a80e8', '#e0708f'], audio: ['#4f9fd8', '#9a80e8'], file: ['#a39c90', '#d7cfc2'],
}

function depthOf(it: Item) {
  return (it.x0 + it.x1) / 2 + (it.y0 + it.y1) / 2 + (it.h > 0 ? 1.0 : 0)
}
function split(w: Wall): Wall[] {
  const out: Wall[] = []
  const along = w.x0 !== w.x1
  const a = along ? w.x0 : w.y0, b = along ? w.x1 : w.y1
  const n = Math.max(1, Math.ceil((b - a) / 0.5))
  for (let i = 0; i < n; i++) {
    const p0 = a + ((b - a) * i) / n, p1 = a + ((b - a) * (i + 1)) / n
    out.push(along ? { ...w, x0: p0, x1: p1 } : { ...w, y0: p0, y1: p1 })
  }
  return out
}
function quad(ctx: CanvasRenderingContext2D, pts: [number, number, number][], fill: string) {
  ctx.beginPath()
  pts.forEach(([x, y, z], i) => { const q = iso(x, y, z); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y) })
  ctx.closePath(); ctx.fillStyle = fill; ctx.fill()
}
const sh = (hex: string, k: number) => {
  const n = parseInt(hex.slice(1), 16)
  const f = (v: number) => Math.round(k > 0 ? v + (255 - v) * k : v * (1 + k))
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`
}
function box(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, c: string) {
  quad(ctx, [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], sh(c, 0))
  quad(ctx, [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], sh(c, -0.18))
  quad(ctx, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], sh(c, 0.18))
}
function hexA(hex: string, a: number) { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})` }
function clip(ctx: CanvasRenderingContext2D, s: string, max: number) {
  if (ctx.measureText(s).width <= max) return s
  let t = s
  while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1)
  return t + '…'
}
function inPoly(poly: Pt[], x: number, y: number) {
  let ins = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j]
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) ins = !ins
  }
  return ins
}
function confetti(ctx: CanvasRenderingContext2D, p: Pt, t: number, seed: string) {
  const cols = ['#e0708f', '#e3bd52', '#4fb894', '#6f7fd8', '#4f9fd8']
  let s = [...seed].reduce((n, c) => n + c.charCodeAt(0), 0)
  const r = () => ((s = (s * 9301 + 49297) % 233280) / 233280)
  ctx.save()
  for (let i = 0; i < 22; i++) {
    const ang = r() * Math.PI * 2, sp = 40 + r() * 70
    const x = p.x + Math.cos(ang) * sp * t, y = p.y - 20 + Math.sin(ang) * sp * t * 0.6 + 60 * t * t
    ctx.globalAlpha = Math.max(0, 1 - t / 2.6)
    ctx.fillStyle = cols[i % cols.length]
    ctx.fillRect(x, y, 4, 6)
  }
  ctx.restore()
}
