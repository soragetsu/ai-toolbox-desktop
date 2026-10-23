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
  /**
   * 会扣积分或对外发送（发评论 / 私信、上传平台）的工具标真；函数形式按 input 判断。
   * 办公室里由宿主的 ApprovalGate 在 run 之前拦下等老板审批；普通页面直接调用不受影响。
   */
  requiresApproval?: boolean | ((input: I) => boolean)
  /** 报价：预计调用次数与路由（积分 P1 一律 0）。形状与 @toolbox/office 的 Quote 一致 */
  estimate?: (input: I, route: ToolRoute) => ToolQuote
}

/** cloud=官方云端（经 server 中转）；own=自用 API（用户自己的 Key 直连）；local=本机执行 */
export type ToolRoute = 'cloud' | 'own' | 'local'

export interface ToolQuoteItem {
  stepId?: string
  tool: string
  route: ToolRoute
  credits: number
  calls: number
  note?: string
}

export interface ToolQuote {
  items: ToolQuoteItem[]
  totalCredits: number
  ownCalls: number
  cloudCalls: number
}

/** 按一次调用生成报价（estimate 的常用写法）：calls 次、积分 0 */
export function quoteCalls(tool: string, route: ToolRoute, calls = 1, note?: string): ToolQuote {
  const n = route === 'local' ? 0 : Math.max(0, calls)
  return {
    items: [{ tool, route, credits: 0, calls: n, ...(note ? { note } : {}) }],
    totalCredits: 0,
    ownCalls: route === 'own' ? n : 0,
    cloudCalls: route === 'cloud' ? n : 0,
  }
}

/** 工具是否需要审批（requiresApproval 为函数时按 input 判断，函数抛错按需要审批处理） */
export function needsApproval(tool: Pick<ToolDefinition, 'requiresApproval'>, input: unknown): boolean {
  const r = tool.requiresApproval
  if (typeof r !== 'function') return Boolean(r)
  try {
    return Boolean(r(input))
  } catch {
    return true
  }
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
