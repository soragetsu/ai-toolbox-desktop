import { app, ipcMain, type BrowserWindow } from 'electron'
import { basename } from 'node:path'
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import {
  DirectAdapter, DirectOfficeEngine, DshOfficeEngine, FallbackOfficeEngine, SessionGuard, ToolActivity,
  type DshAdapter, type LlmResolver, type ToolGate,
} from '@toolbox/agent'
import { FileTaskStore } from '@toolbox/office/node'
import {
  ApprovalGate, BUILTIN_CARD_VERSION, CostRouter, TaskService, createHandoffTool, HANDOFF_TOOL, SEAT_COUNT, bindHandoffCaller, checkSessionTool, fireInRoster, freeSeat, hireInRoster,
  isCustomEmployee, mergeCatalog, mergeEmployees, pauseInRoster, rosterEmployees, rosterOf, sanitizeEmployee, seatsOf, updateHireInRoster, viewOf, EMPLOYEE_LIMITS,
  type ApprovalDecision, type CreateTaskRequest, type Employee, type ExpertLike, type JobCardStatus, type OfficeEngine, type OfficeMarket, type OfficeTool, type RosterFile,
} from '@toolbox/office'

/**
 * AI 办公室主进程接线（docs/OFFICE-P1-PLAN.md §4、docs/TALENT-MARKET-PLAN.md §6）：
 * - TaskService（packages/office）管任务状态机与持久化，员工会话走 dsh（高级模式可用时）或 DirectAdapter；
 * - 审批：DshBridge.invokeTool / DirectAdapter 在 tool.run 之前调同一个宿主 gate：先查名单权限（员工只能用自己的工具），再走 ApprovalGate；
 * - 名单：settings['office.roster']（只经 office:* IPC 写），招聘 / 停用 / 解雇后刷新 TaskService 并按需把会话切到 Direct；
 * - IPC：office:employees / tools / saveEmployee / deleteEmployee / market / hire / pause / fire / updateHire / listTasks / createTask /
 *   confirmQuote / resolveApproval / cancelTask / resumeTask / assignStep，事件推送 office:event。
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
  /** settings['office.roster']（没有 = 默认名单） */
  roster: () => unknown
  updateRoster: (roster: RosterFile) => void
  /** 启动 dsh 时写进 patch 的会话工具表（officeSessionTools 的结果）；名单变了的会话本次运行改走 Direct */
  dshSessionTools?: Record<string, string[]>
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
let routerRef: CostRouter | undefined
let fallbackRef: FallbackOfficeEngine | undefined
let engineId: 'dsh' | 'direct' = 'direct'

const BUSINESS_TOOL_PREFIXES = ['image.', 'video.', 'editor.', 'service.', 'leads.', 'analyze.', 'web.', 'clone.', 'render.', 'douyin.']
export const officeBusinessTools = (tools: ToolDefinition[]): OfficeTool[] => tools
  .filter((t) => BUSINESS_TOOL_PREFIXES.some((prefix) => t.name.startsWith(prefix)))
  .map((t) => ({ name: t.name, description: t.description || t.name }))

/**
 * 名单 → 在岗员工（含休假）。tools = 当前已注册的业务工具名：给了就据此过滤自建员工的工具、算「缺必需工具」；
 * 启动 dsh 前插件还没注册，不传（自建员工按内置工具名单过滤，同原来的做法）。
 */
export function officeTeam(o: { experts?: ExpertLike[]; custom?: unknown; roster?: unknown; tools?: string[] }) {
  const custom = mergeEmployees(o.custom, o.experts ?? [], o.tools).filter(isCustomEmployee)
  const roster = rosterOf(o.roster, custom)
  return { roster, custom, team: rosterEmployees(roster, { experts: o.experts, custom, registered: o.tools }) }
}

/** dsh 会话 → 允许的工具（启动 dsh 前写进 patch；按名单生成，在岗 + 休假都给，休假的人不会被派活） */
export function officeSessionTools(experts: ExpertLike[] = [], custom?: unknown, roster?: unknown) {
  return Object.fromEntries(officeTeam({ experts, custom, roster }).team.map((e: Employee) => [e.sessionId, [...e.tools, HANDOFF_TOOL]]))
}

/**
 * 员工主动交接工具（handoff_to）：不是业务插件，由主进程单独注册进 AgentCore，
 * 办公室会话按员工工具子集放开；执行时按员工会话记到当前步骤（见 TaskService.handoff）。
 * team 在注册时给一份快照（dsh 启动前要注册工具，这时办公室还没初始化）；不传就实时读名单。
 */
export function officeHandoffTool(team?: Employee[]) {
  return createHandoffTool({
    employees: () => {
      if (team) return team
      try { return currentTeam() } catch { return [] }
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
    const { roster, team } = officeState()
    const router = new CostRouter({ settings: () => host.ctx().settings })
    routerRef = router
    const gate = new ApprovalGate()
    const store = new FileTaskStore(host.userData)
    const guard = new SessionGuard()
    const activity = new ToolActivity()
    let svc: TaskService | undefined
    const sink = activity.sink((sessionId, ev) => {
      svc?.onAgentEvent(sessionId, ev)
      // 生图 / 生视频 / 配音的产物挂到当前步骤（指向素材库路径，不复制文件）
      if (svc && ev.type === 'tool_result' && !ev.error) for (const o of outputsOf(ev.output)) void svc.addOutput(sessionId, o)
    })
    // 同一个 gate 给 dsh 与 Direct：非办公室会话（AI 助手 / 专家团）权限检查和 ApprovalGate 都直接放行
    const hostGate: ToolGate = guard.wrap({
      check: async (req, opts) => {
        // 宿主硬校验（TALENT-MARKET-PLAN §6.3 / S5）：office-* 会话只能用该员工的工具；还没初始化完时办公室会话一律拒绝
        const perm = checkSessionTool(svc?.currentTeam() ?? [], req.sessionId, req.tool.name)
        if (!perm.ok) return perm
        // handoff_to：gate.check 与 tool.run 拿到的是同一个 input 对象，先记下发起交接的员工会话
        if (req.tool.name === HANDOFF_TOOL) bindHandoffCaller(req.input, req.sessionId)
        return gate.check({ tool: req.tool, input: req.input, sessionId: req.sessionId, callId: req.callId, route: router.route(req.tool.name) }, opts)
      },
    })
    const direct = new DirectAdapter(host.ctx(), host.llm, 12)
    direct.gate = hostGate
    const directEngine = new DirectOfficeEngine(direct, host.tools, { onEvent: sink, guard, extraTools: [HANDOFF_TOOL] })
    let engine: OfficeEngine = directEngine
    if (host.dsh) {
      host.dsh.gate = hostGate
      const usable = () => host.dshUsable?.() ?? Boolean(host.dsh?.healthy)
      fallbackRef = new FallbackOfficeEngine(new DshOfficeEngine(host.dsh, { onEvent: sink, guard }), directEngine, {
        usable,
        activity,
        onFailure: (reason) => {
          engineId = 'direct'
          host.ctx().log('[office] dsh 不可用，办公室改用直连：', reason)
        },
        log: host.ctx().log,
      })
      engine = fallbackRef
      engineId = usable() ? 'dsh' : 'direct'
      syncEngines(team)
    }
    svc = new TaskService({ engine, store, gate, router, employees: team, alumni: roster.alumni, registered: () => host.tools().map((t) => t.name) })
    svc.onEvent((ev) => {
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
const businessNames = () => officeBusinessTools(host().tools()).map((t) => t.name)
const officeState = () => {
  const h = host()
  return officeTeam({ experts: h.experts(), custom: h.customEmployees(), roster: h.roster(), tools: businessNames() })
}
const currentTeam = () => officeState().team

/** 工具集合和启动 dsh 时写进 patch 的不一样（新招的、换了卡的、改了工具的自建员工）→ 这个会话本次运行走 Direct */
function syncEngines(team: Employee[]) {
  const patch = hostRef?.dshSessionTools
  if (!fallbackRef || !patch) return
  const key = (tools: string[]) => [...new Set(tools)].sort().join('\n')
  for (const e of team) {
    const have = patch[e.sessionId]
    if (!have || key(have) !== key([...e.tools, HANDOFF_TOOL])) fallbackRef.prefer(e.sessionId)
  }
}

/** 写名单 → 刷新 TaskService（离开 / 休假的会话结束）→ 按需切 Direct；返回最新在岗名单 */
async function applyRoster(next: RosterFile) {
  host().updateRoster(next)
  return refreshTeam()
}
async function refreshTeam() {
  const { roster, team } = officeState()
  syncEngines(team)
  ;(await svc()).updateEmployees(team, roster.alumni)
  return team
}

/** 停用 / 解雇前：手上有没做完的步骤就拒绝（TALENT-MARKET-PLAN §5「跑到一半名单变了」） */
async function assertIdle(id: string, what: string) {
  const open = (await svc()).openStepsOf(id)
  if (open.length) throw new Error(`这位员工还有 ${open.length} 个没做完的步骤，先完成或取消相关任务再${what}`)
}

const STATUS_TEXT: Record<Exclude<JobCardStatus, 'hireable'>, string> = {
  hired: '已经在岗了', paused: '已经在名单里（休假中）', needs_upgrade: '需要先升级桌面端', missing_tools: '缺少必需的工具，暂不能招聘',
  seats_full: `工位已满（${SEAT_COUNT}/${SEAT_COUNT}）：停用不腾工位，解雇后可招新人`, revoked: '这张岗位卡已下架',
}

/** 市场目录（第一版只有内置目录；服务端目录见 feat/talent-market）+ 本机现算的状态 */
function marketOf(roster: RosterFile): OfficeMarket {
  const h = host()
  const defs = new Map(h.tools().map((t) => [t.name, t]))
  const hired = new Map(roster.hired.map((x) => [x.id, { state: x.state, version: x.card?.version ?? BUILTIN_CARD_VERSION }]))
  const ctx = {
    registered: [...defs.keys()], appVersion: app.getVersion(), hired, seatsFree: SEAT_COUNT - roster.hired.length,
    route: (t: string) => routerRef?.route(t) ?? 'local',
    approval: (t: string) => Boolean(defs.get(t)?.requiresApproval),
  }
  return { cards: mergeCatalog().map((c) => viewOf(c, ctx)), source: 'builtin', seats: seatsOf(roster) }
}

export function registerOfficeIpc() {
  ipcMain.handle('office:employees', async () => (await svc()).employees())
  ipcMain.handle('office:tools', async () => officeBusinessTools(host().tools()))
  ipcMain.handle('office:saveEmployee', async (_e, input: unknown) => {
    const { roster, custom } = officeState()
    const id = (input as Partial<Employee> | null)?.id
    const existing = custom.some((e) => e.id === id)
    if (!existing && custom.length >= EMPLOYEE_LIMITS.count) throw new Error(`最多创建 ${EMPLOYEE_LIMITS.count} 位自建员工`)
    // 新建 = 直接入职：先确认有空工位，免得存了却进不了办公室
    if (!existing && freeSeat(roster) === undefined) throw new Error(`工位已满（${SEAT_COUNT}/${SEAT_COUNT}）：停用不腾工位，解雇一位后再新建`)
    // 重名检查对全部员工（含已解雇的内置员工和没入职的自建员工），招回来时不撞名
    const saved = sanitizeEmployee(input, mergeEmployees(host().customEmployees(), host().experts(), businessNames()), businessNames())
    const i = custom.findIndex((e) => e.id === saved.id)
    host().updateCustomEmployees(i >= 0 ? custom.map((e, j) => (j === i ? saved : e)) : [...custom, saved])
    const next = i >= 0 || roster.hired.some((x) => x.id === saved.id) ? await refreshTeam() : await applyRoster(hireInRoster(roster, saved.id, { at: Date.now() }))
    return next.find((e) => e.id === saved.id) ?? saved
  })
  ipcMain.handle('office:deleteEmployee', async (_e, id: string) => {
    const { roster, custom, team } = officeState()
    const target = custom.find((e) => e.id === id)
    if (!target) {
      if (team.some((e) => e.id === id)) throw new Error('内置员工不能删除')
      return team
    }
    const hired = roster.hired.some((x) => x.id === id)
    if (hired) await assertIdle(id, '删除')
    host().updateCustomEmployees(custom.filter((e) => e.id !== id))
    return hired ? applyRoster(fireInRoster(roster, id, target, Date.now())) : refreshTeam()
  })
  ipcMain.handle('office:market', async () => {
    await svc()
    return marketOf(officeState().roster)
  })
  ipcMain.handle('office:hire', async (_e, cardId: string) => {
    const id = String(cardId ?? '')
    const { roster, custom } = officeState()
    if (isCustomEmployee({ id } as Employee)) {
      if (!custom.some((e) => e.id === id)) throw new Error('没有这位自建员工')
      return applyRoster(hireInRoster(roster, id, { at: Date.now() }))
    }
    const view = marketOf(roster).cards.find((c) => c.id === id)
    if (!view) throw new Error('没有这张岗位卡')
    if (view.status !== 'hireable') throw new Error(STATUS_TEXT[view.status])
    const card = mergeCatalog().find((c) => c.id === id)!
    return applyRoster(hireInRoster(roster, id, { card: card.kind === 'builtin' ? undefined : card, at: Date.now() }))
  })
  ipcMain.handle('office:pause', async (_e, employeeId: string, paused: boolean) => {
    const id = String(employeeId ?? '')
    const next = pauseInRoster(officeState().roster, id, Boolean(paused))
    if (paused) await assertIdle(id, '停用')
    return applyRoster(next)
  })
  ipcMain.handle('office:fire', async (_e, employeeId: string) => {
    const id = String(employeeId ?? '')
    const { roster, team } = officeState()
    const target = team.find((e) => e.id === id)
    if (!target) throw new Error('这位员工不在名单里')
    const next = fireInRoster(roster, id, target, Date.now())
    await assertIdle(id, '解雇')
    return applyRoster(next)
  })
  ipcMain.handle('office:updateHire', async (_e, employeeId: string) => {
    const id = String(employeeId ?? '')
    const { roster } = officeState()
    const card = mergeCatalog().find((c) => c.id === id)
    if (!card || card.kind === 'builtin') throw new Error('内置员工随版本自动更新，不需要手动更新')
    if (card.revoked) throw new Error('这张岗位卡已下架')
    return applyRoster(updateHireInRoster(roster, id, card))
  })
  ipcMain.handle('office:listTasks', async () => (await svc()).listTasks())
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
}

/** 从工具结果里认出素材文件：{ images: [...] } / { path } / { outputs: [...] } */
export function outputsOf(output: unknown): { kind: 'image' | 'video' | 'audio' | 'file'; name: string; ref: string }[] {
  const o = output as any
  const paths: string[] = []
  for (const v of [o?.images, o?.outputs, o?.videos]) if (Array.isArray(v)) paths.push(...v.map((x: any) => (typeof x === 'string' ? x : x?.path)).filter((x: any) => typeof x === 'string'))
  if (typeof o?.path === 'string') paths.push(o.path)
  return paths.slice(0, 20).map((ref) => {
    const ext = /\.(\w+)$/.exec(ref)?.[1]?.toLowerCase() ?? ''
    const kind = /^(png|jpe?g|webp|gif)$/.test(ext) ? 'image' : /^(mp4|mov|webm)$/.test(ext) ? 'video' : /^(mp3|wav|m4a|aac)$/.test(ext) ? 'audio' : 'file'
    return { kind, name: basename(ref), ref }
  })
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
