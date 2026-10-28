/**
 * TaskService：任务状态机 + 持久化 + 恢复 + 派活。
 * - 经理会话产出步骤 JSON → 校验写进 steps → quoted，报价确认本身是一次审批（blockAll）。
 * - 按依赖派给员工会话：同一员工串行，不同员工并行；失败自动重试最多 maxRetries 次。
 * - 取消 = 结束相关员工会话（dsh 没有 cancel）+ 任务标 canceled。
 * - 每次状态变化都经 TaskStore 保存（FileTaskStore 原子写入）；启动时 init() 把未完成任务标成 failed「应用重启」。
 */
import { ApprovalGate, type GateContext } from './approval-gate'
import { CostRouter, addSpend, emptySpend, mergeQuote, toolLabel } from './cost-router'
import { EMPLOYEES, MANAGER_ID, taskSessionIdOf } from './employees'
import type { HandoffResult } from './handoff'
import { MAX_STEPS, continuePrompt, parsePlan, planPrompt, toSteps } from './plan'
import { makeBrief } from './state'
import type {
  AddCommentInput, ApprovalDecision, ApprovalRequest, CreateTaskRequest, Employee, OfficeEngine, OfficeEvent, OutputKind, OutputRef, Route, Step, StepStatus, Task, TaskComment, TaskFile, TaskStatus, TaskStore,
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
  /** 点名任务第一棒完成后，管家最多续拆几轮（不含最后一次「还有没有活」的确认），默认 2 */
  maxContinuations?: number
  /** 员工 handoff_to 最多追加几次，默认 3 */
  maxRelays?: number
  /**
   * 免费模式（试用期不扣积分，settings.billingFree）：付费工具失败按普通失败重试，
   * 不再「一次失败就停步 + 撤销同类都批准」。注意：上游真实额度仍会重复消耗。
   */
  freeMode?: () => boolean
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
/** 一个工具失败后没有再成功过（步骤收尾时最后一次工具结果是失败），这一步就不算做完 */
export const TOOL_FAILURES_BEFORE_FAIL = 1
/** 同一工具 + 同一输入连续失败到这个次数就停止本步，不再让 agent 空转（如 clone.voice 连试 9 次） */
export const SAME_TOOL_FAILURES_BEFORE_STOP = 3
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)) || '未知错误'

interface ToolFailure {
  count: number
  last: string
  tool: string
  /** 归一后的参数签名，用来判断「输入有没有实质变化」 */
  input: string
}

/** 工具参数归一：对象键排序、字符串去首尾空白，避免只是键顺序 / 空白不同就当成新尝试 */
function stableInput(v: unknown, depth = 0): string {
  if (depth > 6) return '…'
  if (typeof v === 'string') {
    const t = v.trim()
    if ((t.startsWith('{') || t.startsWith('[')) && t.length <= 20_000) {
      try { return stableInput(JSON.parse(t), depth + 1) } catch { /* 普通文本 */ }
    }
    return t.replace(/\s+/g, ' ')
  }
  if (v === null || typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return `[${v.map((x) => stableInput(x, depth + 1)).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableInput(o[k], depth + 1)}`).join(',')}}`
  }
  return ''
}

const brakeError = (f: ToolFailure) =>
  `工具 ${f.tool} 连续 ${f.count} 次失败且输入没有实质变化，已停止这一步避免空转。最后一次：${f.last}`

/**
 * 工具失败消息里带这个标记 = 失败发生在调用付费接口之前（输入校验没过），没有扣费，按普通失败处理。
 * 与 plugins/clone/src/guard.ts 的 PREFLIGHT_NOTE 一致。
 */
export const PREFLIGHT_MARK = '未调用付费接口'

/** 付费 / 需审批的工具失败：本步不自动重试，「同类都批准」对它失效（SPEC Q13：没有回执不自动重提） */
const paidError = (f: ToolFailure) =>
  `付费工具 ${toolLabel(f.tool) === f.tool ? f.tool : `${toolLabel(f.tool)}（${f.tool}）`}失败，可能已产生费用；为避免重复扣费，这一步不自动重试，「同类都批准」也已对它失效，重做时会重新请您审批。请核对后点「继续」。失败原因：${f.last}`

const rawText = (v: unknown) => {
  if (typeof v === 'string') return v
  if (v instanceof Error) return v.message
  try { return JSON.stringify(v) ?? '' } catch { return String(v) }
}

/** 毫秒 → 「12.4 秒」，用于评论时间点的可读报错 */
const secText = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`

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
  private maxContinuations: number
  private maxRelays: number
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
  /** 每个步骤当前连续失败的工具调用：步骤收尾时据此判定「工具失败但模型说做完了」 */
  private toolFailures = new Map<string, ToolFailure>()
  /** 每个步骤最近一次工具调用的参数签名（判断输入有没有实质变化） */
  private toolCalls = new Map<string, { tool: string; input: string }>()
  /** 触发无效重试刹车的步骤：立即结束会话，不再重试 */
  private toolBrakes = new Map<string, ToolFailure>()
  /** 付费 / 需审批工具失败的步骤：立即结束会话，不重试 */
  private paidStops = new Map<string, ToolFailure>()
  /** 有 dsh 内置能力（读写文件 / 命令）的员工仍按员工串行，保留原有的文件 / 命令调度约束 */
  private sessionLocks = new Map<string, Promise<void>>()
  private seq = 0
  private nowFn: () => number
  private newIdFn?: (prefix: string) => string
  private freeMode?: () => boolean

  constructor(o: TaskServiceOptions) {
    this.engine = o.engine
    this.store = o.store
    this.gate = o.gate ?? new ApprovalGate()
    this.router = o.router ?? new CostRouter()
    this.team = o.employees ?? EMPLOYEES
    this.maxRetries = o.maxRetries ?? 2
    this.maxContinuations = Math.max(0, o.maxContinuations ?? 2)
    this.maxRelays = Math.max(0, o.maxRelays ?? 3)
    this.nowFn = o.now ?? Date.now
    this.newIdFn = o.newId
    this.freeMode = o.freeMode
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
  async listTasks() { return [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt).map((t) => this.snapshot(t)) }
  getTask(id: string) { const t = this.tasks.get(id); return t ? this.snapshot(t) : undefined }

  /**
   * 交付审阅：在成片的某个时间点留一条评论。
   * - 空文本 / 非法时间点拒绝；传入 durationMs 时，超出视频时长也拒绝（可读错误）；
   * - 随任务存档；不碰 updatedAt（评论不改变任务排序，删除后其它字段保持原样）；
   * - 发 task.snapshot，界面（useOffice 的 reduce）立即拿到新评论。
   */
  async addComment(taskId: string, input: AddCommentInput): Promise<TaskComment> {
    const t = this.must(taskId)
    const text = String(input?.text ?? '').trim()
    if (!text) throw new Error('评论内容不能为空')
    const atMs = Number(input?.atMs)
    if (!Number.isFinite(atMs) || atMs < 0) throw new Error('评论时间点无效')
    const duration = Number(input?.durationMs)
    if (Number.isFinite(duration) && duration > 0 && atMs > duration + 1) {
      throw new Error(`评论时间 ${secText(atMs)} 超出视频时长 ${secText(duration)}，请拖到片长以内再留`)
    }
    const comment: TaskComment = {
      id: this.id('cm'),
      atMs: Math.round(atMs),
      text,
      by: input?.by === 'employee' || input?.by === 'client' ? input.by : 'boss',
      createdAt: new Date(this.now()).toISOString(),
      ...(input?.outputId ? { outputId: String(input.outputId) } : {}),
    }
    // 按时间升序；同一时间点保留插入先后（Array.prototype.sort 稳定）
    t.comments = [...(t.comments ?? []), comment].sort((a, b) => a.atMs - b.atMs)
    await this.save(t)
    this.emit({ type: 'task.snapshot', at: this.now(), task: this.snapshot(t) })
    return clone(comment)
  }

  /** 删除一条评论；id 不存在时报可读错误（避免界面静默失败） */
  async removeComment(taskId: string, id: string): Promise<void> {
    const t = this.must(taskId)
    const before = t.comments ?? []
    const next = before.filter((c) => c.id !== id)
    if (next.length === before.length) throw new Error('评论不存在，可能已被删除')
    t.comments = next
    await this.save(t)
    this.emit({ type: 'task.snapshot', at: this.now(), task: this.snapshot(t) })
  }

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
    const outputIds = new Set(this.outputs.map((o) => o.id))
    for (const t of list) {
      for (const o of Array.isArray(t.outputRecords) ? t.outputRecords : []) {
        if (o && o.taskId === t.id && typeof o.id === 'string' && !outputIds.has(o.id)) {
          this.outputs.push(clone(o))
          outputIds.add(o.id)
        }
      }
      if (UNFINISHED.includes(t.status)) {
        t.status = 'failed'
        t.reason = '应用重启'
        for (const s of t.steps) if (s.status === 'running' || s.status === 'waiting_approval') { s.status = 'failed'; s.error = '应用重启' }
        t.updatedAt = this.now()
        this.tasks.set(t.id, t)
        await this.save(t)
      } else this.tasks.set(t.id, t)
    }
    for (const t of this.tasks.values()) this.emit({ type: 'task.snapshot', at: this.now(), task: this.snapshot(t) })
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

  /**
   * 员工主动交接（handoff_to 工具）：登记「这一步收尾后交给 to 接着做」。
   * 真正的追加步骤在步骤收尾后的接力里做（员工明确交接优先于管家续拆）。
   */
  async handoff(sessionId: string, to: string, reason: string): Promise<HandoffResult> {
    const c = this.contextOf(sessionId)
    if (!c) return { ok: false, error: '交接只在办公室任务里可用' }
    const t = this.tasks.get(c.taskId)
    if (!t) return { ok: false, error: '任务不存在' }
    const s = t.steps.find((x) => x.id === c.stepId)
    if (!s || s.status !== 'running') return { ok: false, error: '只有正在做的步骤可以交接' }
    if (t.status !== 'running' && t.status !== 'waiting_approval') return { ok: false, error: '任务已结束，不能再交接' }
    const target = this.team.find((e) => e.id === to) ?? this.retired.get(to)
    if (!target) return { ok: false, error: `没有这位同事：${to}` }
    if (target.id === c.employeeId) return { ok: false, error: '不能把工作交给自己' }
    if ((t.relays ?? 0) >= this.maxRelays) return { ok: false, error: `这个任务已经交接 ${this.maxRelays} 次了，请直接收尾` }
    if (t.steps.length >= MAX_STEPS) return { ok: false, error: `步骤已经 ${MAX_STEPS} 步，不能再加，请直接收尾` }
    const text = reason.trim().slice(0, 200) || `交给${target.name}接着做`
    s.handoff = { to: target.id, reason: text, at: this.now() }
    const at = this.now()
    this.emit({ type: 'handoff', at, taskId: t.id, from: c.employeeId, to: target.id, what: text })
    this.emit({ type: 'log', at, employeeId: c.employeeId, entry: { at, kind: 'handoff', text: `交给${target.name}：${text}`, taskId: t.id, stepId: s.id } })
    await this.save(t)
    return { ok: true, message: `已登记，你这一步收尾后由${target.name}接着做` }
  }

  /** failed 的任务从失败步骤继续 */
  async resumeTask(taskId: string) {
    const t = this.must(taskId)
    if (t.status !== 'failed') throw new Error('只有失败的任务可以继续')
    if (this.runs.has(taskId)) throw new Error('任务还在收尾，请稍后再试')
    for (const s of t.steps) if (s.status === 'failed' || s.status === 'canceled') { s.status = 'pending'; s.error = null; s.retries = 0; s.note = '' }
    t.reason = undefined
    // 老板点「继续」= 再给一份续拆 / 交接预算
    t.continuations = 0
    t.relays = 0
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
    else if (ev.type === 'tool_call' && typeof ev.name === 'string') {
      if (c.stepId) this.toolCalls.set(stepKey(c.taskId, c.stepId), { tool: ev.name, input: stableInput(ev.input).slice(0, 4000) })
      log('tool', `${ev.name} · ${toolLabel(ev.name)}`, short(ev.input))
    } else if (ev.type === 'tool_result' && typeof ev.name === 'string') {
      const failed = Boolean(ev.error) || isFailedOutcome(ev.output)
      if (failed) {
        if (c.stepId) {
          const key = stepKey(c.taskId, c.stepId)
          const call = this.toolCalls.get(key)
          const input = call?.tool === ev.name ? call.input : ''
          const prev = this.toolFailures.get(key)
          const same = !!prev && prev.tool === ev.name && prev.input === input
          const next: ToolFailure = { count: same ? prev.count + 1 : 1, last: toolErrorText(ev.name, ev.output), tool: ev.name, input }
          this.toolFailures.set(key, next)
          if (!rawText(ev.output).includes(PREFLIGHT_MARK)) {
            if (this.isPaidTool(ev.name) && !this.paidStops.has(key)) {
              // 付费工具第一次失败就停：不让 agent 换参数再提交，也不让「同类都批准」自动放行重提
              this.paidStops.set(key, next)
              this.gate.revokeSameKind(c.taskId, ev.name)
              log('error', `${ev.name} 失败，可能已产生费用：已停止这一步，不自动重试`, next.last)
              this.introduced.delete(sessionId)
              void this.engine.endSession(sessionId).catch(() => {})
            }
          }
          if (next.count >= SAME_TOOL_FAILURES_BEFORE_STOP) {
            // 同一工具、同一输入连撞 N 次：立即结束会话（下一次 prompt 会重新放好 guard），本步不再重试
            this.toolBrakes.set(key, next)
            log('error', `${ev.name} 连续 ${next.count} 次失败且输入没有实质变化，已停止这一步`, next.last)
            this.introduced.delete(sessionId)
            void this.engine.endSession(sessionId).catch(() => {})
          }
        }
        log('error', `${ev.name} 出错`, short(ev.output))
      } else {
        if (c.stepId) this.toolFailures.delete(stepKey(c.taskId, c.stepId))
        log('result', `${ev.name} 完成`, short(ev.output))
        void this.recordCall({ sessionId, tool: ev.name })
      }
    } else if (ev.type === 'error' && typeof ev.message === 'string') log('error', ev.message)
  }

  /** 付费工具：走云端 / 自用 Key 的（扣积分或花老板自己的钱），或审批闸门见过需要审批的（含对外发送） */
  isPaidTool(tool: string) {
    // 免费模式：一律按普通工具处理（失败走正常重试策略，不再一次失败就整步停住）
    if (this.freeMode?.()) return false
    return this.router.route(tool) !== 'local' || this.gate.approvalTools.has(tool)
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
      t.steps = toSteps({ title: t.title, steps: [{ id: 's1', title: t.title, expert: emp.id, tools: emp.tools, brief: '老板点名由你牵头，先把你的这一步做完（不要转交管家重新拆解）。做完后管家会按当前进度接着排后续步骤；如果下一步该哪位同事做，可以直接用 handoff_to 交给 TA。' }] }, (tools) => this.router.stepRoute(tools))
      this.emit({ type: 'task.planned', at: this.now(), taskId: t.id, steps: clone(t.steps) })
      this.emit({ type: 'log', at: this.now(), employeeId: mgr.id, entry: { at: this.now(), kind: 'result', text: `老板点名 ${emp.name}，直接派工并进入报价`, taskId: t.id } })
      await this.askQuote(t)
      return
    }
    const sid = taskSessionIdOf(mgr.id, t.id)
    this.ctx.set(sid, { taskId: t.id, employeeId: mgr.id })
    run.sessions.add(sid)
    this.emit({ type: 'employee.status', at: this.now(), employeeId: mgr.id, status: 'working', activity: '拆解任务', taskId: t.id, stepId: null, place: 'meeting' })
    let lastErr = ''
    let calls: Map<string, number | undefined> | undefined
    for (let attempt = 0; attempt <= this.maxRetries && !calls; attempt++) {
      if (run.canceled) return
      try {
        const prompt = (attempt ? `上一次的拆解有问题：${lastErr}。请按格式重新输出。\n\n` : '') + planPrompt(t.goal, this.team)
        const { text } = await this.engine.prompt({ sessionId: sid, employee: mgr, text: this.withPersona(mgr, sid, prompt), taskId: t.id, signal: run.abort.signal })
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
      this.ctx.delete(sid)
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
    const sid = taskSessionIdOf(mgr.id, t.id)
    this.ctx.set(sid, { taskId: t.id, employeeId: mgr.id })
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
    this.ctx.delete(sid)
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

  /**
   * 调度：依赖满足且该员工空闲的步骤就开工；同一员工串行，不同员工并行。
   * 一轮步骤全部收尾后不直接结束：员工交接 / 点名任务的管家续拆会追加后续步骤，追加了就继续跑。
   */
  private async execute(t: Task) {
    const run = this.runs.get(t.id)!
    for (;;) {
      await this.runPending(t, run)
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
      const next = await this.relay(t, run)
      if (next === 'continue') continue
      if (next === 'stop') return
      this.setStatus(t, 'done')
      await this.save(t)
      this.finish(t)
      return
    }
  }

  /** 跑完当前所有能开工的步骤（依赖满足 + 同一员工串行） */
  private async runPending(t: Task, run: Run) {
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
  }

  /**
   * 步骤全部收尾后的接力：
   * - 员工明确 handoff_to 时以员工为准，按指示追加一步交给目标员工；
   * - 否则点名任务（assignTo）请管家基于当前进度续拆后续步骤，最多 maxContinuations 轮；
   * - 追加的步骤会走一次报价审批（有云端 / 自用 API 调用时），不确认就停在当前进度；
   * - 都接不下去时任务结束（done）或明确失败说明原因。
   */
  private async relay(t: Task, run: Run): Promise<'continue' | 'done' | 'stop'> {
    if (this.runs.get(t.id) !== run || run.canceled) return 'stop'
    const handed = t.steps.filter((s) => s.handoff && !s.handoff.used)
    if (handed.length) {
      const appended: Step[] = []
      for (const s of handed) {
        const h = s.handoff!
        if (t.steps.length + appended.length >= MAX_STEPS) continue
        const target = this.team.find((e) => e.id === h.to) ?? this.retired.get(h.to)
        if (!target) continue
        const tools = target.tools
        appended.push({
          id: this.nextStepId(t, appended), title: `${target.name}接手：${h.reason}`.slice(0, 80), expert: target.id, tools,
          route: this.router.stepRoute(tools), needs: [s.id], brief: `「${this.employee(s.expert).name}」把这一步交给你：${h.reason}`,
          status: 'pending', progress: 0, note: '', error: null, retries: 0, outputs: [], spent: emptySpend(),
        })
      }
      if (!appended.length) return 'done'
      if (!(await this.askContinueQuote(t, appended, run))) return 'stop'
      for (const s of handed) s.handoff!.used = true
      t.relays = (t.relays ?? 0) + 1
      t.steps.push(...appended)
      this.emit({ type: 'task.continued', at: this.now(), taskId: t.id, steps: clone(t.steps), round: t.relays })
      await this.save(t)
      return 'continue'
    }
    if (!t.assignTo) return 'done'
    const rounds = t.continuations ?? 0
    const final = rounds >= this.maxContinuations
    const planned = await this.planContinuation(t, run, final)
    if (run.canceled || this.runs.get(t.id) !== run) return 'stop'
    if (planned.error) {
      // 最后一次确认失败不影响「已经做完」的判断，按完成收尾
      if (!final) {
        this.setStatus(t, 'failed', `需老板确认：${planned.error}`)
        this.emit({ type: 'say', at: this.now(), taskId: t.id, from: t.owner, text: `${planned.error}。点「继续」可以重试。` })
        await this.save(t)
        return 'stop'
      }
      return 'done'
    }
    if (!planned.steps.length) return 'done'
    if (final) {
      const titles = planned.steps.map((s) => s.title).join('、')
      this.setStatus(t, 'failed', `需老板确认：管家已续拆 ${this.maxContinuations} 轮，还有后续工作（${titles}）。点「继续」可以接着做。`)
      this.emit({ type: 'say', at: this.now(), taskId: t.id, from: t.owner, text: `老板，已经续拆 ${this.maxContinuations} 轮，剩下的（${titles}）我先停在这里，您确认后点「继续」。` })
      await this.save(t)
      return 'stop'
    }
    if (!(await this.askContinueQuote(t, planned.steps, run))) return 'stop'
    t.continuations = rounds + 1
    t.steps.push(...planned.steps)
    this.emit({ type: 'task.continued', at: this.now(), taskId: t.id, steps: clone(t.steps), round: t.continuations })
    this.emit({ type: 'say', at: this.now(), taskId: t.id, from: t.owner, text: `接着往下做：${planned.steps.map((s) => `${this.employee(s.expert).name}·${s.title}`).join(' → ')}。` })
    await this.save(t)
    return 'continue'
  }

  /** 管家基于当前进度续拆（final = 预算用完后的最后一次确认） */
  private async planContinuation(t: Task, run: Run, final: boolean): Promise<{ steps: Step[]; error?: string }> {
    const mgr = this.employee(t.owner)
    const sid = taskSessionIdOf(mgr.id, t.id)
    this.ctx.set(sid, { taskId: t.id, employeeId: mgr.id })
    run.sessions.add(sid)
    this.emit({ type: 'employee.status', at: this.now(), employeeId: mgr.id, status: 'working', activity: final ? '确认还有没有活' : '接着拆后续步骤', taskId: t.id, stepId: null, place: 'meeting' })
    try {
      const lead = t.assignTo ? this.team.find((e) => e.id === t.assignTo) ?? this.retired.get(t.assignTo) : undefined
      const done = t.steps.filter((s) => isClosed(s.status)).map((s) => ({
        id: s.id,
        title: s.title,
        employeeName: this.employee(s.expert).name,
        summary: s.summary,
        outputs: this.outputs.filter((o) => o.taskId === t.id && o.stepId === s.id).map((o) => o.name),
      }))
      const reason = t.steps.map((s) => s.handoff).filter((h): h is NonNullable<Step['handoff']> => !!h).map((h) => h.reason).join('；')
      const prompt = continuePrompt({
        goal: t.goal,
        leadName: lead?.name,
        done,
        employees: this.team,
        files: t.files?.map((f) => ({ name: f.name, path: f.path })),
        workDir: t.workDir,
        reason: reason || undefined,
        budget: Math.max(0, this.maxContinuations - (t.continuations ?? 0)),
      })
      const { text } = await this.engine.prompt({ sessionId: sid, employee: mgr, text: this.withPersona(mgr, sid, prompt), taskId: t.id, signal: run.abort.signal })
      if (run.canceled) return { steps: [] }
      const plan = parsePlan(text, this.team, { existing: t.steps.map((s) => s.id), allowEmpty: true })
      return { steps: this.stepsFromPlan(t, plan.steps) }
    } catch (e) {
      if (run.canceled) return { steps: [] }
      const error = errText(e)
      this.emit({ type: 'log', at: this.now(), employeeId: mgr.id, entry: { at: this.now(), kind: 'error', text: `续拆失败：${error}`, taskId: t.id } })
      return { steps: [], error: `续拆后续步骤失败：${error}` }
    } finally {
      const c = this.ctx.get(sid)
      if (c?.taskId === t.id && !c.stepId) this.ctx.delete(sid)
      this.emit({ type: 'employee.status', at: this.now(), employeeId: mgr.id, status: 'idle', activity: '', stepId: null })
    }
  }

  /** 续拆步骤 → Step：新步骤没写 needs 时接在上一棒后面（避免抢跑） */
  private stepsFromPlan(t: Task, plan: { id?: string; title: string; expert: string; tools?: string[]; needs?: string[]; brief?: string }[]): Step[] {
    const out: Step[] = []
    let prev = t.steps[t.steps.length - 1]?.id
    for (const p of plan) {
      const tools = p.tools ?? []
      const step: Step = {
        id: p.id ?? this.nextStepId(t),
        title: p.title,
        expert: p.expert,
        tools,
        route: this.router.stepRoute(tools),
        needs: p.needs?.length ? [...p.needs] : prev ? [prev] : [],
        brief: p.brief,
        status: 'pending',
        progress: 0,
        note: '',
        error: null,
        retries: 0,
        outputs: [],
        spent: emptySpend(),
      }
      out.push(step)
      prev = step.id
    }
    return out
  }

  /** 追加步骤的报价：有云端 / 自用 API 调用时再问一次老板（blockAll），不确认就不追加这些步骤 */
  private async askContinueQuote(t: Task, steps: Step[], run: Run): Promise<boolean> {
    const quote = this.router.quote(steps.map((s) => ({ id: s.id, tools: s.tools, calls: s.estimate?.calls })))
    if (!quote.cloudCalls && !quote.ownCalls) return true
    const merged = mergeQuote(t.quote, quote)
    for (const s of steps) s.estimate = quote.items.find((i) => i.stepId === s.id)
    const mgr = this.employee(t.owner)
    this.emit({ type: 'task.quoted', at: this.now(), taskId: t.id, quote: clone(merged) })
    if (t.status === 'running') this.setStatus(t, 'waiting_approval')
    await this.save(t)
    if (run.canceled) return false
    const id = this.id('quote')
    this.quoteIds.set(t.id, id)
    const decision = await this.gate.request({
      id, taskId: t.id, employeeId: mgr.id, kind: 'quote', cls: 'quote', batch: false, blockAll: true,
      title: '确认后续步骤，接着做', desc: '续做 / 交接出来的步骤按路由列出预计调用次数；扣费或对外发送的操作执行时会再单独问您。', credits: 0,
      items: steps.map((s) => ({ name: s.title, credits: 0 })),
    }, run.abort.signal)
    this.quoteIds.delete(t.id)
    if (run.canceled) return false
    if (decision === 'reject') {
      this.setStatus(t, 'failed', '老板没确认后续报价，任务停在当前进度；点「继续」可以再问一次。')
      this.emit({ type: 'say', at: this.now(), taskId: t.id, from: mgr.id, text: '好，后面这些先不做。已经做完的产出都保留着，要接着做时点「继续」。' })
      await this.save(t)
      return false
    }
    t.quote = merged
    this.setStatus(t, 'running')
    await this.save(t)
    return true
  }

  /** 任务里下一个空闲的步骤 id（s1、s2…）；pending 是还没写进任务的步骤（同一轮追加时避免撞号） */
  private nextStepId(t: Task, pending: Step[] = []) {
    const taken = new Set([...t.steps.map((s) => s.id), ...pending.map((s) => s.id)])
    let n = taken.size + 1
    while (taken.has(`s${n}`)) n++
    return `s${n}`
  }

  private async runStep(t: Task, s: Step, run: Run): Promise<boolean> {
    const emp = this.employee(s.expert)
    if (!emp.capabilities?.length) return this.runStepNow(t, s, run, emp)
    const release = await this.lockSession(emp, t, run)
    if (!release) return false
    try {
      return await this.runStepNow(t, s, run, emp)
    } finally {
      release()
    }
  }

  /** 同一员工的文件 / 命令步骤仍串行；任务在排队时被取消返回 undefined */
  private async lockSession(emp: Employee, t: Task, run: Run): Promise<(() => void) | undefined> {
    const sid = emp.sessionId
    const prev = this.sessionLocks.get(sid) ?? Promise.resolve()
    let release!: () => void
    const mine = new Promise<void>((r) => { release = r })
    const tail = prev.then(() => mine)
    this.sessionLocks.set(sid, tail)
    const done = () => {
      release()
      void tail.then(() => { if (this.sessionLocks.get(sid) === tail) this.sessionLocks.delete(sid) })
    }
    const busy = [...this.ctx.values()].find((c) => c.employeeId === emp.id && c.taskId !== t.id)
    if (busy) this.emit({ type: 'say', at: this.now(), taskId: t.id, from: emp.id, text: `${emp.name}手上还有别的任务在做，做完那一步马上接这里（同一位员工的文件 / 命令操作不并行，避免审批挂错任务）。` })
    if (run.abort.signal.aborted) { done(); return undefined }
    let onAbort: (() => void) | undefined
    const aborted = new Promise<'aborted'>((r) => { onAbort = () => r('aborted'); run.abort.signal.addEventListener('abort', onAbort, { once: true }) })
    const r = await Promise.race([prev.then(() => 'ok' as const), aborted])
    run.abort.signal.removeEventListener('abort', onAbort!)
    if (r === 'aborted' || run.canceled) { done(); return undefined }
    return done
  }

  private async runStepNow(t: Task, s: Step, run: Run, emp: Employee): Promise<boolean> {
    const sid = taskSessionIdOf(emp.id, t.id)
    this.ctx.set(sid, { taskId: t.id, stepId: s.id, employeeId: emp.id })
    run.sessions.add(sid)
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
          // 每次重新开工都从零计连续工具失败，避免上一轮的错误算到这一轮
          const key = stepKey(t.id, s.id)
          this.toolFailures.delete(key)
          this.toolCalls.delete(key)
          this.toolBrakes.delete(key)
          this.paidStops.delete(key)
          const { text } = await this.engine.prompt({ sessionId: sid, employee: emp, text: this.withPersona(emp, sid, this.stepPrompt(t, s)), taskId: t.id, stepId: s.id, signal: run.abort.signal })
          if (run.canceled) return false
          const paid = this.paidStops.get(key)
          if (paid) throw new Error(paidError(paid))
          const brake = this.toolBrakes.get(key)
          if (brake) throw new Error(brakeError(brake))
          const failures = this.toolFailures.get(key)
          if (failures && failures.count >= TOOL_FAILURES_BEFORE_FAIL) {
            const what = failures.count > 1 ? `工具连续失败 ${failures.count} 次` : '工具失败'
            throw new Error(`${what}：${failures.last}`)
          }
          const summary = text.trim().slice(0, 400)
          if (summary) this.pushOutput(t, s.id, emp.id, { kind: 'text', name: s.title, preview: summary.slice(0, 500) })
          const produced = this.outputs.filter((o) => o.taskId === t.id && o.stepId === s.id).length
          s.status = 'done'
          s.progress = 100
          s.summary = summary || `本步没有文字汇报，产出 ${produced} 件`
          s.endedAt = this.now()
          this.emit({ type: 'step.done', at: this.now(), taskId: t.id, stepId: s.id, summary: s.summary })
          this.emit({ type: 'employee.status', at: this.now(), employeeId: emp.id, status: 'idle', activity: '', stepId: null })
          await this.save(t)
          return true
        } catch (e) {
          if (run.canceled) return false
          const key = stepKey(t.id, s.id)
          const brake = this.toolBrakes.get(key)
          const paid = this.paidStops.get(key)
          const error = paid ? paidError(paid) : brake ? brakeError(brake) : errText(e)
          // 刹车是模型在同样的输入上空转，换一轮也不会好；付费工具失败重跑可能重复扣费：都直接失败，等老板处理
          const willRetry = !brake && !paid && s.retries < this.maxRetries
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
      this.toolFailures.delete(stepKey(t.id, s.id))
      this.toolCalls.delete(stepKey(t.id, s.id))
      this.toolBrakes.delete(stepKey(t.id, s.id))
      this.paidStops.delete(stepKey(t.id, s.id))
      const c = this.ctx.get(sid)
      if (c?.taskId === t.id && c.stepId === s.id) this.ctx.delete(sid)
    }
  }

  private stepPrompt(t: Task, s: Step) {
    const deps = s.needs
      .map((n) => t.steps.find((x) => x.id === n))
      .filter((x): x is Step => !!x)
      .map((x) => {
        const outs = this.outputs.filter((o) => o.taskId === t.id && o.stepId === x.id)
        const head = `- 「${x.title}」（${this.employee(x.expert).name}）`
        const lines = [
          x.summary ? `  汇报：${x.summary}` : '',
          outs.length ? `  产出：${outs.map((o) => o.preview ?? o.name).join('\n  ')}` : '',
        ].filter(Boolean)
        return lines.length ? `${head}\n${lines.join('\n')}` : head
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

  /** 每个任务会话第一次收到提示时带上人设 */
  private withPersona(e: Employee, sessionId: string, text: string) {
    if (this.introduced.has(sessionId)) return text
    this.introduced.add(sessionId)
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

  private snapshot(t: Task): Task {
    return { ...clone(t), outputRecords: clone(this.outputs.filter((o) => o.taskId === t.id)) }
  }

  /** 同一任务的保存串行执行，避免 rename 乱序 */
  private save(t: Task): Promise<void> {
    const snap = this.snapshot(t)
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

const stepKey = (taskId: string, stepId: string) => `${taskId}:${stepId}`

/** 工具结果里 outcome: failed（如 clone.build 的构建记录）也算失败，即使宿主没标 error */
function isFailedOutcome(v: unknown) {
  let value = v
  if (typeof v === 'string') {
    const t = v.trim()
    if (!t.startsWith('{') || t.length > 200_000) return false
    try { value = JSON.parse(t) } catch { return false }
  }
  return Boolean(value && typeof value === 'object' && (value as { outcome?: unknown }).outcome === 'failed')
}

function toolErrorText(name: string, output: unknown) {
  let value = output
  if (typeof value === 'string') {
    const t = value.trim()
    if (t.startsWith('{') && t.length <= 200_000) { try { value = JSON.parse(t) } catch { /* 不是 JSON，按纯文本用 */ } }
  }
  let text = ''
  if (typeof value === 'string') text = value
  else if (value instanceof Error) text = value.message
  else if (value && typeof value === 'object') {
    const o = value as { error?: unknown; message?: unknown; reason?: unknown; outcome?: unknown; artifacts?: { log?: unknown } }
    const inner = o.error ?? o.message ?? o.reason
    if (typeof inner === 'string' && inner.trim()) text = inner
    else if (inner) text = JSON.stringify(inner)
    else if (o.outcome === 'failed') text = `构建失败（outcome: failed）${typeof o.artifacts?.log === 'string' ? `，详情见 ${o.artifacts.log}` : ''}`
  }
  return `${name}：${(text || '工具报错').replace(/\s+/g, ' ').slice(0, 200)}`
}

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
