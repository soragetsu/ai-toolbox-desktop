import type { ToolDefinition, PluginContext } from '@toolbox/plugin-sdk'
import type { AgentAdapter, AgentEvent, ChatMessage } from './core'

/**
 * 直连适配器：通过云端中转调用 DeepSeek（OpenAI 兼容）接口，带工具调用循环。
 * 作为 DeepSeek Harness 的兜底方案，保证 dsh 大版本变更时产品不停摆。
 */
export class DirectAdapter implements AgentAdapter {
  readonly id = 'direct'
  constructor(private ctx: PluginContext, private model = 'deepseek-chat', private maxSteps = 8) {}
  async start() {}
  async stop() {}

  async chat(messages: ChatMessage[], tools: ToolDefinition[], onEvent: (e: AgentEvent) => void) {
    const history = [...messages]
    const toolSpecs = tools.map((t) => ({
      type: 'function',
      function: { name: t.name.replace(/\./g, '__'), description: t.description, parameters: t.parameters },
    }))
    try {
      for (let step = 0; step < this.maxSteps; step++) {
        const res = await this.ctx.cloud('/v1/llm/chat', { model: this.model, messages: history, tools: toolSpecs })
        const msg: ChatMessage = res.choices[0].message
        history.push(msg)
        if (msg.content) onEvent({ type: 'text', delta: msg.content })
        if (!msg.tool_calls?.length) break
        for (const call of msg.tool_calls) {
          const name = call.function.name.replace(/__/g, '.')
          const tool = tools.find((t) => t.name === name)
          const input = JSON.parse(call.function.arguments || '{}')
          onEvent({ type: 'tool_call', name, input })
          let output: unknown
          try {
            output = tool ? await tool.run(input, this.ctx) : { error: `未知工具 ${name}` }
          } catch (e: any) {
            output = { error: String(e?.message ?? e) }
          }
          onEvent({ type: 'tool_result', name, output })
          history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(output) })
        }
      }
    } catch (e: any) {
      onEvent({ type: 'error', message: String(e?.message ?? e) })
    }
    onEvent({ type: 'done' })
  }
}
