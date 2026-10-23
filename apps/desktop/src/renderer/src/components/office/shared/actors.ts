/**
 * 角色状态机（BRIEF §7），与场景无关：成人版 / 像素版共用，场景只提供路点坐标和寻路（SceneNav）并负责画。
 * 状态来源是 OfficeState（employees[id].status + 当前步骤），Cue 只触发一次性动作（交接、交付、等审批、开工）。
 * 位置以场景坐标存放；切场景时按当前路点 id 换算（attach），不重置。
 */
import type { Cue, Employee, OfficeEvent, OfficeState, ActorState } from '@toolbox/office'

/** 0:+x 1:+y 2:-x 3:-y（场景坐标） */
export type Dir = 0 | 1 | 2 | 3
export type Pt = { x: number; y: number }
export interface NavPoint extends Pt { face?: Dir; sit?: number }
export interface SceneNav {
  waypoint(id: string): NavPoint | null
  /** 不含起点、含终点；走不通时返回 [终点] */
  path(a: Pt, b: Pt): Pt[]
  idleSpots: string[]
}

export type Act =
  | 'stand' | 'walk' | 'sit' | 'type' | 'tap' | 'talk'
  | 'coffee' | 'stretch' | 'phone' | 'nap' | 'look' | 'water' | 'selfie' | 'think' | 'spin' | 'peek'
  | 'jump' | 'wave' | 'scratch' | 'sad' | 'give' | 'hang'
/** 屏幕脸 */
export type Face = 'idle' | 'work' | 'wait' | 'fail' | 'done' | 'sleep' | 'sad' | 'surprised' | 'think' | 'happy'

interface ScriptStep { go?: string; to?: Pt; run?: boolean; act?: Act; dur?: number; prop?: string | null; hint?: string; fx?: boolean }

export interface Actor {
  id: string
  x: number; y: number
  dir: Dir
  /** 离地高度（坐着 / 被拎起） */
  lift: number
  visible: boolean
  goal: string | null
  path: Pt[]
  run: boolean
  act: Act
  /** 当前动作开始的时刻（ms） */
  actAt: number
  /** 一次性动作（挥手、挠头、委屈…）覆盖到这个时刻 */
  flash: { act: Act; until: number } | null
  prop: string | null
  face: Face
  /** 状态机里的状态（含场景补的 toDesk） */
  state: ActorState
  /** 临时气泡（交接、汇报、闲聊） */
  hint: { text: string; until: number } | null
  /** 庆祝彩纸开始时刻 */
  fxAt: number
  dragging: boolean
  script: ScriptStep[]
  dwellUntil: number
  nextFun: number
  nextChat: number
  deliveries: string[]
  /** 走路相位（腿、弹跳） */
  stride: number
}

const IDLE_TALK = ['今天好忙', '咖啡续命', '灵感来了', '摸会儿鱼', '晒晒太阳', '好想放假', '这个好看', '加油！']
const STROLL = 1.05, RUN = 2.3

const actAt = (spot: string): Act => {
  if (spot.startsWith('pantry.coffee')) return 'coffee'
  if (spot.startsWith('pantry.sofa')) return 'nap'
  if (spot === 'yard.bench') return 'sit'
  if (spot === 'yard.patch') return 'water'
  if (spot === 'yard.tree') return 'stretch'
  if (spot === 'gallery.view') return 'selfie'
  if (spot === 'yard.side') return 'phone'
  return 'look'
}

export class Director {
  actors = new Map<string, Actor>()
  employees: Employee[] = []
  private nav: SceneNav | null = null
  private reserved = new Map<string, string>()
  private rnd = mulberry(20261024)

  constructor(employees: Employee[]) { this.setEmployees(employees) }

  setEmployees(list: Employee[]) {
    this.employees = list
    for (const e of list) if (!this.actors.has(e.id)) this.actors.set(e.id, blank(e.id))
  }

  /** 场景挂载 / 切换：按路点 id 换算位置 */
  attach(nav: SceneNav) {
    if (this.nav === nav) return
    this.nav = nav
    let k = 0
    for (const a of this.actors.values()) {
      const p = (a.goal && nav.waypoint(a.goal)) || null
      if (p) { a.x = p.x; a.y = p.y; a.lift = p.sit ?? 0 }
      else {
        const spot = nav.idleSpots[k++ % nav.idleSpots.length]
        const q = nav.waypoint(spot)
        if (q) { a.x = q.x + (k % 2) * 0.3; a.y = q.y; a.goal = spot; this.reserved.set(spot, a.id); a.act = actAt(spot) }
      }
      a.path = []
    }
  }

  name(id: string) { return this.employees.find((e) => e.id === id)?.name ?? id }

  /** 每条事件：Cue 驱动一次性动作 */
  handle(ev: OfficeEvent, cues: Cue[], next: OfficeState, now: number) {
    for (const c of cues) {
      const a = this.actors.get(c.actor)
      if (!a) continue
      if (c.do === 'handoff') {
        const what = ev.type === 'handoff' ? ev.what : ''
        a.script.push(
          { go: `work.desk.${c.to}.side`, run: true, prop: 'file', hint: `交给 ${this.name(c.to)}${what ? `：${what}` : ''}` },
          { act: 'give', dur: 1300 },
          { prop: null },
        )
        const b = this.actors.get(c.to)
        if (b) b.flash = { act: 'wave', until: now + 1600 }
      } else if (c.do === 'deliver') {
        a.deliveries.push(c.outputId)
      } else if (c.do === 'work') {
        a.flash = null
      }
    }
    if (ev.type === 'approval.resolved' && ev.decision === 'reject') {
      const item = next.inbox.find((i) => i.id === ev.approvalId)
      const a = item && item.type === 'approval' ? this.actors.get(item.employeeId) : null
      if (a) a.flash = { act: 'sad', until: now + 2200 }
    }
    if (ev.type === 'brief.ready') {
      // 经理拿着简报走到老板桌
      const owner = next.tasks[ev.taskId]?.owner
      const a = owner ? this.actors.get(owner) : null
      if (a) a.script.push({ go: 'boss.inbox', run: true, prop: 'file', hint: '简报写好了' }, { act: 'give', dur: 1600, hint: '老板，简报放您桌上了' }, { prop: null })
    }
    if (ev.type === 'step.retry' || ev.type === 'step.failed') {
      const step = next.tasks[ev.taskId]?.steps.find((s) => s.id === ev.stepId)
      const a = step && this.actors.get(step.expert)
      if (a) a.flash = { act: 'scratch', until: now + 1800 }
    }
  }

  /** 点击员工：回头挥手 */
  poke(id: string, now: number) { const a = this.actors.get(id); if (a) a.flash = { act: 'wave', until: now + 1200 } }

  /** 拖拽派活之外的场景内指令：叫去开会 / 去老板门口汇报 */
  send(id: string, where: 'meeting' | 'report', text: string, now: number) {
    const a = this.actors.get(id)
    if (!a) return
    a.script = where === 'meeting'
      ? [{ go: 'meeting.seat.' + (1 + (this.employees.findIndex((e) => e.id === id) % 6)), act: 'sit', dur: 6000 }]
      : [{ go: 'boss.door.report', act: 'talk', dur: 4200, hint: text }]
    a.hint = null
    void now
  }

  grab(id: string) { const a = this.actors.get(id); if (a) { a.dragging = true; a.path = []; a.script = [] } }
  dragTo(id: string, x: number, y: number) { const a = this.actors.get(id); if (a) { a.x = x; a.y = y } }
  drop(id: string) { const a = this.actors.get(id); if (a) { a.dragging = false; a.goal = null; a.lift = 0 } }

  /** 想去哪、到了干什么 */
  private want(a: Actor, s: OfficeState): { goal: string | null; act: Act; state: ActorState; run: boolean; hidden?: boolean } {
    const es = s.employees[a.id]
    if (!es || es.status === 'offline') return { goal: null, act: 'stand', state: 'offline', run: false, hidden: true }
    const task = s.activeTaskId ? s.tasks[s.activeTaskId] : null
    const quoting = task && (task.status === 'draft' || task.status === 'quoted' ||
      s.inbox.some((i) => i.type === 'approval' && i.state === 'pending' && i.kind === 'quote' && i.taskId === task.id))
    if (quoting && task) {
      if (a.id === task.owner) return { goal: 'meeting.board', act: es.status === 'waiting' ? 'tap' : 'talk', state: es.status === 'waiting' ? 'waiting' : 'working', run: true }
      const crew = [...new Set(task.steps.map((st) => st.expert))].filter((id) => id !== task.owner)
      const i = crew.indexOf(a.id)
      if (i >= 0) return { goal: `meeting.seat.${(i % 6) + 1}`, act: 'sit', state: 'idle', run: true }
    }
    if (es.status === 'waiting') {
      const order: string[] = []
      for (const it of s.inbox) if (it.type === 'approval' && it.state === 'pending' && it.kind !== 'quote' && !order.includes(it.employeeId)) order.push(it.employeeId)
      const i = Math.max(0, Math.min(2, order.indexOf(a.id)))
      return { goal: `boss.door.${i}`, act: 'tap', state: 'waiting', run: true }
    }
    if (es.status === 'working' || es.status === 'handoff') return { goal: `work.desk.${a.id}`, act: 'type', state: 'working', run: true }
    if (es.status === 'celebrate') return { goal: 'yard.lawn', act: 'jump', state: 'celebrate', run: false }
    return { goal: null, act: 'stand', state: 'idle', run: false }
  }

  update(dt: number, s: OfficeState, now: number, reduced: boolean) {
    const nav = this.nav
    if (!nav) return
    for (const a of this.actors.values()) {
      const w = this.want(a, s)
      a.visible = !w.hidden
      if (w.hidden) { a.script = []; continue }
      if (a.hint && a.hint.until < now) a.hint = null
      if (a.flash && a.flash.until < now) a.flash = null
      if (a.dragging) { a.lift = 0.35; a.face = 'surprised'; continue }

      // 等审批 / 开会优先于脚本；交付在空闲时才去挂墙
      if (w.state === 'waiting' || (w.goal?.startsWith('meeting.') && !a.script.some((st) => st.go?.startsWith('meeting')))) {
        if (a.script.length && w.state === 'waiting') a.script = []
      }
      if (!a.script.length && a.deliveries.length && (w.state === 'idle' || w.state === 'celebrate')) {
        const out = a.deliveries.shift()!
        const slot = (Math.max(0, s.outputs.findIndex((o) => o.id === out)) % 8) + 1
        a.script.push({ go: `gallery.slot.${slot}`, prop: 'frame', act: 'hang', dur: 1400 }, { prop: null }, { go: 'yard.lawn', act: 'jump', dur: 2600, fx: true, hint: '交付！' })
      }

      let goal: string | null = w.goal
      let arrive: Act = w.act
      let run = w.run
      let stepDur = 0
      const st = a.script[0]
      if (st && w.state !== 'waiting') {
        if (st.prop !== undefined && !st.go && !st.act) { a.prop = st.prop; a.script.shift(); continue }
        if (st.go) { goal = st.go; run = st.run ?? false; arrive = st.act ?? 'stand'; if (st.prop !== undefined) a.prop = st.prop; if (st.hint && !a.hint) a.hint = { text: st.hint, until: now + 60_000 } }
        else if (st.act) { goal = a.goal; arrive = st.act }
        stepDur = st.dur ?? 0
      } else if (w.state === 'idle') {
        // 空闲：在茶水间 / 院子 / 成果墙之间溜达
        if (!a.goal || !nav.idleSpots.includes(a.goal) || (now > a.dwellUntil && !a.path.length && !reduced)) {
          if (!a.goal || !nav.idleSpots.includes(a.goal) || now > a.dwellUntil) {
            const spot = this.pickSpot(a, nav)
            goal = spot
            a.dwellUntil = Number.POSITIVE_INFINITY
          } else goal = a.goal
        } else goal = a.goal
        arrive = actAt(goal!)
        run = false
      }

      // 换目标：重新寻路
      if (goal && goal !== a.goal) {
        const p = nav.waypoint(goal)
        a.goal = goal
        if (p) {
          if (reduced) { a.x = p.x; a.y = p.y; a.path = [] }
          else a.path = nav.path({ x: a.x, y: a.y }, p)
          a.lift = 0
          a.run = run
          a.act = a.path.length ? 'walk' : arrive
          a.actAt = now
        }
      }
      // 走
      if (a.path.length) {
        const t = a.path[0]
        const dx = t.x - a.x, dy = t.y - a.y
        const d = Math.hypot(dx, dy)
        const v = (a.run ? RUN : STROLL) * dt
        if (Math.abs(dx) > Math.abs(dy)) a.dir = dx > 0 ? 0 : 2
        else a.dir = dy > 0 ? 1 : 3
        if (d <= v) { a.x = t.x; a.y = t.y; a.path.shift() }
        else { a.x += (dx / d) * v; a.y += (dy / d) * v }
        a.stride += v * 7
        a.act = 'walk'
        if (!a.path.length) {
          const p = a.goal ? nav.waypoint(a.goal) : null
          if (p?.face !== undefined) a.dir = p.face
          a.lift = p?.sit ?? 0
          a.act = arrive
          a.actAt = now
          if (w.state === 'idle' && !st) a.dwellUntil = now + 3000 + this.rnd() * 5000
          if (st) {
            if (st.fx && !reduced) a.fxAt = now
            if (stepDur) st.dur = -(now + stepDur) // 记住结束时刻
          }
        }
      } else if (a.act !== arrive && a.act !== 'walk') {
        if (!(a.act === 'stand' && arrive === 'stand')) { a.act = arrive; a.actAt = now; const p = a.goal ? nav.waypoint(a.goal) : null; a.lift = p?.sit ?? 0; if (p?.face !== undefined) a.dir = p.face }
      } else if (a.act === 'walk') { a.act = arrive; a.actAt = now }

      // 脚本步骤计时
      if (st && !a.path.length && a.goal === (st.go ?? a.goal)) {
        if (!st.dur) { a.script.shift(); if (st.hint && a.hint?.text === st.hint) a.hint = null }
        else if (st.dur > 0) { if (st.fx && !reduced) a.fxAt = now; st.dur = -(now + st.dur) }
        else if (now > -st.dur) { a.script.shift(); if (st.hint && a.hint?.text === st.hint) a.hint = null; if (!a.script.length) a.goal = null }
      }

      // 工作间隙 / 空闲时的小举动
      if (!reduced && !a.path.length && !a.flash) {
        if (a.act === 'type' && now > a.nextFun) {
          if (a.nextFun) a.flash = { act: pick(this.rnd, ['stretch', 'think', 'coffee', 'spin', 'peek'] as Act[]), until: now + 1600 + this.rnd() * 900 }
          a.nextFun = now + 9000 + this.rnd() * 9000
        }
        if (w.state === 'idle' && now > a.nextChat) {
          if (a.nextChat && !a.hint) a.hint = { text: pick(this.rnd, IDLE_TALK), until: now + 2600 }
          a.nextChat = now + 12000 + this.rnd() * 16000
        }
      }
      a.state = w.state === 'working' && (a.path.length || a.goal !== `work.desk.${a.id}`) ? 'toDesk' : st?.go?.startsWith('work.desk') && st.prop === 'file' ? 'handoff' : w.state
      if (a.deliveries.length === 0 && st?.fx && a.act === 'jump') a.state = 'celebrate'
      a.face = faceOf(a, s)
    }
  }

  private pickSpot(a: Actor, nav: SceneNav) {
    for (const [spot, who] of this.reserved) if (who === a.id) this.reserved.delete(spot)
    const free = nav.idleSpots.filter((sp) => !this.reserved.has(sp) && sp !== a.goal)
    const spot = free.length ? pick(this.rnd, free) : pick(this.rnd, nav.idleSpots)
    this.reserved.set(spot, a.id)
    return spot
  }
}

function faceOf(a: Actor, s: OfficeState): Face {
  const act = a.flash?.act ?? a.act
  if (act === 'sad') return 'sad'
  if (act === 'scratch') return 'fail'
  if (act === 'think') return 'think'
  if (act === 'wave') return 'happy'
  if (a.state === 'waiting') return 'wait'
  const es = s.employees[a.id]
  const step = es?.taskId && es.stepId ? s.tasks[es.taskId]?.steps.find((x) => x.id === es.stepId) : null
  if (step && (step.status === 'failed' || step.retries > 0) && step.status !== 'done') return 'fail'
  if (act === 'jump' || a.state === 'celebrate') return 'done'
  if (act === 'nap') return 'sleep'
  if (act === 'type' || a.state === 'toDesk') return 'work'
  return 'idle'
}

function blank(id: string): Actor {
  return { id, x: 0, y: 0, dir: 1, lift: 0, visible: true, goal: null, path: [], run: false, act: 'stand', actAt: 0, flash: null, prop: null, face: 'idle', state: 'idle', hint: null, fxAt: 0, dragging: false, script: [], dwellUntil: 0, nextFun: 0, nextChat: 0, deliveries: [], stride: 0 }
}
function mulberry(seed: number) { let t = seed; return () => { t += 0x6d2b79f5; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296 } }
const pick = <T,>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)]
