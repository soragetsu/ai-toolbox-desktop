import { AnthropicProvider } from './anthropic'
import { GeminiProvider } from './gemini'
import { OpenAICompatProvider } from './openai'
import type { LlmTestResult } from './presets'
import type { FetchLike, LlmProtocol, LlmProvider } from './types'

export * from './types'
export * from './presets'
export { LlmError, redact, errorText } from './http'
export { OpenAICompatProvider, readOpenAIResponse, toOpenAIMessages, toOpenAITools, toOpenAIParts } from './openai'
export { AnthropicProvider, toAnthropicMessages, toAnthropicParts, ANTHROPIC_VERSION, ANTHROPIC_DEFAULT_MAX_TOKENS } from './anthropic'
export { GeminiProvider, toGeminiContents, toGeminiSchema, toGeminiTools, toGeminiParts } from './gemini'
export { CloudLlmProvider } from './cloud'
export { toChatMessages, hasImages } from './multimodal'

/** 按接口类型创建自定义提供方（用户自带 Key，直连服务商，不经 server） */
export function createLlmProvider(
  cfg: { id?: string; protocol: LlmProtocol; baseUrl: string; apiKey?: string; headers?: Record<string, string> },
  opts: { fetch?: FetchLike } = {},
): LlmProvider {
  const ep = { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey || undefined, headers: cfg.headers, fetch: opts.fetch }
  switch (cfg.protocol) {
    case 'anthropic': return new AnthropicProvider(ep, cfg.id)
    case 'gemini': return new GeminiProvider(ep, cfg.id)
    default: return new OpenAICompatProvider(ep, cfg.id)
  }
}

/** 「测试连接」：发一条最短请求，返回延迟或错误信息 */
export async function testLlmProvider(provider: LlmProvider, model: string, timeoutMs = 30_000): Promise<LlmTestResult> {
  const t0 = Date.now()
  if (!model) return { ok: false, error: '请先填写或选择模型' }
  try {
    const r = await provider.chat({ model, messages: [{ role: 'user', content: 'ping，请只回复 OK' }], maxTokens: 32, signal: AbortSignal.timeout(timeoutMs) })
    return { ok: true, latencyMs: Date.now() - t0, model, reply: r.message.content.trim().slice(0, 80) }
  } catch (e: any) {
    return { ok: false, latencyMs: Date.now() - t0, model, error: String(e?.message ?? e) }
  }
}
