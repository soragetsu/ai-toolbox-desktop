/**
 * 成人版等距投影。参数取自 Kenney Furniture Kit 的等距渲染图（45° 俯角，由 OBJ 拟合，见 scripts/office-sprites.py），
 * 地板、墙、角色都用同一套投影，才能和家具图对得上。世界坐标单位 = Kenney 的 1 格。
 * gx 向屏幕右下，gy 向屏幕左下，h 向上。
 */
export const HW = 103.57 // 每格半宽（px，缩放 1）
export const HH = 73.23 // 每格半高
export const VV = 103.57 // 每单位高度
export const SPRITE_K = 146.47 // 家具图每单位像素

export type Pt = { x: number; y: number }

export const iso = (gx: number, gy: number, h = 0): Pt => ({ x: (gx - gy) * HW, y: (gx + gy) * HH - h * VV })
/** 屏幕（缩放 1 的世界像素）→ 地面坐标 */
export const unIso = (sx: number, sy: number): Pt => {
  const a = sx / HW, b = sy / HH
  return { x: (a + b) / 2, y: (b - a) / 2 }
}

export interface Camera { x: number; y: number; zoom: number; w: number; h: number }
export const toView = (c: Camera, p: Pt): Pt => ({ x: (p.x - c.x) * c.zoom + c.w / 2, y: (p.y - c.y) * c.zoom + c.h / 2 })
export const fromView = (c: Camera, p: Pt): Pt => ({ x: (p.x - c.w / 2) / c.zoom + c.x, y: (p.y - c.h / 2) / c.zoom + c.y })
export const worldToView = (c: Camera, gx: number, gy: number, h = 0) => toView(c, iso(gx, gy, h))
export const viewToGround = (c: Camera, vx: number, vy: number) => { const p = fromView(c, { x: vx, y: vy }); return unIso(p.x, p.y) }

/** 在 ctx 上铺一条地面四边形路径 */
export function groundPath(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, h = 0) {
  const a = iso(x0, y0, h), b = iso(x1, y0, h), c = iso(x1, y1, h), d = iso(x0, y1, h)
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.closePath()
}

/**
 * 把 ctx 的坐标系切到一面墙的平面上：本地 1px = 1/100 格，x 沿墙（向屏幕右侧读），y 向下。
 * axis='x'：墙沿 gx（立在 gy=常数 上，朝 +gy）；axis='y'：墙沿 gy（立在 gx=常数 上，朝 +gx，读向 -gy）。
 * (gx, gy, top) 是墙面上本地原点（左上角）所在的位置。调用前后自己 save / restore。
 */
export function wallPlane(ctx: CanvasRenderingContext2D, base: DOMMatrix, axis: 'x' | 'y', gx: number, gy: number, top: number) {
  const o = iso(gx, gy, top)
  const u = axis === 'x' ? { x: HW / 100, y: HH / 100 } : { x: HW / 100, y: -HH / 100 }
  const m = base.multiply(new DOMMatrix([u.x, u.y, 0, VV / 100, o.x, o.y]))
  ctx.setTransform(m)
}

/** 地面平面（本地 1px = 1/100 格，x 沿 gx，y 沿 gy） */
export function floorPlane(ctx: CanvasRenderingContext2D, base: DOMMatrix, gx: number, gy: number, h = 0) {
  const o = iso(gx, gy, h)
  ctx.setTransform(base.multiply(new DOMMatrix([HW / 100, HH / 100, -HW / 100, HH / 100, o.x, o.y])))
}
