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
  /** 内核已从 from 降级到 to（例如 dsh → direct），UI 显示 message（“已切换到兼容模式”） */
  | { type: 'fallback'; from: string; to: string; reason: string; message: string }
  | { type: 'error'; message: string }
  | { type: 'done' }

/**
 * AgentCore 是业务层唯一依赖的 Agent 接口。
 * DeepSeek Harness 处于 developer preview，会有不兼容变更，所以业务代码只认这个接口，
 * 底层可在 DshAdapter（DeepSeek Harness）与 DirectAdapter（直连 API）之间切换。
 */
export interface AgentAdapter {
  readonly id: string
  /** tools：AgentCore 当前全部工具（dsh 需要在启动时注册） */
  start(tools?: ToolDefinition[]): Promise<void>
  stop(): Promise<void>
  chat(messages: ChatMessage[], tools: ToolDefinition[], onEvent: (e: AgentEvent) => void): Promise<void>
  /** 可选：适配器在运行中失效（如子进程崩溃）时回调 */
  onUnhealthy?(listener: (reason: string) => void): () => void
}

export interface AgentStatus {
  /** 当前实际使用的适配器 id */
  adapter: string
  /** native = 首选内核；compat = 已降级到兜底（兼容模式） */
  mode: 'native' | 'compat'
  reason?: string
  message?: string
}

export interface AgentCoreOptions {
  /** 首选适配器启动失败或会话出错时自动切换到它（通常是 DirectAdapter） */
  fallback?: AgentAdapter
}

export const COMPAT_MODE_MESSAGE = '已切换到兼容模式'

export class AgentCore {
  private plugins: ToolPlugin[] = []
  private active: AgentAdapter
  private statusListeners = new Set<(s: AgentStatus) => void>()
  private _status: AgentStatus

  constructor(private adapter: AgentAdapter, private ctx: PluginContext, private opts: AgentCoreOptions = {}) {
    this.active = adapter
    this._status = { adapter: adapter.id, mode: 'native' }
  }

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

  get status(): AgentStatus {
    return this._status
  }

  /** 订阅内核状态变化（降级时触发），返回取消订阅函数 */
  onStatus(listener: (s: AgentStatus) => void) {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  /** 启动首选适配器；失败且配置了 fallback 时自动降级（不抛错） */
  async start() {
    try {
      await this.adapter.start(this.tools)
      this.adapter.onUnhealthy?.((reason) => {
        if (this.active === this.adapter) void this.degrade(`运行中失效：${reason}`)
      })
    } catch (e: any) {
      if (!this.opts.fallback) throw e
      await this.degrade(`启动失败：${e?.message ?? e}`)
    }
  }

  async stop() {
    await Promise.all(this.plugins.map((p) => p.dispose?.()))
    await Promise.all([this.adapter.stop(), this.opts.fallback?.stop()])
  }

  private async degrade(reason: string): Promise<AgentEvent | undefined> {
    const fb = this.opts.fallback
    if (!fb || this.active === fb) return
    this.ctx.log(`[agent] ${this.adapter.id} 不可用，切换到 ${fb.id}：${reason}`)
    this.active = fb
    await fb.start(this.tools).catch((e) => this.ctx.log('[agent] 兜底适配器启动失败', e))
    void this.adapter.stop().catch(() => {})
    this._status = { adapter: fb.id, mode: 'compat', reason, message: COMPAT_MODE_MESSAGE }
    for (const l of this.statusListeners) l(this._status)
    return { type: 'fallback', from: this.adapter.id, to: fb.id, reason, message: COMPAT_MODE_MESSAGE }
  }

  async chat(messages: ChatMessage[], onEvent: (e: AgentEvent) => void) {
    const fb = this.opts.fallback
    if (this.active !== this.adapter || !fb) {
      if (this._status.mode === 'compat') onEvent({ type: 'fallback', from: this.adapter.id, to: this.active.id, reason: this._status.reason ?? '', message: COMPAT_MODE_MESSAGE })
      return this.active.chat(messages, this.tools, onEvent)
    }
    // 首选适配器：拦截它的 error/done，出错则降级并用兜底适配器重跑
    let error: string | undefined
    let sideEffects = false
    await this.adapter.chat(messages, this.tools, (e) => {
      if (e.type === 'error') error = e.message
      else if (e.type === 'done') return
      else {
        if (e.type === 'tool_result') sideEffects = true
        onEvent(e)
      }
    })
    if (!error) return onEvent({ type: 'done' })
    const notice = await this.degrade(`会话出错：${error}`)
    if (notice) onEvent(notice)
    if (sideEffects) {
      // 工具已经执行过（可能已扣费/生成素材），不自动重跑，避免重复副作用
      onEvent({ type: 'error', message: error })
      return onEvent({ type: 'done' })
    }
    return this.active.chat(messages, this.tools, onEvent)
  }
}
