/**
 * 数据来源：有 window.toolbox.office（P1-2 的 preload / lib/mock.ts）就用它；没有时用这里的离线假脚本兜底，
 * 和 mock 共用 @toolbox/office 的 buildDemoScript / DemoRunner，保证浏览器预览离线也能完整演示一遍。
 */
import { DemoRunner, EMPLOYEES, EMPLOYEE_LIMITS, buildDemoScript, demoTask, isCustomEmployee, mergeEmployees, sanitizeEmployee, type ApprovalDecision, type CreateTaskRequest, type Employee, type OfficeApi, type OfficeEvent, type OfficeTool, type Task } from '@toolbox/office'

export interface DemoControls {
  readonly playing: boolean
  readonly speed: number
  readonly autoApprove: boolean
  play(): void
  pause(): void
  setSpeed(n: number): void
  setAutoApprove(v: boolean): void
  reset(): void
  onChange(cb: () => void): () => void
}

export type OfficeSource = OfficeApi & { demo?: DemoControls; kind: 'host' | 'demo' }

/** 重置时发给界面的特殊事件（不进 reduce，界面收到后回到初始态） */
export const RESET_TASK = '__reset__'

export function getOfficeSource(): OfficeSource {
  const api = (window as any).toolbox?.office as OfficeApi | undefined
  if (api && typeof api.onEvent === 'function') {
    const src = Object.create(api) as OfficeSource
    src.kind = 'host'
    return src
  }
  return new DemoOffice()
}

type Remap = { step: string; from: string; to: string; live: boolean; tail: boolean }

class DemoOffice implements OfficeApi {
  kind = 'demo' as const
  demo: DemoControls
  private runner: DemoRunner | null = null
  private subs = new Set<(ev: OfficeEvent) => void>()
  private ctlSubs = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private playing = true
  private speed = 1
  private auto = false
  private remaps: Remap[] = []
  private task: Task | null = null
  private team = EMPLOYEES

  constructor() {
    const self = this
    this.demo = {
      get playing() { return self.playing }, get speed() { return self.speed }, get autoApprove() { return self.auto },
      play: () => { this.playing = true; this.kick(0); this.changed() },
      pause: () => { this.playing = false; this.stop(); this.changed() },
      setSpeed: (n) => { this.speed = n; this.changed() },
      setAutoApprove: (v) => { this.auto = v; this.changed(); this.kick(0) },
      reset: () => { this.stop(); this.runner = null; this.task = null; this.remaps = []; this.changed(); this.emit({ type: 'task.status', at: Date.now(), taskId: RESET_TASK, status: 'canceled' }) },
      onChange: (cb) => { this.ctlSubs.add(cb); return () => { this.ctlSubs.delete(cb) } },
    }
    const q = new URLSearchParams(location.search)
    if (q.has('auto')) this.auto = true
    if (q.get('speed')) this.speed = Number(q.get('speed')) || 1
  }

  private changed() { this.ctlSubs.forEach((f) => f()) }
  private emit(ev: OfficeEvent) { this.subs.forEach((f) => f(ev)) }
  private stop() { if (this.timer) clearTimeout(this.timer); this.timer = null }
  private kick(ms: number) {
    this.stop()
    if (!this.playing || !this.runner) return
    this.timer = setTimeout(() => this.step(), ms / this.speed)
  }

  private step() {
    this.timer = null
    const r = this.runner
    if (!r || !this.playing) return
    const n = r.next()
    if (n) { this.emit(this.remap(n.ev)); return this.kick(n.wait) }
    if (r.pending.length && this.auto) {
      const id = r.pending[0]
      this.timer = setTimeout(() => { const ev = r.resolve(id, 'approve'); if (ev) this.emit(ev); this.kick(300) }, 1200 / this.speed)
    }
  }

  /** 拖拽改派后，把这一步后续事件里的员工换成新的人（假脚本是写死的，这里在播放时替换） */
  private remap(ev: OfficeEvent): OfficeEvent {
    if (!this.remaps.length) return ev
    const sid = ev.type === 'step.output' ? ev.output.stepId : ev.type === 'approval.requested' ? ev.approval.stepId : ev.type === 'log' ? ev.entry.stepId : 'stepId' in ev ? (ev as { stepId?: string }).stepId : undefined
    for (const m of this.remaps) {
      if (sid === m.step && ev.type === 'step.started') m.live = true
      if (sid !== m.step && !m.live) continue
      const sw = (id: string) => (id === m.from ? m.to : id)
      switch (ev.type) {
        case 'step.started': ev = { ...ev, employeeId: sw(ev.employeeId) }; break
        case 'step.output': ev = { ...ev, output: { ...ev.output, employeeId: sw(ev.output.employeeId) } }; break
        case 'approval.requested': ev = { ...ev, approval: { ...ev.approval, employeeId: sw(ev.approval.employeeId) } }; break
        case 'employee.status': if (ev.employeeId === m.from) { ev = { ...ev, employeeId: m.to }; if (m.tail) { m.live = false; m.tail = false } } break
        case 'log': case 'spend': ev = { ...ev, employeeId: sw(ev.employeeId) }; break
        case 'say': ev = { ...ev, from: sw(ev.from) }; break
        case 'handoff': ev = { ...ev, from: sw(ev.from), to: sw(ev.to) }; break
      }
      if (sid === m.step && (ev.type === 'step.done' || ev.type === 'step.skipped')) m.tail = true
    }
    return ev
  }

  async employees(): Promise<Employee[]> { return this.team }
  async tools(): Promise<OfficeTool[]> { return [...new Set(this.team.flatMap((e) => e.tools))].map((name) => ({ name, description: name })) }
  async saveEmployee(input: unknown): Promise<Employee> {
    const custom = this.team.filter(isCustomEmployee)
    const id = (input as Partial<Employee> | null)?.id
    if (!custom.some((e) => e.id === id) && custom.length >= EMPLOYEE_LIMITS.count) throw new Error(`最多创建 ${EMPLOYEE_LIMITS.count} 位自建员工`)
    const saved = sanitizeEmployee(input, this.team)
    const i = custom.findIndex((e) => e.id === saved.id)
    this.team = mergeEmployees(i >= 0 ? custom.map((e, j) => (j === i ? saved : e)) : [...custom, saved])
    this.emit({ type: 'employees.changed', at: Date.now(), employees: this.team })
    return saved
  }
  async deleteEmployee(id: string): Promise<Employee[]> {
    const target = this.team.find((e) => e.id === id)
    if (target && !isCustomEmployee(target)) throw new Error('内置员工不能删除')
    this.team = mergeEmployees(this.team.filter(isCustomEmployee).filter((e) => e.id !== id))
    this.emit({ type: 'employees.changed', at: Date.now(), employees: this.team })
    return this.team
  }
  async listTasks(): Promise<Task[]> { return this.task ? [this.task] : [] }
  async createTask(req: CreateTaskRequest): Promise<Task> {
    this.stop()
    this.remaps = []
    this.runner = new DemoRunner(buildDemoScript(req.goal), this.team)
    this.task = { ...demoTask(req.goal), title: req.title || req.goal.slice(0, 24), assignTo: req.assignTo, files: req.files, workDir: req.workDir }
    this.playing = true
    this.changed()
    this.kick(0)
    return this.task
  }
  async confirmQuote(taskId: string, accept: boolean) {
    const a = this.runner?.state.inbox.find((i) => i.type === 'approval' && i.kind === 'quote' && i.taskId === taskId && i.state === 'pending')
    if (a) await this.resolveApproval(a.id, accept ? 'approve' : 'reject')
  }
  async resolveApproval(id: string, decision: ApprovalDecision) {
    const ev = this.runner?.resolve(id, decision)
    if (ev) { this.emit(ev); this.kick(250) }
  }
  async cancelTask(taskId: string) {
    this.stop(); this.runner = null
    this.emit({ type: 'task.status', at: Date.now(), taskId, status: 'canceled', reason: '老板取消' })
  }
  async resumeTask() { this.kick(0) }
  async assignStep(req: { taskId: string; stepId: string; employeeId: string }) {
    const step = this.runner?.state.tasks[req.taskId]?.steps.find((s) => s.id === req.stepId)
    if (!step) throw new Error('找不到这一步')
    if (step.status !== 'pending') throw new Error('只能改派还没开始的步骤')
    const prev = this.remaps.find((m) => m.step === req.stepId)
    const from = prev ? prev.to : step.expert
    if (prev) prev.to = req.employeeId
    else this.remaps.push({ step: req.stepId, from: step.expert, to: req.employeeId, live: false, tail: false })
    this.emit({ type: 'step.assigned', at: Date.now(), taskId: req.taskId, stepId: req.stepId, from, to: req.employeeId })
  }
  onEvent(cb: (ev: OfficeEvent) => void) { this.subs.add(cb); return () => { this.subs.delete(cb) } }
}
