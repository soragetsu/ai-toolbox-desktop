import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import type { ToolGate } from '../core'

/**
 * 宿主侧本地桥（只监听 127.0.0.1、随机端口、随机口令）：
 *
 * 1. `POST /v1/chat/completions`：给 dsh 内的 pi-ai 适配器用的 OpenAI 兼容端点。
 *    - `cloud` 模式（默认）：去掉流式参数后经 `ctx.cloud('/v1/llm/chat')` 转发到云端中转，
 *      再把一次性 JSON 响应转成 SSE。登录令牌只留在宿主进程，dsh 子进程拿不到。
 *    - `openai` 模式：原样（含流式）转发到任意 OpenAI 兼容 baseURL（测试 / 私有网关）。
 * 2. `POST /tools/invoke`：dsh 内的 toolbox-bridge 插件执行工具时回调这里，
 *    由宿主用真正的 ToolDefinition.run(input, ctx) 执行，结果回传给 dsh。
 */
export type LlmUpstream =
  | { kind: 'cloud'; path?: string }
  | { kind: 'openai'; baseURL: string; apiKey?: string }

export interface BridgeTool {
  /** 暴露给 dsh / 大模型的名字（只含 [a-zA-Z0-9_-]） */
  wireName: string
  def: ToolDefinition
}

/** ToolPlugin 的 `image.generate` → 模型可见的 `image__generate`（与 DirectAdapter 保持一致） */
export const toWireName = (name: string) => name.replace(/\./g, '__').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)

export class DshBridge {
  readonly secret = randomBytes(24).toString('hex')
  private server?: Server
  private tools = new Map<string, BridgeTool>()
  port = 0
  /** 办公室审批：tool.def.run 之前调用（未设置时直接执行） */
  gate?: ToolGate

  constructor(private ctx: PluginContext, private upstream: LlmUpstream) {}

  get url() {
    return `http://127.0.0.1:${this.port}`
  }

  setTools(tools: ToolDefinition[]) {
    this.tools = new Map(tools.map((def) => [toWireName(def.name), { wireName: toWireName(def.name), def }]))
  }

  wireTools() {
    return [...this.tools.values()]
  }

  originalName(wireName: string) {
    return this.tools.get(wireName)?.def.name ?? wireName
  }

  async start() {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e) => sendJson(res, 500, { error: { message: String(e?.message ?? e) } }))
    })
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(0, '127.0.0.1', () => resolve())
    })
    this.port = (this.server.address() as AddressInfo).port
  }

  async stop() {
    const s = this.server
    this.server = undefined
    if (!s) return
    s.closeAllConnections?.()
    await new Promise<void>((r) => s.close(() => r()))
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.authorization !== `Bearer ${this.secret}`) return sendJson(res, 401, { error: { message: 'unauthorized' } })
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'method not allowed' } })
    const body = JSON.parse((await readBody(req)) || '{}')
    const path = (req.url ?? '').split('?')[0]
    if (path === '/v1/chat/completions') return this.chatCompletions(body, res)
    if (path === '/tools/invoke') return this.invokeTool(body, res, req)
    sendJson(res, 404, { error: { message: `unknown route ${path}` } })
  }

  private async invokeTool(body: { name: string; input: unknown; sessionId?: string; callId?: string }, res: ServerResponse, req?: IncomingMessage) {
    const tool = this.tools.get(body.name)
    if (!tool) return sendJson(res, 200, { ok: false, error: `未知工具：${body.name}` })
    // 办公室 ApprovalGate：拒绝时回 { ok: false, error }（dsh 记为 isError 的 tool/result）。等待审批的时间计入 toolTimeoutMs；
    // dsh 侧取消（exec.signal 中断 fetch）→ 连接关闭 → 撤掉待批项
    if (this.gate) {
      const ac = new AbortController()
      const onClose = () => !res.writableEnded && ac.abort()
      res.on('close', onClose)
      try {
        const verdict = await this.gate.check({ tool: tool.def, input: body.input ?? {}, sessionId: body.sessionId, callId: body.callId }, { signal: ac.signal })
        if (!verdict.ok) return sendJson(res, 200, { ok: false, error: verdict.error })
      } catch (e: any) {
        return sendJson(res, 200, { ok: false, error: String(e?.message ?? e) })
      } finally {
        res.off('close', onClose)
      }
      if (ac.signal.aborted || req?.destroyed) return
    }
    try {
      const output = await tool.def.run(body.input ?? {}, this.ctx)
      sendJson(res, 200, { ok: true, output: toJson(output) })
    } catch (e: any) {
      sendJson(res, 200, { ok: false, error: String(e?.message ?? e) })
    }
  }

  private async chatCompletions(body: any, res: ServerResponse) {
    const wantStream = body.stream === true
    if (this.upstream.kind === 'openai') {
      const r = await fetch(`${this.upstream.baseURL.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.upstream.apiKey ? { authorization: `Bearer ${this.upstream.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
      })
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' })
      if (r.body) for await (const chunk of r.body as any) res.write(chunk)
      return res.end()
    }
    // cloud：云端 /v1/llm/chat 目前只支持非流式 JSON
    const { stream: _s, stream_options: _so, store: _st, max_completion_tokens, ...rest } = body
    const upstreamBody = { ...rest, ...(max_completion_tokens ? { max_tokens: max_completion_tokens } : {}) }
    let completion: any
    try {
      completion = await this.ctx.cloud(this.upstream.path ?? '/v1/llm/chat', upstreamBody)
    } catch (e: any) {
      // 4xx 让 pi-ai 直接失败（例如积分不足），不要重试
      return sendJson(res, 400, { error: { message: String(e?.message ?? e), type: 'upstream_error' } })
    }
    if (completion?.error) return sendJson(res, 400, { error: completion.error })
    if (!wantStream) return sendJson(res, 200, completion)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    for (const chunk of completionToChunks(completion)) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  }
}

/** 把一次性 chat.completion 转成等价的 chat.completion.chunk 序列 */
export function completionToChunks(c: any) {
  const base = { id: c.id ?? 'toolbox', object: 'chat.completion.chunk', created: c.created ?? Math.floor(Date.now() / 1000), model: c.model }
  const choice = c.choices?.[0] ?? {}
  const msg = choice.message ?? {}
  const delta: any = { role: 'assistant' }
  if (msg.reasoning_content) delta.reasoning_content = msg.reasoning_content
  if (msg.content) delta.content = msg.content
  if (msg.tool_calls?.length) {
    delta.tool_calls = msg.tool_calls.map((t: any, index: number) => ({
      index,
      id: t.id,
      type: 'function',
      function: { name: t.function?.name, arguments: t.function?.arguments ?? '{}' },
    }))
  }
  const finish = choice.finish_reason ?? (msg.tool_calls?.length ? 'tool_calls' : 'stop')
  const chunks: any[] = [
    { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] },
  ]
  if (c.usage) chunks.push({ ...base, choices: [], usage: c.usage })
  return chunks
}

function toJson(v: unknown) {
  if (v === undefined) return null
  return JSON.parse(JSON.stringify(v))
}

function readBody(req: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    let b = ''
    req.setEncoding('utf8')
    req.on('data', (c) => (b += c))
    req.on('end', () => resolve(b))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, obj: unknown) {
  if (res.headersSent) return res.end()
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(obj))
}

/**
 * 在 dsh 进程内运行的 Cordis 插件（写到 $DSH_HOME/toolbox/ 下，由 patch 以绝对路径挂载）。
 * 只用 dsh-tools 的原始 register() 形状，不 import 任何 dsh 包，避免模块解析问题。
 */
export const BRIDGE_PLUGIN_SOURCE = `// 由 @toolbox/agent 自动生成，请勿手改
export const name = 'toolbox-bridge'
export const inject = ['tools']
const MAX_TEXT = 20000
export function apply(ctx, config) {
  // 办公室：按员工会话限制工具子集（restrict 的名字必须是已注册的工具，未知名字会抛错，先过滤）
  if (config.restrict) {
    const known = new Set(config.tools.map((t) => t.name))
    ctx.on('agent/created', ({ agent }) => {
      const sid = String(agent.session?.id ?? agent.id)
      let allow = config.restrict[sid]
      if (!allow && config.restrictPrefix && sid.startsWith(config.restrictPrefix)) allow = []
      if (!allow) return
      try {
        agent.ctx.tools.restrict({ allow: allow.filter((n) => known.has(n)) })
      } catch (e) {
        console.error('[toolbox-bridge] restrict 失败', sid, e && e.message)
      }
    })
  }
  for (const t of config.tools) {
    ctx.tools.register({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      timeoutMs: config.timeoutMs,
      output: {
        schema: {},
        render(_args, value) {
          let text = typeof value === 'string' ? value : JSON.stringify(value)
          if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT) + '…(truncated)'
          return [{ type: 'text', text }]
        },
      },
      async execute(args, exec) {
        const r = await fetch(config.url + '/tools/invoke', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.TOOLBOX_BRIDGE_KEY },
          // sessionId / callId 供宿主侧审批、任务归属使用（办公室 ApprovalGate）
          body: JSON.stringify({ name: t.name, input: args, sessionId: exec.agent ? String(exec.agent.id) : undefined, callId: exec.callId }),
          signal: exec.signal,
        })
        if (!r.ok) throw new Error('toolbox bridge HTTP ' + r.status)
        const j = await r.json()
        if (!j.ok) throw new Error(j.error || 'tool failed')
        return j.output ?? null
      },
    })
  }
}
`

export interface PatchOptions {
  bridgeUrl: string
  pluginPath: string
  tools: BridgeTool[]
  model: string
  contextWindow: number
  maxTokens: number
  toolTimeoutMs: number
  /** 保留 dsh 自带的 bash / 文件 / 工作目录工具（默认关闭：桌面营销工具不需要让模型操作 shell） */
  builtinTools: boolean
  /** 按会话限制工具：sessionId → 允许的线上名（办公室员工） */
  restrict?: Record<string, string[]>
  /** 以此前缀开头、但不在 restrict 里的会话一律不给工具 */
  restrictPrefix?: string
}

export const DSH_PROVIDER = 'toolbox'

/** 生成叠加在 `sdk-minimal` profile 上的 patch（JSON 是合法 YAML） */
export function buildPatch(o: PatchOptions) {
  const disable = o.builtinTools ? [] : ['persistent-bash', 'persistent-pwsh', 'tool-fs', 'tool-working-directory'].map((id) => ({ id, disabled: true }))
  return [
    ...disable,
    {
      insert: [
        {
          id: 'toolbox-llm',
          name: '@deepseek-ai/dsh-llm-pi-ai',
          config: {
            providers: {
              [DSH_PROVIDER]: {
                displayName: 'AI 工具箱云端',
                api: 'openai-completions',
                baseURL: `${o.bridgeUrl}/v1`,
                apiKeyEnv: 'TOOLBOX_BRIDGE_KEY',
                retryPolicy: { mode: 'normal', maxRetries: 2 },
                models: [{ id: o.model, contextWindow: o.contextWindow, maxTokens: o.maxTokens, reasoningEfforts: false }],
              },
            },
          },
        },
        {
          id: 'toolbox-bridge',
          name: o.pluginPath,
          config: {
            url: o.bridgeUrl,
            timeoutMs: o.toolTimeoutMs,
            tools: o.tools.map((t) => ({ name: t.wireName, description: t.def.description, parameters: t.def.parameters })),
            ...(o.restrict ? { restrict: o.restrict, restrictPrefix: o.restrictPrefix } : {}),
          },
        },
      ],
    },
  ]
}
