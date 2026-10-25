import type { LlmContentPart } from '@toolbox/plugin-sdk'
import type { ChatMessage } from '../core'
import { readSSE } from '../sse'
import { isEventStream, joinUrl, LlmError, send } from './http'
import type { LlmEndpoint, LlmProvider, LlmRequest, LlmResult, LlmToolSpec } from './types'

type ToolCall = NonNullable<ChatMessage['tool_calls']>[number]

/** ChatMessage → OpenAI chat.completions 消息（去掉其他协议的 raw 字段；user 消息带图片块时 content 改为数组） */
export function toOpenAIMessages(messages: ChatMessage[]) {
  return messages.map(({ raw: _raw, parts, ...m }) => (parts?.length && m.role === 'user' ? { ...m, content: toOpenAIParts(parts) } : m))
}

/** 图片块 → image_url（data URL），文本块 → text（OpenAI 兼容：DeepSeek / 通义 / GPT-4o 等读图模型都认） */
export const toOpenAIParts = (parts: LlmContentPart[]) =>
  parts.map((p) => (p.type === 'text' ? { type: 'text' as const, text: p.text } : { type: 'image_url' as const, image_url: { url: `data:${p.mime};base64,${p.data}` } }))

export const toOpenAITools = (tools?: LlmToolSpec[]) =>
  tools?.length ? tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } })) : undefined

/**
 * 读取 chat.completions 响应：SSE 流式时 content 逐段回调、分片的 tool_calls 按 index 拼接；
 * 上游不支持流式而直接返回 JSON 时一次性处理。
 */
export async function readOpenAIResponse(r: Response, onText?: (delta: string) => void): Promise<LlmResult> {
  if (!isEventStream(r)) {
    const res: any = await r.json()
    if (res?.error) throw new LlmError(res.error.message ?? JSON.stringify(res.error))
    const msg = res?.choices?.[0]?.message
    if (!msg) throw new LlmError('模型返回格式不正确（缺少 choices）')
    if (msg.content) onText?.(msg.content)
    return {
      message: { role: 'assistant', content: msg.content ?? '', ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) },
      finishReason: res.choices[0].finish_reason ?? undefined,
      usage: res.usage ? { inputTokens: res.usage.prompt_tokens, outputTokens: res.usage.completion_tokens } : undefined,
    }
  }
  if (!r.body) throw new LlmError('服务返回了空的流')
  let content = ''
  let finishReason: string | undefined
  let usage: LlmResult['usage']
  const calls: ToolCall[] = []
  for await (const data of readSSE(r.body)) {
    let chunk: any
    try {
      chunk = JSON.parse(data)
    } catch {
      continue
    }
    if (chunk.error) throw new LlmError(chunk.error.message ?? JSON.stringify(chunk.error))
    if (chunk.usage) usage = { inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens }
    const choice = chunk.choices?.[0]
    if (choice?.finish_reason) finishReason = choice.finish_reason
    const delta = choice?.delta
    if (!delta) continue
    if (delta.content) {
      content += delta.content
      onText?.(delta.content)
    }
    for (const tc of delta.tool_calls ?? []) {
      const i = tc.index ?? calls.length
      const c = (calls[i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } })
      if (tc.id) c.id = tc.id
      if (tc.function?.name) c.function.name += tc.function.name
      if (tc.function?.arguments) c.function.arguments += tc.function.arguments
    }
  }
  const tool_calls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` }))
  return { message: { role: 'assistant', content, ...(tool_calls.length ? { tool_calls } : {}) }, finishReason, usage }
}

/**
 * OpenAI 兼容协议：POST {baseUrl}/chat/completions（stream: true，tools / tool_calls）。
 * 覆盖 OpenAI、DeepSeek、通义千问（compatible-mode）、Kimi、智谱、SiliconFlow、OpenRouter、Ollama / LM Studio 等。
 */
export class OpenAICompatProvider implements LlmProvider {
  readonly protocol = 'openai' as const
  constructor(private ep: LlmEndpoint, readonly id = 'openai') {}

  private headers(): Record<string, string> {
    return { 'content-type': 'application/json', ...(this.ep.apiKey ? { authorization: `Bearer ${this.ep.apiKey}` } : {}), ...this.ep.headers }
  }

  /** OpenAI 官方的推理模型（o 系列、gpt-5）不再接受 max_tokens，只认 max_completion_tokens；其他兼容服务仍用 max_tokens */
  private get maxTokensField() {
    return /(^|\.)openai\.com$/i.test(new URL(this.ep.baseUrl).hostname) ? 'max_completion_tokens' : 'max_tokens'
  }

  async chat(req: LlmRequest, onText?: (delta: string) => void): Promise<LlmResult> {
    const body: Record<string, unknown> = { model: req.model, messages: toOpenAIMessages(req.messages), stream: true }
    const tools = toOpenAITools(req.tools)
    if (tools) body.tools = tools
    if (req.temperature != null) body.temperature = req.temperature
    if (req.maxTokens != null) body[this.maxTokensField] = req.maxTokens
    const r = await send(this.ep, joinUrl(this.ep.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: { ...this.headers(), accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: req.signal,
    })
    return readOpenAIResponse(r, onText)
  }

  async listModels(signal?: AbortSignal) {
    const r = await send(this.ep, joinUrl(this.ep.baseUrl, '/models'), { headers: this.headers(), signal })
    const j: any = await r.json()
    const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : []
    return [...new Set(list.map((m) => String(m?.id ?? m?.name ?? '')).filter(Boolean))].sort()
  }
}
