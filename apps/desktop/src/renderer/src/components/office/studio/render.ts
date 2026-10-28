/**
 * 成人版场景的 Canvas 渲染：地面 / 地板 / 墙用几何多边形，家具和树用 Kenney 等距渲染图，按深度排序遮挡；
 * 之后叠一层光照（multiply 环境色 + lighter 灯光），最后画和镜头一起缩放的气泡、名牌等。没有业务逻辑。
 */
import type { Employee, OfficeState } from '@toolbox/office'
import type { Actor, Director } from '../shared/actors'
import { bubbleFor, currentStep, STEP_TXT, TONE, type BubbleInfo } from '../shared/format'
import { wallOutputs } from '../shared/output-anchor'
import { BUDDY_TOP, CANG_H, SIT_SINK, drawCang, drawCangPaws, isSitPose, poseOf, rr, warmCang, type CangPose } from './cangcang'
import { HH, HW, VV, floorPlane, groundPath, iso, toView, unIso, wallPlane, type Camera, type Pt } from './iso'
import { BUILDING, CEILING_LIGHTS, CHALKBOARD, DESKS, FRAMES, ITEMS, OUTER_H, PAINTINGS, ROOMS, WALLS, WHITEBOARD, WORLD, WP, roomAt, type Item, type Wall } from './layout'
import type { Light } from './lighting'
import { drawSprite, preload, spriteRect } from './sprites'
import { Seating, seatOf } from './seating'

export type DropZone = 'desk' | 'board' | 'meeting' | 'door' | 'none'
export interface DropHint { zone: DropZone; id?: string; ok: boolean; label: string }

export interface Frame {
  state: OfficeState
  director: Director
  employees: Employee[]
  now: number
  hover: string | null
  selected: string | null
  /** 审批卡正替它说话：气泡收起 */
  muted?: string | null
  drag: { id: string; hint: DropHint | null } | null
  light: Light
  reduced: boolean
  /** 被点过的物件（咖啡机、台灯、植物…）→ 点击时刻 */
  pokes: Map<string, number>
  lampsOff: Set<string>
}

type Hit = { id: string; x: number; y: number; w: number; h: number; poly?: Pt[] }
/** box = 占地框（世界坐标）+ 顶高：和仓仓做遮挡判断用；没有 box 的只按 key 排 */
type Box = { x0: number; x1: number; y0: number; y1: number; top: number }
type Drawable = { key: number; draw: () => void; box?: Box; onTop?: boolean; seat?: boolean }
/** 仓仓脚下的占地半宽（排遮挡用） */
const FOOT_R = 0.16

/** 白色工作室：地板暖灰木纹，会议室浅灰地毯，茶水间白瓷砖；墙白到浅灰 */
const FLOOR: Record<string, [string, string]> = { wood: ['#E6DCCF', '#E1D6C8'], oak: ['#E6DCCF', '#E1D6C8'], carpet: ['#EDEDEA', '#E6E6E2'], tile: ['#F6F6F3', '#E8E8E4'] }
const WALL_IN = '#FCFCFB', WALL_SIDE = '#F1F1EE', WALL_TOP = '#E3E3DF', BASEBOARD = '#E4E4E0'
const INK = '#111111', INK_2 = '#6B6B6B', LINE = '#E8E8E4'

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
    warmCang(['bowtie', 'megaphone', 'glasses', 'beret', 'clapper', 'magnifier', 'headset'])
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
    return Math.max(0.12, Math.min(0.3, Math.min(this.cam.w / (b.x - a.x), this.cam.h / (d.y - c.y)) * 1.02, this.fitZoom() * 0.9))
  }
  clamp() {
    const t = this.target
    t.zoom = Math.min(1.6, Math.max(this.minZoom(), t.zoom))
    const a = iso(WORLD.x0, WORLD.y1), b = iso(WORLD.x1, WORLD.y0), c = iso(WORLD.x0, WORLD.y0), d = iso(WORLD.x1, WORLD.y1)
    const hw = this.cam.w / 2 / t.zoom, hh = this.cam.h / 2 / t.zoom
    t.x = Math.min(b.x - hw, Math.max(a.x + hw, t.x)); if (b.x - a.x < hw * 2) t.x = (a.x + b.x) / 2
    t.y = Math.min(d.y - hh, Math.max(c.y + hh, t.y)); if (d.y - c.y < hh * 2) t.y = (c.y + d.y) / 2
  }
  /** 整层刚好放下的缩放（四周留白） */
  fitZoom() {
    const a = iso(BUILDING.x0, BUILDING.y1), b = iso(BUILDING.x1, BUILDING.y0), c = iso(BUILDING.x0, BUILDING.y0, OUTER_H), d = iso(BUILDING.x1, BUILDING.y1)
    return Math.min((this.cam.w - 48) / (b.x - a.x), (this.cam.h - 96) / (d.y - c.y))
  }
  /** 默认视角 = 全景：整层办公室都在画面里（约 0.32） */
  home(snap = false) {
    const c = iso((BUILDING.x0 + BUILDING.x1) / 2, (BUILDING.y0 + BUILDING.y1) / 2, 0.55)
    this.target = { x: c.x, y: c.y + 18, zoom: Math.min(0.34, this.fitZoom()) }; this.clamp(); if (snap) this.snap()
  }
  overview() { this.home() }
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
  anchor(target: string, f: Pick<Frame, 'director'>): (Pt & { r?: number }) | null {
    // side:<id> = 仓仓身侧（腰部高度），r 是半个身宽：审批卡从这里弹出，指向线连到身侧
    if (target.startsWith('side:')) { const a = f.director.actors.get(target.slice(5)); return a ? { ...this.project(a.x, a.y, this.headLift(a) + CANG_H * 0.42), r: 0.27 * HW * this.cam.zoom } : null }
    if (target.startsWith('actor:')) { const a = f.director.actors.get(target.slice(6)); return a ? this.project(a.x, a.y, this.headLift(a) + BUDDY_TOP + 0.1) : null }
    if (target === 'board') return this.project(WHITEBOARD.gx + WHITEBOARD.w / 2, 0.3, WHITEBOARD.top - 0.2)
    if (target === 'chalk') return this.project(0.3, CHALKBOARD.gy - CHALKBOARD.w / 2, CHALKBOARD.top - 0.2)
    if (target === 'inbox' || target === 'bossDesk') return this.project(2.6, 8.7, 0.5)
    if (target === 'door') return this.project(WP['boss.door'].x, WP['boss.door'].y, 0.8)
    // gallery:<n> 只在 n 落在 8 个画框内才有坐标；超范围（产出第 9 条往后）返回 null，
    // 由 OfficePage 的 resolveAnchor 兜底到 bossDesk 并 warn —— 不要在这里编一个坐标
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
  /** 坐下 / 起身的表现（StudioScene 在 director.update 前后调 before / after） */
  readonly seating = new Seating()
  private sitK = new Map<string, number>()

  /** 画面上的离地高度：在座位上一律落回地面（坐姿靠下沉 + 桌子遮挡表现），被拎起 / 沙发照旧 */
  visLift(a: Actor) { return seatOf(a) || this.seating.rising(a.id) ? 0 : a.lift }
  /** 头顶的高度（气泡、思考点挂这里）：坐下后跟着往下沉 */
  headLift(a: Actor) { return this.visLift(a) - (SIT_SINK * (this.sitK.get(a.id) ?? 0)) / VV }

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
    for (const it of ITEMS) if (!it.floor) list.push({ key: ITEM_KEY.get(it)!, draw: () => this.drawItem(it, f), box: { x0: it.x0, x1: it.x1, y0: it.y0, y1: it.y1, top: it.top }, onTop: it.h > 0, seat: /^(chair|stool)/.test(it.key) })
    for (const w of WALLS) if (w.kind !== 'outer') for (const piece of split(w)) {
      const t = 0.06
      list.push({ key: (piece.x0 + piece.x1) / 2 + (piece.y0 + piece.y1) / 2 + 0.02, draw: () => this.drawWall(piece, w), box: { x0: Math.min(piece.x0, piece.x1) - t, x1: Math.max(piece.x0, piece.x1) + t, y0: Math.min(piece.y0, piece.y1) - t, y1: Math.max(piece.y0, piece.y1) + t, top: w.h } })
    }
    // 房间牌和墙一样切成小段排深度：墙后的人先画、墙前的人后画，不会被墙后的人压住
    for (const r of ROOMS) if (r.plaque) {
      const pq = r.plaque, len = this.plaqueLen(r.name), a0 = pq.dir > 0 ? pq.from : pq.from - len, n = Math.ceil(len / 0.25)
      for (let i = 0; i < n; i++) {
        const c0 = a0 + (len * i) / n, c1 = a0 + (len * (i + 1)) / n, c = (c0 + c1) / 2
        const box = pq.axis === 'x' ? { x0: c0, x1: c1, y0: pq.line, y1: pq.line + 0.08, top: GLASS_TOP } : { x0: pq.line, x1: pq.line + 0.08, y0: c0, y1: c1, top: GLASS_TOP }
        list.push({ key: c + pq.line + 0.08, box, draw: () => this.drawPlaque(r.name, pq.axis, pq.line, a0, f.hover === `room:${r.id}`, GLASS_TOP, [i / n, (i + 1) / n]) })
      }
    }
    // 每个工位上的个人小摆件（主色）
    for (const e of f.employees) { const d = DESKS[e.id]; if (d) list.push({ key: d.x + d.y + 1.4, draw: () => this.drawOrnament(d.x + 0.2, d.y + 0.33) }) }
    list.push({ key: 2.3 + 8.7 + 1.5, draw: () => this.drawInbox(f) })
    const boxed = list.filter((d) => d.box)
    for (const a of f.director.actors.values()) {
      if (!a.visible) continue
      const e = f.employees.find((x) => x.id === a.id)
      if (!e) continue
      const k = this.seating.amount(a, f.now, f.reduced)
      this.sitK.set(a.id, k)
      const key = a.dragging ? a.x + a.y + 3 : actorKey(a.x, a.y, a.x + a.y + (a.lift > 0.15 ? 0.2 : 0.12), boxed)
      const pose = this.cangPose(a, e, f, k)
      list.push({ key, draw: () => this.drawActor(a, pose) })
      // 坐好了：爪子单独一层，画在面前那张桌子之后（搭在桌面上），笔记本之前
      if (k >= 0.5 && isSitPose(poseOf(pose.act, pose.face, pose.carry, pose.t, pose.now, false, true, pose.still).pose)) {
        const desk = frontOf(a, boxed)
        list.push({ key: desk ? desk.key + 0.004 : key + 0.001, draw: () => drawCangPaws(this.ctx, pose) })
      }
    }
    list.sort((p, q) => p.key - q.key)
    for (const d of list) d.draw()

    this.drawLighting(f)
    this.drawWorldFx(f)
    if (f.drag) this.drawDropHints(f)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    this.drawBubbles(f)
  }

  /** 只有室内：工作室底色 + 楼板（侧边一圈厚度）+ 楼板下的模糊落影 */
  private drawGround(L: Light) {
    const { ctx } = this
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = STUDIO_BG; ctx.fillRect(0, 0, this.canvas.width, this.canvas.height)
    ctx.restore()
    const T = 0.16 // 楼板厚度（格）
    const { x0, y0, x1, y1 } = { x0: BUILDING.x0 - 0.12, y0: BUILDING.y0 - 0.12, x1: BUILDING.x1 + 0.12, y1: BUILDING.y1 + 0.12 }
    const slab = () => {
      const a = iso(x0, y1, 0), b = iso(x1, y1, 0), c = iso(x1, y0, 0)
      const p = [iso(x0, y0, 0), c, iso(x1, y0, -T), iso(x1, y1, -T), iso(x0, y1, -T), a]
      ctx.beginPath(); p.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.lineTo(b.x, b.y); ctx.closePath()
    }
    // 落影：28px（屏幕）模糊，偏向光的反方向
    ctx.save()
    ctx.shadowColor = `rgba(20,20,20,${0.10 + 0.04 * (1 - L.lamps)})`
    ctx.shadowBlur = 28 * this.dpr
    ctx.shadowOffsetX = 6 * this.dpr; ctx.shadowOffsetY = 14 * this.dpr
    slab(); ctx.fillStyle = '#F2F2EF'; ctx.fill()
    ctx.restore()
    // 两个朝外的侧面
    quad(ctx, [[x0, y1, 0], [x1, y1, 0], [x1, y1, -T], [x0, y1, -T]], '#ECECE8')
    quad(ctx, [[x1, y0, 0], [x1, y1, 0], [x1, y1, -T], [x1, y0, -T]], '#E2E2DE')
    groundPath(ctx, x0, y0, x1, y1, 0.0); ctx.fillStyle = '#F6F6F3'; ctx.fill()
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
          ctx.fillStyle = 'rgba(120,90,60,.12)'
          ctx.fillRect(0, y, W, 1.2)
          for (let x = (j * 57) % 160; x < W; x += 160) ctx.fillRect(x, y, 1.2, 22)
        }
      } else if (r.floor === 'tile') {
        ctx.strokeStyle = c2; ctx.lineWidth = 1.4
        for (let x = 0; x <= W; x += 50) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke() }
        for (let y = 0; y <= H; y += 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke() }
      } else {
        ctx.fillStyle = c2
        for (let y = 0; y < H; y += 10) for (let x = (y / 10) % 2 ? 5 : 0; x < W; x += 10) ctx.fillRect(x, y, 1.5, 1.5)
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
    // 软投影：半径 ≈（物体半径 × 1.25 + 0.25 格）× 1.5 的径向渐变，偏向光的反方向
    const blob = (cx: number, cy: number, rx: number, ry: number, h: number, alpha: number) => {
      const ox = cx + S.dx * h * 0.3, oy = cy + S.dy * h * 0.3
      const p = iso(ox, oy, 0.06)
      const r = (Math.max(rx, ry) * 1.25 + 0.25) * 1.5 * HW
      ctx.save()
      ctx.translate(p.x, p.y); ctx.scale(1, HH / HW)
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r)
      g.addColorStop(0, `rgba(28,28,26,${alpha})`); g.addColorStop(0.45, `rgba(28,28,26,${alpha * 0.55})`); g.addColorStop(1, 'rgba(28,28,26,0)')
      ctx.fillStyle = g
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill()
      ctx.restore()
    }
    for (const it of ITEMS) {
      if (it.floor || !it.shadow) continue
      const w = it.x1 - it.x0, d = it.y1 - it.y0
      blob((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2, w / 2, d / 2, it.top - it.h, S.alpha * 0.9 * it.shadow)
    }
    for (const a of f.director.actors.values()) if (a.visible) blob(a.x, a.y, 0.16, 0.14, 0.4, (S.alpha * 1.6) / (1 + a.lift * (a.dragging ? 3 : 0.5)))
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
        quad(ctx, [[0.01, w.y0, 0], [0.01, w.y1, 0], [0.01, w.y1, 0.07], [0.01, w.y0, 0.07]], BASEBOARD)
      } else {
        quad(ctx, [[w.x0, 0, 0], [w.x1, 0, 0], [w.x1, 0, w.h], [w.x0, 0, w.h]], WALL_IN)
        quad(ctx, [[w.x0 - t, -t, w.h], [w.x1, -t, w.h], [w.x1, 0, w.h], [w.x0, 0, w.h]], WALL_TOP)
        quad(ctx, [[w.x0, 0.01, 0], [w.x1, 0.01, 0], [w.x1, 0.01, 0.07], [w.x0, 0.01, 0.07]], BASEBOARD)
      }
      for (const [a, b] of w.windows ?? []) {
        ctx.save()
        if (w.x0 === w.x1) wallPlane(ctx, base, 'y', 0.012, b, 1.15)
        else wallPlane(ctx, base, 'x', a, 0.012, 1.15)
        const W = (b - a) * 100, H = 68
        const g = ctx.createLinearGradient(0, 0, 0, H)
        g.addColorStop(0, L.sky[0]); g.addColorStop(1, L.sky[1])
        ctx.fillStyle = '#FFFFFF'; ctx.fillRect(-4, -4, W + 8, H + 8)
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
        ctx.fillStyle = 'rgba(255,255,255,.35)'
        ctx.beginPath(); ctx.moveTo(W * 0.15, 0); ctx.lineTo(W * 0.4, 0); ctx.lineTo(W * 0.1, H); ctx.lineTo(0, H); ctx.lineTo(0, H * 0.4); ctx.closePath(); ctx.fill()
        ctx.fillStyle = '#FFFFFF'; ctx.fillRect(W / 2 - 1.5, 0, 3, H); ctx.fillRect(0, H * 0.45, W, 3)
        ctx.fillStyle = LINE; ctx.fillRect(-6, H + 4, W + 12, 5)
        ctx.restore()
      }
    }
    this.drawWhiteboard(f)
    this.drawChalkboard(f)
    this.drawFrames(f)
    this.drawPaintings()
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
    ctx.fillStyle = f.hover === 'board' ? '#C9C9C5' : '#DADAD6'; rr(ctx, -4, -4, W + 8, H + 8, 3); ctx.fill()
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = '#D6D6D2'; ctx.fillRect(W * 0.1, H + 3, W * 0.8, 4)
    ctx.fillStyle = '#8E8E8E'; ctx.fillRect(W * 0.75, H + 1, 14, 3)
    ctx.fillStyle = '#C9C9C9'; ctx.fillRect(W * 0.8, H + 1, 14, 3)
    ctx.font = '600 12px "PingFang SC","Microsoft YaHei",sans-serif'
    ctx.fillStyle = INK
    ctx.textBaseline = 'top'
    if (!task) {
      ctx.fillText('任务白板', 10, 8)
      ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.fillStyle = INK_2
      ctx.fillText('点老板桌下达任务，经理会在这里写下拆解出的步骤', 10, 30)
    } else {
      ctx.fillText(clip(ctx, `任务：${task.title}`, W - 20), 10, 6)
      ctx.font = '10.5px "PingFang SC","Microsoft YaHei",sans-serif'
      task.steps.forEach((s, i) => {
        const col = i < 4 ? 0 : 1
        const x = 10 + col * (W / 2), y = 24 + (i % 4) * 18.5
        const tone = s.status === 'done' ? TONE.done : s.status === 'failed' ? TONE.fail : s.status === 'waiting_approval' ? TONE.wait : s.status === 'running' ? TONE.work : s.status === 'skipped' || s.status === 'canceled' ? '#B5B5B2' : '#D6D6D2'
        ctx.fillStyle = tone; ctx.beginPath(); ctx.arc(x + 4, y + 6, 3.6, 0, Math.PI * 2); ctx.fill()
        const name = f.employees.find((e) => e.id === s.expert)?.name ?? s.expert
        ctx.fillStyle = INK
        ctx.fillText(clip(ctx, `${i + 1}. ${s.title}`, W / 2 - 92), x + 12, y)
        ctx.fillStyle = INK_2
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
    ctx.fillStyle = f.hover === 'chalk' ? '#C9C9C5' : '#DADAD6'; rr(ctx, -4, -4, W + 8, H + 8, 3); ctx.fill()
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = INK
    ctx.font = '600 12px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.textBaseline = 'top'
    ctx.fillText('今日', 10, 7)
    const t = f.state.today
    ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif'
    const rows: [string, string][] = [['积分', t.credits ? String(t.credits) : '0（暂不计）'], ['自用 API', `${t.ownCalls} 次`], ['云端', `${t.cloudCalls} 次`], ['产出', `${t.outputs} 件`]]
    rows.forEach(([k, v], i) => { ctx.fillStyle = INK_2; ctx.fillText(k, 10 + (i % 2) * 92, 26 + Math.floor(i / 2) * 22); ctx.fillStyle = INK; ctx.fillText(v, 10 + (i % 2) * 92 + 38, 26 + Math.floor(i / 2) * 22) })
    ctx.fillStyle = '#C9C9C9'; ctx.fillRect(W - 26, H + 1, 14, 3)
    ctx.restore()
    this.wallHit('chalk', 'y', 0.015, C.gy, C.top, C.w, C.h)
  }

  /** 成果墙：交付的成果上墙（画的是当前任务的产出，得和点画框时取的数一致） */
  private drawFrames(f: Frame) {
    const { ctx, base } = this
    const outs = wallOutputs(f.state.outputs, f.state.activeTaskId)
    FRAMES.forEach((fr, i) => {
      const o = outs[i]
      ctx.save()
      wallPlane(ctx, base, 'x', fr.gx, 0.015, fr.top)
      const W = fr.w * 100, H = fr.h * 100
      // 白板浅灰框；成果缩略图一律灰度
      ctx.fillStyle = f.hover === `gallery:${i + 1}` ? '#C9C9C5' : '#DADAD6'; ctx.fillRect(-3, -3, W + 6, H + 6)
      if (o) {
        const g = ctx.createLinearGradient(0, 0, W, H)
        const [c1, c2] = OUT_COL[o.kind] ?? OUT_COL.file
        g.addColorStop(0, c1); g.addColorStop(1, c2)
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
        ctx.fillStyle = INK
        ctx.font = '600 9px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.textBaseline = 'middle'
        ctx.fillText(clip(ctx, o.name, W - 8), 4, H / 2)
      } else { ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, W, H) }
      ctx.restore()
      if (o) this.wallHit(`gallery:${i + 1}`, 'x', fr.gx, 0.015, fr.top, fr.w, fr.h)
    })
    // 墙上的标题木牌
    this.drawPlaque('成果墙 · 交付的成果', 'x', -0.04, 11.9, false, 1.38, undefined, 16)
  }

  /** 挂画（只是装饰） */
  private drawPaintings() {
    const { ctx, base } = this
    for (const pt of PAINTINGS) {
      ctx.save()
      wallPlane(ctx, base, pt.axis, pt.gx, pt.gy, pt.top)
      const W = pt.w * 100, H = pt.h * 100
      ctx.fillStyle = 'rgba(20,20,20,.06)'; ctx.fillRect(-2, 1, W + 6, H + 6)
      ctx.fillStyle = '#D9C7AE'; ctx.fillRect(-3, -3, W + 6, H + 6)
      ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, W, H)
      const m = 7, iw = W - m * 2, ih = H - m * 2
      ctx.save(); ctx.translate(m, m); ctx.beginPath(); ctx.rect(0, 0, iw, ih); ctx.clip()
      ctx.fillStyle = '#F1EDE6'; ctx.fillRect(0, 0, iw, ih)
      if (pt.v === 0) {
        ctx.fillStyle = '#A9B5A3'; ctx.beginPath(); ctx.arc(iw * 0.38, ih * 0.55, ih * 0.32, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#CFCFCB'; ctx.fillRect(iw * 0.55, ih * 0.2, iw * 0.28, ih * 0.62)
      } else if (pt.v === 1) {
        ctx.fillStyle = '#E2D6C3'; ctx.beginPath(); ctx.moveTo(0, ih); ctx.quadraticCurveTo(iw * 0.4, ih * 0.2, iw, ih * 0.7); ctx.lineTo(iw, ih); ctx.closePath(); ctx.fill()
        ctx.fillStyle = '#8E9C88'; ctx.beginPath(); ctx.moveTo(0, ih); ctx.quadraticCurveTo(iw * 0.6, ih * 0.5, iw, ih * 0.95); ctx.lineTo(iw, ih); ctx.closePath(); ctx.fill()
        ctx.fillStyle = '#C9C9C5'; ctx.beginPath(); ctx.arc(iw * 0.72, ih * 0.3, ih * 0.13, 0, Math.PI * 2); ctx.fill()
      } else {
        ctx.fillStyle = '#C9C9C5'; ctx.fillRect(iw * 0.12, ih * 0.18, iw * 0.3, ih * 0.64)
        ctx.fillStyle = '#A9B5A3'; ctx.fillRect(iw * 0.48, ih * 0.38, iw * 0.4, ih * 0.44)
        ctx.strokeStyle = '#8E8E8E'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(iw * 0.1, ih * 0.9); ctx.lineTo(iw * 0.9, ih * 0.9); ctx.stroke()
      }
      ctx.restore()
      ctx.restore()
    }
  }

  private plaqueLen(text: string, px = 22) {
    this.ctx.font = `700 ${px}px "PingFang SC","Microsoft YaHei",sans-serif`
    return (this.ctx.measureText(text).width + px * 1.45) / 100
  }

  /**
   * 墙上的白底灰字牌。a0 = 牌子沿墙方向的最小坐标（axis='x' 是 gx，axis='y' 是 gy），top = 牌子上沿高度。
   * part 只画牌子的一段（按宽度比例），给深度排序切片用。
   */
  private drawPlaque(text: string, axis: 'x' | 'y', line: number, a0: number, hl: boolean, top = GLASS_TOP, part?: [number, number], px = 22) {
    const { ctx, base } = this
    const tw = this.plaqueLen(text, px) * 100, th = Math.round(px * 1.55), r = Math.round(px * 0.36)
    ctx.save()
    // axis='y' 的墙面本地 x 朝 -gy 读，原点在牌子 gy 最大的一端
    if (axis === 'x') wallPlane(ctx, base, 'x', a0, line + 0.06, top)
    else wallPlane(ctx, base, 'y', line + 0.06, a0 + tw / 100, top)
    if (part) { ctx.beginPath(); ctx.rect(tw * part[0] - 0.5, -4, tw * (part[1] - part[0]) + 1, th + 10); ctx.clip() }
    ctx.font = `700 ${px}px "PingFang SC","Microsoft YaHei",sans-serif`
    // 房间牌：白底灰字
    ctx.fillStyle = 'rgba(20,20,20,.07)'; rr(ctx, 1, 3, tw, th, r); ctx.fill()
    ctx.fillStyle = '#FFFFFF'; rr(ctx, 0, 0, tw, th, r); ctx.fill()
    ctx.strokeStyle = hl ? '#C9C9C5' : LINE; ctx.lineWidth = 1.5; rr(ctx, 0, 0, tw, th, r); ctx.stroke()
    ctx.fillStyle = hl ? INK : INK_2; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; ctx.fillText(text, tw / 2, th / 2 + 1)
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
      const tint = w.kind === 'glass' ? 'rgba(226,230,232,.30)' : 'rgba(226,230,232,.18)'
      if (along) {
        const y = p.y0
        quad(ctx, [[p.x0, y, g0], [p.x1, y, g0], [p.x1, y, g1], [p.x0, y, g1]], tint)
        quad(ctx, [[p.x0, y - 0.02, g1], [p.x1, y - 0.02, g1], [p.x1, y + 0.03, g1 + 0.035], [p.x0, y + 0.03, g1 + 0.035]], '#DADAD6')
        for (let k = Math.ceil(p.x0); k <= p.x1; k++) if (k - p.x0 > 0.05 && p.x1 - k > 0.05) quad(ctx, [[k - 0.015, y + 0.02, g0], [k + 0.015, y + 0.02, g0], [k + 0.015, y + 0.02, g1], [k - 0.015, y + 0.02, g1]], '#E2E2DE')
        if (p.x1 === w.x1 || p.x0 === w.x0) for (const k of [p.x0 === w.x0 ? p.x0 : null, p.x1 === w.x1 ? p.x1 : null]) if (k !== null) quad(ctx, [[k - 0.02, y + 0.03, g0], [k + 0.02, y + 0.03, g0], [k + 0.02, y + 0.03, g1], [k - 0.02, y + 0.03, g1]], '#D6D6D2')
        // 玻璃反光
        ctx.save(); ctx.globalAlpha = 0.5
        quad(ctx, [[p.x0 + 0.1, y, g0 + 0.1], [p.x0 + 0.25, y, g0 + 0.1], [p.x0 + 0.45, y, g1 - 0.05], [p.x0 + 0.3, y, g1 - 0.05]], 'rgba(255,255,255,.35)')
        ctx.restore()
      } else {
        const x = p.x0
        quad(ctx, [[x, p.y0, g0], [x, p.y1, g0], [x, p.y1, g1], [x, p.y0, g1]], tint)
        quad(ctx, [[x - 0.02, p.y0, g1], [x + 0.03, p.y0, g1 + 0.035], [x + 0.03, p.y1, g1 + 0.035], [x - 0.02, p.y1, g1]], '#DADAD6')
        for (let k = Math.ceil(p.y0); k <= p.y1; k++) if (k - p.y0 > 0.05 && p.y1 - k > 0.05) quad(ctx, [[x + 0.02, k - 0.015, g0], [x + 0.02, k + 0.015, g0], [x + 0.02, k + 0.015, g1], [x + 0.02, k - 0.015, g1]], '#E2E2DE')
        for (const k of [p.y0 === w.y0 ? p.y0 : null, p.y1 === w.y1 ? p.y1 : null]) if (k !== null) quad(ctx, [[x + 0.03, k - 0.02, g0], [x + 0.03, k + 0.02, g0], [x + 0.03, k + 0.02, g1], [x + 0.03, k - 0.02, g1]], '#D6D6D2')
      }
    }
  }

  private drawItem(it: Item, f: Frame) {
    const { ctx } = this
    const hov = it.hit && f.hover === it.hit
    const poke = it.hit ? f.pokes.get(it.hit) : undefined
    const age = poke ? (f.now - poke) / 1000 : 99
    ctx.save()
    if (!f.reduced && age < 0.8 && (it.hit === 'plant' || it.hit === 'tree')) {
      // 植物被点：晃两下
      const p = iso((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2)
      ctx.translate(p.x, p.y); ctx.transform(1, 0, Math.sin(age * 22) * 0.12 * (1 - age / 0.8), 1, 0, 0); ctx.translate(-p.x, -p.y)
    }
    if (hov) ctx.filter = 'drop-shadow(0 0 2px rgba(17,17,17,.35))'
    drawSprite(ctx, it.key, it.gx, it.gy, it.h, it.scale, 1, it.tint)
    ctx.restore()
    if (it.light === 'screen') {
      // 显示器亮屏：主人在工位上工作时亮，蓝光
      const working = it.owner && f.director.actors.get(it.owner)?.act === 'type'
      if (working || (it.owner === 'boss' && f.light.lamps > 0.5)) {
        ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = 0.35 + (f.reduced ? 0 : Math.sin(f.now / 160) * 0.08)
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

  /** 每张桌上的小盆栽（白盆 + 灰绿叶） */
  private drawOrnament(gx: number, gy: number) {
    const h = 0.384
    box(this.ctx, gx, gy, gx + 0.07, gy + 0.07, h, h + 0.07, '#F4F4F2')
    box(this.ctx, gx + 0.015, gy + 0.015, gx + 0.055, gy + 0.055, h + 0.07, h + 0.11, '#8E9C88')
  }

  private drawInbox(f: Frame) {
    const { ctx } = this
    const n = f.state.inbox.filter((i) => i.type === 'approval' && i.state === 'pending').length
    box(ctx, 2.7, 8.62, 2.95, 8.8, 0.384, 0.43, '#D6D6D2')
    box(ctx, 2.72, 8.64, 2.93, 8.78, 0.43, 0.43 + 0.015 * Math.min(n + 1, 4), '#FFFFFF')
    const p = toView(this.cam, iso(2.82, 8.7, 0.45))
    const s = this.cam.zoom
    this.hits.push({ id: 'inbox', x: p.x - 26 * s, y: p.y - 26 * s, w: 52 * s, h: 40 * s })
    if (n) {
      const q = iso(2.82, 8.7, 0.62)
      ctx.save()
      ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke()
      ctx.fillStyle = '#fff'; ctx.font = '700 12px "PingFang SC",sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(n), q.x, q.y + 0.5)
      ctx.restore()
    }
  }

  private cangPose(a: Actor, e: Employee, f: Frame, sit: number): CangPose {
    const rising = this.seating.rising(a.id)
    return {
      gx: a.x, gy: a.y, lift: this.visLift(a), dir: a.dir,
      // 起身那一下还在座位上：别迈腿
      act: rising ? 'stand' : a.flash && !a.path.length ? a.flash.act : a.act, t: (f.now - a.actAt) / 1000, face: a.face, prop: e.prop, carry: a.prop,
      now: f.now, highlight: f.hover === `actor:${a.id}` || f.selected === a.id, ghost: a.dragging, sit, still: f.reduced,
    }
  }

  private drawActor(a: Actor, pose: CangPose) {
    drawCang(this.ctx, pose)
    const p = toView(this.cam, iso(a.x, a.y, this.headLift(a)))
    const s = this.cam.zoom
    this.hits.push({ id: `actor:${a.id}`, x: p.x - 0.42 * HW * s, y: p.y - (CANG_H * 0.9) * VV * s, w: 0.84 * HW * s, h: (CANG_H * 0.9 + 0.08) * VV * s })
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
    for (const [x, y] of CEILING_LIGHTS) glow(x, y, 0, 3.4, [255, 255, 250], 0.55 * lamps)
    for (const it of ITEMS) {
      if (it.light === 'lamp' && !(it.hit && f.lampsOff.has(it.hit))) glow((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2, 0, 1.6, [255, 255, 248], 0.5 * lamps)
      if (it.light === 'screen') {
        const on = it.owner && f.director.actors.get(it.owner)?.act === 'type'
        if (on || (it.owner === 'boss' && lamps > 0.5)) glow(it.x0, it.y0, 0.4, 1.1, [240, 244, 250], 0.4 * lamps)
      }
    }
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
      for (const it of ITEMS) if (it.light === 'lamp' && !(it.hit && f.lampsOff.has(it.hit))) halo((it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2, it.top - 0.08, 34, `rgba(255,255,250,${0.35 * lamps})`)
      ctx.restore()
    }
  }

  private drawWorldFx(f: Frame) {
    const { ctx } = this
    for (const a of f.director.actors.values()) {
      if (!a.visible) continue
      const head = iso(a.x, a.y, this.headLift(a) + BUDDY_TOP + 0.12)
      const act = a.flash?.act ?? a.act
      if (act === 'nap') {
        // 减少动画：Zz 定住不飘（状态仍然看得见）
        ctx.save(); ctx.fillStyle = '#8E8E8E'; ctx.font = '600 14px sans-serif'
        for (let i = 0; i < 3; i++) { const t = f.reduced ? 0.15 + i * 0.3 : ((f.now / 1400 + i / 3) % 1); ctx.globalAlpha = 1 - t; ctx.fillText('z', head.x + 10 + t * 16, head.y - t * 30) }
        ctx.restore()
      }
      if (act === 'think') { ctx.save(); ctx.fillStyle = '#C9C9C9'; const bob = f.reduced ? 0 : Math.sin(f.now / 200) * 2; [[10, -4, 3], [18, -14, 4], [28, -28, 5.5]].forEach(([dx, dy, r]) => { ctx.beginPath(); ctx.arc(head.x + dx, head.y + dy - bob, r, 0, Math.PI * 2); ctx.fill() }); ctx.restore() }
      if (!f.reduced && a.fxAt && f.now - a.fxAt < 2600) confetti(ctx, head, (f.now - a.fxAt) / 1000, a.id)
    }
    // 咖啡机出咖啡：冒热气
    const cup = f.pokes.get('coffee')
    if (cup && f.now - cup < 3000) {
      const p = iso(8.8, 0.24, 0.7)
      ctx.save(); ctx.strokeStyle = 'rgba(160,160,160,.7)'; ctx.lineWidth = 2
      for (let i = 0; i < 3; i++) { const t = f.reduced ? 0.2 + i * 0.25 : ((f.now - cup) / 900 + i / 3) % 1; ctx.globalAlpha = 1 - t; ctx.beginPath(); ctx.moveTo(p.x - 6 + i * 6, p.y - t * 26); ctx.quadraticCurveTo(p.x - 2 + i * 6, p.y - 8 - t * 26, p.x - 6 + i * 6, p.y - 16 - t * 26); ctx.stroke() }
      ctx.restore()
    }
  }

  private drawDropHints(f: Frame) {
    const { ctx } = this
    const h = f.drag?.hint
    const zone = (x0: number, y0: number, x1: number, y1: number, on: boolean, ok: boolean) => {
      groundPath(ctx, x0, y0, x1, y1, 0.07)
      ctx.fillStyle = on ? (ok ? 'rgba(17,17,17,.10)' : 'rgba(229,72,77,.10)') : 'rgba(17,17,17,.04)'
      ctx.fill()
      ctx.strokeStyle = on ? (ok ? 'rgba(17,17,17,.75)' : 'rgba(229,72,77,.8)') : 'rgba(17,17,17,.22)'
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
      if (!a.visible || f.muted === a.id) continue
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
    if (z < 0.2) {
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
    const FONT = '"PingFang SC","Microsoft YaHei",sans-serif'
    for (const it of items) {
      const open = it.hover || !it.b.short || !!it.b.bang
      const font = `${12 * k}px ${FONT}`
      const nameFont = `${11.5 * k}px ${FONT}`
      const pad = 9 * k, dot = 6 * k, gap = 6 * k
      ctx.font = nameFont
      const nw = open ? ctx.measureText(it.b.name).width + gap : 0
      ctx.font = font
      const text = open ? clip(ctx, it.b.text, 260 * k) : it.b.short!
      const tw = ctx.measureText(text).width
      const bang = it.b.bang ? 16 * k + gap : 0
      const bar = open && it.b.progress != null
      const w = pad * 2 + bang + dot + gap + nw + tw, h = (bar ? 30 : 24) * k
      let x = it.p.x - w / 2, y = it.p.y - h - 8 * k
      for (const r of placed) if (Math.abs(r.x + r.w / 2 - (x + w / 2)) < (r.w + w) / 2 && Math.abs(r.y - y) < h + 2) y = r.y - h - 4
      placed.push({ x, y, w, h })
      // 白卡（shadow-card：0.5px 描影 + 柔和投影，无描边）
      ctx.save()
      ctx.shadowColor = 'rgba(15,17,21,.10)'; ctx.shadowBlur = 12 * k; ctx.shadowOffsetY = 4 * k
      ctx.fillStyle = '#FFFFFF'
      rr(ctx, x, y, w, h, 10 * k); ctx.fill()
      ctx.restore()
      ctx.strokeStyle = 'rgba(15,17,21,.08)'; ctx.lineWidth = 0.5
      rr(ctx, x, y, w, h, 10 * k); ctx.stroke()
      ctx.fillStyle = '#FFFFFF'
      ctx.beginPath(); ctx.moveTo(it.p.x - 5 * k, y + h - 0.5); ctx.lineTo(it.p.x, Math.min(it.p.y - 2, y + h + 6 * k)); ctx.lineTo(it.p.x + 5 * k, y + h - 0.5); ctx.closePath(); ctx.fill()
      const cy = y + (bar ? 12.5 : 12) * k
      let cx = x + pad
      if (it.b.bang) {
        const pulse = f.reduced ? 0 : Math.sin(f.now / 180) * 0.8
        ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(cx + 8 * k, cy, 8 * k + pulse, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#fff'; ctx.font = `700 ${11 * k}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(it.b.bang.label, cx + 8 * k, cy + 0.5); ctx.textAlign = 'left'
        cx += bang
      }
      ctx.fillStyle = TONE[it.b.tone]; ctx.beginPath(); ctx.arc(cx + dot / 2, cy, dot / 2, 0, Math.PI * 2); ctx.fill()
      cx += dot + gap
      ctx.textBaseline = 'middle'
      if (open) { ctx.fillStyle = '#6E7178'; ctx.font = nameFont; ctx.fillText(it.b.name, cx, cy + 0.5); cx += nw }
      ctx.fillStyle = it.b.tone === 'fail' ? TONE.fail : '#0B0B0C'; ctx.font = font
      ctx.fillText(text, cx, cy + 0.5)
      if (bar) {
        const bx = x + pad, bw = w - pad * 2, by = y + h - 7 * k
        ctx.fillStyle = '#EEEFF2'; rr(ctx, bx, by, bw, 2 * k, 1 * k); ctx.fill()
        ctx.fillStyle = INK; rr(ctx, bx, by, Math.max(2 * k, bw * (it.b.progress ?? 0)), 2 * k, 1 * k); ctx.fill()
      }
      if (it.b.bang) this.hits.push({ id: `approval:${it.b.bang.approvalId}`, x, y, w, h })
      else this.hits.push({ id: `actor:${it.a.id}`, x, y, w, h })
    }
  }

}

const GLASS_TOP = 1.02
/** 工作室底色（深色主题也不反色） */
export const STUDIO_BG = '#FAFAF8'

/** 成果缩略图：灰度（不同类型只差深浅） */
const OUT_COL: Record<string, [string, string]> = {
  card: ['#E4E4E1', '#F4F4F2'], text: ['#ECECE9', '#F8F8F6'], image: ['#D6D6D2', '#EFEFEC'], video: ['#CFCFCB', '#E9E9E6'], audio: ['#DEDEDA', '#F2F2EF'], file: ['#E8E8E5', '#F6F6F4'],
}

/** 家具的深度：占地框中心的 gx+gy；放在桌面上的东西（h>0）排在它下面那张桌子之后 */
function depthOf(it: Item) {
  const c = (it.x0 + it.x1) / 2 + (it.y0 + it.y1) / 2
  if (it.h <= 0) return c
  const cx = (it.x0 + it.x1) / 2, cy = (it.y0 + it.y1) / 2
  const under = ITEMS.filter((u) => !u.floor && u.h <= 0 && cx >= u.x0 && cx <= u.x1 && cy >= u.y0 && cy <= u.y1)
  return Math.max(c + 0.05, ...under.map((u) => (u.x0 + u.x1) / 2 + (u.y0 + u.y1) / 2 + 0.02))
}
const ITEM_KEY = new Map(ITEMS.map((it) => [it, depthOf(it)]))

/** 两个框在屏幕上大致会不会重叠（立牌按 ±0.45 格宽、CANG_H 高估） */
function screenNear(ax: number, ay: number, b: Box) {
  const sx = ax - ay, bx0 = b.x0 - b.y1, bx1 = b.x1 - b.y0
  if (sx + 0.5 < bx0 || sx - 0.5 > bx1) return false
  const footY = (ax + ay) * HH, topY = footY - CANG_H * VV
  const by0 = (b.x0 + b.y0) * HH - b.top * VV, by1 = (b.x1 + b.y1) * HH
  return !(footY < by0 || topY > by1)
}

/**
 * 仓仓的深度：先按脚下 gx+gy，再和屏幕上会重叠的家具 / 墙逐个做分离轴判断——
 * 整个人在框的 +gx 或 +gy 一侧 → 必须画在它之后；在 -gx 或 -gy 一侧 → 必须画在它之前。
 * 这样走过桌前不会被桌子盖住，走过桌后也不会压到桌面上。
 */
function actorKey(x: number, y: number, base: number, boxed: Drawable[]) {
  let lo = -Infinity, hi = Infinity
  for (const d of boxed) {
    const b = d.box!
    if (!screenNear(x, y, b)) continue
    // 人正坐进 / 离开这把椅子：椅子算在身后（椅背被身子挡住），不让椅子从身上穿过去
    if (d.seat && x > b.x0 - 0.14 && x < b.x1 + 0.14 && y > b.y0 - 0.14 && y < b.y1 + 0.14) { lo = Math.max(lo, d.key); continue }
    const front = x - FOOT_R >= b.x1 - 0.02 || y - FOOT_R >= b.y1 - 0.02
    const behind = x + FOOT_R <= b.x0 + 0.02 || y + FOOT_R <= b.y0 + 0.02
    if (front && !behind) lo = Math.max(lo, d.key)
    else if (behind && !front) hi = Math.min(hi, d.key)
  }
  if (lo < hi) return Math.min(hi - 0.001, Math.max(lo + 0.001, base))
  return lo > -Infinity ? lo + 0.001 : base
}

/** 坐着的人面前那张桌子（朝向一侧 0.7 格内、和人对齐的家具；不含桌上的小物件） */
function frontOf(a: Actor, boxed: Drawable[]) {
  let best: Drawable | null = null
  for (const d of boxed) {
    const b = d.box!
    if (d.onTop || b.top < 0.3 || b.top > 0.9) continue
    const ok = a.dir === 1 ? b.y0 >= a.y - 0.05 && b.y0 - a.y < 0.7 && b.x0 < a.x + 0.2 && b.x1 > a.x - 0.2
      : a.dir === 0 ? b.x0 >= a.x - 0.05 && b.x0 - a.x < 0.7 && b.y0 < a.y + 0.2 && b.y1 > a.y - 0.2 : false
    if (ok && (!best || d.key > best.key)) best = d
  }
  return best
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
  const cols = ['#C9C9C9', '#8E8E8E', '#E0E0DD', '#B5B5B2', '#6B6B6B']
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
