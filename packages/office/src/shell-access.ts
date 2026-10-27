/**
 * 命令行能力（dsh 内置 pwsh / bash）的总开关与按任务临时开启。
 *
 * 产品默认关闭：Windows 上 dsh 的沙箱只限制写，不限制读和联网；AI 读到的视频 / 网页 / 上传文件里可能藏着诱导性内容。
 * - 总开关（settings['creative.shell']，默认 false）只由主进程持有，只能由老板在界面上经专用 IPC 切换；
 *   这里只读 `global()`，没有任何改总开关的方法，工具 / 模型 / 插件拿到本对象也改不了。
 * - 「仅本任务开启」：按 taskId 授予，任务结束（done / failed / canceled）即失效。
 * - 员工需要命令但没开：拒绝并给模型一段明确的中文说明，同时向界面发一张「需要开启命令行能力」卡（每个任务最多一张）。
 * 开启后每条命令仍走原有的命令规则检查 + 逐条审批（BuiltinPolicy / ApprovalGate），这里不放宽任何东西。
 */
import type { ToolDefinition } from '@toolbox/plugin-sdk'
import { handoffCallerOf } from './handoff'
import type { OfficeEvent, ShellChoice, ShellPrompt } from './types'

/** 主进程设置里的总开关字段（不经 settings:set，见 apps/desktop/src/main/creative-shell.ts） */
export const CREATIVE_SHELL_KEY = 'creative.shell'
/** 员工申请开启命令行能力的宿主工具（不是业务插件，只给有 shell 能力的员工会话） */
export const REQUEST_SHELL_TOOL = 'request_shell'
/** precheck 因为命令行能力没开而拒绝时的原因码 */
export const SHELL_DISABLED_CODE = 'shell_disabled'
export const SHELL_DISABLED_MESSAGE = '命令行能力未开启，请告诉用户：需要在设置里开启，或在弹窗里选择开启；不要尝试绕过。'
/** 设置页 / 开启确认框 / 任务里的提示卡共用的风险说明 */
export const SHELL_RISK_TEXT =
  '开启后，经你批准的命令可以读取你电脑上你能读取的任何文件，也可以访问网络；AI 读到的视频、网页、上传文件里如果藏有恶意内容，可能会诱导它提出危险命令。每条命令仍要你逐条批准，并显示完整内容。没有需要时建议保持关闭。'

export const SHELL_CHOICES: readonly ShellChoice[] = ['task', 'always', 'deny']

export type ShellVerdict = { ok: true } | { ok: false; code: string; error: string }

export interface ShellAccessOptions {
  /** 总开关当前值（主进程持有；只读） */
  global: () => boolean
  /** 员工会话 → 当前任务（TaskService.contextOf） */
  lookup?: (sessionId: string) => { taskId: string; employeeId: string } | undefined
  /** 发 shell.request / shell.resolved（TaskService.emit） */
  emit?: (ev: OfficeEvent) => void
  /** 是否需要把命令工具暴露给 dsh 的状态变了（按任务授予 / 失效），宿主据此更新 patch（dsh 空闲时重启） */
  onChange?: () => void
  /** 任务是否仍在进行（running / waiting_approval）；给了就只对进行中的任务接受提示卡选择，避免过期授予残留到重启 */
  isRunning?: (taskId: string) => boolean
  now?: () => number
}

const PURPOSE_MAX = 300
const COMMAND_MAX = 600
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s)

export class ShellAccess {
  private grants = new Set<string>()
  private declined = new Set<string>()
  /** 本任务已经发过提示卡（去重：每个任务最多一张） */
  private prompted = new Set<string>()
  private open = new Map<string, ShellPrompt>()

  constructor(private o: ShellAccessOptions) {}

  /** 这个任务现在能不能用命令（总开关 或 本任务临时开启） */
  enabledFor(taskId?: string): boolean {
    return this.o.global() === true || (!!taskId && this.grants.has(taskId))
  }

  /** 是否要把 pwsh / bash 暴露给 dsh 子进程：总开关开着，或有任务临时开启（精确到任务的放行由 check 决定） */
  exposed(): boolean {
    return this.o.global() === true || this.grants.size > 0
  }

  taskEnabled(taskId: string) {
    return this.grants.has(taskId)
  }

  /** 还没处理的提示卡 */
  pending(): ShellPrompt[] {
    return [...this.open.values()]
  }

  /** BuiltinPolicy 的 shell 开关检查：没开就拒绝（原因码 shell_disabled）并发一张提示卡 */
  check(sessionId: string | undefined, command = ''): ShellVerdict {
    const c = sessionId ? this.o.lookup?.(sessionId) : undefined
    if (c && this.enabledFor(c.taskId)) return { ok: true }
    if (!c && this.o.global() === true) return { ok: true } // 交给后面的工作区检查（没有任务时照样拒绝）
    const cmd = command.trim()
    return { ok: false, code: SHELL_DISABLED_CODE, error: this.ask(c, cmd ? '执行下面这条命令（已拦下，没有执行）' : '执行命令', cmd) }
  }

  /** request_shell：员工说明用途，申请开启；返回给模型的说明 */
  request(sessionId: string | undefined, purpose: string): string {
    const c = sessionId ? this.o.lookup?.(sessionId) : undefined
    if (!c) return '命令行能力只能在办公室任务里申请。'
    if (this.enabledFor(c.taskId)) {
      return '命令行能力已对本任务开启。如果你现在还看不到 pwsh / bash 工具，说明要等本步结束后才加载：请先结束本步，在总结里写清楚接下来要执行的命令和原因。每条命令仍要老板逐条审批。'
    }
    return this.ask(c, purpose.trim() || '执行命令')
  }

  private ask(c: { taskId: string; employeeId: string } | undefined, purpose: string, command?: string): string {
    if (!c) return SHELL_DISABLED_MESSAGE
    if (this.declined.has(c.taskId)) {
      return '命令行能力未开启：老板已选择本任务不开启。不要再尝试执行命令，也不要用别的办法绕过；改用业务工具或文件读写完成，做不到的在总结里说明。'
    }
    if (!this.prompted.has(c.taskId)) {
      this.prompted.add(c.taskId)
      const p: ShellPrompt = { taskId: c.taskId, employeeId: c.employeeId, purpose: clip(purpose, PURPOSE_MAX), ...(command ? { command: clip(command, COMMAND_MAX) } : {}), at: this.now() }
      this.open.set(c.taskId, p)
      this.o.emit?.({ type: 'shell.request', ...p })
    }
    return `${SHELL_DISABLED_MESSAGE}已在界面上请老板决定是否开启。在老板开启之前不要执行命令；先完成不需要命令的部分，并在总结里写清楚还需要执行什么命令、为什么。老板开启后，下一步就能使用命令（每条仍要逐条审批）。`
  }

  /**
   * 老板在提示卡上的选择（只由主进程的专用 IPC 调用）。
   * 'always' 只关掉提示卡：总开关由主进程自己写，这里改不了。
   */
  resolve(taskId: string, choice: ShellChoice): boolean {
    if (!SHELL_CHOICES.includes(choice)) throw new Error(`未知的选择：${String(choice)}`)
    if (this.o.isRunning && !this.o.isRunning(taskId)) {
      // 任务已结束或不存在：忽略，并清掉可能残留的提示卡
      this.close(taskId, 'expired')
      return false
    }
    if (choice === 'task') {
      const had = this.grants.has(taskId)
      this.grants.add(taskId)
      this.declined.delete(taskId)
      if (!had) this.o.onChange?.()
    } else if (choice === 'deny') this.declined.add(taskId)
    this.prompted.add(taskId)
    this.close(taskId, choice)
    return true
  }

  /** 总开关被老板切换后调用：开 → 所有提示卡按「一直开启」收起；状态变化交给宿主更新 patch */
  globalChanged() {
    if (this.o.global() === true) for (const id of [...this.open.keys()]) this.close(id, 'always')
    this.o.onChange?.()
  }

  /** 任务结束：临时开启失效，提示卡收起，去重记录清掉 */
  endTask(taskId: string) {
    const had = this.grants.delete(taskId)
    this.declined.delete(taskId)
    this.prompted.delete(taskId)
    this.close(taskId, 'expired')
    if (had) this.o.onChange?.()
  }

  private close(taskId: string, choice: ShellChoice | 'expired') {
    if (!this.open.delete(taskId)) return
    this.o.emit?.({ type: 'shell.resolved', at: this.now(), taskId, choice })
  }

  private now() {
    return this.o.now?.() ?? Date.now()
  }
}

/** 任务结束状态：临时开启的命令行能力在这些状态失效 */
export const SHELL_TASK_END = ['done', 'failed', 'canceled'] as const

/**
 * request_shell：有 shell 能力、但命令行能力没开时，员工用它说明用途、请老板决定是否开启。
 * 发起人会话由宿主在 run 之前用同一个 input 对象记下（与 handoff_to 相同，见 bindHandoffCaller）。
 * 工具本身只能「申请」：入参里写什么都改变不了总开关或授予结果。
 */
export function createRequestShellTool(access: () => ShellAccess | undefined): ToolDefinition {
  return {
    name: REQUEST_SHELL_TOOL,
    description: '命令行能力（pwsh / bash）默认关闭。确实需要执行命令、而业务工具和文件读写都做不到时调用：用一句话说明要执行什么命令、为什么。由老板决定是否开启；没开之前不要尝试用别的办法绕过。',
    parameters: {
      type: 'object',
      properties: { purpose: { type: 'string', description: '一句话说明要执行什么命令、为什么需要' } },
      required: ['purpose'],
    },
    run: async (input: { purpose?: unknown }) => {
      const a = access()
      if (!a) return { ok: false, error: '命令行能力只能在办公室任务里申请' }
      return { ok: true, message: a.request(handoffCallerOf(input), String(input?.purpose ?? '')) }
    },
  }
}
