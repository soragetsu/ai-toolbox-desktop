import type { ToolDefinition } from '@toolbox/plugin-sdk'
import { REQUEST_SHELL_TOOL, type Employee, type OfficeEngine } from '@toolbox/office'
import type { AgentEvent, ChatMessage, ToolGate, ToolGateRequest } from '../core'
import type { DirectAdapter } from '../direct-adapter'
import type { DshAdapter } from '../dsh-adapter'

/**
 * 办公室员工会话的引擎（packages/office 的 OfficeEngine）：
 * - DshOfficeEngine：同一个 dsh 进程里每个员工的每个任务一个会话 office-<id>@<taskId>，工具子集由 toolbox-bridge 在 agent/created 里 restrict；
 * - DirectOfficeEngine：DirectAdapter + 每个会话自己的历史，工具按员工注册表过滤；
 * - FallbackOfficeEngine：首选 dsh，不可用时 Direct 兜底（dsh 没装 / 下载失败 / mac）。
 * 人设由 TaskService 拼在员工第一次被派活的提示最前面，这里不再加。
 */

/** 引擎事件回调：原样转给 TaskService.onAgentEvent（映射成操作窗口日志、成功的工具调用记一次 spend） */
export type SessionEventSink = (sessionId: string, ev: AgentEvent) => void

/**
 * 已结束（取消）的会话：dsh 没有 cancel，旧回合可能还会继续调工具，统一在审批前拒掉。
 * 下一次 prompt 同一会话时解除。
 */
export class SessionGuard {
  private ended = new Set<string>()
  private reported = new Set<string>()
  end(sessionId: string) {
    this.ended.add(sessionId)
    this.reported.delete(sessionId)
  }
  open(sessionId: string) {
    this.ended.delete(sessionId)
    this.reported.delete(sessionId)
  }
  /**
   * 事件出口过滤：已结束会话只放行 1 条明确的终止记录（第一条被拒绝的工具结果），
   * 其余工具调用 / 拒绝 / 文本一律丢弃，不再逐条刷「不再执行工具」。其它事件原样放行。
   */
  forward(sessionId: string, ev: AgentEvent): boolean {
    if (!this.isEnded(sessionId)) return true
    if (ev.type !== 'tool_call' && ev.type !== 'tool_result' && ev.type !== 'text') return true
    if (ev.type === 'tool_result' && ev.error && !this.reported.has(sessionId)) {
      this.reported.add(sessionId)
      return true
    }
    return false
  }
  isEnded(sessionId?: string) {
    return !!sessionId && this.ended.has(sessionId)
  }
  /** 包一层宿主 gate：已结束会话的工具调用直接拒绝，其余交给 inner（没有 inner 时放行） */
  wrap(inner?: ToolGate): ToolGate {
    return {
      check: async (req: ToolGateRequest, opts) => {
        if (this.isEnded(req.sessionId)) return { ok: false, error: '任务已取消，不再执行工具' }
        return inner ? inner.check(req, opts) : { ok: true }
      },
    }
  }
}

/** 员工允许的工具（过滤成已注册的）；extra = 不属于业务插件的宿主工具（如 handoff_to） */
export const toolsFor = (employee: Pick<Employee, 'tools'>, registered: ToolDefinition[], extra: string[] = []) => {
  const allow = new Set([...employee.tools, ...extra])
  return registered.filter((t) => allow.has(t.name))
}

type PromptReq = Parameters<OfficeEngine['prompt']>[0]

export class DirectOfficeEngine implements OfficeEngine {
  readonly id = 'direct'
  private histories = new Map<string, ChatMessage[]>()
  private running = new Map<string, Set<AbortController>>()

  constructor(
    private adapter: DirectAdapter,
    private tools: () => ToolDefinition[],
    private opts: { onEvent?: SessionEventSink; guard?: SessionGuard; extraTools?: string[] } = {},
  ) {}

  async prompt({ sessionId, employee, text, signal }: PromptReq) {
    this.opts.guard?.open(sessionId)
    const ac = new AbortController()
    const onAbort = () => ac.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const set = this.running.get(sessionId) ?? new Set()
    set.add(ac)
    this.running.set(sessionId, set)
    const history = this.histories.get(sessionId) ?? []
    const messages: ChatMessage[] = [...history, { role: 'user', content: text }]
    let cur = ''
    let error: string | undefined
    try {
      await this.adapter.chat(
        messages,
        toolsFor(employee, this.tools(), this.opts.extraTools),
        (ev) => {
          if (ev.type === 'text') cur += ev.delta
          else if (ev.type === 'tool_call') cur = ''
          else if (ev.type === 'error') error = ev.message
          if (ev.type !== 'done' && (this.opts.guard?.forward(sessionId, ev) ?? true)) this.opts.onEvent?.(sessionId, ev)
        },
        { signal: ac.signal, sessionId },
      )
    } finally {
      signal?.removeEventListener('abort', onAbort)
      set.delete(ac)
    }
    if (ac.signal.aborted) throw new Error('已取消')
    if (error) {
      // 失败的提示也留在会话里（与 dsh 会话一致）：人设只在第一条提示里，重试时模型仍要看得到
      this.histories.set(sessionId, messages)
      throw new Error(error)
    }
    // 只保留文本往来作为会话上下文（工具往返已体现在助手的总结里）
    this.histories.set(sessionId, [...messages, { role: 'assistant', content: cur }])
    return { text: cur }
  }

  async endSession(sessionId: string) {
    this.opts.guard?.end(sessionId)
    for (const ac of this.running.get(sessionId) ?? []) ac.abort()
    this.running.delete(sessionId)
    this.histories.delete(sessionId)
  }
}

/**
 * 有 dsh 内置能力的员工每步提示前加一段：工作区在哪、能做什么、边界是什么。
 * shellOn = 本任务命令行能力开着（总开关或本任务临时开启）；默认 false（命令行能力默认关闭）。
 */
export function workspaceNote(employee: Pick<Employee, 'capabilities'>, cwd: string, platform = process.platform, shellOn = false) {
  const caps = employee.capabilities ?? []
  const shell = platform === 'win32' ? 'pwsh' : 'bash'
  return [
    `【任务工作区】${cwd}`,
    caps.includes('writeFiles') ? '可以用 read / write / edit 读写这个目录里的文件（用相对路径），写好的代码 / 文案 / 配置放这里；' : '',
    caps.includes('writeFiles') ? '业务工具回传的产物（数据目录下 assets / clone / render 里的文件）可以用 read / read_image 按回传的绝对路径只读查看，不能写、也不必先复制；' : '',
    caps.includes('shell') && shellOn ? `可以用 ${shell} 在这个目录里执行命令，每条命令都会先等老板审批，能用业务工具完成的事不要用命令；` : '',
    caps.includes('shell') && !shellOn ? `命令行能力（${shell}）当前没有开启（为了安全默认关闭）：确实需要执行命令、业务工具和文件读写都做不到时，先调用 ${REQUEST_SHELL_TOOL} 说明用途，由老板决定是否开启；不要尝试用别的办法绕过；` : '',
    '除此之外不要读写工作区以外的文件，越界会被拒绝。',
  ].filter(Boolean).join('')
}

export class DshOfficeEngine implements OfficeEngine {
  readonly id = 'dsh'
  private running = new Map<string, Set<AbortController>>()

  constructor(
    private dsh: Pick<DshAdapter, 'promptSession'>,
    private opts: {
      onEvent?: SessionEventSink
      guard?: SessionGuard
      /** taskId → 任务工作区（绝对路径）；员工有内置能力时把会话工作目录切过去 */
      workspaceOf?: (taskId: string) => string
      /** taskId → 本任务命令行能力是否开着（ShellAccess.enabledFor）；不给 = 没开 */
      shellEnabled?: (taskId: string) => boolean
    } = {},
  ) {}

  async prompt({ sessionId, employee, text, taskId, signal }: PromptReq) {
    this.opts.guard?.open(sessionId)
    const ac = new AbortController()
    const onAbort = () => ac.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const set = this.running.get(sessionId) ?? new Set()
    set.add(ac)
    this.running.set(sessionId, set)
    try {
      const cwd = employee.capabilities?.length && this.opts.workspaceOf ? this.opts.workspaceOf(taskId) : undefined
      const body = cwd ? `${workspaceNote(employee, cwd, process.platform, this.opts.shellEnabled?.(taskId) === true)}\n\n${text}` : text
      return await this.dsh.promptSession(sessionId, body, (ev) => ev.type !== 'done' && (this.opts.guard?.forward(sessionId, ev) ?? true) && this.opts.onEvent?.(sessionId, ev), ac.signal, { cwd, intro: employee.persona })
    } finally {
      signal?.removeEventListener('abort', onAbort)
      set.delete(ac)
    }
  }

  /** dsh 没有 cancel：不再等待本回合，之后该会话的工具调用由 SessionGuard 拒绝 */
  async endSession(sessionId: string) {
    this.opts.guard?.end(sessionId)
    for (const ac of this.running.get(sessionId) ?? []) ac.abort()
    this.running.delete(sessionId)
  }
}

/**
 * 记录各会话的工具调用次数，供 FallbackOfficeEngine 判断“本轮是否已经执行过工具”。
 * 用 sink 包住给引擎的事件回调即可。
 */
export class ToolActivity {
  private counts = new Map<string, number>()
  sink(inner?: SessionEventSink): SessionEventSink {
    return (sessionId, ev) => {
      if (ev.type === 'tool_result') this.counts.set(sessionId, (this.counts.get(sessionId) ?? 0) + 1)
      inner?.(sessionId, ev)
    }
  }
  /** 返回一个函数：从现在起该会话是否执行过工具 */
  since(sessionId: string) {
    const n0 = this.counts.get(sessionId) ?? 0
    return () => (this.counts.get(sessionId) ?? 0) > n0
  }
}

export interface FallbackOptions {
  /** 首选引擎当前是否可用（例如 dsh 进程健康、AgentCore 没降级）；返回 false 时直接走兜底 */
  usable: () => boolean
  /** 首选引擎出错且之后变得不可用（进程退出等）时调用，宿主据此记录降级 */
  onFailure?: (reason: string) => void
  log?: (...a: unknown[]) => void
  /** 首选引擎的事件经 activity.sink 包过时，出错后据此决定能否用兜底重跑 */
  activity?: ToolActivity
}

/**
 * 首选 + 兜底：首选不可用时直接用兜底。首选本轮出错时：
 * - 首选仍可用（普通的模型 / 会话错误）→ 原样抛出，交给 TaskService 的自动重试；
 * - 首选已不可用（dsh 进程退出等）→ 降级；本轮还没执行过工具就用兜底重跑，执行过就只报错，避免重复扣费 / 重复生成。
 */
export class FallbackOfficeEngine implements OfficeEngine {
  constructor(private primary: OfficeEngine, private fallback: OfficeEngine, private opts: FallbackOptions) {}

  get active() {
    return this.opts.usable() ? 'primary' : 'fallback'
  }

  async prompt(req: PromptReq) {
    if (!this.opts.usable()) return this.fallback.prompt(req)
    const touched = this.opts.activity?.since(req.sessionId) ?? (() => false)
    try {
      return await this.primary.prompt(req)
    } catch (e: any) {
      if (req.signal?.aborted) throw e
      if (this.opts.usable()) throw e
      const reason = String(e?.message ?? e)
      this.opts.log?.('[office] 首选引擎不可用，改用兜底：', reason)
      this.opts.onFailure?.(reason)
      if (touched()) throw e
      return this.fallback.prompt(req)
    }
  }

  async endSession(sessionId: string) {
    await Promise.all([this.primary.endSession(sessionId).catch(() => {}), this.fallback.endSession(sessionId).catch(() => {})])
  }
}
