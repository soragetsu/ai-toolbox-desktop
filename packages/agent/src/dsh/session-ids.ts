/**
 * 对话（专家团）的 dsh 会话命名与生命周期（ADR-002）。
 * 与办公室的 `taskSessionIdOf`（office-<员工>@<任务>）并列，互不借用：对话 session 一律 `chat-` 开头。
 * 纯函数 + 可注入时钟的跟踪器，不依赖 dsh 进程，方便单测。
 */

export const CHAT_SESSION_PREFIX = 'chat-'
/** 闲置超过这么久，下次使用前重建 session */
export const CHAT_IDLE_MS = 30 * 60_000
/** 一个 session 里累计超过这么多条用户消息，下一条触发重建 */
export const CHAT_MAX_USER_MESSAGES = 20
/** 对话里专家交接用的工具名：和办公室的 handoff_to（交给员工）不是一回事，避免同名冲突 */
export const CHAT_HANDOFF_TOOL = 'expert_handoff'
/** 办公室专用工具，对话 session 永远拿不到（handoff_to = 员工交接，request_shell = 申请命令行） */
export const CHAT_EXCLUDED_TOOLS = ['handoff_to', 'request_shell']

const ID = /^[a-zA-Z0-9_-]{1,80}$/

export interface ChatSessionKeyOptions {
  /** 私聊：同一对话里每位专家一条独立历史，各用各的 session */
  expert?: string
  /** 重建后缀（由 ChatSessionTracker 生成），首个 session 不带 */
  rebuild?: string
}

/** `chat-<conversationId>`；私聊追加 `_dm_<expert>`，重建追加 `.<后缀>`。id 不合法直接抛错（调用方据此回退直连） */
export function chatSessionIdOf(conversationId: string, o: ChatSessionKeyOptions = {}) {
  if (!ID.test(conversationId ?? '')) throw new Error('对话 id 只能包含字母、数字、下划线和连字符，且不能超过 80 个字符')
  let id = CHAT_SESSION_PREFIX + conversationId
  if (o.expert !== undefined) {
    if (!ID.test(o.expert)) throw new Error('专家 id 不合法')
    id += `_dm_${o.expert}`
  }
  if (o.rebuild !== undefined) {
    if (!/^[a-z0-9]{1,16}$/.test(o.rebuild)) throw new Error('重建后缀不合法')
    id += `.${o.rebuild}`
  }
  return id
}

export const isChatSessionId = (sessionId: string) => typeof sessionId === 'string' && sessionId.startsWith(CHAT_SESSION_PREFIX)

export type ChatRebuildReason = 'idle' | 'length' | 'engine'

export interface ChatSessionTurn {
  sessionId: string
  /** 新建（首次 / 重建）：调用方要把此前历史折叠进第一条提示 */
  fresh: boolean
  rebuilt?: ChatRebuildReason
}

interface Slot {
  sessionId: string
  lastUsed: number
  users: number
  /** 上一轮走了直连：dsh session 里缺这几轮，下次用 dsh 前重建 */
  stale: boolean
}

/** 每个「对话（+私聊专家）」一个槽：决定本轮用哪个 session、要不要重建 */
export class ChatSessionTracker {
  private slots = new Map<string, Slot>()

  constructor(
    private now: () => number = Date.now,
    private limits: { idleMs?: number; maxUsers?: number } = {},
  ) {}

  /** 一次用户发言（一轮，含该轮里所有专家的发言）开始前调用 */
  next(conversationId: string, o: { expert?: string } = {}): ChatSessionTurn {
    const key = chatSessionIdOf(conversationId, o)
    const now = this.now()
    const slot = this.slots.get(key)
    let rebuilt: ChatRebuildReason | undefined
    if (slot) {
      if (slot.stale) rebuilt = 'engine'
      else if (now - slot.lastUsed > (this.limits.idleMs ?? CHAT_IDLE_MS)) rebuilt = 'idle'
      else if (slot.users >= (this.limits.maxUsers ?? CHAT_MAX_USER_MESSAGES)) rebuilt = 'length'
    }
    if (slot && !rebuilt) {
      slot.lastUsed = now
      slot.users++
      return { sessionId: slot.sessionId, fresh: false }
    }
    const sessionId = slot ? chatSessionIdOf(conversationId, { ...o, rebuild: now.toString(36) + this.seq() }) : key
    this.slots.set(key, { sessionId, lastUsed: now, users: 1, stale: false })
    return { sessionId, fresh: true, ...(rebuilt ? { rebuilt } : {}) }
  }

  /** 这一轮实际走了直连（dsh 不可用 / 中途回退）：之后回到 dsh 要重建，保证不会悄悄少了几轮上下文 */
  markDirect(conversationId: string, o: { expert?: string } = {}) {
    const slot = this.slots.get(chatSessionIdOf(conversationId, o))
    if (slot) slot.stale = true
  }

  private n = 0
  private seq() {
    return (this.n++).toString(36)
  }
}
