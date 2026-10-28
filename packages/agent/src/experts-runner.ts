import type { ToolDefinition } from '@toolbox/plugin-sdk'
import type { AgentEvent, ChatMessage, CoreChatOptions } from './core'
import { CHAT_HANDOFF_TOOL, ChatSessionTracker, chatSessionIdOf, type ChatRebuildReason } from './dsh/session-ids'
import { BUILTIN_EXPERTS, DEFAULT_EXPERT, HANDOFF_TOOL, buildExpertPrompt, type Expert, type ExpertMode, type OfficeRosterEntry } from './experts'

export interface ExpertChatOptions {
  /** 私聊：固定由这位专家回答，不分诊、不交接 */
  expert?: string
  /** 群聊里 @ 的专家，按顺序依次发言 */
  mentions?: string[]
  /** 办公室员工名册：让专家知道团队里有谁、各自负责什么；用户 @ 名字 即直接派活 */
  roster?: OfficeRosterEntry[]
  /** 对话 id：带上且 `sessions` 可用时，这段对话走 dsh 会话 `chat-<id>`（见 ADR-002）；不带 = 直连 */
  conversationId?: string
  /** 对话会话引擎（主进程在 agent:chat 里按 dsh 是否可用注入；渲染层传不了函数，传了也用不上） */
  sessions?: ChatSessionEngine
}

/** 对话会话引擎：DshAdapter 实现它，测试里换成假的 */
export interface ChatSessionEngine {
  /** 能用就返回 true（必要时启动）；起不来返回 false，不抛错 */
  ready(): Promise<boolean>
  promptChat(sessionId: string, text: string, o: { tools: ToolDefinition[]; onEvent: (e: AgentEvent) => void; signal?: AbortSignal }): Promise<unknown>
}

/** 一轮用户发言走哪条路 */
interface Lane {
  engine: 'dsh' | 'direct'
  sessions?: ChatSessionEngine
  conversationId?: string
  expert?: string
  sessionId?: string
  /** 新建（首次 / 重建）session：第一段发言要把此前历史折叠进提示 */
  fresh?: boolean
  rebuilt?: ChatRebuildReason
  reason?: string
}

/** ExpertRunner 只依赖 AgentCore 的这两个方法，测试里可以换成假的 */
export interface ExpertCore {
  chat(messages: ChatMessage[], onEvent: (e: AgentEvent) => void, opts?: CoreChatOptions): Promise<void>
  toolsOf(pluginIds: string[]): ToolDefinition[]
}

export interface ExpertRunnerOptions {
  /** 专家名单（P3 合并用户自建角色），默认内置专家 */
  experts?: () => Expert[]
  /** 一轮里最多交接几次，防止互相踢皮球 */
  maxHandoffs?: number
  /** 对话 session 生命周期跟踪（测试里注入假时钟） */
  tracker?: ChatSessionTracker
}

const SUMMARY_LIMIT = 600

/**
 * 专家团：包在 AgentCore 之上，按专家切换 system prompt 和工具子集。
 * 群聊里专家可以调用 handoff_to 把任务交给同事，同一轮里接着由下一位回答。
 */
export class ExpertRunner {
  private tracker: ChatSessionTracker

  constructor(private core: ExpertCore, private opts: ExpertRunnerOptions = {}) {
    this.tracker = opts.tracker ?? new ChatSessionTracker()
  }

  experts(): Expert[] {
    return this.opts.experts?.() ?? BUILTIN_EXPERTS
  }

  async chat(messages: ChatMessage[], onEvent: (e: AgentEvent) => void, opts: ExpertChatOptions = {}) {
    const team = this.experts()
    const byId = new Map(team.map((e) => [e.id, e]))
    const fallbackId = byId.has(DEFAULT_EXPERT) ? DEFAULT_EXPERT : team[0]?.id
    const maxHandoffs = this.opts.maxHandoffs ?? 3

    let mode: ExpertMode = 'group'
    let queue: string[]
    const mentions = (opts.mentions ?? []).filter((id) => byId.has(id))
    if (opts.expert) {
      mode = 'private'
      queue = [byId.has(opts.expert) ? opts.expert : fallbackId]
    } else if (mentions.length) {
      mode = 'mention'
      queue = [...new Set(mentions)]
    } else {
      const last = [...messages].reverse().find((m) => m.role === 'assistant' && m.name && byId.has(m.name))
      queue = [last?.name ?? fallbackId]
    }

    const lane = await this.pickLane(opts, mode === 'private' ? queue[0] : undefined)
    const notes: string[] = []
    const roster = opts.roster?.filter((e) => e && e.name) ?? []
    let handoffs = 0
    try {
      while (queue.length) {
        const expert = byId.get(queue.shift()!)!
        onEvent({
          type: 'speaker',
          expert: expert.id,
          ...(lane.engine === 'dsh'
            ? { engine: 'dsh' as const, sessionId: lane.sessionId, ...(lane.rebuilt ? { rebuilt: lane.rebuilt } : {}) }
            : { engine: 'direct' as const, ...(lane.reason ? { reason: lane.reason } : {}) }),
        })
        const canHandoff = mode === 'group' && handoffs < maxHandoffs
        const seg = await this.segment(expert, team, mode, canHandoff, notes, messages, onEvent, roster, lane)
        if (seg.error) return
        notes.push(seg.summary)
        if (seg.handoff) {
          handoffs++
          onEvent({ type: 'handoff', from: expert.id, to: seg.handoff.to, reason: seg.handoff.reason })
          queue.unshift(seg.handoff.to)
        }
      }
    } catch (e: any) {
      onEvent({ type: 'error', message: String(e?.message ?? e) })
    } finally {
      onEvent({ type: 'done' })
    }
  }

  /** 本轮走 dsh 会话还是直连：没带对话 id / 没有会话引擎 / dsh 起不来都回退直连，并把原因写进 speaker 事件 */
  private async pickLane(opts: ExpertChatOptions, privateExpert?: string): Promise<Lane> {
    const sessions = opts.sessions
    if (typeof sessions?.promptChat !== 'function' || typeof sessions.ready !== 'function') return { engine: 'direct', reason: '没有可用的 dsh 对话引擎' }
    if (!opts.conversationId) return { engine: 'direct', reason: '缺少对话 id' }
    try {
      chatSessionIdOf(opts.conversationId, privateExpert ? { expert: privateExpert } : {})
    } catch (e: any) {
      return { engine: 'direct', reason: String(e?.message ?? e) }
    }
    if (!(await sessions.ready())) {
      this.tracker.markDirect(opts.conversationId, privateExpert ? { expert: privateExpert } : {})
      return { engine: 'direct', reason: 'dsh 不可用' }
    }
    const turn = this.tracker.next(opts.conversationId, privateExpert ? { expert: privateExpert } : {})
    return { engine: 'dsh', sessions, conversationId: opts.conversationId, expert: privateExpert, ...turn }
  }

  /** 一位专家的一段发言 */
  private async segment(
    expert: Expert, team: Expert[], mode: ExpertMode, canHandoff: boolean, notes: string[],
    messages: ChatMessage[], onEvent: (e: AgentEvent) => void, roster: OfficeRosterEntry[] = [], lane: Lane = { engine: 'direct' },
  ) {
    const viaDsh = lane.engine === 'dsh'
    const ac = new AbortController()
    let handoff: { to: string; reason: string } | undefined
    const tools = this.core.toolsOf(expert.tools)
    if (canHandoff) {
      const others = team.filter((e) => e.id !== expert.id)
      tools.push({
        name: viaDsh ? CHAT_HANDOFF_TOOL : HANDOFF_TOOL,
        description: `把当前任务交给一位同事继续处理。可选：${others.map((e) => `${e.id}=${e.name}（${e.role}）`).join('，')}`,
        parameters: {
          type: 'object',
          properties: {
            expert: { type: 'string', enum: others.map((e) => e.id), description: '同事 id' },
            reason: { type: 'string', description: '一句话说明交给 TA 做什么' },
          },
          required: ['expert', 'reason'],
        },
        run: async (input: { expert?: string; reason?: string }) => {
          if (handoff) return { error: '本段已经交接过了' }
          const to = others.find((e) => e.id === input?.expert)
          if (!to) return { error: `没有这位同事：${input?.expert}` }
          handoff = { to: to.id, reason: String(input.reason ?? '') }
          // dsh 没有取消：让本轮自然收尾（模型通常只会补一句「已交给…」）；直连中止后不再请求模型
          if (!viaDsh) ac.abort()
          return { ok: true, message: `已交给${to.name}` }
        },
      })
    }

    let system = buildExpertPrompt(expert, { team, mode, canHandoff, notes, roster })
    if (viaDsh) system = system.split(HANDOFF_TOOL).join(CHAT_HANDOFF_TOOL)
    const convo: ChatMessage[] = [{ role: 'system', content: system }, ...toConversation(messages, expert.id, team)]

    let text = ''
    const results: string[] = []
    let error = false
    const handle = (ev: AgentEvent) => {
      switch (ev.type) {
        case 'done':
          return
        case 'tool_call':
        case 'tool_result':
          if (ev.name === HANDOFF_TOOL) return
          if (ev.type === 'tool_result') results.push(`${ev.name} → ${JSON.stringify(ev.output ?? null).slice(0, SUMMARY_LIMIT)}`)
          break
        case 'text':
          text += ev.delta
          break
        case 'error':
          error = true
          break
      }
      onEvent(ev)
    }
    if (viaDsh) {
      const first = lane.fresh
      lane.fresh = false
      const text0 = first ? foldHistory(convo.slice(1)) : lastUserText(convo)
      const prompt = `【本轮角色设定】\n${system}\n\n${notes.length ? '请接着上面的对话，按你的角色回答用户。' : text0}`
      try {
        await lane.sessions!.promptChat(lane.sessionId!, prompt, { tools, onEvent: (ev) => { if (ev.type !== 'done' && ev.type !== 'error') handle(ev) }, signal: ac.signal })
      } catch (e: any) {
        error = true
        onEvent({ type: 'error', message: String(e?.message ?? e) })
      }
    } else await this.core.chat(convo, handle, { tools, signal: ac.signal })

    const body = [text.trim() && `说：${text.trim().slice(0, SUMMARY_LIMIT)}`, ...results.map((r) => `工具结果：${r}`)].filter(Boolean).join('\n  ')
    return { handoff, error, summary: `- ${expert.name}（${expert.role}）${body ? `\n  ${body}` : '：没有产出'}` }
  }
}

/**
 * 发给模型的对话：去掉调用方的 system；其他专家的发言标上名字；
 * 连续的 assistant 文本合并成一条（部分协议要求 user / assistant 交替）；name 字段不发给模型。
 */
export function toConversation(messages: ChatMessage[], self: string, team: Expert[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    if (m.role === 'system') continue
    const { name, ...rest } = m
    let msg: ChatMessage = rest
    if (m.role === 'assistant' && name && name !== self) {
      const e = team.find((x) => x.id === name)
      msg = { ...rest, content: `[${e ? `${e.name}（${e.role}）` : name}]\n${m.content}` }
    }
    const prev = out[out.length - 1]
    if (msg.role === 'assistant' && prev?.role === 'assistant' && !prev.tool_calls && !msg.tool_calls && !prev.raw && !msg.raw) {
      out[out.length - 1] = { ...prev, content: `${prev.content}\n\n${msg.content}` }
    } else out.push(msg)
  }
  return out
}

/** 新建 session 的第一条提示：把此前的对话折叠进去（dsh 会话是有状态的，之后每轮只发新消息） */
function foldHistory(convo: ChatMessage[]): string {
  const last = [...convo].reverse().find((m) => m.role === 'user')
  if (!last) return ''
  const prior = convo.slice(0, convo.lastIndexOf(last)).filter((m) => m.role !== 'tool' && m.content)
  if (!prior.length) return last.content
  const label = { system: '系统', user: '用户', assistant: '助手', tool: '工具' } as const
  return `以下是此前的对话记录，供参考：\n${prior.map((m) => `【${label[m.role]}】${m.content}`).join('\n')}\n\n当前请求：\n${last.content}`
}

function lastUserText(convo: ChatMessage[]): string {
  return [...convo].reverse().find((m) => m.role === 'user')?.content ?? ''
}
