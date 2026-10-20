import type { ToolPlugin, ToolDefinition, PluginContext } from '@toolbox/plugin-sdk'

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'
export interface ChatMessage {
  role: ChatRole
  content: string
  name?: string
  tool_call_id?: string
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
}

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id?: string; name: string; input: unknown }
  | { type: 'tool_result'; id?: string; name: string; output: unknown; error?: boolean }
  | { type: 'error'; message: string }
  | { type: 'done' }

/**
 * AgentCore 是业务层唯一依赖的 Agent 接口。
 * DeepSeek Harness 处于 developer preview，会有不兼容变更，所以业务代码只认这个接口，
 * 底层可在 DshAdapter（DeepSeek Harness）与 DirectAdapter（直连 API）之间切换。
 */
export interface AgentAdapter {
  readonly id: string
  start(): Promise<void>
  stop(): Promise<void>
  chat(messages: ChatMessage[], tools: ToolDefinition[], onEvent: (e: AgentEvent) => void): Promise<void>
}

export class AgentCore {
  private plugins: ToolPlugin[] = []
  constructor(private adapter: AgentAdapter, private ctx: PluginContext) {}

  async use(plugin: ToolPlugin) {
    await plugin.setup?.(this.ctx)
    this.plugins.push(plugin)
  }

  get tools(): ToolDefinition[] {
    return this.plugins.flatMap((p) => p.tools)
  }

  findTool(name: string) {
    return this.tools.find((t) => t.name === name)
  }

  /** 供 UI 直接调用某个工具（不经过大模型） */
  async invoke(name: string, input: unknown) {
    const tool = this.findTool(name)
    if (!tool) throw new Error(`未知工具：${name}`)
    return tool.run(input, this.ctx)
  }

  start() { return this.adapter.start() }
  async stop() {
    await Promise.all(this.plugins.map((p) => p.dispose?.()))
    await this.adapter.stop()
  }

  chat(messages: ChatMessage[], onEvent: (e: AgentEvent) => void) {
    return this.adapter.chat(messages, this.tools, onEvent)
  }
}
