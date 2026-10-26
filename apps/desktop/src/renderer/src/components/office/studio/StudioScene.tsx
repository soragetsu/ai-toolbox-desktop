/**
 * 成人版场景：Canvas + 指针交互（拖拽平移、滚轮 / 双指缩放、双击房间聚焦、点选、拖员工派活）。
 * 只负责画和把指针换算成「点了什么 / 拖到哪」，业务判断交给 OfficePage 传进来的回调。
 */
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { iso } from './iso'
import { StudioRenderer, type DropHint, type DropZone } from './render'
import { studioNav } from './nav'
import { syncDesks } from './layout'
import { hourOf, lightAt, type TimeMode } from './lighting'
import { whenSprites } from './sprites'
import type { OfficeStore } from '../shared/useOffice'

export interface SceneUi { selected: string | null; follow: boolean; reduced: boolean; time: TimeMode; paused?: boolean; muted?: string | null }
export interface SceneHandle {
  anchor(target: string): { x: number; y: number; r?: number } | null
  home(): void
  overview(): void
  zoomBy(f: number): void
  focusActor(id: string): void
  focusRoom(id: string): void
  focus(gx: number, gy: number, zoom?: number): void
}
interface Props {
  store: OfficeStore
  ui: SceneUi
  /** 点到场景里的东西（actor:<id> / approval:<id> / inbox / bossDesk / board / chalk / gallery:<n> / room:<id> / 物件），点空白是 null */
  onPick(id: string | null): void
  /** 拖动员工时判断当前位置能不能放 */
  judge(empId: string, zone: DropZone, id?: string): { ok: boolean; label: string }
  onDrop(empId: string, hint: DropHint): void
}

const DOOR = { x0: 5.2, y0: 5.6, x1: 6.6, y1: 9.0 }
const POKE = new Set(['coffee', 'plant', 'tree', 'lamp'])

export const StudioScene = forwardRef<SceneHandle, Props>(function StudioScene({ store, ui, onPick, judge, onDrop }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const rend = useRef<StudioRenderer | null>(null)
  const uiRef = useRef(ui); uiRef.current = ui
  const cb = useRef({ onPick, judge, onDrop }); cb.current = { onPick, judge, onDrop }
  const hover = useRef<string | null>(null)
  const drag = useRef<{ id: string; hint: DropHint | null } | null>(null)
  const pokes = useRef(new Map<string, number>())
  const lampsOff = useRef(new Set<string>())

  useImperativeHandle(ref, () => ({
    anchor: (t) => (rend.current ? rend.current.anchor(t, store) : null),
    home: () => rend.current?.home(),
    overview: () => rend.current?.overview(),
    zoomBy: (f) => { const r = rend.current; if (r) r.zoomAt(f, r.cam.w / 2, r.cam.h / 2) },
    focusRoom: (id) => rend.current?.focusRoom(id),
    focus: (gx, gy, z) => rend.current?.focus(gx, gy, z),
    focusActor: (id) => { const a = store.director.actors.get(id); if (a && rend.current) rend.current.focus(a.x, a.y) },
  }), [store])

  useEffect(() => { syncDesks(store.employees) }, [store, store.employees])

  useEffect(() => {
    const cv = canvas.current!
    const r = new StudioRenderer(cv)
    rend.current = r
    store.director.attach(studioNav)
    const fit = () => { const b = cv.getBoundingClientRect(); r.resize(Math.max(1, b.width), Math.max(1, b.height), Math.min(2, devicePixelRatio || 1)); r.clamp() }
    fit(); r.home(true)
    const ro = new ResizeObserver(fit); ro.observe(cv)

    // ───── 渲染循环（页面不可见时停） ─────
    let raf = 0, last = performance.now()
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min(0.1, (t - last) / 1000); last = t
      const u = uiRef.current
      const state = store.get()
      // 减少动画（?noanim / 设置 / 系统 prefers-reduced-motion）：走路一律瞬移到终点——包括切换前已经在走的人
      if (u.reduced) for (const a of store.director.actors.values()) if (a.path.length > 1 && !a.dragging) { const end = a.path[a.path.length - 1]; a.x = end.x; a.y = end.y; a.path = [end] }
      r.seating.before(store.director)
      store.director.update(u.paused ? 0 : dt, state, t, u.reduced)
      r.seating.after(store.director, t, u.reduced)
      if (u.reduced) for (const a of store.director.actors.values()) if (a.path.length && !a.dragging) { const end = a.path[a.path.length - 1]; a.x = end.x; a.y = end.y; a.path = [end] }
      if (u.follow && u.selected && !drag.current) {
        const a = store.director.actors.get(u.selected)
        if (a?.visible) { const p = iso(a.x, a.y, 0.3); r.target.x = p.x; r.target.y = p.y; r.clamp() }
      }
      r.stepCamera(dt, u.reduced)
      const frame = {
        state, director: store.director, employees: store.employees, now: t, hover: hover.current, selected: u.selected, muted: u.muted ?? null,
        drag: drag.current, light: lightAt(hourOf(u.time, Date.now())), reduced: u.reduced, pokes: pokes.current, lampsOff: lampsOff.current,
      }
      r.draw(frame)
    }
    const start = () => { if (!raf && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(loop) } }
    const stop = () => { cancelAnimationFrame(raf); raf = 0 }
    const vis = () => (document.hidden ? stop() : start())
    document.addEventListener('visibilitychange', vis)
    whenSprites(() => {})
    start()

    // ───── 指针 ─────
    const pts = new Map<number, { x: number; y: number }>()
    let down: { x: number; y: number; hit: string | null; moved: boolean; t: number } | null = null
    let pinch = 0
    const local = (e: PointerEvent | WheelEvent | MouseEvent) => { const b = cv.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top } }
    const hintAt = (empId: string, x: number, y: number): DropHint => {
      const hit = r.hitTest(x, y, `actor:${empId}`)
      const g = r.ground(x, y)
      let zone: DropZone = 'none', id: string | undefined
      if (hit?.startsWith('desk:')) { zone = 'desk'; id = hit.slice(5) }
      else if (hit?.startsWith('actor:')) { zone = 'desk'; id = hit.slice(6) }
      else if (hit === 'board') zone = 'board'
      else if (g.x >= DOOR.x0 && g.x <= DOOR.x1 && g.y >= DOOR.y0 && g.y <= DOOR.y1) zone = 'door'
      else if (hit === 'room:meeting') zone = 'meeting'
      else if (hit === 'room:boss' || hit === 'bossDesk' || hit === 'inbox') zone = 'door'
      const j = zone === 'none' ? { ok: false, label: '这里不能放' } : cb.current.judge(empId, zone, id)
      return { zone, id, ...j }
    }
    const onDown = (e: PointerEvent) => {
      cv.setPointerCapture(e.pointerId)
      const p = local(e)
      pts.set(e.pointerId, p)
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); down = null; return }
      down = { ...p, hit: r.hitTest(p.x, p.y), moved: false, t: performance.now() }
    }
    const onMove = (e: PointerEvent) => {
      const p = local(e)
      const prev = pts.get(e.pointerId)
      if (prev) pts.set(e.pointerId, p)
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()]
        const d = Math.hypot(a.x - b.x, a.y - b.y)
        r.zoomAt(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2); r.snap(); pinch = d
        return
      }
      if (!down) { const h = r.hitTest(p.x, p.y); hover.current = h; cv.style.cursor = h && !h.startsWith('room:') ? 'pointer' : 'grab'; return }
      if (!down.moved && Math.hypot(p.x - down.x, p.y - down.y) > 5) {
        down.moved = true
        if (down.hit?.startsWith('actor:')) { const id = down.hit.slice(6); drag.current = { id, hint: null }; store.director.grab(id) }
      }
      if (!down.moved) return
      if (drag.current) {
        const g = r.ground(p.x, p.y + 30)
        store.director.dragTo(drag.current.id, g.x, g.y)
        drag.current.hint = hintAt(drag.current.id, p.x, p.y)
        cv.style.cursor = drag.current.hint.ok ? 'copy' : 'no-drop'
      } else if (prev) {
        r.panBy(p.x - prev.x, p.y - prev.y); cv.style.cursor = 'grabbing'
      }
    }
    const onUp = (e: PointerEvent) => {
      pts.delete(e.pointerId)
      if (pts.size < 2) pinch = 0
      const d = down; down = null
      if (!d) return
      if (drag.current) {
        const { id, hint } = drag.current
        drag.current = null
        store.director.drop(id)
        if (hint?.ok) cb.current.onDrop(id, hint)
        cv.style.cursor = 'grab'
        return
      }
      if (d.moved) { cv.style.cursor = 'grab'; return }
      const hit = d.hit
      if (hit && POKE.has(hit)) {
        pokes.current.set(hit, performance.now())
        if (hit === 'lamp') lampsOff.current.has(hit) ? lampsOff.current.delete(hit) : lampsOff.current.add(hit)
      }
      if (hit?.startsWith('actor:')) store.director.poke(hit.slice(6), performance.now())
      cb.current.onPick(hit)
    }
    const onCancel = (e: PointerEvent) => { pts.delete(e.pointerId); if (drag.current) { store.director.drop(drag.current.id); drag.current = null } down = null }
    const onLeave = () => { if (!down) hover.current = null }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const p = local(e)
      if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) r.zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), p.x, p.y)
      else r.panBy(-e.deltaX, 0)
    }
    const onDbl = (e: MouseEvent) => {
      const p = local(e)
      const h = r.hitTest(p.x, p.y)
      const g = r.ground(p.x, p.y)
      if (h?.startsWith('room:')) r.focusRoom(h.slice(5))
      else r.focus(g.x, g.y, Math.min(1.6, r.target.zoom * 1.4))
    }
    cv.addEventListener('pointerdown', onDown)
    cv.addEventListener('pointermove', onMove)
    cv.addEventListener('pointerup', onUp)
    cv.addEventListener('pointercancel', onCancel)
    cv.addEventListener('pointerleave', onLeave)
    cv.addEventListener('wheel', onWheel, { passive: false })
    cv.addEventListener('dblclick', onDbl)
    return () => {
      stop(); ro.disconnect(); document.removeEventListener('visibilitychange', vis)
      cv.removeEventListener('pointerdown', onDown); cv.removeEventListener('pointermove', onMove); cv.removeEventListener('pointerup', onUp)
      cv.removeEventListener('pointercancel', onCancel); cv.removeEventListener('pointerleave', onLeave); cv.removeEventListener('wheel', onWheel); cv.removeEventListener('dblclick', onDbl)
      rend.current = null
    }
  }, [store])

  return <canvas ref={canvas} data-testid="studio-canvas" className="absolute inset-0 h-full w-full touch-none select-none" style={{ cursor: 'grab' }} />
})
