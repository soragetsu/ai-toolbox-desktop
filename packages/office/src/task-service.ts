/**
 * TaskService：任务状态机 + 持久化 + 恢复 + 派活。
 * - 经理会话产出步骤 JSON → 校验写进 steps → quoted，报价确认本身是一次审批（blockAll）。
 * - 按依赖派给员工会话：同一员工串行，不同员工并行；失败自动重试最多 maxRetries 次。
 * - 取消 = 结束相关员工会话（dsh 没有 cancel）+ 任务标 canceled。
 * - 每次状态变化都经 TaskStore 保存（FileTaskStore 原子写入）；启动时 init() 把未完成任务标成 failed「应用重启」。
 */
import { ApprovalGate, type GateContext } from './approval-gate'
import { CostRouter, addSpend, emptySpend, toolLabel } from './cost-router'
import { EMPLOYEES, MANAGER_ID } from './employees'
import { parsePlan, planPrompt, toSteps } from './plan'
import { makeBrief } from './state'
import type {
  ApprovalDecision, ApprovalRequest, CreateTaskRequest, Employee, OfficeEngine, OfficeEvent, OutputKind, OutputRef, Route, Step, StepStatus, Task, TaskFile, TaskStatus, TaskStore,
} from './types'

export interface TaskServiceOptions {
  engine: OfficeEngine
  store: TaskStore
  gate?: ApprovalGate
  router?: CostRouter
  employees?: Employee[]
  now?: () => number
  newId?: (prefix: string) => string
  /** 每步自动重试次数（不含第一次），默认 2 */
  maxRetries?: number
}

/** AgentEvent（packages/agent core.ts）的同形子集，主进程透传即可 */
export type AgentEventLike =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id?: string; name: string; input: unknown }
  | { type: 'tool_result'; id?: string; name: string; output: unknown; error?: boolean }
  | { type: 'error'; message: string }
  | { type: string; [k: string]: unknown }

/** 合法的任务状态转换（failed → running 是「继续」） */
export const TASK_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  draft: ['quoted', 'failed', 'canceled'],
  quoted: ['running', 'failed', 'canceled'],
  running: ['waiting_approval', 'done', 'failed', 'canceled'],
  waiting_approval: ['running', 'failed', 'canceled'],
  done: [],
  failed: ['running', 'draft', 'quoted', 'canceled'],
  canceled: [],
}
export const canTransition = (from: TaskStatus, to: TaskStatus) => from === to || TASK_TRANSITIONS[from].includes(to)

const UNFINISHED: TaskStatus[] = ['draft', 'quoted', 'running', 'waiting_approval']
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)) || '未知错误'

interface Run {
  abort: AbortController
  canceled: boolean
  /** 正在为这个任务干活的会话 */
  sessions: Set<string>
}

export class TaskService {
  readonly gate: ApprovalGate
  readonly router: CostRouter
  private engine: OfficeEngine
  private store: TaskStore
  private team: Employee[]
  private retired = new Map<string, Employee>()
  private maxRetries: number
  private tasks = new Map<string, Task>()
  private listeners = new Set<(ev: OfficeEvent) => void>()
  private runs = new Map<string, Run>()
  private ctx = new Map<string, GateContext>()
  private introduced = new Set<string>()
  private flows = new Map<string, Promise<void>>()
  private saves = new Map<string, Promise<void>>()
  private quoteIds = new Map<string, string>()
  private approvals = new Map<string, ApprovalRequest & { state: 'pending' | 'approved' | 'rejected'; auto?: boolean }>()
  private outputs: OutputRef[] = []
  private seq = 0
  private nowFn: () => number
  private newIdFn?: (prefix: string) => string

  constructor(o: TaskServiceOptions) {
    this.engine = o.engine
    this.store = o.store
    this.gate = o.gate ?? new ApprovalGate()
    this.router = o.router ?? new CostRouter()
    this.team = o.employees ?? EMPLOYEES
    this.maxRetries = o.maxRetries ?? 2
    this.nowFn = o.now ?? Date.now
    this.newIdFn = o.newId
    this.gate.bind({ emit: (ev) => this.emit(ev), lookup: (sid) => this.contextOf(sid) })
    this.gate.subscribe((e) => this.onGate(e))
  }

  // ── 对外接口（与 OfficeApi 对齐） ──

  async employees() { return clone(this.team) }
  updateEmployees(list: Employee[]) {
    const active = new Set(list.map((e) => e.id))
    for (const e of this.team) if (!active.has(e.id)) this.retired.set(e.id, e)
    this.team = [...list]
    this.emit({ type: 'employees.changed', at: this.now(), employees: clone(this.team) })
  }
  async listTasks() { return [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt).map(clone) }
  getTask(id: string) { const t = this.tasks.get(id); return t ? clone(t) : undefined }

  onEvent(cb: (ev: OfficeEvent) => void) {
    this.listeners.add(cb)
    return () => { this.listeners.delete(cb) }
  }

  /** 宿主补充事件（日志等）也走这里，保证和 TaskService 的事件同一条流 */
  emit(ev: OfficeEvent) {
    for (const l of this.listeners) {
      try { l(ev) } catch { /* 订阅方出错不影响任务 */ }
    }
  }

  /** sessionId → 当前在跑的 { taskId, stepId, employeeId }（ApprovalGate / 本地桥用） */
  contextOf(sessionId: string): GateContext | undefined {
    const c = this.ctx.get(sessionId)
    return c ? { ...c } : undefined
  }

  /** 测试 / 宿主：等某个任务当前这段流程跑完（到下一次需要老板操作或结束） */
  settled(taskId: string) { return this.flows.get(taskId) ?? Promise.resolve() }

  /** 启动恢复：加载任务，未完成的标 failed「应用重启」，然后发 task.snapshot */
  async init() {
    const list = await this.store.list()
    for (const t of list) {
      if (UNFINISHED.includes(t.status)) {
        t.status = 'failed'
        t.reason = '应用重启'
        for (const s of t.steps) if (s.status === 'running' || s.status === 'waiting_approval') { s.status = 'failed'; s.error = '应用重启' }
        t.updatedAt = this.now()
        this.tasks.set(t.id, t)
        await this.save(t)
      } else this.tasks.set(t.id, t)
    }
    for (const t of this.tasks.values()) this.emit({ type: 'task.snapshot', at: this.now(), task: clone(t) })
  }

  async createTask(req: CreateTaskRequest): Promise<Task> {
    const goal = String(req.goal ?? '').trim()
    if (!goal) throw new Error('请写下任务内容')
    const assignTo = req.assignTo?.trim()
    if (assignTo) this.employee(assignTo)
    const files = normalizeTaskFiles(req.files)
    const workDir = req.workDir?.trim().slice(0, 4096) || undefined
    const now = this.now()
    const task: Task = {
      id: this.id('task'), title: (req.title ?? '').trim() || goal.slice(0, 24), goal, assignTo, files, workDir, owner: MANAGER_ID, status: 'draft',
      steps: [], spent: emptySpend(), outputs: [], createdAt: now, updatedAt: now,
    }
    this.tasks.set(task.id, task)
    await this.save(task)
    this.emit({ type: 'task.created', at: now, task: clone(task) })
    this.startFlow(task, () => this.planAndQuote(task))
    return clone(task)
  }

  async confirmQuote(taskId: string, accept: boolean) {
    const id = this.quoteIds.get(taskId)
    if (!id) throw new Error('这个任务没有待确认的报价')
    this.gate.resolve(id, accept ? 'approve' : 'reject')
  }

  async resolveApproval(approvalId: string, decision: ApprovalDecision) {
    this.gate.resolve(approvalId, decision)
  }

  async cancelTask(taskId: string) {
    const t = this.must(taskId)
    if (t.status === 'done' || t.status === 'canceled') return
    const run = this.runs.get(taskId)
    if (run) {
      run.canceled = true
      run.abort.abort()
      await Promise.all([...run.sessions].map((sid) => this.engine.endSession(sid).catch(() => {})))
    }
    this.gate.clearTask(taskId)
    for (const s of t.steps) if (s.status === 'running' || s.status === 'waiting_approval' || s.status === 'pending') s.status = 'canceled'
    const involved = new Set([t.owner, ...t.steps.map((s) => s.expert)])
    this.setStatus(t, 'canceled', '老板取消')
    for (const [sid, c] of this.ctx) if (c.taskId === taskId) this.ctx.delete(sid)
    for (const e of involved) this.emit({ type: 'employee.status', at: this.now(), employeeId: e, status: 'idle', activity: '', taskId: null, stepId: null })
    await this.save(t)
    this.finish(t)
  }

  /** 拖拽派活：只允许改派 pending 的步骤 */
  async assignStep(req: { taskId: string; stepId: string; employeeId: string }) {
    const t = this.must(req.taskId)
    if (t.status === 'done' || t.status === 'canceled') throw new Error('任务已结束，不能改派')
    const s = t.steps.find((x) => x.id === req.stepId)
    if (!s) throw new Error('步骤不存在')
    if (s.status !== 'pending') throw new Error('只能改派还没开始的步骤')
    const to = this.employee(req.employeeId)
    if (to.id === s.expert) return
    const from = s.expert
    s.expert = to.id
    s.tools = s.tools.filter((x) => to.tools.includes(x))
    s.route = this.router.stepRoute(s.tools)
    t.updatedAt = this.now()
    this.emit({ type: 'step.assigned', at: t.updatedAt, taskId: t.id, stepId: s.id, from, to: to.id })
    await this.save(t)
  }

  /** failed 的任务从失败步骤继续 */
  async resumeTask(taskId: string) {
    const t = this.must(taskId)
    if (t.status !== 'failed') throw new Error('只有失败的任务可以继续')
    if (this.runs.has(taskId)) throw new Error('任务还在收尾，请稍后再试')
    for (const s of t.steps) if (s.status === 'failed' || s.status === 'canceled') { s.status = 'pending'; s.error = null; s.retries = 0; s.note = '' }
    t.reason = undefined
    if (!t.steps.length) {
      this.setStatus(t, 'draft')
      this.startFlow(t, () => this.planAndQuote(t))
    } else if (t.steps.every((s) => s.status === 'pending')) {
      // 还没开工（报价阶段被打断）：重新确认报价
      this.startFlow(t, () => this.askQuote(t))
    } else {
      this.setStatus(t, 'running')
      this.emit({ type: 'say', at: this.now(), taskId, from: t.owner, text: '收到，从失败的步骤继续。' })
      this.startFlow(t, () => this.execute(t))
    }
    await this.save(t)
  }

  // ── 宿主接入：工具事件 / 计费 / 产出 ──

  /** 透传员工会话的 AgentEvent，写进操作窗口；成功的 tool_result 记一次调用 */
  onAgentEvent(sessionId: string, ev: AgentEventLike) {
    const c = this.contextOf(sessionId)
    if (!c) return
    const at = this.now()
    const log = (kind: 'think' | 'tool' | 'result' | 'error', text: string, detail?: string) =>
      this.emit({ type: 'log', at, employeeId: c.employeeId, entry: { at, kind, text, detail, taskId: c.taskId, stepId: c.stepId } })
    if (ev.type === 'text' && typeof ev.delta === 'string' && ev.delta.trim()) log('think', ev.delta.trim().slice(0, 2000))
    else if (ev.type === 'tool_call' && typeof ev.name === 'string') log('tool', `${ev.name} · ${toolLabel(ev.name)}`, short(ev.input))
    else if (ev.type === 'tool_result' && typeof ev.name === 'string') {
      if (ev.error) log('error', `${ev.name} 出错`, short(ev.output))
      else {
        log('result', `${ev.name} 完成`, short(ev.output))
        void this.recordCall({ sessionId, tool: ev.name })
      }
    } else if (ev.type === 'error' && typeof ev.message === 'string') log('error', ev.message)
  }

  /** 记一次计费调用：发 spend，并更新 task.spent / step.spent（积分恒为 0） */
  async recordCall(r: { sessionId: string; tool: string; route?: Route; calls?: number; note?: string }) {
    const c = this.contextOf(r.sessionId)
    if (!c) return
    const rec = this.router.record(r.tool, r.calls ?? 1, r.route)
    if (rec.route === 'local') return
    const t = this.tasks.get(c.taskId)
    if (!t) return
    t.spent = addSpend(t.spent, rec.route, rec.calls)
    const s = t.steps.find((x) => x.id === c.stepId)
    if (s) s.spent = addSpend(s.spent, rec.route, rec.calls)
    this.emit({ type: 'spend', at: this.now(), taskId: c.taskId, stepId: c.stepId, employeeId: c.employeeId, route: rec.route, tool: r.tool, credits: 0, calls: rec.calls, note: r.note })
    await this.save(t)
  }

  /** 工具产出了素材（图片 / 视频等）：挂到当前步骤 */
  async addOutput(sessionId: string, o: { kind: OutputKind; name: string; ref?: string; preview?: string }) {
    const c = this.contextOf(sessionId)
    const t = c && this.tasks.get(c.taskId)
    if (!c || !t || !c.stepId) return
    this.pushOutput(t, c.stepId, c.employeeId, o)
    await this.save(t)
  }

  /** 进度（0–100）与备注，如「生图 2/3」 */
  progress(sessionId: string, progress: number, note?: string) {
    const c = this.contextOf(sessionId)
    const s = c && this.tasks.get(c.taskId)?.steps.find((x) => x.id === c.stepId)
    if (!c || !s) return
    s.progress = Math.max(0, Math.min(100, Math.round(progress)))
    if (note !== undefined) s.note = note
    this.emit({ type: 'step.progress', at: this.now(), taskId: c.taskId, stepId: s.id, progress: s.progress, note })
    if (note) this.emit({ type: 'employee.status', at: this.now(), employeeId: c.employeeId, status: 'working', activity: `${s.title} ${note}` })
  }

  // ── 流程 ──

  private startFlow(t: Task, fn: () => Promise<void>) {
    const run: Run = this.runs.get(t.id) ?? { abort: new AbortController(), canceled: false, sessions: new Set() }
    this.runs.set(t.id, run)
    const p = fn()
      .catch((e) => {
        if (!run.canceled && t.status !== 'failed' && t.status !== 'done' && t.status !== 'canceled') {
          this.setStatus(t, 'failed', errText(e))
          void this.save(t)
        }
      })
      .finally(() => {
        if (this.runs.get(t.id) === run) this.runs.delete(t.id)
      })
    this.flows.set(t.id, p)
  }

  private async planAndQuote(t: Task) {
    const run = this.runs.get(t.id)!
    const mgr = this.employee(t.owner)
    if (t.assignTo) {
      const emp = this.employee(t.assignTo)
      t.steps = toSteps({ title: t.title, steps: [{ id: 's1', title: t.title, expert: emp.id, tools: emp.tools, brief: `老板点名由你主导完成，不要转交管家重新拆解。` }] }, (tools) => this.router.stepRoute(tools))
      this.emit({ type: 'task.planned', at: this.now(), taskId: t.id, steps: clone(t.steps) })
      this.emit({ type: 'log', at: this.now(), employeeId: mgr.id, entry: { at: this.now(), kind: 'result', text: `老板点名 ${emp.name}，直接派工并进入报价`, taskId: t.id } })
      await this.askQuote(t)
      return
    }
    this.ctx.set(mgr.sessionId, { taskId: t.id, employeeId: mgr.id })
    run.sessions.add(mgr.sessionId)
    this.emit({ type: 'employee.status', at: this.now(), employeeId: mgr.id, status: 'working', activity: '拆解任务', taskId: t.id, stepId: null, place: 'meeting' })
    let lastErr = ''
    let calls: Map<string, number | undefined> | undefined
    for (let attempt = 0; attempt <= this.maxRetries && !calls; attempt++) {
      if (run.canceled) return
      try {
        const prompt = (attempt ? `上一次的拆解有问题：${lastErr}。请按格式重新输出。\n\n` : '') + planPrompt(t.goal, this.team)
        const { text } = await this.engine.prompt({ sessionId: mgr.sessionId, employee: mgr, text: this.withPersona(mgr, prompt), taskId: t.id, signal: run.abort.signal })
        if (run.canceled) return
        const plan = parsePlan(text, this.team)
        t.steps = toSteps(plan, (tools) => this.router.stepRoute(tools))
        calls = new Map(plan.steps.map((p) => [p.id!, p.calls]))
      } catch (e) {
        if (run.canceled) return
        lastErr = errText(e)
        this.emit({ type: 'log', at: this.now(), employeeId: mgr.id, entry: { at: this.now(), kind: attempt < this.maxRetries ? 'retry' : 'error', text: `拆解失败：${lastErr}${attempt < this.maxRetries ? `，重试 ${attempt + 1}/${this.maxRetries}` : ''}`, taskId: t.id } })
      }
    }
    if (!calls) {
      this.ctx.delete(mgr.sessionId)
      this.emit({ type: 'employee.status', at: this.now(), employeeId: mgr.id, status: 'idle', activity: '', stepId: null })
      this.setStatus(t, 'failed', `拆解失败：${lastErr}`)
      await this.save(t)
      return
    }
    this.emit({ type: 'task.planned', at: this.now(), taskId: t.id, steps: clone(t.steps) })
    this.emit({ type: 'log', at: this.now(), employeeId: mgr.id, entry: { at: this.now(), kind: 'result', text: `拆成 ${t.steps.length} 步，派给 ${new Set(t.steps.map((s) => s.expert)).size} 位同事`, taskId: t.id } })
    const plannedCalls = calls
    await this.askQuote(t, (id) => plannedCalls.get(id))
  }

  private async askQuote(t: Task, callsOf: (stepId: string) => number | undefined = (id) => t.steps.find((s) => s.id === id)?.estimate?.calls) {
    const run = this.runs.get(t.id)!
    const mgr = this.employee(t.owner)
    this.ctx.set(mgr.sessionId, { taskId: t.id, employeeId: mgr.id })
    const quote = this.router.quote(t.steps.map((s) => ({ id: s.id, tools: s.tools, calls: callsOf(s.id) })))
    t.quote = quote
    for (const s of t.steps) s.estimate = quote.items.find((i) => i.stepId === s.id)
    this.setStatus(t, 'quoted')
    this.emit({ type: 'task.quoted', at: this.now(), taskId: t.id, quote: clone(quote) })
    await this.save(t)
    this.emit({ type: 'say', at: this.now(), taskId: t.id, from: mgr.id, text: `老板，任务拆好了：${t.steps.length} 步，云端约 ${quote.cloudCalls} 次、自用 API 约 ${quote.ownCalls} 次调用（积分暂不计）。需要审批的操作会再单独问您。` })
    const id = this.id('quote')
    this.quoteIds.set(t.id, id)
    const decision = await this.gate.request({
      id, taskId: t.id, employeeId: mgr.id, kind: 'quote', cls: 'quote', batch: false, blockAll: true,
      title: '确认报价，开工', desc: '按步骤列出路由和预计调用次数；扣费或对外发送的操作执行时会再单独问您。', credits: 0,
      items: t.steps.map((s) => ({ name: s.title, credits: 0 })),
    }, run.abort.signal)
    this.quoteIds.delete(t.id)
    this.ctx.delete(mgr.sessionId)
    if (run.canceled) return
    if (decision === 'reject') {
      this.emit({ type: 'say', at: this.now(), taskId: t.id, from: mgr.id, text: '好的，任务已取消，没有执行任何步骤。' })
      for (const s of t.steps) s.status = 'canceled'
      this.setStatus(t, 'canceled', '老板取消报价')
      this.emit({ type: 'employee.status', at: this.now(), employeeId: mgr.id, status: 'idle', activity: '', taskId: null, stepId: null })
      await this.save(t)
      this.finish(t)
      return
    }
    this.setStatus(t, 'running')
    this.emit({ type: 'say', at: this.now(), taskId: t.id, from: mgr.id, text: '收到，开工。' })
    this.emit({ type: 'employee.status', at: this.now(), employeeId: mgr.id, status: 'idle', activity: '等员工回报', stepId: null })
    await this.save(t)
    await this.execute(t)
  }

  /** 调度：依赖满足且该员工空闲的步骤就开工；同一员工串行，不同员工并行 */
  private async execute(t: Task) {
    const run = this.runs.get(t.id)!
    const busy = new Set<string>()
    let failed = false
    await new Promise<void>((resolveAll) => {
      let active = 0
      const pump = () => {
        if (!run.canceled && !failed) {
          for (const s of t.steps) {
            if (s.status !== 'pending' || busy.has(s.expert)) continue
            if (!s.needs.every((n) => isClosed(t.steps.find((x) => x.id === n)?.status))) continue
            busy.add(s.expert)
            active++
            this.runStep(t, s, run).then((ok) => {
              busy.delete(s.expert)
              active--
              if (!ok) failed = true
              pump()
            })
          }
        }
        if (active === 0) resolveAll()
      }
      pump()
    })
    if (run.canceled) return
    const bad = t.steps.find((s) => s.status === 'failed')
    if (bad) {
      const no = t.steps.indexOf(bad) + 1
      this.setStatus(t, 'failed', `第 ${no} 步失败：${bad.error ?? ''}`)
      this.emit({ type: 'say', at: this.now(), taskId: t.id, from: t.owner, text: `第 ${no} 步「${bad.title}」重试 ${this.maxRetries} 次仍失败，等您处理：可以点「继续」从这一步重跑。` })
      await this.save(t)
      return
    }
    if (t.steps.some((s) => s.status === 'pending')) {
      this.setStatus(t, 'failed', '有步骤的依赖无法满足')
      await this.save(t)
      return
    }
    this.setStatus(t, 'done')
    await this.save(t)
    this.finish(t)
  }

  private async runStep(t: Task, s: Step, run: Run): Promise<boolean> {
    const emp = this.employee(s.expert)
    this.ctx.set(emp.sessionId, { taskId: t.id, stepId: s.id, employeeId: emp.id })
    run.sessions.add(emp.sessionId)
    for (const n of s.needs) {
      const from = t.steps.find((x) => x.id === n)
      if (!from || from.expert === emp.id) continue
      this.emit({ type: 'handoff', at: this.now(), taskId: t.id, from: from.expert, to: emp.id, what: from.title })
      // 交接只是一次动作：交完对方没在干别的就回到空闲
      const busy = [...this.ctx.values()].some((c) => c.employeeId === from.expert)
      if (!busy) this.emit({ type: 'employee.status', at: this.now(), employeeId: from.expert, status: 'idle', activity: '' })
    }
    s.status = 'running'
    s.error = null
    s.startedAt = s.startedAt ?? this.now()
    this.emit({ type: 'step.started', at: this.now(), taskId: t.id, stepId: s.id, employeeId: emp.id })
    this.emit({ type: 'employee.status', at: this.now(), employeeId: emp.id, status: 'working', activity: s.title, taskId: t.id, stepId: s.id, place: 'work' })
    await this.save(t)
    try {
      for (;;) {
        try {
          const { text } = await this.engine.prompt({ sessionId: emp.sessionId, employee: emp, text: this.withPersona(emp, this.stepPrompt(t, s)), taskId: t.id, stepId: s.id, signal: run.abort.signal })
          if (run.canceled) return false
          if (text.trim()) this.pushOutput(t, s.id, emp.id, { kind: 'text', name: s.title, preview: text.trim().slice(0, 500) })
          s.status = 'done'
          s.progress = 100
          s.endedAt = this.now()
          this.emit({ type: 'step.done', at: this.now(), taskId: t.id, stepId: s.id })
          this.emit({ type: 'employee.status', at: this.now(), employeeId: emp.id, status: 'idle', activity: '', stepId: null })
          await this.save(t)
          return true
        } catch (e) {
          if (run.canceled) return false
          const error = errText(e)
          const willRetry = s.retries < this.maxRetries
          s.status = 'failed'
          s.error = error
          this.emit({ type: 'step.failed', at: this.now(), taskId: t.id, stepId: s.id, error, retries: s.retries, willRetry })
          if (!willRetry) {
            this.emit({ type: 'employee.status', at: this.now(), employeeId: emp.id, status: 'idle', activity: '失败，等老板处理', stepId: null })
            await this.save(t)
            return false
          }
          s.retries++
          s.status = 'running'
          s.error = null
          s.note = `重试 ${s.retries}/${this.maxRetries}`
          this.emit({ type: 'step.retry', at: this.now(), taskId: t.id, stepId: s.id, attempt: s.retries, maxRetries: this.maxRetries, note: `${error}，重试 ${s.retries}/${this.maxRetries}` })
          this.emit({ type: 'employee.status', at: this.now(), employeeId: emp.id, status: 'working', activity: `${s.title} · 重试 ${s.retries}/${this.maxRetries}` })
          await this.save(t)
        }
      }
    } finally {
      const c = this.ctx.get(emp.sessionId)
      if (c?.taskId === t.id && c.stepId === s.id) this.ctx.delete(emp.sessionId)
    }
  }

  private stepPrompt(t: Task, s: Step) {
    const deps = s.needs
      .map((n) => t.steps.find((x) => x.id === n))
      .filter((x): x is Step => !!x)
      .map((x) => {
        const outs = this.outputs.filter((o) => o.taskId === t.id && o.stepId === x.id)
        return `- 「${x.title}」（${this.employee(x.expert).name}）${outs.length ? '：' + outs.map((o) => o.preview ?? o.name).join('\n  ') : ''}`
      })
    return [
      `老板的任务：${t.goal}`,
      `你负责第 ${t.steps.indexOf(s) + 1} 步：${s.title}`,
      s.brief ? `要求：${s.brief}` : '',
      s.tools.length ? `可用工具：${s.tools.join(', ')}` : '',
      taskFileContext(t.files),
      t.workDir ? `本任务的项目文件夹：${t.workDir}；素材、成片等产出优先保存到这里。编辑器类工具需要 outDir 且你未明确指定时，默认传入此路径。` : '',
      deps.length ? `前面同事交来的：\n${deps.join('\n')}` : '',
      s.retries ? `上一次失败了（第 ${s.retries} 次重试），换个做法避开同样的问题。` : '',
      '完成后用几句话交代产出。',
    ].filter(Boolean).join('\n')
  }

  /** 每个会话第一次收到提示时带上人设（员工 = 会话，人设放第一条提示） */
  private withPersona(e: Employee, text: string) {
    if (this.introduced.has(e.sessionId)) return text
    this.introduced.add(e.sessionId)
    return `${e.persona}\n\n${text}`
  }

  private finish(t: Task) {
    this.gate.clearTask(t.id)
    const approvals = [...this.approvals.values()].filter((a) => a.taskId === t.id)
    this.emit({ type: 'brief.ready', at: this.now(), taskId: t.id, brief: makeBrief(t, this.outputs, approvals, this.now()) })
  }

  // ── 审批同步 ──

  private onGate(e: Parameters<Parameters<ApprovalGate['subscribe']>[0]>[0]) {
    const t = this.tasks.get(e.req.taskId)
    if (e.type === 'requested') this.approvals.set(e.req.id, { ...e.req, state: 'pending' })
    else this.approvals.set(e.req.id, { ...e.req, state: e.decision === 'reject' ? 'rejected' : 'approved', auto: e.auto })
    if (!t || e.req.kind === 'quote') return
    const s = t.steps.find((x) => x.id === e.req.stepId)
    if (e.type === 'requested') {
      if (s?.status === 'running') s.status = 'waiting_approval'
      if (t.status === 'running') t.status = 'waiting_approval'
    } else if (!e.auto) {
      if (s?.status === 'waiting_approval') s.status = 'running'
      if (t.status === 'waiting_approval' && !this.gate.pending(t.id).some((r) => r.kind !== 'quote')) t.status = 'running'
    }
    t.updatedAt = this.now()
    void this.save(t)
  }

  // ── 小工具 ──

  private pushOutput(t: Task, stepId: string, employeeId: string, o: { kind: OutputKind; name: string; ref?: string; preview?: string }) {
    const out: OutputRef = { id: this.id('out'), taskId: t.id, stepId, employeeId, at: this.now(), ...o }
    this.outputs.push(out)
    t.outputs.push(out.id)
    t.steps.find((x) => x.id === stepId)?.outputs.push(out.id)
    this.emit({ type: 'step.output', at: out.at, taskId: t.id, stepId, output: clone(out) })
  }

  private setStatus(t: Task, status: TaskStatus, reason?: string) {
    if (!canTransition(t.status, status)) throw new Error(`任务状态不能从 ${t.status} 变成 ${status}`)
    t.status = status
    if (reason !== undefined) t.reason = reason
    t.updatedAt = this.now()
    this.emit({ type: 'task.status', at: t.updatedAt, taskId: t.id, status, reason })
  }

  /** 同一任务的保存串行执行，避免 rename 乱序 */
  private save(t: Task): Promise<void> {
    const snap = clone(t)
    const prev = this.saves.get(t.id) ?? Promise.resolve()
    const next = prev.then(() => this.store.save(snap)).catch(() => {})
    this.saves.set(t.id, next)
    return next
  }

  private employee(id: string): Employee {
    const e = this.team.find((x) => x.id === id) ?? this.retired.get(id)
    if (!e) throw new Error(`没有这位员工：${id}`)
    return e
  }

  private must(id: string): Task {
    const t = this.tasks.get(id)
    if (!t) throw new Error('任务不存在')
    return t
  }

  private now() { return this.nowFn() }
  private id(prefix: string) { return this.newIdFn?.(prefix) ?? `${prefix}_${this.now().toString(36)}_${(++this.seq).toString(36)}` }
}

const isClosed = (s?: StepStatus) => s === 'done' || s === 'skipped'

function normalizeTaskFiles(files?: TaskFile[]): TaskFile[] | undefined {
  if (!Array.isArray(files)) return undefined
  const seen = new Set<string>()
  const out: TaskFile[] = []
  for (const file of files.slice(0, 20)) {
    const path = String(file?.path ?? '').trim().slice(0, 4096)
    if (!path || seen.has(path)) continue
    seen.add(path)
    out.push({ path, name: String(file.name ?? '').trim().slice(0, 512) || path.split(/[\\/]/).pop() || path, kind: ['video', 'image', 'file'].includes(file.kind) ? file.kind : 'file' })
  }
  return out
}

function taskFileContext(files?: TaskFile[]) {
  if (!files?.length) return ''
  const labels = { video: '视频', image: '图片', file: '文档 / 其他' }
  return `老板附带的本机文件（按任务需要使用对应工具读取；视频可用于拆片 / 复刻，图片可作为参考或素材，文档可用于提取资料）：\n${files.map((f) => `- [${labels[f.kind]}] ${f.name}\n  路径：${f.path}`).join('\n')}`
}

function short(v: unknown) {
  if (v == null) return undefined
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > 300 ? s.slice(0, 300) + '…' : s
}
