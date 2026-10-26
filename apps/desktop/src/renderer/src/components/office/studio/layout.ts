/**
 * 成人版办公室布局：白色工作室里的一层办公室（房间 id、路点 id 与 OFFICE-DEMO-BRIEF §4 一致），家具全部是 Kenney 等距渲染图。
 * 坐标单位为格（gx 右下、gy 左下）。楼体 gx 0–16、gy 0–13；只有室内，楼板外是留白（WORLD 只当镜头边界）。
 */
import { EMPLOYEES, type Employee, type RoomId } from '@toolbox/office'
import { meta, type Tone } from './sprites'
import type { Dir, NavPoint } from '../shared/actors'

export interface Item {
  key: string
  /** 模型原点 */
  gx: number; gy: number; h: number
  /** 占地框 */
  x0: number; x1: number; y0: number; y1: number; top: number
  scale: number
  block: boolean
  /** 画在地面层（地毯） */
  floor: boolean
  /** 可点击的物件 id */
  hit?: string
  /** 光源：lamp=暖光，screen=显示器冷光 */
  light?: 'lamp' | 'screen' | 'ceiling'
  /** 属于哪个员工的工位（显示器亮不亮） */
  owner?: string
  /** 投影强度（0=不画） */
  shadow: number
  tint?: Tone
}

export interface Room { id: RoomId | 'hall'; name: string; x0: number; y0: number; x1: number; y1: number; floor: 'wood' | 'oak' | 'carpet' | 'tile'; plaque?: Plaque }
/**
 * 房间牌：贴在隔断玻璃上沿、朝工作区（+gy / +gx）那一面，紧挨门框，不跨门洞、不压家具。
 * line = 墙所在的 gy（axis='x'）或 gx（axis='y'）；from = 牌子贴门框的那一端；dir = 牌子从门框往哪边伸（世界坐标 +1 / -1）。
 */
export interface Plaque { axis: 'x' | 'y'; line: number; from: number; dir: 1 | -1 }
export interface Wall { x0: number; y0: number; x1: number; y1: number; h: number; kind: 'outer' | 'glass' | 'low'; windows?: [number, number][] }

export const BUILDING = { x0: 0, y0: 0, x1: 16, y1: 13 }
/** 镜头边界：楼板四周留一圈空白 */
export const WORLD = { x0: -4, y0: -4, x1: 20, y1: 17 }

export const ROOMS: Room[] = [
  { id: 'meeting', name: '会议室', x0: 0, y0: 0, x1: 7, y1: 5, floor: 'carpet', plaque: { axis: 'x', line: 5, from: 6.85, dir: 1 } },
  { id: 'pantry', name: '茶水间', x0: 7, y0: 0, x1: 11.5, y1: 5, floor: 'tile', plaque: { axis: 'x', line: 5, from: 9.85, dir: 1 } },
  { id: 'gallery', name: '成果墙', x0: 11.5, y0: 0, x1: 16, y1: 5, floor: 'oak', plaque: { axis: 'x', line: 5, from: 12.95, dir: -1 } },
  { id: 'boss', name: '老板室', x0: 0, y0: 5, x1: 5, y1: 13, floor: 'oak', plaque: { axis: 'y', line: 5, from: 7.25, dir: 1 } },
  { id: 'work', name: '工作区', x0: 5, y0: 5, x1: 16, y1: 13, floor: 'wood' },
]

/** 门洞（在这些区间里不画墙、可通行） */
const G = { meet: [5.6, 6.8], pantry: [8.6, 9.8], gallery: [13.0, 14.2], boss: [6.0, 7.2], pg: [2.0, 3.2] } as const

function segs(from: number, to: number, gaps: readonly (readonly [number, number])[]) {
  const out: [number, number][] = []
  let a = from
  for (const [g0, g1] of [...gaps].sort((p, q) => p[0] - q[0])) { if (g0 > a) out.push([a, g0]); a = g1 }
  if (a < to) out.push([a, to])
  return out
}
const wallsX = (gy: number, from: number, to: number, gaps: readonly (readonly [number, number])[], h: number, kind: Wall['kind'], windows?: [number, number][]) =>
  segs(from, to, gaps).map(([a, b]): Wall => ({ x0: a, y0: gy, x1: b, y1: gy, h, kind, windows: windows?.filter(([w0, w1]) => w0 >= a && w1 <= b) }))
const wallsY = (gx: number, from: number, to: number, gaps: readonly (readonly [number, number])[], h: number, kind: Wall['kind'], windows?: [number, number][]) =>
  segs(from, to, gaps).map(([a, b]): Wall => ({ x0: gx, y0: a, x1: gx, y1: b, h, kind, windows: windows?.filter(([w0, w1]) => w0 >= a && w1 <= b) }))

export const OUTER_H = 1.45
export const GLASS_H = 1.05
export const WALLS: Wall[] = [
  // 后墙（整高，带窗）
  ...wallsY(0, 0, 13, [], OUTER_H, 'outer', [[1.1, 2.3], [2.9, 4.1], [6.0, 7.4], [8.0, 9.4]]),
  ...wallsX(0, 0, 16, [], OUTER_H, 'outer', [[5.3, 6.6], [9.7, 11.1]]),
  // 前墙：剖切成矮墙 + 玻璃栏，看得见屋里（只有室内，不留通往外面的门）
  ...wallsX(13, 0, 16, [], 0.32, 'low'),
  ...wallsY(16, 0, 13, [], 0.32, 'low'),
  // 隔断：下半实墙 + 上半玻璃
  ...wallsX(5, 0, 16, [G.meet, G.pantry, G.gallery], GLASS_H, 'glass'),
  ...wallsY(5, 5, 13, [G.boss], GLASS_H, 'glass'),
  ...wallsY(7, 0, 5, [], GLASS_H, 'glass'),
  ...wallsY(11.5, 0, 5, [G.pg], GLASS_H, 'glass'),
]

/** 墙上的东西（画在墙面平面上） */
export const WHITEBOARD = { axis: 'x' as const, gx: 1.1, gy: 0.04, top: 1.22, w: 3.6, h: 0.82 }
export const CHALKBOARD = { axis: 'y' as const, gx: 0.04, gy: 12.2, top: 1.18, w: 1.9, h: 0.78 }
/** 成果墙相框：后墙 gy=0 上 2 行 × 4 个 */
export const FRAMES = Array.from({ length: 8 }, (_, i) => ({ axis: 'x' as const, gx: 11.9 + (i % 4) * 1.0, gy: 0.04, top: i < 4 ? 1.1 : 0.66, w: 0.78, h: 0.38 }))

/** 挂画：白卡纸 + 浅木框 + 灰 / 灰绿 / 米色抽象画（axis='y' 的墙从 gy 往 -gy 读） */
export const PAINTINGS = [
  { axis: 'y' as const, gx: 0.04, gy: 4.95, top: 1.3, w: 0.62, h: 0.5, v: 0 },
  { axis: 'y' as const, gx: 0.04, gy: 10.16, top: 1.28, w: 0.62, h: 0.46, v: 1 },
  { axis: 'x' as const, gx: 7.95, gy: 0.04, top: 1.34, w: 0.66, h: 0.42, v: 2 },
]

export const ITEMS: Item[] = []
/** 去色模式（见 sprites.ts toneOf）：不写就按素材名猜 */
const TINT = {
  chair: 'grey', boss: 'grey', rug: 'rug', rugGrey: 'rug', sofa: 'sofa', sofa2: 'sofa', bench: 'sofa',
} as const
/** 盆栽统一放大（BRIEF：8～10 盆，放大 1.35） */
const PLANT = 1.35
type PutOpt = Partial<Pick<Item, 'h' | 'scale' | 'hit' | 'light' | 'owner' | 'shadow' | 'tint'>> & { block?: boolean; floor?: boolean }
/** 以占地框左上角（最小 gx / gy）放一件家具 */
function put(key: string, x0: number, y0: number, o: PutOpt = {}) {
  const m = meta(key)
  const s = o.scale ?? (m.pack === 'nature' ? 1.4 : 1)
  const [bx0, bx1, bz0, bz1, top] = m.box
  const it: Item = {
    key, gx: x0 - bx0 * s, gy: y0 - bz0 * s, h: o.h ?? 0,
    x0, y0, x1: x0 + (bx1 - bx0) * s, y1: y0 + (bz1 - bz0) * s, top: top * s + (o.h ?? 0), scale: s,
    block: o.block ?? !o.floor, floor: !!o.floor, hit: o.hit, light: o.light, owner: o.owner, shadow: o.shadow ?? (o.floor ? 0 : 1), tint: o.tint,
  }
  ITEMS.push(it)
  return it
}
/** 以中心点放（树、植物） */
function putC(key: string, cx: number, cy: number, o: PutOpt = {}) {
  const m = meta(key)
  const s = o.scale ?? (m.pack === 'nature' ? 1.4 : 1)
  const [bx0, bx1, bz0, bz1] = m.box
  return put(key, cx - ((bx1 - bx0) * s) / 2, cy - ((bz1 - bz0) * s) / 2, o)
}

export const WP: Record<string, NavPoint> = {}
const wp = (id: string, x: number, y: number, face?: Dir, sit?: number) => { WP[id] = { x, y, face, sit } }

// ───── 工作区：内置工位保持不变，自建员工按注册表顺序追加 ─────
export const DESKS: Record<string, { x: number; y: number }> = {}
const deskPos: [number, number][] = [[7.0, 7.4], [8.9, 7.4], [10.8, 7.4], [12.7, 7.4], [7.95, 10.5], [9.85, 10.5], [11.75, 10.5], [13.65, 10.5], [7.0, 12.0], [8.9, 12.0], [10.8, 12.0], [12.7, 12.0]]
export function syncDesks(employees: Employee[]) {
  employees.forEach((e, i) => {
    if (DESKS[e.id]) return
    const id = e.id
    const [x, y] = deskPos[i] ?? [6.3 + ((i - deskPos.length) % 8) * 1.15, 12.55 + Math.floor((i - deskPos.length) / 8) * 0.2]
    if (i < deskPos.length) {
      put('desk_NW', x, y, { hit: `desk:${id}` })
      // 朝向（Kenney 视角 → 面向）：NW=-gy，NE=-gx，SE=+gx，SW=+gy。人坐在桌子 -gy 一侧面朝镜头，笔记本屏幕朝他（NW），矮，不挡脸
      put('laptop_NW', x + 0.24, y + 0.1, { h: 0.384, light: 'screen', owner: id, block: false, shadow: 0 })
      put('chairDesk_SW', x + 0.2, y - 0.42, { block: false, shadow: 0.7, tint: TINT.chair })
    }
    DESKS[id] = { x: x + 0.36, y: y - 0.25 }
    wp(`work.desk.${id}`, x + 0.36, y - 0.26, 1, i < deskPos.length ? 0.24 : undefined)
    wp(`work.desk.${id}.side`, x + 0.36, y - 0.75, 1)
  })
}
syncDesks(EMPLOYEES)
// 每张桌上的个人小摆件（颜色跟员工主色，由场景按员工画）
put('lampSquareTable_SE', 13.4, 7.42, { h: 0.384, light: 'lamp', block: false, shadow: 0 })
put('pottedPlant_SE', 6.0, 12.0, { hit: 'plant', scale: PLANT })
put('pottedPlant_SE', 15.2, 5.4, { hit: 'plant', scale: PLANT })
put('pottedPlant_SE', 15.3, 12.2, { hit: 'plant', scale: PLANT })
put('bookcaseClosedWide_SW', 14.2, 5.08)
put('cardboardBoxClosed_SE', 14.6, 9.4)
put('trashcan_SE', 13.6, 10.6)
put('loungeChair_SW', 14.2, 11.0)
put('sideTable_SE', 15.3, 10.2)
put('lampRoundFloor_SE', 15.4, 11.3, { light: 'lamp' })

// 老板门口排队（等审批站位，可排 3 人）
wp('boss.door', 5.7, 6.6, 2)
wp('boss.door.0', 5.7, 6.6, 2)
wp('boss.door.1', 5.75, 7.5, 2)
wp('boss.door.2', 5.8, 8.4, 2)
wp('boss.door.report', 4.4, 6.6, 2)

// ───── 老板室 ─────
put('rugRounded_SW', 1.1, 8.0, { floor: true, tint: TINT.rug })
put('desk_NW', 1.6, 8.5, { hit: 'bossDesk' })
put('desk_NW', 2.32, 8.5, { hit: 'bossDesk' })
put('computerScreen_NW', 1.95, 8.72, { h: 0.384, light: 'screen', owner: 'boss', block: false, shadow: 0 })
put('laptop_NW', 2.6, 8.62, { h: 0.384, block: false, shadow: 0 })
put('chairDesk_SW', 2.15, 7.95, { block: false, tint: TINT.boss })
put('bookcaseOpen_SE', 0.08, 5.3)
put('bookcaseOpen_SE', 0.08, 5.75)
put('pottedPlant_SE', 0.25, 12.4, { hit: 'plant', scale: PLANT })
put('loungeSofa_SE', 0.1, 10.3, { tint: TINT.sofa })
put('tableCoffee_SE', 0.85, 10.45)
put('lampRoundFloor_SE', 0.12, 11.5, { light: 'lamp', hit: 'lamp' })
put('coatRackStanding_SE', 4.4, 12.3)
wp('boss.desk', 2.3, 8.15, 1, 0.24)
wp('boss.inbox', 2.9, 9.3, 3)

// ───── 会议室 ─────
put('rugRectangle_SW', 1.2, 1.1, { floor: true, scale: 1.55, tint: TINT.rugGrey })
put('table_SW', 1.8, 2.05)
put('table_SW', 2.64, 2.05)
put('table_SW', 3.48, 2.05)
put('table_SW', 1.8, 2.5)
put('table_SW', 2.64, 2.5)
put('table_SW', 3.48, 2.5)
;[2.1, 2.95, 3.8].forEach((x, i) => {
  put('chairCushion_SW', x, 1.72, { block: false })
  wp(`meeting.seat.${i + 1}`, x + 0.1, 1.84, 1, 0.24)
  put('chairCushion_NW', x, 3.0, { block: false })
  wp(`meeting.seat.${i + 4}`, x + 0.1, 3.1, 3, 0.24)
})
wp('meeting.board', 4.95, 1.0, 1)
put('pottedPlant_SE', 6.5, 0.3, { hit: 'plant', scale: PLANT })
put('pottedPlant_SE', 0.3, 4.4, { hit: 'plant', scale: PLANT })
put('cabinetTelevision_SE', 0.08, 2.2)

// ───── 茶水间 ─────
put('kitchenFridgeLarge_SW', 7.15, 0.08)
put('kitchenCabinet_SW', 7.75, 0.05)
put('kitchenSink_SW', 8.18, 0.05)
put('kitchenCabinet_SW', 8.61, 0.05)
put('kitchenCabinet_SW', 9.04, 0.05)
put('kitchenCoffeeMachine_SW', 8.7, 0.12, { h: 0.45, hit: 'coffee', block: false, shadow: 0 })
put('kitchenMicrowave_SW', 9.1, 0.07, { h: 0.45, block: false, shadow: 0 })
put('kitchenBar_SE', 9.4, 2.2)
put('kitchenBar_SE', 9.4, 2.63)
put('stoolBar_SE', 9.05, 2.35, { block: false })
put('stoolBar_SE', 9.05, 2.8, { block: false })
put('loungeSofa_SE', 7.15, 2.3, { tint: TINT.sofa2 })
put('tableCoffee_SE', 7.8, 2.65)
put('pottedPlant_SE', 11.0, 4.4, { hit: 'plant', scale: PLANT })
wp('pantry.coffee', 8.82, 0.9, 3)
wp('pantry.coffee.2', 9.4, 1.2, 3)
wp('pantry.sofa.1', 7.38, 2.6, 0, 0.22)
wp('pantry.sofa.2', 7.38, 3.1, 0, 0.22)
wp('pantry.sofa.3', 8.7, 2.6, 0, 0.3)

// ───── 成果墙 ─────
FRAMES.forEach((f, i) => wp(`gallery.slot.${i + 1}`, f.gx + f.w / 2, 1.0 + (i >= 4 ? 0.3 : 0), 3))
put('benchCushion_SW', 12.6, 3.2, { tint: TINT.bench })
put('benchCushion_SW', 13.8, 3.2, { tint: TINT.bench })
put('pottedPlant_SE', 15.4, 0.3, { hit: 'plant', scale: PLANT })
put('pottedPlant_SE', 11.9, 4.4, { hit: 'plant', scale: PLANT })
put('speaker_NE', 15.6, 2.0)
wp('gallery.view', 13.4, 2.4, 3)

// ───── 原来院子里的去处，挪进室内（路点 id 不变） ─────
wp('yard.bench', 13.05, 3.62, 3, 0.26) // 成果墙前的长凳
wp('yard.tree', 14.6, 12.2, 0) // 工作区角落的大盆栽旁伸懒腰
wp('yard.patch', 6.75, 12.35, 2) // 给工作区门口的盆栽浇水
wp('yard.lawn', 10.2, 12.25, 3) // 工作区前排的空地（庆祝）
wp('yard.side', 6.2, 3.9, 2) // 会议室窗边打电话

/** 吊灯（夜里开） */
export const CEILING_LIGHTS: [number, number, RoomId | 'hall'][] = [
  [3.5, 2.6, 'meeting'], [9.2, 2.4, 'pantry'], [13.8, 2.4, 'gallery'], [2.5, 9, 'boss'],
  [8, 8, 'work'], [11.8, 8, 'work'], [8.8, 11.4, 'work'], [12.6, 11.4, 'work'], [15, 9, 'work'],
]
export const roomAt = (x: number, y: number): Room | null => ROOMS.find((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1) ?? null

/** 空闲去处 */
export const IDLE_SPOTS = ['pantry.coffee', 'pantry.coffee.2', 'pantry.sofa.1', 'pantry.sofa.2', 'pantry.sofa.3', 'yard.bench', 'yard.tree', 'yard.patch', 'yard.lawn', 'yard.side', 'gallery.view']
