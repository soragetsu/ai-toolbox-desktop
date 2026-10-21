import type { ChatMessage } from '../core'

/**
 * 统一的大模型调用接口（LlmProvider）。
 *
 * - 消息格式沿用 AgentCore 的 ChatMessage（OpenAI 风格：system / user / assistant(tool_calls) / tool），
 *   各协议适配器负责双向转换；
 * - 流式：chat() 通过 onText 逐段推送文本，结束后返回完整的 assistant 消息（含已拼好的 tool_calls）；
 * - 协议私有的内容（Anthropic 的 thinking 块签名、Gemini 的 thoughtSignature）放在 message.raw 里，
 *   同一协议下一轮原样回传，其他协议忽略。
 */
export type LlmProtocol = 'openai' | 'anthropic' | 'gemini'

export interface LlmToolSpec {
  /** 线上名（已把 `.` 换成 `__`），各协议都接受 [A-Za-z0-9_-] */
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface LlmRequest {
  model: string
  messages: ChatMessage[]
  tools?: LlmToolSpec[]
  /** 未设置时不发送，由服务商使用默认值（部分新模型不接受非默认 temperature） */
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}

export interface LlmUsage {
  inputTokens?: number
  outputTokens?: number
}

export interface LlmResult {
  message: ChatMessage
  finishReason?: string
  usage?: LlmUsage
}

export interface LlmProvider {
  readonly id: string
  readonly protocol: LlmProtocol | 'cloud'
  chat(req: LlmRequest, onText?: (delta: string) => void): Promise<LlmResult>
  /** 拉取可用模型列表（不支持时不实现） */
  listModels?(signal?: AbortSignal): Promise<string[]>
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** 自定义提供方的连接参数 */
export interface LlmEndpoint {
  baseUrl: string
  apiKey?: string
  /** 额外请求头（如 OpenRouter 的 HTTP-Referer） */
  headers?: Record<string, string>
  /** 默认全局 fetch；Electron 主进程可传 net.fetch 以走系统代理 */
  fetch?: FetchLike
}
