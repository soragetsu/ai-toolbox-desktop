import type { ToolDefinition, PluginContext } from '@toolbox/plugin-sdk'
import type { AdapterChatOptions, AgentAdapter, AgentEvent, ChatMessage, ToolGate } from './core'
import { EventLog, scrubText, summarizeInput } from './event-log'
import { CloudLlmProvider } from './llm/cloud'
import type { LlmProvider, LlmToolSpec } from './llm/types'

/** 一次对话使用的模型：提供方 + 模型名 + 可选参数 */
export interface LlmTarget {
  provider: LlmProvider
  model: string
  temperature?: number
  maxTokens?: number
}
/** 每轮对话开始时解析，设置页切换模型后下一轮立即生效（无需重启） */
export type LlmResolver = () => LlmTarget | Promise<LlmTarget>

/**
 * 直连适配器：经 LlmProvider 调用大模型，带工具调用循环。
 * - 默认：官方云端（server 的 /v1/llm/chat 中转 DeepSeek，SSE 流式，扣积分）；
 * - 传入 resolver 时：使用用户在设置页为 AI 助手选择的提供方（OpenAI 兼容 / Anthropic / Gemini，用户自带 Key，直连不扣积分）。
 * 也是 DeepSeek Harness 的兜底方案，保证 dsh 大版本变更时产品不停摆。
 */
export class DirectAdapter implements AgentAdapter {
  readonly id = 'direct'
  readonly perTurnTools = true
  private resolve: LlmResolver
  /** 办公室审批：tool.run 之前调用（未设置时直接执行） */
  gate?: ToolGate
  /** 会话 → 任务工作区（注入到工具的 ctx.workspace；render-kit 自定义层等按它限制路径） */
  workspaceOf?: (sessionId: string) => string | undefined

  constructor(private ctx: PluginContext, target: string | LlmResolver = 'deepseek-chat', private maxSteps = 8) {
    this.resolve = typeof target === 'string' ? () => ({ provider: new CloudLlmProvider(ctx), model: target }) : target
  }
  async start() {}
  async stop() {}

  async chat(messages: ChatMessage[], tools: ToolDefinition[], onEvent: (e: AgentEvent) => void, opts: AdapterChatOptions = {}) {
    const history = [...messages]
    const wsDir = opts.sessionId ? this.workspaceOf?.(opts.sessionId) : undefined
    const log = wsDir ? new EventLog(wsDir) : undefined
    let calls = 0
    let failures = 0
    let status: 'ok' | 'error' | 'cancelled' = 'ok'
    const toolSpecs: LlmToolSpec[] = tools.map((t) => ({ name: t.name.replace(/\./g, '__'), description: t.description, parameters: t.parameters as any }))
    try {
      const target = await this.resolve()
      for (let step = 0; step < this.maxSteps && !opts.signal?.aborted; step++) {
        const { message: msg } = await target.provider.chat(
          { model: target.model, messages: history, tools: toolSpecs.length ? toolSpecs : undefined, temperature: target.temperature, maxTokens: target.maxTokens },
          (delta) => onEvent({ type: 'text', delta }),
        )
        history.push(msg)
        if (!msg.tool_calls?.length) break
        for (const call of msg.tool_calls) {
          // 取消后正常结束本轮：不再逐条执行 / 逐条回拒绝，剩余工具调用直接丢弃
          if (opts.signal?.aborted) break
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
          calls++
          onEvent({ type: 'tool_call', id: call.id, name, input })
          log?.write('tool_call', { id: call.id, name, input: summarizeInput(input) })
          if (!failed && tool && this.gate) {
            // 办公室 ApprovalGate：会扣费 / 对外发送的工具先等老板审批，拒绝时把原因回给模型
            let needs = false
            try { needs = typeof tool.requiresApproval === 'function' ? !!tool.requiresApproval(input) : !!tool.requiresApproval } catch { /* 按需要审批记 */ needs = true }
            if (needs) log?.write('approval_request', { id: call.id, name })
            const verdict = await this.gate.check({ tool, input, sessionId: opts.sessionId, callId: call.id }, { signal: opts.signal })
            if (!verdict.ok) {
              if (opts.signal?.aborted) break // 取消导致的拒绝：本轮到此为止，不回给模型也不再刷记录
              failed = true
              output = { error: verdict.error }
            }
          }
          if (!failed) {
            try {
              const ws = opts.sessionId ? this.workspaceOf?.(opts.sessionId) : undefined
              output = tool ? await tool.run(input, ws ? { ...this.ctx, workspace: ws } : this.ctx) : { error: `未知工具 ${name}` }
              failed = !tool
            } catch (e: any) {
              failed = true
              output = { error: String(e?.message ?? e) }
            }
          }
          if (failed) {
            failures++
            const msg = typeof output === 'object' && output && 'error' in (output as any) ? String((output as any).error) : String(output)
            log?.write('tool_error', { id: call.id, name, error: scrubText(msg) })
          } else {
            log?.write('tool_result', { id: call.id, name, preview: scrubText(JSON.stringify(summarizeInput(output)) ?? '', 300) })
          }
          onEvent({ type: 'tool_result', id: call.id, name, output, error: failed })
          history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(output) })
        }
      }
    } catch (e: any) {
      status = 'error'
      log?.write('tool_error', { name: 'llm', error: scrubText(String(e?.message ?? e)) })
      onEvent({ type: 'error', message: String(e?.message ?? e) })
    }
    if (opts.signal?.aborted && status === 'ok') status = 'cancelled'
    log?.write('step_end', { status, calls, failures })
    await log?.flush()
    onEvent({ type: 'done' })
  }
}
