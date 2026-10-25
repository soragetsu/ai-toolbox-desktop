import type { LlmContentPart } from '@toolbox/plugin-sdk'
import type { ChatMessage } from '../core'
import { readSSE } from '../sse'
import { isEventStream, joinUrl, LlmError, parseJsonObject, send } from './http'
import type { LlmEndpoint, LlmProvider, LlmRequest, LlmResult, LlmToolSpec } from './types'

type Part = Record<string, any>
type Content = { role: 'user' | 'model'; parts: Part[] }

/** 我们给没有 id 的 functionCall 生成的占位 id（不回传给 Gemini） */
const LOCAL_ID = 'gemini_call_'

/** Gemini 的 Schema 是 OpenAPI 子集：去掉不支持的关键字；type 为数组时取第一个非 null 并标记 nullable */
const SCHEMA_KEYS = new Set(['type', 'format', 'description', 'nullable', 'enum', 'items', 'properties', 'required', 'minItems', 'maxItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'anyOf', 'title', 'propertyOrdering'])
export function toGeminiSchema(s: any): any {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return s
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(s)) {
    if (!SCHEMA_KEYS.has(k)) continue
    if (k === 'type' && Array.isArray(v)) {
      out.type = v.find((t) => t !== 'null') ?? 'string'
      if (v.includes('null')) out.nullable = true
    } else if (k === 'properties' && v && typeof v === 'object') out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]))
    else if (k === 'items') out.items = toGeminiSchema(v)
    else if (k === 'anyOf' && Array.isArray(v)) out.anyOf = v.map(toGeminiSchema)
    else out[k] = v
  }
  return out
}

/** 无参数的工具不能带空 properties 的 object（Gemini 会报 should be non-empty for OBJECT type），直接省略 parameters */
export function toGeminiTools(tools?: LlmToolSpec[]) {
  if (!tools?.length) return undefined
  return [{
    functionDeclarations: tools.map((t) => {
      const p = t.parameters as any
      const hasProps = p?.properties && Object.keys(p.properties).length > 0
      return { name: t.name, description: t.description, ...(hasProps ? { parameters: toGeminiSchema(p) } : {}) }
    }),
  }]
}

/** functionResponse.response 必须是对象：非对象结果包成 { result } */
function toResponseObject(content: string): Record<string, unknown> {
  try {
    const v = JSON.parse(content)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : { result: v }
  } catch {
    return { result: content }
  }
}

/** 图片块 → inlineData，空文本块丢弃 */
export function toGeminiParts(parts: LlmContentPart[]): Part[] {
  return parts.flatMap((p): Part[] => (p.type === 'text' ? (p.text ? [{ text: p.text }] : []) : [{ inlineData: { mimeType: p.mime, data: p.data } }]))
}

/**
 * ChatMessage → Gemini contents：
 * - system → systemInstruction；assistant → role "model"；
 * - tool_calls → functionCall part（同协议上一轮的 raw parts 优先，保留 thoughtSignature）；
 * - tool → functionResponse part（按 tool_call_id 找回函数名），连续多条合并到同一条 user 内容。
 */
export function toGeminiContents(messages: ChatMessage[]) {
  const system: string[] = []
  const contents: Content[] = []
  const names = new Map<string, string>()
  const push = (role: Content['role'], parts: Part[]) => {
    if (!parts.length) return
    const last = contents[contents.length - 1]
    if (last?.role === role) last.parts.push(...parts)
    else contents.push({ role, parts: [...parts] })
  }
  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content) system.push(m.content)
    } else if (m.role === 'user') {
      if (m.parts?.length) push('user', toGeminiParts(m.parts))
      else push('user', m.content ? [{ text: m.content }] : [])
    } else if (m.role === 'assistant') {
      for (const c of m.tool_calls ?? []) names.set(c.id, c.function.name)
      if (m.raw?.protocol === 'gemini' && Array.isArray(m.raw.content)) {
        push('model', m.raw.content as Part[])
        continue
      }
      const parts: Part[] = m.content ? [{ text: m.content }] : []
      for (const c of m.tool_calls ?? []) {
        parts.push({ functionCall: { name: c.function.name, args: parseJsonObject(c.function.arguments), ...(c.id && !c.id.startsWith(LOCAL_ID) ? { id: c.id } : {}) } })
      }
      push('model', parts)
    } else if (m.role === 'tool') {
      const id = m.tool_call_id ?? ''
      push('user', [{ functionResponse: { name: names.get(id) ?? m.name ?? 'tool', response: toResponseObject(m.content), ...(id && !id.startsWith(LOCAL_ID) ? { id } : {}) } }])
    }
  }
  return { systemInstruction: system.length ? { parts: [{ text: system.join('\n\n') }] } : undefined, contents }
}

/** Google Gemini：POST {baseUrl}/models/{model}:streamGenerateContent?alt=sse（functionCall / functionResponse） */
export class GeminiProvider implements LlmProvider {
  readonly protocol = 'gemini' as const
  constructor(private ep: LlmEndpoint, readonly id = 'gemini') {}

  /** Key 走 x-goog-api-key 请求头，不拼进 URL，避免出现在日志 / 报错里 */
  private headers(): Record<string, string> {
    return { 'content-type': 'application/json', ...(this.ep.apiKey ? { 'x-goog-api-key': this.ep.apiKey } : {}), ...this.ep.headers }
  }

  async chat(req: LlmRequest, onText?: (delta: string) => void): Promise<LlmResult> {
    const { systemInstruction, contents } = toGeminiContents(req.messages)
    const body: Record<string, unknown> = { contents }
    if (systemInstruction) body.systemInstruction = systemInstruction
    const tools = toGeminiTools(req.tools)
    if (tools) body.tools = tools
    const gen: Record<string, number> = {}
    if (req.temperature != null) gen.temperature = req.temperature
    if (req.maxTokens != null) gen.maxOutputTokens = req.maxTokens
    if (Object.keys(gen).length) body.generationConfig = gen
    const model = encodeURIComponent(req.model.replace(/^models\//, ''))
    const r = await send(this.ep, joinUrl(this.ep.baseUrl, `/models/${model}:streamGenerateContent?alt=sse`), {
      method: 'POST',
      headers: { ...this.headers(), accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: req.signal,
    })
    const parts: Part[] = []
    let finishReason: string | undefined
    let usage: LlmResult['usage']
    const handle = (chunk: any) => {
      if (chunk?.error) throw new LlmError(`Gemini 错误：${chunk.error.message ?? chunk.error.status ?? '未知错误'}`)
      const block = chunk?.promptFeedback?.blockReason
      if (block) throw new LlmError(`Gemini 拒绝了该请求（${block}）`)
      if (chunk?.usageMetadata) usage = { inputTokens: chunk.usageMetadata.promptTokenCount, outputTokens: chunk.usageMetadata.candidatesTokenCount }
      const cand = chunk?.candidates?.[0]
      if (cand?.finishReason) finishReason = cand.finishReason
      for (const p of cand?.content?.parts ?? []) {
        parts.push(p)
        if (typeof p.text === 'string' && p.text && !p.thought) onText?.(p.text)
      }
    }
    if (!isEventStream(r)) {
      const j: any = await r.json()
      for (const chunk of Array.isArray(j) ? j : [j]) handle(chunk)
    } else {
      if (!r.body) throw new LlmError('服务返回了空的流')
      for await (const data of readSSE(r.body)) {
        let chunk: any
        try {
          chunk = JSON.parse(data)
        } catch {
          continue
        }
        handle(chunk)
      }
    }
    const content = parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('')
    const tool_calls = parts
      .filter((p) => p.functionCall)
      .map((p, i) => ({ id: p.functionCall.id || `${LOCAL_ID}${i}`, type: 'function' as const, function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args ?? {}) } }))
    return {
      message: { role: 'assistant', content, ...(tool_calls.length ? { tool_calls } : {}), raw: { protocol: 'gemini', content: parts } },
      finishReason,
      usage,
    }
  }

  async listModels(signal?: AbortSignal) {
    const r = await send(this.ep, joinUrl(this.ep.baseUrl, '/models?pageSize=1000'), { headers: this.headers(), signal })
    const j: any = await r.json()
    return (Array.isArray(j?.models) ? j.models : [])
      .filter((m: any) => !Array.isArray(m?.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
      .map((m: any) => String(m?.name ?? '').replace(/^models\//, ''))
      .filter(Boolean)
  }
}
