/**
 * 插件 SDK：所有能力模块（生图、剪辑、客服、获客…）都实现 ToolPlugin。
 * Agent 通过 tools 列表自动获得调用能力；UI 通过 IPC 直接调用同一套方法。
 */
export interface JSONSchema {
  type: 'object'
  properties: Record<string, unknown>
  required?: string[]
}

export interface ToolDefinition<I = any, O = any> {
  name: string // 例如 image.generate
  description: string // 给大模型看的说明
  parameters: JSONSchema
  run(input: I, ctx: PluginContext): Promise<O>
}

export interface PluginContext {
  log(...args: unknown[]): void
  /** 上报任务进度（0-1），UI 任务队列会显示 */
  progress(taskId: string, value: number, note?: string): void
  /** 本地数据目录（素材库、知识库、数据库文件） */
  dataDir: string
  /** 读取用户设置 */
  settings: Record<string, any>
  /** 调用云端中转（自动带上登录令牌） */
  cloud(path: string, body?: unknown): Promise<any>
  /**
   * 调用云端中转并返回原始 Response（自动带上登录令牌），用于 SSE 流式、二进制下载等场景。
   * 可选：旧宿主没有实现时插件应回退到 cloud()。
   */
  cloudFetch?(path: string, init?: RequestInit): Promise<Response>
  /**
   * 用某个功能（如 'service'）在设置页选择的模型做一次非流式对话：官方云端（经 server 扣积分）
   * 或用户自带 Key 的提供方（直连，不扣积分）。可选：旧宿主没有实现时插件应回退到 cloud('/v1/llm/chat')。
   */
  llm?(feature: string, req: LlmCallRequest): Promise<LlmCallResult>
}

export interface LlmCallRequest {
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
  /** 仅官方云端使用；自定义提供方以设置页填写的参数为准（部分新模型不接受非默认 temperature） */
  temperature?: number
  maxTokens?: number
}

export interface LlmCallResult {
  content: string
  /** 提供方名称，如「官方云端」「DeepSeek」 */
  provider: string
  model: string
}

export interface ToolPlugin {
  id: string
  name: string
  version: string
  setup?(ctx: PluginContext): Promise<void> | void
  dispose?(): Promise<void> | void
  tools: ToolDefinition[]
}

export const definePlugin = (p: ToolPlugin) => p
export const defineTool = <I, O>(t: ToolDefinition<I, O>) => t
