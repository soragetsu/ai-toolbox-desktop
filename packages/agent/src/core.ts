import type { ToolPlugin, ToolDefinition, PluginContext, LlmContentPart } from '@toolbox/plugin-sdk'

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'
export interface ChatMessage {
  role: ChatRole
  content: string
  name?: string
  tool_call_id?: string
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  /**
   * 协议私有的原始内容（如 Anthropic 的 thinking 块签名、Gemini 的 thoughtSignature），
   * 只在同一协议的下一轮请求中原样回传；发往 OpenAI 兼容接口 / 云端时会被去掉。
   */
  raw?: { protocol: string; content: unknown }
  /**
   * 多模态内容块（只用于 user 消息，读图）：有它时各协议适配器按它发送，content 只是同内容的纯文本版（日志 / 估算用）。
   */
  parts?: LlmContentPart[]
}

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id?: string; name: string; input: unknown }
  | { type: 'tool_result'; id?: string; name: string; output: unknown; error?: boolean }
  /** 内核已从 from 降级到 to（例如 dsh → direct），UI 显示 message（“已切换到兼容模式”） */
  | { type: 'fallback'; from: string; to: string; reason: string; message: string; engine?: 'direct' }
  | { type: 'error'; message: string }
  /** 专家团：此后的 text / tool 事件都属于该专家，直到下一个 speaker */
  | { type: 'speaker'; expert: string; engine?: 'dsh' | 'direct'; sessionId?: string; rebuilt?: 'idle' | 'length' | 'engine'; reason?: string }
  /** 专家团：from 把任务交给 to，紧接着会有 speaker(to) */
  | { type: 'handoff'; from: string; to: string; reason: string }
  | { type: 'done' }

/** 单轮对话的可选参数 */
export interface AdapterChatOptions {
  /** 中止后适配器在当前工具批次执行完后结束本轮（不再请求模型） */
  signal?: AbortSignal
  /** 会话 id（办公室任务会话 office-<id>@<taskId>），传给 ToolGate 找到员工和任务 */
  sessionId?: string
}

/**
 * 工具执行前的宿主审批（办公室 ApprovalGate 的结构化接口；本包不依赖 @toolbox/office）。
 * DshBridge.invokeTool 与 DirectAdapter 在 tool.run 之前调用；拒绝时把 error 作为工具错误回给模型。
 */
export interface ToolGateRequest {
  tool: ToolDefinition
  input: unknown
  sessionId?: string
  callId?: string
}
export type ToolGateResult = { ok: true } | { ok: false; error: string }
export interface ToolGate {
  check(req: ToolGateRequest, opts?: { signal?: AbortSignal }): Promise<ToolGateResult>
}
export interface CoreChatOptions extends AdapterChatOptions {
  /** 本轮可用的工具（默认全部插件工具） */
  tools?: ToolDefinition[]
}

/**
 * AgentCore 是业务层唯一依赖的 Agent 接口。
 * DeepSeek Harness 处于 developer preview，会有不兼容变更，所以业务代码只认这个接口，
 * 底层可在 DshAdapter（DeepSeek Harness）与 DirectAdapter（直连 API）之间切换。
 */
export interface AgentAdapter {
  readonly id: string
  /** 支持每轮传入不同的工具集合（dsh 启动时注册全部工具，换工具要重启，所以不支持） */
  readonly perTurnTools?: boolean
  /** tools：AgentCore 当前全部工具（dsh 需要在启动时注册） */
  start(tools?: ToolDefinition[]): Promise<void>
  stop(): Promise<void>
  chat(messages: ChatMessage[], tools: ToolDefinition[], onEvent: (e: AgentEvent) => void, opts?: AdapterChatOptions): Promise<void>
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
  /**
   * 返回 true 时本轮直接使用 fallback，不视为降级（例如用户为 AI 助手选择了自定义模型提供方，
   * 而 DeepSeek Harness 只支持官方云端）。
   */
  preferFallback?: () => boolean
}

export const COMPAT_MODE_MESSAGE = '已切换到兼容模式'

export class AgentCore {
  private plugins: ToolPlugin[] = []
  private active: AgentAdapter
  private statusListeners = new Set<(s: AgentStatus) => void>()
  private _status: AgentStatus
  private fallbackStarted = false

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

  /** 指定插件（按插件 id）提供的工具 */
  toolsOf(pluginIds: string[]): ToolDefinition[] {
    return this.plugins.filter((p) => pluginIds.includes(p.id)).flatMap((p) => p.tools)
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
    await this.startFallback()
    void this.adapter.stop().catch(() => {})
    this._status = { adapter: fb.id, mode: 'compat', reason, message: COMPAT_MODE_MESSAGE }
    for (const l of this.statusListeners) l(this._status)
    return { type: 'fallback', from: this.adapter.id, to: fb.id, reason, message: COMPAT_MODE_MESSAGE }
  }

  private async startFallback() {
    const fb = this.opts.fallback
    if (!fb || this.fallbackStarted) return
    this.fallbackStarted = true
    await fb.start(this.tools).catch((e) => this.ctx.log('[agent] 兜底适配器启动失败', e))
  }

  async chat(messages: ChatMessage[], onEvent: (e: AgentEvent) => void, opts: CoreChatOptions = {}) {
    const fb = this.opts.fallback
    const tools = opts.tools ?? this.tools
    const run = (a: AgentAdapter, cb: (e: AgentEvent) => void) => a.chat(messages, tools, cb, { signal: opts.signal })
    // 按轮指定工具（专家团）而首选适配器不支持时，本轮直接用兜底适配器，不视为降级
    const needPerTurn = Boolean(opts.tools) && !this.adapter.perTurnTools && Boolean(fb?.perTurnTools)
    if (fb && this.active === this.adapter && (this.opts.preferFallback?.() || needPerTurn)) {
      await this.startFallback()
      return run(fb, onEvent)
    }
    if (this.active !== this.adapter || !fb) {
      if (this._status.mode === 'compat') onEvent({ type: 'fallback', from: this.adapter.id, to: this.active.id, reason: this._status.reason ?? '', message: COMPAT_MODE_MESSAGE })
      return run(this.active, onEvent)
    }
    // 首选适配器：拦截它的 error/done，出错则降级并用兜底适配器重跑
    let error: string | undefined
    let sideEffects = false
    await run(this.adapter, (e) => {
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
    return run(this.active, onEvent)
  }
}
