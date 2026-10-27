/**
 * 审批闸门：dsh 侧在 DshBridge.invokeTool、Direct 侧在 tool.run 之前调同一个 check()。
 * 只有 requiresApproval 为真的工具才停下；按 sessionId 找到员工和任务，只阻塞这一个员工。
 * 「本任务内同类都批准」记住 (taskId, tool.name)，任务结束后 clearTask() 清掉。
 */
import { toolLabel } from './cost-router'
import type { ApprovalCheck, ApprovalDecision, ApprovalKind, ApprovalRequest, ApprovalResult, OfficeEvent, ShellApprovalDetail } from './types'

/** sessionId → 当前在跑的员工 / 任务 / 步骤（TaskService 提供） */
export interface GateContext {
  taskId: string
  stepId?: string
  employeeId: string
}

export interface ApprovalGateOptions {
  emit?: (ev: OfficeEvent) => void
  lookup?: (sessionId: string) => GateContext | undefined
  now?: () => number
  newId?: () => string
  /**
   * 免费模式（试用期不扣积分，settings.billingFree）：只跳过「扣积分」这一类审批，
   * 「对外发送 / 命令行」这两类照旧必须老板点头（那是安全边界，与计费无关）。
   */
  freeMode?: () => boolean
  /**
   * 完全权限模式（settings['creative.fullAccess']，默认关）：跳过**全部**审批，
   * 含对外发送与命令行。默认关闭，只有老板在设置页显式打开；面向客户的版本不要开。
   */
  fullAccess?: () => boolean
}

/** 对外发送类工具；其余需要审批的按「扣积分 / 付费 API」处理 */
export function approvalKindOf(tool: string): Exclude<ApprovalKind, 'quote'> {
  // analyze.fetchRef：用老板的抖音登录态访问抖音取片，属于对外请求；
  // dsh.shell：dsh 内置命令行，Windows 沙箱不隔离网络，命令可能对外发请求
  return /^douyin\.|^leads\.(sendReply|auto\.)|^service\.reply$|^analyze\.fetchRef$|^dsh\.shell$/.test(tool) ? 'external' : 'credits'
}

export function needsApproval(tool: ApprovalCheck['tool'], input: unknown): boolean {
  const r = tool.requiresApproval
  if (typeof r === 'function') {
    try { return !!r(input) } catch { return true }
  }
  return !!r
}

interface Pending {
  req: ApprovalRequest
  resolve: (d: ApprovalDecision) => void
}

type Listener = (e: { type: 'requested'; req: ApprovalRequest } | { type: 'resolved'; req: ApprovalRequest; decision: ApprovalDecision; auto: boolean }) => void

export class ApprovalGate {
  private pendingMap = new Map<string, Pending>()
  private sameKind = new Map<string, Set<string>>()
  private listeners = new Set<Listener>()
  private seq = 0
  /** 见过需要审批的工具名（付费 / 对外发送）：TaskService 据此判断失败后能不能自动重试 */
  readonly approvalTools = new Set<string>()

  constructor(private opts: ApprovalGateOptions = {}) {}

  /** TaskService 构造时调用：提供 sessionId 查找与事件出口 */
  bind(o: Pick<ApprovalGateOptions, 'emit' | 'lookup'>) {
    if (o.emit) this.opts.emit = o.emit
    if (o.lookup) this.opts.lookup = o.lookup
  }

  /** 内部订阅（TaskService 用来同步任务 / 步骤状态并持久化） */
  subscribe(fn: Listener) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private now() { return this.opts.now?.() ?? Date.now() }
  private emit(ev: OfficeEvent) { this.opts.emit?.(ev) }
  private notify(e: Parameters<Listener>[0]) { for (const l of this.listeners) l(e) }

  /** opts.signal 中止时撤掉这条待批项（按拒绝处理） */
  async check(req: ApprovalCheck, opts: { signal?: AbortSignal } = {}): Promise<ApprovalResult> {
    if (!needsApproval(req.tool, req.input)) return { ok: true }
    // 完全权限模式：一律放行（含命令行 / 对外发送），不再记入 approvalTools（失败按普通工具处理）
    if (this.opts.fullAccess?.()) return { ok: true }
    // 免费模式：扣积分类审批直接放行；对外发送 / 命令行仍然要审
    if (this.opts.freeMode?.() && approvalKindOf(req.tool.name) === 'credits') return { ok: true }
    this.approvalTools.add(req.tool.name)
    const name = req.tool.name
    const shell = name === SHELL_TOOL ? shellDetailOf(req.input) : undefined
    if (name === SHELL_TOOL && !shell) return { ok: false, error: '命令审批缺少完整命令内容，已拒绝' }
    // 不属于办公室员工会话（如专家团聊天）：沿用现有行为，不拦；命令一律要有员工 / 任务才能审批
    const ctx = req.sessionId ? this.opts.lookup?.(req.sessionId) : undefined
    if (!ctx) return shell ? { ok: false, error: '不在办公室任务里，不能执行命令' } : { ok: true }
    const est = req.tool.estimate ? safe(() => req.tool.estimate!(req.input, req.route)) : undefined
    const label = toolLabel(name)
    const decision = await this.request({
      taskId: ctx.taskId,
      stepId: ctx.stepId,
      employeeId: ctx.employeeId,
      kind: approvalKindOf(name),
      cls: name,
      tool: name,
      // 命令每条都要老板单独看：不提供「同类都批准 / 本任务都批准」
      batch: !shell,
      blockAll: false,
      title: label === name ? name : `${label}（${name}）`,
      desc: req.tool.description,
      ...(shell ? { shell } : {}),
      credits: 0,
      items: est?.items.map((i) => ({ name: i.note ?? i.tool, credits: 0 })),
      route: req.route,
      sessionId: req.sessionId,
      callId: req.callId,
    }, opts.signal)
    return decision === 'reject' ? { ok: false, error: `老板拒绝：${label}。请换一种不需要这项操作的做法，或说明原因。` } : { ok: true }
  }

  /** 通用审批（报价确认也走这里）；同类已批准时直接通过并发出 auto 事件 */
  request(r: Omit<ApprovalRequest, 'id' | 'createdAt'> & { id?: string }, signal?: AbortSignal): Promise<ApprovalDecision> {
    if (signal?.aborted) return Promise.resolve('reject')
    const req: ApprovalRequest = { ...r, id: r.id ?? this.opts.newId?.() ?? `ap_${Date.now().toString(36)}_${++this.seq}`, createdAt: this.now() }
    if (req.cls === SHELL_TOOL || req.shell) req.batch = false
    if (req.batch && this.sameKind.get(req.taskId)?.has(req.cls)) {
      this.emit({ type: 'approval.requested', at: req.createdAt, approval: req, auto: true })
      this.notify({ type: 'resolved', req, decision: 'approve', auto: true })
      return Promise.resolve('approve')
    }
    return new Promise((resolve) => {
      this.pendingMap.set(req.id, { req, resolve })
      this.emit({ type: 'approval.requested', at: req.createdAt, approval: req })
      this.notify({ type: 'requested', req })
      signal?.addEventListener('abort', () => this.resolve(req.id, 'reject'), { once: true })
    })
  }

  resolve(approvalId: string, decision: ApprovalDecision): void {
    const p = this.pendingMap.get(approvalId)
    if (!p) return
    this.pendingMap.delete(approvalId)
    if (decision === 'approve_same_kind' && p.req.batch) {
      const set = this.sameKind.get(p.req.taskId) ?? new Set<string>()
      set.add(p.req.cls)
      this.sameKind.set(p.req.taskId, set)
    }
    this.emit({ type: 'approval.resolved', at: this.now(), approvalId, decision })
    this.notify({ type: 'resolved', req: p.req, decision, auto: false })
    p.resolve(decision)
  }

  pending(taskId?: string): ApprovalRequest[] {
    return [...this.pendingMap.values()].map((p) => p.req).filter((r) => !taskId || r.taskId === taskId)
  }

  /** 付费工具失败后撤掉它的「同类都批准」：重新提交必须老板再点一次（不自动重提） */
  revokeSameKind(taskId: string, cls: string) {
    this.sameKind.get(taskId)?.delete(cls)
  }

  /** 任务结束 / 取消：拒绝该任务所有待批项，清掉「同类都批准」 */
  clearTask(taskId: string) {
    for (const r of this.pending(taskId)) this.resolve(r.id, 'reject')
    this.sameKind.delete(taskId)
  }
}

/** dsh 内置命令的审批工具名（与 @toolbox/agent 的 SHELL_APPROVAL_TOOL 一致） */
export const SHELL_TOOL = 'dsh.shell'

function shellDetailOf(input: unknown): ShellApprovalDetail | undefined {
  const i = input as Partial<ShellApprovalDetail> | undefined
  if (!i || typeof i.command !== 'string' || !i.command.trim() || typeof i.cwd !== 'string') return undefined
  const files = Array.isArray(i.files) ? i.files.filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string').map((f) => ({ path: f.path, content: f.content })) : undefined
  return { command: i.command, cwd: i.cwd, ...(files?.length ? { files } : {}) }
}

function safe<T>(fn: () => T): T | undefined {
  try { return fn() } catch { return undefined }
}
