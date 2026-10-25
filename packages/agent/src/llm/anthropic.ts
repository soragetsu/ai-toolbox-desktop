import type { LlmContentPart } from '@toolbox/plugin-sdk'
import type { ChatMessage } from '../core'
import { readSSE } from '../sse'
import { isEventStream, joinUrl, LlmError, parseJsonObject, send } from './http'
import type { LlmEndpoint, LlmProvider, LlmRequest, LlmResult } from './types'

export const ANTHROPIC_VERSION = '2023-06-01'
/** Messages API 必填 max_tokens；用户未设置时使用 */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 8192

type Block = Record<string, any> & { type: string }

/** 只保留可以原样回传的内容块（thinking 块必须带签名原样回传，否则带工具调用的下一轮会报错） */
function cleanBlock(b: Block): Block | null {
  switch (b.type) {
    case 'text': return b.text ? { type: 'text', text: b.text } : null
    case 'thinking': return { type: 'thinking', thinking: b.thinking ?? '', signature: b.signature ?? '' }
    case 'redacted_thinking': return { type: 'redacted_thinking', data: b.data }
    case 'tool_use': return { type: 'tool_use', id: b.id, name: b.name, input: b.input && typeof b.input === 'object' ? b.input : {} }
    default: return null
  }
}

/**
 * ChatMessage → Anthropic Messages：
 * - system 消息合并为顶层 system；
 * - assistant 的 tool_calls → tool_use 块（同协议上一轮的 raw 内容块优先，保留 thinking 签名）；
 * - 连续的 tool 消息 → 同一条 user 消息里的多个 tool_result 块；
 * - 相邻同角色消息合并，空文本块丢弃（API 不接受空 text）。
 */
export function toAnthropicMessages(messages: ChatMessage[]) {
  const system: string[] = []
  const out: { role: 'user' | 'assistant'; content: Block[] }[] = []
  const push = (role: 'user' | 'assistant', blocks: Block[]) => {
    if (!blocks.length) return
    const last = out[out.length - 1]
    if (last?.role === role) last.content.push(...blocks)
    else out.push({ role, content: [...blocks] })
  }
  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content) system.push(m.content)
    } else if (m.role === 'user') {
      if (m.parts?.length) push('user', toAnthropicParts(m.parts))
      else push('user', m.content ? [{ type: 'text', text: m.content }] : [])
    } else if (m.role === 'assistant') {
      if (m.raw?.protocol === 'anthropic' && Array.isArray(m.raw.content)) {
        push('assistant', m.raw.content as Block[])
        continue
      }
      const blocks: Block[] = m.content ? [{ type: 'text', text: m.content }] : []
      for (const c of m.tool_calls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.function.name, input: parseJsonObject(c.function.arguments) })
      push('assistant', blocks)
    } else if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id ?? '', content: m.content || '(empty)' }])
    }
  }
  return { system: system.join('\n\n'), messages: out }
}

/** 图片块 → image（base64 source），空文本块丢弃 */
export function toAnthropicParts(parts: LlmContentPart[]): Block[] {
  return parts.flatMap((p): Block[] => (p.type === 'text' ? (p.text ? [{ type: 'text', text: p.text }] : []) : [{ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }]))
}

function toResult(blocks: Block[], stopReason?: string, usage?: LlmResult['usage']): LlmResult {
  const clean = blocks.filter(Boolean).map(cleanBlock).filter((b): b is Block => !!b)
  const content = clean.filter((b) => b.type === 'text').map((b) => b.text).join('')
  const tool_calls = clean
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, type: 'function' as const, function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }))
  const message: ChatMessage = { role: 'assistant', content, ...(tool_calls.length ? { tool_calls } : {}), raw: { protocol: 'anthropic', content: clean } }
  return { message, finishReason: stopReason, usage }
}

/** Anthropic Messages 协议：POST {baseUrl}/v1/messages（stream: true，tool_use / tool_result） */
export class AnthropicProvider implements LlmProvider {
  readonly protocol = 'anthropic' as const
  constructor(private ep: LlmEndpoint, readonly id = 'anthropic') {}

  /** 兼容用户把 Base URL 填成 .../v1 的情况 */
  private url(path: string) {
    return joinUrl(this.ep.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, ''), path)
  }

  private headers(): Record<string, string> {
    return { 'content-type': 'application/json', 'anthropic-version': ANTHROPIC_VERSION, ...(this.ep.apiKey ? { 'x-api-key': this.ep.apiKey } : {}), ...this.ep.headers }
  }

  async chat(req: LlmRequest, onText?: (delta: string) => void): Promise<LlmResult> {
    const { system, messages } = toAnthropicMessages(req.messages)
    const body: Record<string, unknown> = { model: req.model, max_tokens: req.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS, messages, stream: true }
    if (system) body.system = system
    if (req.tools?.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))
    if (req.temperature != null) body.temperature = req.temperature
    const r = await send(this.ep, this.url('/v1/messages'), {
      method: 'POST',
      headers: { ...this.headers(), accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: req.signal,
    })
    if (!isEventStream(r)) {
      const j: any = await r.json()
      if (j?.type === 'error') throw new LlmError(j.error?.message ?? 'Anthropic 返回错误')
      const blocks: Block[] = Array.isArray(j?.content) ? j.content : []
      for (const b of blocks) if (b.type === 'text' && b.text) onText?.(b.text)
      return toResult(blocks, j?.stop_reason, { inputTokens: j?.usage?.input_tokens, outputTokens: j?.usage?.output_tokens })
    }
    if (!r.body) throw new LlmError('服务返回了空的流')
    const blocks: Block[] = []
    const json: Record<number, string> = {}
    let stopReason: string | undefined
    const usage: NonNullable<LlmResult['usage']> = {}
    for await (const data of readSSE(r.body)) {
      let ev: any
      try {
        ev = JSON.parse(data)
      } catch {
        continue
      }
      switch (ev.type) {
        case 'message_start':
          usage.inputTokens = ev.message?.usage?.input_tokens
          break
        case 'content_block_start': {
          const b: Block = { ...ev.content_block }
          blocks[ev.index] = b
          if (b.type === 'tool_use') json[ev.index] = ''
          if (b.type === 'text' && b.text) onText?.(b.text)
          break
        }
        case 'content_block_delta': {
          const b = blocks[ev.index]
          const d = ev.delta ?? {}
          if (!b) break
          if (d.type === 'text_delta') {
            b.text = (b.text ?? '') + d.text
            onText?.(d.text)
          } else if (d.type === 'input_json_delta') json[ev.index] += d.partial_json ?? ''
          else if (d.type === 'thinking_delta') b.thinking = (b.thinking ?? '') + d.thinking
          else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + d.signature
          break
        }
        case 'content_block_stop': {
          const b = blocks[ev.index]
          if (b?.type === 'tool_use') b.input = json[ev.index] ? parseJsonObject(json[ev.index]) : (b.input ?? {})
          break
        }
        case 'message_delta':
          if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason
          if (ev.usage?.output_tokens != null) usage.outputTokens = ev.usage.output_tokens
          break
        case 'error':
          throw new LlmError(`Anthropic 流式错误：${ev.error?.message ?? ev.error?.type ?? '未知错误'}`)
      }
    }
    return toResult(blocks, stopReason, usage)
  }

  async listModels(signal?: AbortSignal) {
    const r = await send(this.ep, this.url('/v1/models?limit=1000'), { headers: this.headers(), signal })
    const j: any = await r.json()
    return (Array.isArray(j?.data) ? j.data : []).map((m: any) => String(m?.id ?? '')).filter(Boolean)
  }
}
