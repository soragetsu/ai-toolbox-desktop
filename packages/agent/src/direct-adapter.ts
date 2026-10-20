import type { ToolDefinition, PluginContext } from '@toolbox/plugin-sdk'
import type { AgentAdapter, AgentEvent, ChatMessage } from './core'
import { readSSE } from './sse'

type ToolCall = NonNullable<ChatMessage['tool_calls']>[number]

/**
 * 直连适配器：通过云端中转调用 DeepSeek（OpenAI 兼容）接口，带工具调用循环。
 * 作为 DeepSeek Harness 的兜底方案，保证 dsh 大版本变更时产品不停摆。
 *
 * 宿主提供 ctx.cloudFetch 时走 SSE 流式（stream: true），逐 token 推送 text 事件；
 * 否则回退为一次性请求。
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
        const body = { model: this.model, messages: history, tools: toolSpecs.length ? toolSpecs : undefined }
        const msg = this.ctx.cloudFetch ? await this.completeStream(body, onEvent) : await this.completeOnce(body, onEvent)
        history.push(msg)
        if (!msg.tool_calls?.length) break
        for (const call of msg.tool_calls) {
          const name = call.function.name.replace(/__/g, '.')
          const tool = tools.find((t) => t.name === name)
          let input: any = {}
          let output: unknown
          let failed = false
          try {
            input = JSON.parse(call.function.arguments || '{}')
          } catch {
            failed = true
            output = { error: `工具参数不是合法 JSON：${call.function.arguments}` }
          }
          onEvent({ type: 'tool_call', id: call.id, name, input })
          if (!failed) {
            try {
              output = tool ? await tool.run(input, this.ctx) : { error: `未知工具 ${name}` }
              failed = !tool
            } catch (e: any) {
              failed = true
              output = { error: String(e?.message ?? e) }
            }
          }
          onEvent({ type: 'tool_result', id: call.id, name, output, error: failed })
          history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(output) })
        }
      }
    } catch (e: any) {
      onEvent({ type: 'error', message: String(e?.message ?? e) })
    }
    onEvent({ type: 'done' })
  }

  /** 非流式：一次拿到完整回复 */
  private async completeOnce(body: object, onEvent: (e: AgentEvent) => void): Promise<ChatMessage> {
    const res = await this.ctx.cloud('/v1/llm/chat', body)
    const msg: ChatMessage = res.choices[0].message
    if (msg.content) onEvent({ type: 'text', delta: msg.content })
    return { role: 'assistant', content: msg.content ?? '', ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) }
  }

  /** 流式：解析 SSE，content 逐 token 推送，tool_calls 按 index 拼接 */
  private async completeStream(body: object, onEvent: (e: AgentEvent) => void): Promise<ChatMessage> {
    const r = await this.ctx.cloudFetch!('/v1/llm/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ ...body, stream: true }),
    })
    if (!r.ok) throw new Error(`云端错误 ${r.status}: ${await r.text()}`)
    // 服务端/上游不支持流式时直接返回 JSON
    if (!(r.headers.get('content-type') ?? '').includes('text/event-stream')) {
      const res: any = await r.json()
      const msg: ChatMessage = res.choices[0].message
      if (msg.content) onEvent({ type: 'text', delta: msg.content })
      return { role: 'assistant', content: msg.content ?? '', ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) }
    }
    if (!r.body) throw new Error('云端返回了空的流')
    let content = ''
    const calls: ToolCall[] = []
    for await (const data of readSSE(r.body)) {
      let chunk: any
      try {
        chunk = JSON.parse(data)
      } catch {
        continue
      }
      if (chunk.error) throw new Error(chunk.error.message ?? JSON.stringify(chunk.error))
      const delta = chunk.choices?.[0]?.delta
      if (!delta) continue
      if (delta.content) {
        content += delta.content
        onEvent({ type: 'text', delta: delta.content })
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
    return { role: 'assistant', content, ...(tool_calls.length ? { tool_calls } : {}) }
  }
}
