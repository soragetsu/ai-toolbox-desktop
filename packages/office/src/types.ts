/**
 * AI 办公室（packages/office）的公共类型：P1-2（主进程接线）、P1-3（场景）都基于这里开工。
 * 字段名对齐 docs/OFFICE-DEMO-BRIEF.md §7 / §8（沿用 #40 原型的 OfficeState 与事件脚本）和 docs/OFFICE-PLAN.md §3–4；
 * 改名之处在注释里标了「原型：xxx」。纯类型，无 Node / DOM 依赖。
 */
import type { ToolDefinition } from '@toolbox/plugin-sdk'

// ───────────────────────── 计费路由 ─────────────────────────

/** cloud=官方云端（经 server 中转，将来扣积分）；own=自用 API（用户自己的 Key 直连，不扣积分）；local=本机执行（FFmpeg、抖音窗口等，不扣积分） */
export type Route = 'cloud' | 'own' | 'local'

/** 能力大类：CostRouter 按它读各自的现有设置决定路由 */
export type Capability = 'llm' | 'image' | 'speech' | 'search' | 'local'

export interface QuoteItem {
  stepId?: string
  tool: string
  route: Route
  /** 积分：P1 不计费，一律 0（字段保留，用户决定计费后再填） */
  credits: number
  /** 预计调用次数（own / cloud 都记） */
  calls: number
  note?: string
}

export interface Quote {
  items: QuoteItem[]
  /** P1 一律 0 */
  totalCredits: number
  /** 自用 API 预计调用次数 */
  ownCalls: number
  /** 云端预计调用次数 */
  cloudCalls: number
}

/** 实际花费（原型：spent { credits, ownCalls }） */
export interface Spend {
  /** P1 一律 0 */
  credits: number
  ownCalls: number
  cloudCalls: number
}

// ───────────────────────── 任务 ─────────────────────────

/** 任务状态机：draft → quoted → running ⇄ waiting_approval → done / failed / canceled；failed 可经「继续」回到 running */
export type TaskStatus = 'draft' | 'quoted' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'canceled'

/** 步骤状态；skipped = 审批被拒后跳过（原型同名） */
export type StepStatus = 'pending' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'skipped' | 'canceled'

/** 审批类型：quote=报价确认（blockAll）；credits=会扣积分 / 走付费 API；external=对外发送 */
export type ApprovalKind = 'quote' | 'credits' | 'external'

export type OutputKind = 'text' | 'image' | 'video' | 'audio' | 'card' | 'file'

/** 指向素材库的成果引用，不复制文件 */
export interface OutputRef {
  id: string
  kind: OutputKind
  name: string
  taskId: string
  stepId: string
  /** 原型：emp */
  employeeId: string
  /** 素材库路径或资源 id（可选；假脚本里没有） */
  ref?: string
  /** 文本类成果的内容摘要（如文案前 200 字） */
  preview?: string
  at: number
}

/** 员工主动交接：这一步收尾后由 to 接着做（宿主据此追加后续步骤） */
export interface StepHandoff {
  to: string
  reason: string
  at: number
  /** 宿主已经据此追加过后续步骤，不再重复追加 */
  used?: boolean
}

export interface Step {
  id: string
  title: string
  /** 负责员工 id（OFFICE-PLAN §3.1：expert；原型：emp） */
  expert: string
  /** 预计用到的工具 */
  tools: string[]
  route: Route
  /** 依赖的步骤 id：都 done / skipped 后才能开始 */
  needs: string[]
  /** 预计需要审批（只用于报价单展示；真正拦截以 ApprovalGate 为准） */
  gate?: Exclude<ApprovalKind, 'quote'>
  /** 拆解时给员工的具体要求 */
  brief?: string
  status: StepStatus
  /** 0–100 */
  progress: number
  /** 如「2/3」「重试 1/2」 */
  note: string
  /** 员工这一步收尾时的一段文字总结（对话任务卡 / 执行栏显示；产出卡片另存） */
  summary?: string
  /** 员工主动交接给谁（见 handoff_to 工具） */
  handoff?: StepHandoff
  error: string | null
  retries: number
  outputs: string[]
  /** 原型：spentCredits / ownCalls */
  spent: Spend
  estimate?: QuoteItem
  startedAt?: number
  endedAt?: number
}

export type TaskFileKind = 'video' | 'image' | 'file'

export interface TaskFile {
  path: string
  name: string
  kind: TaskFileKind
}

export interface CreateTaskRequest {
  goal: string
  title?: string
  assignTo?: string
  files?: TaskFile[]
  workDir?: string
}

export interface Task {
  id: string
  title: string
  goal: string
  /** 老板点名的员工；指定后不再由管家自由拆解 */
  assignTo?: string
  /** 老板附带的本机 / 素材库文件 */
  files?: TaskFile[]
  /** 素材与成果优先保存的项目文件夹 */
  workDir?: string
  /** 负责员工（经理） */
  owner: string
  status: TaskStatus
  steps: Step[]
  quote?: Quote
  spent: Spend
  /** OutputRef.id 列表 */
  outputs: string[]
  /** failed / canceled 的原因，如「应用重启」「老板取消」 */
  reason?: string
  /** 管家续拆已追加的轮数（上限见 TaskService maxContinuations） */
  continuations?: number
  /** 员工主动交接已追加的次数（上限见 TaskService maxRelays） */
  relays?: number
  createdAt: number
  updatedAt: number
}

// ───────────────────────── 员工 ─────────────────────────

/** 仓仓的灰阶道具（docs/ui-calm/mascot-cangcang 专家团：同一只仓仓，靠道具区分岗位） */
export type EmployeeProp = 'bowtie' | 'megaphone' | 'glasses' | 'beret' | 'clapper' | 'magnifier' | 'headset'

/** 员工注册表条目（OFFICE-PLAN §2：{ expertId, sessionId, tools[], persona, prop }） */
export interface Employee {
  /** 员工 id，同 BRIEF §5.3（butler / director / writer / painter / editor / leads / service） */
  id: string
  name: string
  role: string
  /** 自建员工的职责原文；内置员工也保留该字段用于统一编辑模型 */
  duty?: string
  /** 复用的专家团专家 id（packages/agent experts.ts，如 butler → guan）；新员工没有 */
  expertId?: string
  /** 固定会话 id：office-<id> */
  sessionId: string
  /** 允许的工具名（宿主 restrict 前要再过滤成已注册的工具） */
  tools: string[]
  /** 人设，放进会话第一条提示 */
  persona: string
  /** 主色 */
  color: string
  /** 仓仓道具 */
  prop: EmployeeProp
  /** 工具图标（BRIEF §5.3 的「工具图标」列）：list / film / pencil / brush / clapper / phone / chat */
  icon: string
  /** 工位序号 → 路点 work.desk.<id> */
  desk: number
  /** 专业工具员工：少儿模式隐藏（获客专员、客服） */
  pro: boolean
  // ── 以下由名单（roster.ts）给出，只追加；没有名单的旧调用方不带这些字段 = 在岗 ──
  /** 在岗 / 休假（停用）；休假的人不派活、不进场景，工位保留 */
  state?: RosterState
  /** 座位槽序号（场景 SEATS[seat]）；招聘时分配，之后不变 */
  seat?: number
  /** 岗位卡版本（内置卡随 packages/office 走） */
  cardVersion?: string
  /** 岗位卡来源 */
  kind?: JobCardKind
  /** 缺少的必需工具（没注册）：有值 = 「待上岗」，经理不派 */
  missing?: string[]
}

// ───────────────────────── 岗位卡 / 名单（TALENT-MARKET-PLAN §3、§6） ─────────────────────────

export type RosterState = 'active' | 'paused'
export type JobCardKind = 'builtin' | 'skill' | 'plugin' | 'custom'
export type JobCardCategory = 'manage' | 'content' | 'video' | 'growth' | 'service'

/** 岗位卡：只描述「这个人是谁、会什么、用哪些工具」；审批和计费不在卡里，由工具定义和 CostRouter 现算 */
export interface JobCard {
  schema: 1
  /** 员工 id：内置沿用 butler 等；目录下发的 2–24 位小写字母 / 数字 / 连字符 */
  id: string
  /** semver，如 1.2.0 */
  version: string
  kind: JobCardKind
  name: string
  role: string
  summary: string
  abilities: string[]
  duty: string
  sop?: string[]
  examples?: string[]
  /** 真实工具名：required 缺一个就不能招；optional 缺了能招，卡上注明 */
  tools: { name: string; optional?: boolean }[]
  requires?: { app?: string }
  category: JobCardCategory
  prop: EmployeeProp
  icon: string
  /** 复用专家团偏好提示词（只有内置卡有） */
  expertId?: string
  pro: boolean
  /** 目录侧下架：已招的人自动停用 */
  revoked?: boolean
  changelog?: string
}

export type JobCardStatus = 'hireable' | 'hired' | 'paused' | 'needs_upgrade' | 'missing_tools' | 'seats_full' | 'revoked'

/** 市场页拿到的视图：卡 + 本机现算的信息（不回存） */
export interface JobCardView extends JobCard {
  status: JobCardStatus
  /** 已招版本（hired / paused 时）；比 version 旧 = 有更新 */
  hiredVersion?: string
  /** 缺少的必需工具（missing_tools 时） */
  missing?: string[]
  toolsView: { name: string; label: string; registered: boolean; optional: boolean; route: Route; approval: boolean }[]
  /** P1 一律 0，界面写「暂不计费」 */
  creditsHint: 0
}

export interface OfficeMarket {
  cards: JobCardView[]
  source: 'cloud' | 'cache' | 'builtin'
  fetchedAt?: number
  /** used 含休假（休假不腾工位） */
  seats: { used: number; max: number }
}

/** BRIEF §7 角色状态机的全部状态 */
export type ActorState = 'idle' | 'toDesk' | 'working' | 'waiting' | 'handoff' | 'celebrate' | 'offline'

/**
 * OfficeState 里的员工状态（宿主能决定的部分）。toDesk 是场景在「刚变 working、还没走到工位」时自己补的过渡态，不经事件。
 * P1-PLAN §3.2 的写法对照：walking → toDesk，waiting_approval → waiting，celebrating → celebrate。
 */
export type EmployeeStatus = Exclude<ActorState, 'toDesk'>

/** 员工去的地方（BRIEF §4 的房间 id，开会时是 meeting） */
export type RoomId = 'boss' | 'meeting' | 'work' | 'gallery' | 'pantry' | 'yard'

/** 操作窗口的日志分类（原型 KIND_TXT） */
export type LogKind = 'think' | 'tool' | 'result' | 'output' | 'log' | 'error' | 'approval' | 'handoff' | 'spend' | 'retry'

export interface LogEntry {
  at: number
  kind: LogKind
  text: string
  detail?: string
  route?: Route
  taskId?: string
  stepId?: string
}

export interface EmployeeState {
  id: string
  status: EmployeeStatus
  /** 头顶气泡文字，如「生图 2/3」 */
  activity: string
  /** 进入 waiting 前的 activity，审批结束后恢复 */
  prevActivity?: string
  taskId: string | null
  /** 当前步骤 */
  stepId: string | null
  place: RoomId | null
  /** 原型：session */
  sessionId: string
  /** 待批数量：同一员工多个 pending 审批只排一个位置，气泡显示「2 项待批」 */
  pending: number
  logs: LogEntry[]
}

// ───────────────────────── 审批 ─────────────────────────

/** 单次批准 / 本任务内同类都批准 / 拒绝（原型：approve / approveAll / reject） */
export type ApprovalDecision = 'approve' | 'approve_same_kind' | 'reject'

export interface ApprovalLine {
  name: string
  credits: number
}

export interface ApprovalRequest {
  id: string
  taskId: string
  stepId?: string
  /** 原型：emp */
  employeeId: string
  kind: ApprovalKind
  /** 同类判断键：工具审批 = 工具名；报价 = 'quote'（原型：cls） */
  cls: string
  tool?: string
  /** 是否提供「本任务内同类都批准」（原型：batch） */
  batch: boolean
  /** 报价确认：所有相关员工都停下等（原型：blockAll） */
  blockAll: boolean
  title: string
  desc?: string
  /** P1 一律 0 */
  credits: number
  items?: ApprovalLine[]
  route?: Route
  sessionId?: string
  callId?: string
  createdAt: number
}

export type ApprovalState = 'pending' | 'approved' | 'rejected'

/** 收件箱：待审批 / 汇报（原型 inbox） */
export type InboxItem =
  | (ApprovalRequest & { type: 'approval'; state: ApprovalState; decision?: ApprovalDecision; auto?: boolean; resolvedAt?: number })
  | { type: 'report'; id: string; taskId: string; title: string; state: 'info'; createdAt: number }

/** ApprovalGate.check 的入参（P1-PLAN §3.4）。tool 只用到 name 和两个可选字段，P1-2 给 ToolDefinition 加字段后可直接传入 */
export interface GateTool extends Pick<ToolDefinition, 'name'> {
  description?: string
  /** 会扣积分或对外发送的工具标真；函数形式按 input 判断 */
  requiresApproval?: boolean | ((input: any) => boolean)
  estimate?: (input: any, route: Route) => Quote
}

export interface ApprovalCheck {
  tool: GateTool
  input: unknown
  sessionId?: string
  callId?: string
  route: Route
}

export type ApprovalResult = { ok: true } | { ok: false; error: string }

// ───────────────────────── 简报 / 对话 ─────────────────────────

export interface Brief {
  taskId: string
  title: string
  lines: string[]
  todo: string[]
  credits: number
  quoteCredits: number
  ownCalls: number
  cloudCalls: number
  outputs: OutputRef[]
  elapsedMs: number
}

/** 老板与员工的对话流（原型 chat；who：boss / sys / approval / 员工 id） */
export interface ChatLine {
  at: number
  who: string
  text?: string
  /** who = 'approval' 时指向收件箱条目 */
  approvalId?: string
  taskId?: string
}

// ───────────────────────── 事件（界面唯一数据来源） ─────────────────────────

interface Ev<T extends string> {
  type: T
  /** 毫秒时间戳 */
  at: number
}

export type OfficeEvent =
  /** 自建员工保存 / 删除后的活动注册表 */
  | (Ev<'employees.changed'> & { employees: Employee[] })
  /** 下达任务（task 为 draft） */
  | (Ev<'task.created'> & { task: Task })
  /** 经理拆解完成，写入步骤 */
  | (Ev<'task.planned'> & { taskId: string; steps: Step[] })
  /** 接手继续：员工交接或管家续拆追加了步骤（steps 是追加后的完整步骤表） */
  | (Ev<'task.continued'> & { taskId: string; steps: Step[]; round: number; reason?: string })
  /** 报价完成，任务进入 quoted；随后会有 kind=quote 的 approval.requested */
  | (Ev<'task.quoted'> & { taskId: string; quote: Quote })
  /** 任务状态变化（running / waiting_approval / done / failed / canceled），原型：taskStatus */
  | (Ev<'task.status'> & { taskId: string; status: TaskStatus; reason?: string })
  /** 整个任务快照（启动恢复、界面重新订阅时补齐） */
  | (Ev<'task.snapshot'> & { task: Task })
  | (Ev<'step.started'> & { taskId: string; stepId: string; employeeId: string })
  | (Ev<'step.progress'> & { taskId: string; stepId: string; progress: number; note?: string })
  | (Ev<'step.output'> & { taskId: string; stepId: string; output: OutputRef })
  | (Ev<'step.done'> & { taskId: string; stepId: string; note?: string; summary?: string })
  /** willRetry=true 时随后会有 step.retry；否则任务停在 failed 等老板处理 */
  | (Ev<'step.failed'> & { taskId: string; stepId: string; error: string; retries: number; willRetry: boolean })
  | (Ev<'step.retry'> & { taskId: string; stepId: string; attempt: number; maxRetries: number; note?: string })
  | (Ev<'step.skipped'> & { taskId: string; stepId: string; reason: string })
  /** 拖拽派活：pending 的步骤改派给另一位员工 */
  | (Ev<'step.assigned'> & { taskId: string; stepId: string; from: string; to: string })
  | (Ev<'approval.requested'> & { approval: ApprovalRequest; auto?: boolean })
  | (Ev<'approval.resolved'> & { approvalId: string; decision: ApprovalDecision; auto?: boolean })
  | (Ev<'employee.status'> & { employeeId: string; status: EmployeeStatus; activity?: string; taskId?: string | null; stepId?: string | null; place?: RoomId | null })
  | (Ev<'handoff'> & { taskId: string; from: string; to: string; what: string })
  /** 操作窗口的一条日志（思考 / 工具调用 / 结果…） */
  | (Ev<'log'> & { employeeId: string; entry: LogEntry })
  /** 一次计费调用（原型：spend）；P1 credits 恒为 0 */
  | (Ev<'spend'> & { taskId: string; stepId?: string; employeeId: string; route: Route; tool: string; credits: number; calls: number; note?: string })
  /** 员工对老板说话（原型：say） */
  | (Ev<'say'> & { taskId?: string; from: string; text: string })
  | (Ev<'brief.ready'> & { taskId: string; brief: Brief })

export type OfficeEventType = OfficeEvent['type']
/** 按类型取事件 */
export type OfficeEventOf<T extends OfficeEventType> = Extract<OfficeEvent, { type: T }>

// ───────────────────────── OfficeState / Cue ─────────────────────────

/** 由事件归约出的整体状态（state.ts 的 reduce），界面和测试共用（BRIEF §8 / OFFICE-PLAN §4） */
export interface OfficeState {
  employees: Record<string, EmployeeState>
  tasks: Record<string, Task>
  /** 当前在场景里展示的任务（原型只有一个 task） */
  activeTaskId: string | null
  inbox: InboxItem[]
  chat: ChatLine[]
  outputs: OutputRef[]
  /** 墙上小黑板；credits P1 恒为 0 */
  today: { credits: number; ownCalls: number; cloudCalls: number; outputs: number }
  briefs: Record<string, Brief>
  /** 操作窗口「跟随最新」用 */
  lastActive: string | null
  /** 每归约一次 +1 */
  ver: number
}

/** 场景的一次性动作（OFFICE-PLAN §4）；状态来自 OfficeState，Cue 只决定动作和道具 */
export type Cue =
  | { actor: string; do: 'idle' }
  | { actor: string; do: 'work'; prop: string }
  | { actor: string; do: 'handoff'; to: string }
  | { actor: string; do: 'needApproval'; inboxId: string }
  | { actor: string; do: 'deliver'; outputId: string }

// ───────────────────────── 宿主接口（P1-2 实现） ─────────────────────────

/** 员工会话的引擎（dsh 会话或 DirectAdapter），TaskService 只认这个接口 */
export interface OfficeEngine {
  /** 对员工会话发一条提示，等会话空闲后返回本轮最终文本；工具调用由宿主经 ApprovalGate / CostRouter 处理 */
  prompt(req: { sessionId: string; employee: Employee; text: string; taskId: string; stepId?: string; signal?: AbortSignal }): Promise<{ text: string }>
  /** 结束员工会话（取消任务用；dsh 没有 cancel） */
  endSession(sessionId: string): Promise<void>
}

/** 任务持久化（node.ts 的 FileTaskStore 写 <userData>/office/tasks/<id>.json） */
export interface TaskStore {
  list(): Promise<Task[]>
  save(task: Task): Promise<void>
  remove?(id: string): Promise<void>
}

/** 经理拆解输出的结构化 JSON（TaskService 校验后写进 steps） */
export interface PlanStepInput {
  id?: string
  title: string
  expert: string
  tools?: string[]
  needs?: string[]
  brief?: string
  calls?: number
}
export interface PlanInput {
  title?: string
  steps: PlanStepInput[]
}

export interface OfficeTool {
  name: string
  description: string
}

/** 渲染进程 window.toolbox.office 的形状（P1-2 在 preload 暴露、lib/mock.ts 用假脚本实现；P1-3 只用它） */
export interface OfficeApi {
  employees(): Promise<Employee[]>
  tools(): Promise<OfficeTool[]>
  saveEmployee(input: unknown): Promise<Employee>
  deleteEmployee(id: string): Promise<Employee[]>
  listTasks(): Promise<Task[]>
  createTask(req: CreateTaskRequest): Promise<Task>
  /** 报价确认 = resolveApproval(报价审批 id, approve / reject) 的快捷方式 */
  confirmQuote(taskId: string, accept: boolean): Promise<void>
  resolveApproval(approvalId: string, decision: ApprovalDecision): Promise<void>
  cancelTask(taskId: string): Promise<void>
  /** failed 的任务从失败步骤继续 */
  resumeTask(taskId: string): Promise<void>
  /** 可选：拖拽派活，把 pending 的步骤改派给另一位员工（发 step.assigned）；宿主没实现时界面提示暂不支持 */
  assignStep?(req: { taskId: string; stepId: string; employeeId: string }): Promise<void>
  // ── 人才市场 / 名单（TALENT-MARKET-PLAN §6.2）：可选，宿主没实现时界面隐藏入口；都返回最新的在岗名单 ──
  /** 岗位卡目录 + 本机现算的状态（第一版只有内置目录） */
  market?(opts?: { refresh?: boolean }): Promise<OfficeMarket>
  /** 招聘：卡的状态必须是 hireable；分配最小空座位 */
  hire?(cardId: string): Promise<Employee[]>
  /** 停用 / 恢复：经理不能停用；有未完成步骤时拒绝 */
  pause?(employeeId: string, paused: boolean): Promise<Employee[]>
  /** 解雇：经理不能解雇；有未完成步骤时拒绝；释放座位、写离职快照 */
  fire?(employeeId: string): Promise<Employee[]>
  /** 换成目录里的新版卡 */
  updateHire?(employeeId: string): Promise<Employee[]>
  /** 订阅 office:event，返回取消订阅 */
  onEvent(cb: (ev: OfficeEvent) => void): () => void
}
