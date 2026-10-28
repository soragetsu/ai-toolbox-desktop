import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import { baseSessionIdOf } from '@toolbox/office'
import type { ToolGate } from '../core'
import { isChatSessionId } from './session-ids'
import { DSH_BUILTIN_NAMES, DSH_FS_TOOLS, DSH_SHELL_TOOLS, type BuiltinGate } from './builtin-policy'

/**
 * 宿主侧本地桥（只监听 127.0.0.1、随机端口、随机口令）：
 *
 * 1. `POST /v1/chat/completions`：给 dsh 内的 pi-ai 适配器用的 OpenAI 兼容端点。
 *    - `cloud` 模式（默认）：去掉流式参数后经 `ctx.cloud('/v1/llm/chat')` 转发到云端中转，
 *      再把一次性 JSON 响应转成 SSE。登录令牌只留在宿主进程，dsh 子进程拿不到。
 *    - `openai` 模式：原样（含流式）转发到任意 OpenAI 兼容 baseURL（测试 / 私有网关）。
 * 2. `POST /tools/invoke`：dsh 内的 toolbox-bridge 插件执行工具时回调这里，
 *    由宿主用真正的 ToolDefinition.run(input, ctx) 执行，结果回传给 dsh。
 * 3. `POST /tools/precheck`：插件的 `tools/pre-execute` 钩子对每次 dsh 内置工具调用（read / write / pwsh …）
 *    先问这里，由 builtinGate（BuiltinPolicy）决定放行；没有 builtinGate 时一律拒绝。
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
  /** dsh 内置工具管控（未设置时内置工具一律拒绝） */
  builtinGate?: BuiltinGate
  /** 会话 → 任务工作区（注入到工具的 ctx.workspace；render-kit 自定义层等按它限制路径） */
  workspaceOf?: (sessionId: string) => string | undefined
  /**
   * 对话（chat-）会话本轮可用的工具：按原名取当前专家的 ToolDefinition（含本轮的交接闭包）。
   * 返回 undefined = 当前专家没有这个工具，直接拒绝；未设置时对话会话一个桥接工具都不能执行。
   */
  chatToolOf?: (sessionId: string, name: string) => ToolDefinition | undefined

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
    if (path === '/tools/invoke') return this.invokeTool(body, res)
    if (path === '/tools/precheck') return this.precheck(body, res)
    sendJson(res, 404, { error: { message: `unknown route ${path}` } })
  }

  private async invokeTool(body: { name: string; input: unknown; sessionId?: string; callId?: string }, res: ServerResponse) {
    const found = this.tools.get(body.name)
    if (!found) return sendJson(res, 200, { ok: false, error: `未知工具：${body.name}` })
    let tool = found
    if (body.sessionId && isChatSessionId(body.sessionId)) {
      // 对话会话：模型看到的是各专家工具的并集，真正能执行的以当前专家本轮的工具集为准
      const own = this.chatToolOf?.(body.sessionId, found.def.name)
      if (!own) return sendJson(res, 200, { ok: false, error: `当前专家没有工具 ${found.def.name}` })
      tool = { ...found, def: own }
    }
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
      if (ac.signal.aborted) return
    }
    try {
      const ws = body.sessionId ? this.workspaceOf?.(body.sessionId) : undefined
      const output = await tool.def.run(body.input ?? {}, ws ? { ...this.ctx, workspace: ws } : this.ctx)
      sendJson(res, 200, { ok: true, output: toJson(output) })
    } catch (e: any) {
      sendJson(res, 200, { ok: false, error: String(e?.message ?? e) })
    }
  }

  private async precheck(body: { name?: string; args?: unknown; sessionId?: string; callId?: string }, res: ServerResponse) {
    const name = String(body.name ?? '')
    if (!this.builtinGate) return sendJson(res, 200, { ok: false, error: `内置工具 ${name} 未开放` })
    // 审批等待中 dsh 侧取消 → 连接关闭 → 撤掉待批项
    const ac = new AbortController()
    const onClose = () => !res.writableEnded && ac.abort()
    res.on('close', onClose)
    try {
      const args = body.args && typeof body.args === 'object' ? (body.args as Record<string, unknown>) : {}
      const v = await this.builtinGate.check({ name, args, sessionId: body.sessionId, callId: body.callId }, { signal: ac.signal })
      sendJson(res, 200, v.ok ? { ok: true } : { ok: false, error: v.error, ...(v.code ? { code: v.code } : {}) })
    } catch (e: any) {
      sendJson(res, 200, { ok: false, error: String(e?.message ?? e) })
    } finally {
      res.off('close', onClose)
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
 * 只用 dsh-tools 的原始 register() / restrict() / pre-execute 形状，不 import 任何 dsh 包，避免模块解析问题。
 */
export const BRIDGE_PLUGIN_SOURCE = `// 由 @toolbox/agent 自动生成，请勿手改
export const name = 'toolbox-bridge'
export const inject = ['tools']
const MAX_TEXT = 20000
const sessionOf = (agent) => (agent ? String((agent.session && agent.session.id) || agent.id) : undefined)
const baseSessionIdOf = ${baseSessionIdOf.toString()}
export function apply(ctx, config) {
  const bridgeNames = config.tools.map((t) => t.name)
  const known = new Set(bridgeNames)
  const builtin = config.builtin || { names: [], allow: {} }
  // 实际注册了的内置工具（全局视图）；查不了就当全都注册了，restrict 失败时再退回「只给桥接工具」
  const registeredBuiltins = () => builtin.names.filter((n) => {
    try { return ctx.tools.get(n) !== undefined } catch (e) { return true }
  })
  // 每个会话都按白名单 restrict：任务会话先还原基础员工会话，非办公室会话仍有全部桥接工具但没有内置工具。
  // restrict 的名字必须是已注册的全局工具（未知名字会抛错），先过滤。
  ctx.on('agent/created', ({ agent }) => {
    const sid = sessionOf(agent)
    const rulesId = baseSessionIdOf(sid)
    let bridgeAllow = config.restrict ? config.restrict[rulesId] : undefined
    if (!bridgeAllow && config.restrictPrefix && sid.startsWith(config.restrictPrefix)) bridgeAllow = []
    // 对话会话（chat-）：只给对话可用的桥接工具（不含办公室交接 / 申请命令行），内置工具一个都没有
    if (!bridgeAllow && config.chat && sid.startsWith(config.chat.prefix)) bridgeAllow = config.chat.tools
    const builtins = registeredBuiltins()
    if (!bridgeAllow && !builtins.length) return
    const grant = new Set(builtin.allow[rulesId] || [])
    const bridgePart = (bridgeAllow || bridgeNames).filter((n) => known.has(n))
    try {
      agent.ctx.tools.restrict({ allow: [...bridgePart, ...builtins.filter((n) => grant.has(n))] })
    } catch (e) {
      console.error('[toolbox-bridge] restrict 失败，只保留桥接工具', sid, e && e.message)
      try { agent.ctx.tools.restrict({ allow: bridgePart }) } catch (e2) { console.error('[toolbox-bridge] restrict 再次失败', sid, e2 && e2.message) }
    }
  })
  // 兜底：桥接工具以外的任何调用（dsh 内置 read / write / pwsh …）先问宿主 /tools/precheck，出错一律拒绝
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (known.has(exec.name)) return next()
    try {
      const r = await fetch(config.url + '/tools/precheck', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.TOOLBOX_BRIDGE_KEY },
        body: JSON.stringify({ name: exec.name, args: exec.arguments, sessionId: sessionOf(exec.agent), callId: exec.callId }),
        signal: exec.signal,
      })
      const j = r.ok ? await r.json() : { ok: false, error: 'toolbox bridge HTTP ' + r.status }
      if (j.ok) return next()
      return { kind: 'deny', reason: j.error || '宿主拒绝了这次内置工具调用' }
    } catch (e) {
      return { kind: 'deny', reason: '宿主检查失败：' + ((e && e.message) || e) }
    }
  })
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
          body: JSON.stringify({ name: t.name, input: args, sessionId: sessionOf(exec.agent), callId: exec.callId }),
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
  /**
   * 按会话开放的 dsh 内置工具（不再是全局开关）：sessionId → 内置工具名（read / write / edit / read_image / pwsh / bash）。
   * 没有任何会话需要时对应的 dsh 插件整行禁用；workspaceRoot 是 workspace-write 沙箱的根（= initialize 的 cwd）。
   */
  builtin?: { workspaceRoot: string; allow: Record<string, string[]>; dshHome: string }
  /**
   * 命令行能力总开关（宿主的 creative.shell 或有任务临时开启）。默认 false：不插 pwsh / bash，
   * 并从各会话的 allow 里剔除 shell 名字，dsh 子进程里根本没有命令工具（失败即关闭）。
   */
  shellEnabled?: boolean
  /** 默认 process.platform（测试用） */
  platform?: NodeJS.Platform
  /** 按基础员工会话限制工具：office-<employeeId> → 允许的线上名；任务会话回退到同一规则 */
  restrict?: Record<string, string[]>
  /**
   * 声明该模型可读图（默认 true）：dsh 的 read_image 会查模型的 inputModalities，
   * 没声明 'image' 就拒绝读图。模型实际不支持图片时置 false。
   */
  vision?: boolean
  /** 以此前缀开头、但不在 restrict 里的会话一律不给工具 */
  restrictPrefix?: string
  /** 对话会话：以 prefix 开头的会话只看到 tools（线上名）；执行时再由 DshBridge.chatToolOf 按当前专家收窄 */
  chat?: { prefix: string; tools: string[] }
}

export const DSH_PROVIDER = 'toolbox'

/** 一次性 shell：沙箱执行器（ctx.shell）+ DSH_* 环境注册表 + 每次新进程的 pwsh / bash 工具（模型看到的名字仍是 pwsh / bash） */
export function oneShotShellRows(dshHome: string, platform: NodeJS.Platform) {
  const win = platform === 'win32'
  return [
    { id: 'toolbox-shell-exec', name: win ? '@deepseek-ai/dsh-pwsh-sandbox' : '@deepseek-ai/dsh-bash-sandbox' },
    { id: 'toolbox-shell-env', name: '@deepseek-ai/dsh-shell-env', config: { dshHome } },
    {
      id: 'toolbox-shell-tool',
      name: win ? '@deepseek-ai/dsh-tool-pwsh' : '@deepseek-ai/dsh-tool-bash',
      config: { enableRunInBackground: false, promoteOnTimeout: false },
    },
  ]
}

/** 生成叠加在 `sdk-minimal` profile 上的 patch（JSON 是合法 YAML） */
export function buildPatch(o: PatchOptions) {
  const allow = Object.fromEntries(
    Object.entries(o.builtin?.allow ?? {}).map(([sid, names]) => [sid, o.shellEnabled === true ? names : names.filter((n) => !DSH_SHELL_TOOLS.includes(n))]),
  )
  const granted = new Set(Object.values(allow).flat())
  const fs = DSH_FS_TOOLS.some((n) => granted.has(n))
  const shell = DSH_SHELL_TOOLS.some((n) => granted.has(n))
  const rows: Record<string, unknown>[] = [
    // 切换工作目录的工具永远不开：防止模型把 cwd 切出任务工作区
    { id: 'tool-working-directory', disabled: true },
  ]
  // shell：sdk-minimal 自带的是常驻 shell（persistent-pwsh / persistent-bash：函数 / 别名 / 变量 / Start-Job 会跨命令、跨任务留存，
  // 老板批准过的一条命令能给之后的命令埋东西）。两行永远禁用，需要 shell 时改插一次性的 dsh-tool-pwsh / dsh-tool-bash：
  // 每条命令一个新进程（同一个 workspace-write 沙箱执行器），不开后台任务、超时直接结束而不是转后台。
  rows.push({ id: 'persistent-bash', disabled: true }, { id: 'persistent-pwsh', disabled: true })
  if (fs) {
    // dsh-fs-local 不做任何围栏，换成 dsh-fs-sandbox（workspace-write：写只能落在工作区根 + 系统临时目录）
    rows.push({ id: 'filesystem', disabled: true }, { id: 'tool-fs', config: { read: true, readImage: true, write: true, edit: true } })
  } else rows.push({ id: 'tool-fs', disabled: true })
  // sdk-minimal 默认 danger-full-access；开了内置工具就改成 workspace-write（Windows 上 shell 走 ACL 受限令牌，只限制写）
  if (o.builtin && (fs || shell)) rows.push({ id: 'sandbox-policy', config: { mode: 'workspace-write', workspaceRoot: o.builtin.workspaceRoot } })
  const builtinNames = DSH_BUILTIN_NAMES.filter((n) => (DSH_FS_TOOLS.includes(n) ? fs : shell))
  return [
    ...rows,
    {
      insert: [
        ...(fs ? [{ id: 'toolbox-fs-sandbox', name: '@deepseek-ai/dsh-fs-sandbox' }] : []),
        ...(shell && o.builtin ? oneShotShellRows(o.builtin.dshHome, o.platform ?? process.platform) : []),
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
                // input 必须显式声明：dsh 的 read_image 先查模型的 inputModalities，没写 'image' 就直接拒绝
                // （报 'model ... does not declare image input'）。默认按可读图声明，可用 vision: false 关掉。
                models: [{ id: o.model, contextWindow: o.contextWindow, maxTokens: o.maxTokens, input: o.vision === false ? ['text'] : ['text', 'image'], reasoningEfforts: false }],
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
            ...(o.chat ? { chat: o.chat } : {}),
            builtin: { names: builtinNames, allow },
          },
        },
      ],
    },
  ]
}
