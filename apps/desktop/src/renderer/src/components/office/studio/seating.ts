/**
 * 坐下 / 起身（只管表现，不改状态机）：
 * - 到了带 sit 的路点（工位椅、会议椅、长凳）先转身站一下，再坐下；坐着时桌子挡住下半身，爪子搭在桌面上。
 * - 状态机让坐着的人走开时，先原地起身，STAND_MS 之后才放他走。
 * 减少动画时直接坐好 / 直接站起，不留过渡。
 */
import type { Actor, Director } from '../shared/actors'
import { WP } from './layout'

const TURN_MS = 140
const SIT_MS = 260
const STAND_MS = 280

interface Seat { since: number; upAt: number; x: number; y: number }

/** 这个人此刻是不是在一个座位上（到位、没在走、没被拎着；沙发打盹保持原样） */
export function seatOf(a: Actor) {
  if (!a.goal || a.path.length || a.dragging || a.act === 'nap' || a.act === 'walk') return null
  const p = WP[a.goal]
  if (!p?.sit || Math.hypot(a.x - p.x, a.y - p.y) > 0.06) return null
  return p
}

export class Seating {
  private m = new Map<string, Seat>()

  /** director.update 之前：记下坐着的人的位置 */
  before(d: Director) {
    for (const a of d.actors.values()) { const s = this.m.get(a.id); if (s?.since) { s.x = a.x; s.y = a.y } }
  }

  /** director.update 之后：坐着的人要走，先起身（期间把位置按回座位） */
  after(d: Director, now: number, reduced: boolean) {
    for (const a of d.actors.values()) {
      const s = this.m.get(a.id)
      if (!s?.since) continue
      if (!a.path.length || a.dragging || reduced) { if (!seatOf(a)) { s.since = 0; s.upAt = 0 } continue }
      if (!s.upAt) s.upAt = now
      if (now - s.upAt < STAND_MS) { a.x = s.x; a.y = s.y }
      else { s.since = 0; s.upAt = 0 }
    }
  }

  /** 0 站着 … 1 坐好（每帧画之前调一次） */
  amount(a: Actor, now: number, reduced: boolean) {
    let s = this.m.get(a.id)
    const seated = !!seatOf(a)
    if (!s) { s = { since: seated ? -Infinity : 0, upAt: 0, x: a.x, y: a.y }; this.m.set(a.id, s) }
    if (s.upAt) return reduced ? 0 : Math.max(0, 1 - (now - s.upAt) / STAND_MS)
    if (!seated) { s.since = 0; return 0 }
    if (!s.since) s.since = reduced ? -Infinity : now
    return Math.min(1, Math.max(0, (now - s.since - TURN_MS) / SIT_MS))
  }

  /** 起身过程中（还在座位上，但状态机已经在走了） */
  rising(id: string) { return !!this.m.get(id)?.upAt }
}
