import type { PluginContext } from '@toolbox/plugin-sdk'
import { readOpenAIResponse, toOpenAIMessages, toOpenAITools } from './openai'
import type { LlmProvider, LlmRequest, LlmResult } from './types'

/**
 * 官方云端：经 server 的 /v1/llm/chat 中转（OpenAI 兼容，预扣积分、按 usage 结算）。
 * 宿主提供 ctx.cloudFetch 且调用方需要逐段文本时走 SSE 流式，否则一次性请求。
 */
export class CloudLlmProvider implements LlmProvider {
  readonly id = 'cloud'
  readonly protocol = 'cloud' as const
  constructor(private ctx: PluginContext, private path = '/v1/llm/chat') {}

  async chat(req: LlmRequest, onText?: (delta: string) => void): Promise<LlmResult> {
    const body = {
      model: req.model,
      messages: toOpenAIMessages(req.messages),
      tools: toOpenAITools(req.tools),
      ...(req.temperature != null ? { temperature: req.temperature } : {}),
      ...(req.maxTokens != null ? { max_tokens: req.maxTokens } : {}),
    }
    if (onText && this.ctx.cloudFetch) {
      const r = await this.ctx.cloudFetch(this.path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ ...body, stream: true }),
        signal: req.signal,
      })
      if (!r.ok) throw new Error(`云端错误 ${r.status}: ${await r.text()}`)
      return readOpenAIResponse(r, onText)
    }
    const res = await this.ctx.cloud(this.path, body)
    const msg = res?.choices?.[0]?.message
    if (!msg) throw new Error('云端返回格式不正确')
    if (msg.content) onText?.(msg.content)
    return {
      message: { role: 'assistant', content: msg.content ?? '', ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) },
      finishReason: res.choices[0].finish_reason ?? undefined,
    }
  }
}
