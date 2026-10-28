import { emptyUntilReady } from './read-guard'
import { ipcMain, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { outputsOf } from './office-outputs'

export { outputsOf }
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import {
  ArtifactReadGate, BuiltinPolicy, builtinToolsFor, DirectAdapter, DirectOfficeEngine, DshOfficeEngine, FallbackOfficeEngine, SessionGuard, taskWorkspaceDir, ToolActivity,
  type DshAdapter, type LlmResolver, type ToolGate,
} from '@toolbox/agent'
import { FileTaskStore } from '@toolbox/office/node'
import { ApprovalGate, CostRouter, TaskService, createHandoffTool, HANDOFF_TOOL, bindHandoffCaller, isCustomEmployee, mergeEmployees, sanitizeEmployee, EMPLOYEE_LIMITS, hasCapability, hypitSkillReadRootsFor, REQUEST_SHELL_TOOL, ShellAccess, SHELL_TASK_END, type AddCommentInput, type ApprovalDecision, type CreateTaskRequest, type Employee, type ExpertLike, type OfficeEngine, type OfficeTool, type Task } from '@toolbox/office'
import { hypitSkillDirs } from '@toolbox/plugin-clone'
import { bindShellAccess, shellAccess, shellGlobal } from './creative-shell'
import { fullAccessOn } from './creative-full-access'

/**
 * AI 办公室主进程接线（docs/OFFICE-P1-PLAN.md §4）：
 * - TaskService（packages/office）管任务状态机与持久化，员工会话走 dsh（高级模式可用时）或 DirectAdapter；
 * - 审批：DshBridge.invokeTool / DirectAdapter 在 tool.run 之前调同一个 ApprovalGate（经 SessionGuard 包一层，取消的会话直接拒绝）；
 * - IPC：office:employees / listTasks / createTask / confirmQuote / resolveApproval / cancelTask / resumeTask / assignStep，事件推送 office:event。
 */
export interface OfficeHost {
  win: () => BrowserWindow | undefined
  ctx: () => PluginContext
  userData: string
  /** AgentCore 当前全部工具 */
  tools: () => ToolDefinition[]
  /** 专家团专家（员工复用其偏好提示词） */
  experts: () => ExpertLike[]
  customEmployees: () => unknown
  updateCustomEmployees: (custom: unknown) => void
  /** 办公室员工用的模型（每轮解析） */
  llm: LlmResolver
  /** 高级模式下的 dsh 适配器（与 AI 助手共用同一个进程）；没有时只走 Direct */
  dsh?: DshAdapter
  /** dsh 当前能否用于办公室（进程健康、AgentCore 没降级、没选自定义模型） */
  dshUsable?: () => boolean
}

let service: TaskService | undefined
let ready: Promise<TaskService> | undefined
let hostRef: OfficeHost | undefined
let engineId: 'dsh' | 'direct' = 'direct'

const BUSINESS_TOOL_PREFIXES = ['image.', 'video.', 'editor.', 'service.', 'leads.', 'analyze.', 'web.', 'clone.', 'render.', 'douyin.']
export const officeBusinessTools = (tools: ToolDefinition[]): OfficeTool[] => tools
  .filter((t) => BUSINESS_TOOL_PREFIXES.some((prefix) => t.name.startsWith(prefix)))
  .map((t) => ({ name: t.name, description: t.description || t.name }))

/** 基础员工会话 → 允许的工具（任务会话复用规则；启动 dsh 前写进 patch，restrict 前再过滤成已注册的工具） */
export function officeSessionTools(experts: ExpertLike[] = [], custom?: unknown) {
  // request_shell：有 shell 能力的员工在命令行能力没开时用它请老板决定（工具本身改不了开关）
  return Object.fromEntries(mergeEmployees(custom, experts).map((e: Employee) => [e.sessionId, [...e.tools, HANDOFF_TOOL, ...(hasCapability(e, 'shell') ? [REQUEST_SHELL_TOOL] : [])]]))
}

/** 命令工具是否暴露给 dsh：总开关开着，或有任务临时开启（办公室没初始化时只看总开关） */
export const officeShellExposed = () => shellAccess()?.exposed() ?? shellGlobal()

/**
 * 基础员工会话 → 开放的内置工具（read / write / edit / read_image / pwsh|bash），任务会话按员工能力复用规则。
 * 没有能力的员工、经理、获客、客服、AI 助手 / 专家团会话都不在这里，拿不到任何内置工具。
 */
export function officeSessionBuiltins(experts: ExpertLike[] = [], custom?: unknown) {
  return Object.fromEntries(
    mergeEmployees(custom, experts)
      .map((e: Employee) => [e.sessionId, builtinToolsFor(e.capabilities)] as const)
      .filter(([, names]) => names.length),
  )
}

/** 员工名单变了：同步给 dsh（工具子集 / 内置工具在 patch 里，dsh 会在空闲时重启生效） */
function syncDshSessions(h: OfficeHost) {
  h.dsh?.updateSessions({
    sessionTools: officeSessionTools(h.experts(), h.customEmployees()),
    sessionBuiltins: officeSessionBuiltins(h.experts(), h.customEmployees()),
    shellEnabled: officeShellExposed(),
  })
}

/**
 * 员工主动交接工具（handoff_to）：不是业务插件，由主进程单独注册进 AgentCore，
 * 办公室会话按员工工具子集放开；执行时按员工会话记到当前步骤（见 TaskService.handoff）。
 * team 在注册时给一份快照（dsh 启动前要注册工具，这时办公室还没初始化）；不传就实时读注册表。
 */
export function officeHandoffTool(team?: Employee[]) {
  return createHandoffTool({
    employees: () => {
      if (team) return team
      try { return mergedEmployees() } catch { return [] }
    },
    handoff: async (sessionId, to, reason) => {
      const s = officeService()
      if (!s) return { ok: false, error: '办公室还没初始化' }
      return s.handoff(sessionId, to, reason)
    },
  })
}

export function initOffice(host: OfficeHost) {
  hostRef = host
  ready = (async () => {
    const employees = mergeEmployees(host.customEmployees(), host.experts(), officeBusinessTools(host.tools()).map((t) => t.name))
    const router = new CostRouter({ settings: () => host.ctx().settings })
    // 免费模式（试用期不扣积分，settings.billingFree，默认开）：不弹计费审批、付费工具失败按普通失败重试。
    // 完全权限模式（settings['creative.fullAccess']，默认关）：连对外发送与命令行的审批也跳过。
    const freeMode = () => (host.ctx().settings as { billingFree?: boolean } | undefined)?.billingFree !== false
    const gate = new ApprovalGate({ freeMode, fullAccess: fullAccessOn })
    const store = new FileTaskStore(host.userData)
    const guard = new SessionGuard()
    const activity = new ToolActivity()
    let svc: TaskService | undefined
    // 命令行能力：总开关只读（主进程 creative-shell.ts 持有），按任务临时开启在这里；任务结束即失效
    const shell = new ShellAccess({
      global: shellGlobal,
      lookup: (sid) => svc?.contextOf(sid),
      emit: (ev) => svc?.emit(ev),
      isRunning: (id) => { const st = svc?.getTask(id)?.status; return st === 'running' || st === 'waiting_approval' },
      onChange: () => syncDshSessions(host),
    })
    bindShellAccess(shell, () => syncDshSessions(host))
    const sink = activity.sink((sessionId, ev) => {
      svc?.onAgentEvent(sessionId, ev)
      // 生图 / 生视频 / 配音的产物挂到当前步骤（指向素材库路径，不复制文件）
      if (svc && ev.type === 'tool_result' && !ev.error) for (const o of outputsOf(ev.output)) void svc.addOutput(sessionId, o)
    })
    // 同一个 gate 给 dsh 与 Direct：非办公室会话（AI 助手 / 专家团）ApprovalGate 直接放行
    const hostGate: ToolGate = guard.wrap({
      check: (req, opts) => {
        // handoff_to：gate.check 与 tool.run 拿到的是同一个 input 对象，先记下发起交接的员工会话
        if (req.tool.name === HANDOFF_TOOL || req.tool.name === REQUEST_SHELL_TOOL) bindHandoffCaller(req.input, req.sessionId)
        return gate.check({ tool: req.tool, input: req.input, sessionId: req.sessionId, callId: req.callId, route: router.route(req.tool.name) }, opts)
      },
    })
    const direct = new DirectAdapter(host.ctx(), host.llm, 12)
    direct.gate = hostGate
    // 工具的 ctx.workspace：办公室任务会话 → <工作区根>/<taskId>（render-kit 自定义层只读这里面的文件）
    const toolWorkspaceOf = (sid: string) => {
      const taskId = svc?.contextOf(sid)?.taskId
      return taskId ? taskWorkspaceDir(host.dsh?.workspaceRoot ?? join(host.ctx().dataDir, 'workspaces'), taskId) : undefined
    }
    direct.workspaceOf = toolWorkspaceOf
    if (host.dsh) host.dsh.toolWorkspaceOf = toolWorkspaceOf
    const directEngine = new DirectOfficeEngine(direct, host.tools, { onEvent: sink, guard, extraTools: [HANDOFF_TOOL] })
    let engine: OfficeEngine = directEngine
    if (host.dsh) {
      const dsh = host.dsh
      dsh.gate = hostGate
      // dsh 内置工具：每个任务一个工作区 <userData>/workspaces/<taskId>；读写只能在本任务工作区，命令每条都走同一个审批闸门
      const workspaceOf = (taskId: string) => taskWorkspaceDir(dsh.workspaceRoot, taskId)
      const sessionWorkspace = (sid: string) => {
        const taskId = svc?.contextOf(sid)?.taskId
        return taskId ? workspaceOf(taskId) : undefined
      }
      const policy = new BuiltinPolicy({
        allowed: (sid) => dsh.builtinsOf(sid),
        workspaceOf: sessionWorkspace,
        gate: hostGate,
        // 命令行能力没开（默认）→ 拒绝并带 shell_disabled，同时发「需要开启命令行能力」提示卡（每个任务一张）
        shellSwitch: (sid, command) => shell.check(sid, command),
      })
      // read / read_image 另可只读 data/ 下的工具产物（assets / clone / render，P2-10）；写仍只准本任务工作区
      // 剪辑师另可只读 hypit skill 目录（~/.agents/skills/hypit），照 skill 写 .svml；只有这一位员工、只有这一个目录、只读
      dsh.builtinGate = new ArtifactReadGate(policy, {
        workspaceOf: sessionWorkspace,
        dataDir: () => host.ctx().dataDir,
        extraReadRoots: (sid) => hypitSkillReadRootsFor(sid, hypitSkillDirs()),
      })
      const usable = () => host.dshUsable?.() ?? Boolean(host.dsh?.healthy)
      engine = new FallbackOfficeEngine(new DshOfficeEngine(dsh, { onEvent: sink, guard, workspaceOf, shellEnabled: (taskId) => shell.enabledFor(taskId) }), directEngine, {
        usable,
        activity,
        onFailure: (reason) => {
          engineId = 'direct'
          host.ctx().log('[office] dsh 不可用，办公室改用直连：', reason)
        },
        log: host.ctx().log,
      })
      engineId = usable() ? 'dsh' : 'direct'
    }
    svc = new TaskService({ engine, store, gate, router, employees, freeMode })
    svc.onEvent((ev) => {
      if (ev.type === 'task.status' && (SHELL_TASK_END as readonly string[]).includes(ev.status)) shell.endTask(ev.taskId)
      const w = host.win()
      if (w && !w.isDestroyed()) w.webContents.send('office:event', ev)
    })
    await svc.init()
    service = svc
    return svc
  })()
  ready.catch((e) => console.error('办公室初始化失败', e))
  return ready
}

const svc = () => {
  if (!ready) throw new Error('办公室还没有初始化')
  return ready
}

const host = () => {
  if (!hostRef) throw new Error('办公室还没有初始化')
  return hostRef
}
const mergedEmployees = () => {
  const h = host()
  return mergeEmployees(h.customEmployees(), h.experts(), officeBusinessTools(h.tools()).map((t) => t.name))
}

export function registerOfficeIpc() {
  ipcMain.handle('office:employees', emptyUntilReady(() => Boolean(ready), async () => (await svc()).employees(), [] as Employee[]))
  ipcMain.handle('office:tools', emptyUntilReady(() => Boolean(hostRef), async () => officeBusinessTools(host().tools()), [] as OfficeTool[]))
  ipcMain.handle('office:saveEmployee', async (_e, input: unknown) => {
    const team = mergedEmployees()
    const custom = team.filter(isCustomEmployee)
    const id = (input as Partial<Employee> | null)?.id
    if (!custom.some((e) => e.id === id) && custom.length >= EMPLOYEE_LIMITS.count) throw new Error(`最多创建 ${EMPLOYEE_LIMITS.count} 位自建员工`)
    const saved = sanitizeEmployee(input, team, officeBusinessTools(host().tools()).map((t) => t.name))
    const i = custom.findIndex((e) => e.id === saved.id)
    host().updateCustomEmployees(i >= 0 ? custom.map((e, j) => (j === i ? saved : e)) : [...custom, saved])
    syncDshSessions(host())
    const next = mergedEmployees()
    ;(await svc()).updateEmployees(next)
    return next.find((e) => e.id === saved.id)!
  })
  ipcMain.handle('office:deleteEmployee', async (_e, id: string) => {
    const team = mergedEmployees()
    const target = team.find((e) => e.id === id)
    if (target && !isCustomEmployee(target)) throw new Error('内置员工不能删除')
    if (target) {
      host().updateCustomEmployees(team.filter(isCustomEmployee).filter((e) => e.id !== id))
      syncDshSessions(host())
      const next = mergedEmployees()
      ;(await svc()).updateEmployees(next)
      return next
    }
    return team
  })
  ipcMain.handle('office:listTasks', emptyUntilReady(() => Boolean(ready), async () => (await svc()).listTasks(), [] as Task[]))
  ipcMain.handle('office:createTask', async (_e, req: CreateTaskRequest) => {
    const goal = String(req?.goal ?? '').trim()
    if (!goal) throw new Error('请先写下任务目标')
    return (await svc()).createTask({
      goal,
      title: req?.title ? String(req.title) : undefined,
      assignTo: req?.assignTo ? String(req.assignTo) : undefined,
      files: Array.isArray(req?.files) ? req.files : undefined,
      workDir: req?.workDir ? String(req.workDir) : undefined,
    })
  })
  ipcMain.handle('office:confirmQuote', async (_e, taskId: string, accept: boolean) => (await svc()).confirmQuote(String(taskId), Boolean(accept)))
  ipcMain.handle('office:resolveApproval', async (_e, id: string, decision: ApprovalDecision) => {
    if (!['approve', 'approve_same_kind', 'reject'].includes(decision)) throw new Error(`未知的审批决定：${decision}`)
    return (await svc()).resolveApproval(String(id), decision)
  })
  ipcMain.handle('office:cancelTask', async (_e, taskId: string) => (await svc()).cancelTask(String(taskId)))
  ipcMain.handle('office:assignStep', async (_e, req: { taskId: string; stepId: string; employeeId: string }) =>
    (await svc()).assignStep({ taskId: String(req?.taskId), stepId: String(req?.stepId), employeeId: String(req?.employeeId) }))
  ipcMain.handle('office:resumeTask', async (_e, taskId: string) => (await svc()).resumeTask(String(taskId)))
  // 交付审阅：评论随任务存档（超时长的 atMs 由 TaskService 拒绝并给可读错误）
  ipcMain.handle('office:addComment', async (_e, taskId: string, input: AddCommentInput) => {
    const atMs = Number(input?.atMs)
    if (!Number.isFinite(atMs)) throw new Error('评论时间点无效')
    const durationMs = Number(input?.durationMs)
    return (await svc()).addComment(String(taskId), {
      atMs,
      text: String(input?.text ?? ''),
      by: input?.by === 'employee' || input?.by === 'client' ? input.by : 'boss',
      outputId: input?.outputId ? String(input.outputId) : undefined,
      durationMs: Number.isFinite(durationMs) ? durationMs : undefined,
    })
  })
  ipcMain.handle('office:removeComment', async (_e, taskId: string, id: string) => (await svc()).removeComment(String(taskId), String(id)))
}

/** 当前办公室引擎（调试 / 状态展示用） */
export const officeEngine = () => engineId
export const officeService = () => service

/** 专家团 system prompt 用的办公室名册（agent:chat 注入）；办公室还没初始化 / 初始化失败时为空 */
export async function officeRoster(): Promise<{ id: string; name: string; role: string }[]> {
  if (!ready) return []
  try {
    return (await svc()).employees().then((list) => list.map(({ id, name, role }) => ({ id, name, role })))
  } catch {
    return []
  }
}
