import type { ToolDefinition } from '@toolbox/plugin-sdk'
import type { AgentEvent, ChatMessage, CoreChatOptions } from './core'
import { BUILTIN_EXPERTS, DEFAULT_EXPERT, HANDOFF_TOOL, buildExpertPrompt, type Expert, type ExpertMode, type OfficeRosterEntry } from './experts'

export interface ExpertChatOptions {
  /** 私聊：固定由这位专家回答，不分诊、不交接 */
  expert?: string
  /** 群聊里 @ 的专家，按顺序依次发言 */
  mentions?: string[]
  /** 办公室员工名册：让专家知道团队里有谁、各自负责什么；用户 @ 名字 即直接派活 */
  roster?: OfficeRosterEntry[]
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
}

const SUMMARY_LIMIT = 600

/**
 * 专家团：包在 AgentCore 之上，按专家切换 system prompt 和工具子集。
 * 群聊里专家可以调用 handoff_to 把任务交给同事，同一轮里接着由下一位回答。
 */
export class ExpertRunner {
  constructor(private core: ExpertCore, private opts: ExpertRunnerOptions = {}) {}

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

    const notes: string[] = []
    const roster = opts.roster?.filter((e) => e && e.name) ?? []
    let handoffs = 0
    try {
      while (queue.length) {
        const expert = byId.get(queue.shift()!)!
        onEvent({ type: 'speaker', expert: expert.id })
        const canHandoff = mode === 'group' && handoffs < maxHandoffs
        const seg = await this.segment(expert, team, mode, canHandoff, notes, messages, onEvent, roster)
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

  /** 一位专家的一段发言 */
  private async segment(
    expert: Expert, team: Expert[], mode: ExpertMode, canHandoff: boolean, notes: string[],
    messages: ChatMessage[], onEvent: (e: AgentEvent) => void, roster: OfficeRosterEntry[] = [],
  ) {
    const ac = new AbortController()
    let handoff: { to: string; reason: string } | undefined
    const tools = this.core.toolsOf(expert.tools)
    if (canHandoff) {
      const others = team.filter((e) => e.id !== expert.id)
      tools.push({
        name: HANDOFF_TOOL,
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
          ac.abort()
          return { ok: true, message: `已交给${to.name}` }
        },
      })
    }

    const system = buildExpertPrompt(expert, { team, mode, canHandoff, notes, roster })
    const convo: ChatMessage[] = [{ role: 'system', content: system }, ...toConversation(messages, expert.id, team)]

    let text = ''
    const results: string[] = []
    let error = false
    await this.core.chat(convo, (ev) => {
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
    }, { tools, signal: ac.signal })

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
