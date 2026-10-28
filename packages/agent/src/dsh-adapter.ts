import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import { baseSessionIdOf } from '@toolbox/office'
import type { AgentAdapter, AgentEvent, ChatMessage, ToolGate } from './core'
import { DshRpcProcess } from './dsh/rpc'
import { BRIDGE_PLUGIN_SOURCE, buildPatch, DshBridge, DSH_PROVIDER, toWireName, type LlmUpstream } from './dsh/bridge'
import type { BuiltinGate } from './dsh/builtin-policy'
import { CHAT_EXCLUDED_TOOLS, CHAT_HANDOFF_TOOL, CHAT_SESSION_PREFIX } from './dsh/session-ids'

/**
 * DeepSeek Harness 适配器（调研结论见 docs/DSH.md）。
 *
 * - dsh 不支持“作为库嵌入”：官方只把 `dsh --profile <name>` 当作应用入口，直接在进程内挂载插件
 *   不属于受支持的启动方式；且 dsh 要求 Node ^22.19 || >=24，而 Electron 33 内置 Node 20。
 *   所以以子进程运行 `dsh --profile sdk-minimal`，走官方 SDK 协议（stdio 换行分隔 JSON-RPC）。
 * - 模型：patch 挂载 `@deepseek-ai/dsh-llm-pi-ai`，provider `toolbox` 指向宿主本地桥
 *   （OpenAI 兼容），本地桥再经 ctx.cloud 转发到云端 /v1/llm/chat。
 * - 工具：patch 挂载自动生成的 `toolbox-bridge` 插件，把 AgentCore 的全部 ToolPlugin.tools
 *   注册进 ctx.tools；执行时回调本地桥，由宿主执行 ToolDefinition.run。
 *
 * dsh 仍在 developer preview，版本锁死在 DSH_VERSION；升级前先跑 `pnpm --filter @toolbox/agent test:dsh`。
 */
export const DSH_VERSION = '0.2.1-rc.3'
/** dsh 运行时对 Node 的要求（package.json engines） */
export const DSH_NODE_RANGE = '^22.19.0 || >=24.0.0'

export interface DshOptions {
  /** dsh 的 Harness home（会话、配置、生成的插件文件）。默认 `<dataDir>/dsh` */
  home?: string
  /**
   * 会话工作目录 = dsh workspace-write 沙箱的根（initialize 的 cwd，所有会话共用），默认 `<dataDir>/workspaces`。
   * 不要用 dataDir 本身（里面有素材库 / clone / render）；按任务的子目录由 setWorkingDirectory 切换。
   */
  workspace?: string
  /** 运行 dsh 的 Node 可执行文件。默认：TOOLBOX_DSH_NODE → 非 Electron 时用当前 node → runtimeDirs 下的 node(.exe) → PATH 中的 node */
  nodePath?: string
  /** dsh 入口 bin.js。默认：TOOLBOX_DSH_ENTRY → runtimeDirs → 从本包解析 @deepseek-ai/dsh */
  dshEntry?: string
  /** 预置运行时目录（scripts/prepare-dsh-runtime.mjs 的产物，含 node_modules/ 与 node(.exe)） */
  runtimeDirs?: string[]
  /** 模型上游，默认经云端中转 */
  llm?: LlmUpstream
  model?: string
  /** 声明模型可读图（默认 true）；模型实际不支持图片时置 false，见 dsh/bridge.ts 的 PatchOptions.vision */
  vision?: boolean
  contextWindow?: number
  maxTokens?: number
  /** 系统提示词（dsh persona） */
  systemPrompt?: string
  /**
   * 按基础员工会话开放 dsh 内置工具：office-<employeeId> → 内置工具名；任务会话动态回退到这份规则。
   * 不在这里的会话（AI 助手 / 专家团 / 没勾能力的员工）一个内置工具都拿不到；全空时内置插件整行禁用。
   */
  sessionBuiltins?: Record<string, string[]>
  /**
   * 命令行能力（pwsh / bash）是否暴露给 dsh 子进程：宿主总开关 creative.shell 开着或有任务临时开启。
   * 默认 false：即使员工勾了 shell，patch 里也没有命令工具；切换后 dsh 在空闲时带新 patch 重启。
   */
  shellEnabled?: boolean
  /** 单次工具调用超时，默认 30 分钟（生视频很慢） */
  toolTimeoutMs?: number
  /** 首次启动 + initialize 握手超时，默认 90s */
  startTimeoutMs?: number
  /** 办公室：基础员工会话 id → 允许的工具名（ToolPlugin 原名），任务会话在 agent/created 里按同一规则 restrict */
  sessionTools?: Record<string, string[]>
  /** 以此前缀开头但不在 sessionTools 里的会话不给任何工具（默认 office-） */
  sessionToolsPrefix?: string
  /** 额外传给 dsh 子进程的环境变量（主进程环境只按白名单传，见 dshChildEnv） */
  env?: Record<string, string>
}

/** 传给 dsh 子进程的系统环境变量白名单：不含任何 *_KEY / *_TOKEN / 代理 / ELECTRON_* / NODE_OPTIONS（D0 实测 dsh 与 pwsh 在只有这些变量时正常） */
export const DSH_ENV_ALLOW = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'SystemDrive', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR',
  'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ProgramFiles', 'ProgramFiles(x86)',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'USERNAME', 'LOGNAME', 'SHELL', 'TERM', 'TZ',
]

/** 子进程环境：系统变量白名单 + 显式传入的变量（extra 里值为 undefined 的键会被删掉） */
export function dshChildEnv(base: NodeJS.ProcessEnv, extra: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of DSH_ENV_ALLOW) if (typeof base[k] === 'string') out[k] = base[k] as string
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete out[k]
    else out[k] = v
  }
  return out
}

/** 对话里专家交接的静态声明（给模型看的 schema）；真正的执行闭包由每轮的 chatTools 提供 */
const CHAT_HANDOFF_STATIC: ToolDefinition = {
  name: CHAT_HANDOFF_TOOL,
  description: '把当前问题交给一位专家同事继续处理（只在专家团群聊里可用）。',
  parameters: {
    type: 'object',
    properties: { expert: { type: 'string', description: '同事 id' }, reason: { type: 'string', description: '一句话说明交给 TA 做什么' } },
    required: ['expert', 'reason'],
  },
  run: async () => ({ error: '交接只在专家团对话里可用' }),
}

const DEFAULT_PERSONA =
  '你是「AI 工具箱」里的营销助手，擅长电商带货文案、AI 生图 / 生视频、信息流剪辑、客服与获客。' +
  '需要产出素材时调用提供的工具完成，回答使用简体中文，简洁直接。'

export class DshAdapter implements AgentAdapter {
  readonly id = 'dsh'
  private rpc?: DshRpcProcess
  private bridge: DshBridge
  private tools: ToolDefinition[] = []
  private toolKey = ''
  private starting?: Promise<void>
  private unhealthyListeners = new Set<(reason: string) => void>()
  private stopping = false
  /** user 消息序列指纹 → dsh 会话 id，用于把 AgentCore 的“全量历史”映射到 dsh 的有状态会话 */
  private sessions = new Map<string, string>()
  /** 会话工具 / 内置工具配置变了：等没有进行中的回合时带新 patch 重启 */
  private dirty = false
  private active = 0
  /** 会话 → 已设置的工作目录（同一目录不重复设置：每次设置都会在会话里留一条模型可见的切换消息） */
  private cwds = new Map<string, string>()
  private everPrompted = new Set<string>()
  private promptedNow = new Set<string>()

  /** 员工增删 / 改能力后调用；配置有变化时下次空闲回合前重启 dsh（patch 在启动时决定） */
  updateSessions(o: { sessionTools?: Record<string, string[]>; sessionBuiltins?: Record<string, string[]>; shellEnabled?: boolean }) {
    const snap = () => JSON.stringify([this.opts.sessionTools ?? null, this.opts.sessionBuiltins ?? null, this.opts.shellEnabled === true])
    const before = snap()
    if ('sessionTools' in o) this.opts.sessionTools = o.sessionTools
    if ('sessionBuiltins' in o) this.opts.sessionBuiltins = o.sessionBuiltins
    if ('shellEnabled' in o) this.opts.shellEnabled = o.shellEnabled === true
    if (snap() !== before) this.dirty = true
  }

  /** 当前（下次启动）patch 里是否带命令工具 */
  get shellEnabled() {
    return this.opts.shellEnabled === true
  }

  /** 会话 → 已授予的内置工具名（任务会话回退到基础员工规则；BuiltinPolicy 用） */
  builtinsOf(sessionId: string): string[] {
    return this.opts.sessionBuiltins?.[baseSessionIdOf(sessionId)] ?? []
  }

  /** dsh 内置工具管控：本地桥 /tools/precheck 调它（未设置时内置工具一律拒绝） */
  set builtinGate(g: BuiltinGate | undefined) {
    this.bridge.builtinGate = g
  }
  get builtinGate() {
    return this.bridge.builtinGate
  }
  /** 会话 → 任务工作区：桥执行工具时注入 ctx.workspace */
  set toolWorkspaceOf(f: ((sessionId: string) => string | undefined) | undefined) {
    this.bridge.workspaceOf = f
  }

  /** dsh 进程（workspace-write 沙箱）的根目录 */
  get workspaceRoot() {
    return resolve(this.opts.workspace ?? join(this.ctx.dataDir, 'workspaces'))
  }

  /**
   * 确保 dsh 在跑（必要时带新 patch 重启），并占一个进行中的回合（调用方 finally 里 active--）。
   * 单飞：检查 + 重启 + 占位都在 lifecycle 链上串行执行，员工变更后同时到达的多个 prompt 只重启一次，
   * 不会并发 teardown / start 留下孤儿 dsh 进程和本地桥。
   */
  private acquire(tools: ToolDefinition[] = this.tools): Promise<void> {
    const run = async () => {
      await this.starting?.catch(() => {})
      if (!this.rpc?.alive || toolKeyOf(tools) !== this.toolKey || (this.dirty && this.active === 0)) {
        await this.teardown()
        await this.start(tools)
      }
      this.active++
    }
    const p = this.lifecycle.then(run, run)
    this.lifecycle = p.catch(() => {})
    return p
  }
  private lifecycle: Promise<void> = Promise.resolve()

  constructor(private ctx: PluginContext, private opts: DshOptions = {}) {
    this.bridge = new DshBridge(ctx, opts.llm ?? { kind: 'cloud' })
    this.bridge.chatToolOf = (sid, name) => this.chatTools.get(sid)?.get(name)
  }

  /** 对话会话 → 本轮专家的工具（按原名）；桥执行工具时据此收窄 */
  private chatTools = new Map<string, Map<string, ToolDefinition>>()

  /** dsh 能不能用：能起来就返回 true（必要时启动），起不来（未安装 / 内核起不来 / 离线）返回 false 而不抛错 */
  async ready(): Promise<boolean> {
    try {
      await this.acquire()
      this.active--
      return true
    } catch (e: any) {
      this.ctx.log?.('[dsh] 对话改走直连：' + String(e?.message ?? e))
      return false
    }
  }

  /**
   * 对话（专家团）：在 chat-<对话 id> 会话上发一条提示，等本轮结束。tools = 当前专家本轮的工具集（含 expert_handoff 闭包），
   * 模型看到的是对话可用工具的并集，真正能执行的只有这里给的（见 DshBridge.chatToolOf）。
   */
  async promptChat(sessionId: string, text: string, o: { tools: ToolDefinition[]; onEvent: (e: AgentEvent) => void; signal?: AbortSignal }) {
    if (!sessionId.startsWith(CHAT_SESSION_PREFIX)) throw new Error('不是对话会话：' + sessionId)
    this.chatTools.set(sessionId, new Map(o.tools.map((t) => [t.name, t])))
    return this.promptSession(sessionId, text, o.onEvent, o.signal)
  }

  get model() {
    return this.opts.model ?? 'deepseek-chat'
  }

  get contextWindow() {
    return this.opts.contextWindow ?? 1_000_000
  }

  /** 办公室审批：本地桥 /tools/invoke 在 tool.run 之前调用 */
  set gate(g: ToolGate | undefined) {
    this.bridge.gate = g
  }
  get gate() {
    return this.bridge.gate
  }

  /** 进程意外退出时通知（AgentCore 据此降级） */
  onUnhealthy(l: (reason: string) => void) {
    this.unhealthyListeners.add(l)
    return () => this.unhealthyListeners.delete(l)
  }

  get healthy() {
    return !!this.rpc?.alive
  }

  async start(tools: ToolDefinition[] = this.tools) {
    this.tools = tools
    this.dirty = false
    this.bridge.setTools([...tools, CHAT_HANDOFF_STATIC])
    this.toolKey = toolKeyOf(tools)
    this.starting = this.boot()
    try {
      await this.starting
    } catch (e) {
      await this.teardown()
      throw e
    }
  }

  private async boot() {
    const home = resolve(this.opts.home ?? join(this.ctx.dataDir, 'dsh'))
    const workspace = this.workspaceRoot
    mkdirSync(join(home, 'toolbox'), { recursive: true })
    mkdirSync(workspace, { recursive: true })
    const entry = this.resolveEntry()
    const node = this.resolveNode()

    await this.bridge.start()
    const pluginPath = join(home, 'toolbox', 'toolbox-bridge.mjs')
    const patchPath = join(home, 'toolbox', 'toolbox.cordis.patch.yml')
    writeFileSync(pluginPath, BRIDGE_PLUGIN_SOURCE)
    const patch = buildPatch({
      bridgeUrl: this.bridge.url,
      pluginPath,
      tools: this.bridge.wireTools(),
      model: this.model,
      contextWindow: this.contextWindow,
      vision: this.opts.vision !== false,
      maxTokens: this.opts.maxTokens ?? 8192,
      toolTimeoutMs: this.opts.toolTimeoutMs ?? 30 * 60_000,
      ...(this.opts.sessionBuiltins && Object.values(this.opts.sessionBuiltins).some((l) => l.length)
        ? { builtin: { workspaceRoot: workspace, allow: this.opts.sessionBuiltins, dshHome: home } }
        : {}),
      shellEnabled: this.opts.shellEnabled === true,
      chat: { prefix: CHAT_SESSION_PREFIX, tools: this.bridge.wireTools().filter((t) => !CHAT_EXCLUDED_TOOLS.includes(t.def.name)).map((t) => t.wireName) },
      ...(this.opts.sessionTools
        ? {
            restrict: Object.fromEntries(Object.entries(this.opts.sessionTools).map(([sid, names]) => [sid, names.map(toWireName)])),
            restrictPrefix: this.opts.sessionToolsPrefix ?? 'office-',
          }
        : {}),
    })
    writeFileSync(patchPath, '# 由 @toolbox/agent 自动生成，每次启动覆盖\n' + JSON.stringify(patch, null, 2) + '\n')

    const rpc = new DshRpcProcess({
      command: node,
      args: [entry, '--profile', 'sdk-minimal', '--patch', patchPath],
      cwd: workspace,
      // 主进程环境只按白名单传（登录令牌 / 各种 Key / ELECTRON_* / NODE_OPTIONS 都不给），dsh 只认本地桥口令
      env: dshChildEnv(process.env, {
        ...this.opts.env,
        DSH_HOME: home,
        DSH_SYSTEM_PROMPT: this.opts.systemPrompt ?? DEFAULT_PERSONA,
        TOOLBOX_BRIDGE_KEY: this.bridge.secret,
      }),
    })
    this.rpc = rpc
    rpc.start()
    rpc.onExit((reason) => {
      if (this.stopping || this.rpc !== rpc) return
      for (const l of this.unhealthyListeners) l(reason)
    })
    await rpc.request('initialize', { cwd: workspace, provider: DSH_PROVIDER, model: this.model }, this.opts.startTimeoutMs ?? 90_000)
  }

  private resolveEntry(): string {
    const fromDirs = (this.opts.runtimeDirs ?? []).map((d) => join(d, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))
    const candidates = [this.opts.dshEntry, process.env.TOOLBOX_DSH_ENTRY, ...fromDirs].filter(Boolean) as string[]
    for (const c of candidates) if (existsSync(c)) return checkVersion(c)
    for (const base of [typeof __filename !== 'undefined' ? __filename : undefined, join(process.cwd(), 'package.json')]) {
      if (!base) continue
      try {
        const pkg = createRequire(base).resolve('@deepseek-ai/dsh/package.json')
        return checkVersion(join(dirname(pkg), 'lib', 'bin.js'))
      } catch {}
    }
    throw new Error(`找不到 DeepSeek Harness 运行时（@deepseek-ai/dsh@${DSH_VERSION}），请先运行 pnpm --filter @toolbox/agent dsh:prepare`)
  }

  private resolveNode(): string {
    const exe = process.platform === 'win32' ? 'node.exe' : 'node'
    const candidates = [
      this.opts.nodePath,
      process.env.TOOLBOX_DSH_NODE,
      process.versions.electron ? undefined : process.execPath,
      ...(this.opts.runtimeDirs ?? []).map((d) => join(d, exe)),
    ].filter((c): c is string => !!c && existsSync(c))
    candidates.push('node') // 最后尝试 PATH
    const tried: string[] = []
    for (const c of candidates) {
      const v = nodeVersion(c)
      if (v && nodeSatisfies(v)) return c
      tried.push(`${c}=${v ?? '不可用'}`)
    }
    throw new Error(`没有满足 ${DSH_NODE_RANGE} 的 Node 运行时（${tried.join('，')}）`)
  }

  async stop() {
    this.stopping = true
    await this.teardown()
    this.stopping = false
  }

  private async teardown() {
    const rpc = this.rpc
    this.rpc = undefined
    this.sessions.clear()
    this.cwds.clear()
    this.promptedNow.clear()
    await rpc?.close().catch(() => {})
    await this.bridge.stop().catch(() => {})
  }

  async chat(messages: ChatMessage[], tools: ToolDefinition[], onEvent: (e: AgentEvent) => void) {
    try {
      // 工具集合变了（运行中又装了插件）或会话配置变了就带着新工具重启 dsh
      await this.acquire(tools)
      try {
        await this.runTurn(messages, onEvent)
      } finally {
        this.active--
      }
    } catch (e: any) {
      onEvent({ type: 'error', message: String(e?.message ?? e) })
    }
    onEvent({ type: 'done' })
  }

  private async runTurn(messages: ChatMessage[], onEvent: (e: AgentEvent) => void) {
    const users = messages.filter((m) => m.role === 'user').map((m) => m.content)
    if (!users.length) throw new Error('没有用户消息')
    const prevKey = JSON.stringify(users.slice(0, -1))
    let sessionId = this.sessions.get(prevKey)
    let text = users[users.length - 1]
    if (!sessionId) {
      sessionId = `toolbox-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      text = composeFirstPrompt(messages)
    }
    this.sessions.delete(prevKey)
    this.sessions.set(JSON.stringify(users), sessionId)
    try {
      await this.turn(sessionId, text, onEvent)
    } catch (e) {
      this.sessions.delete(JSON.stringify(users))
      throw e
    }
  }

  /**
   * 办公室：对任务会话（office-<员工>@<taskId>）发一条提示，等会话空闲后返回本轮最后一条助手文本。
   * 工具子集由 sessionTools 的基础员工规则决定；dsh 没有 cancel，signal 中止只是不再等待（工具调用由 ToolGate 拒绝）。
   */
  async promptSession(sessionId: string, text: string, onEvent: (e: AgentEvent) => void = () => {}, signal?: AbortSignal, opts: { cwd?: string; intro?: string } = {}) {
    await this.acquire()
    try {
      // dsh 进程重启过（崩溃 / 会话配置变化）：会话状态没了，补上人设（第一次 prompt 时调用方自己带了）
      if (opts.intro && this.everPrompted.has(sessionId) && !this.promptedNow.has(sessionId) && !text.includes(opts.intro)) text = `${opts.intro}\n\n${text}`
      this.everPrompted.add(sessionId)
      this.promptedNow.add(sessionId)
      // 会话工作目录切到任务工作区：相对路径 / shell 的 cwd 都落在这里（沙箱根仍是 workspaceRoot，越界由 BuiltinPolicy 拦）
      const run = async () => {
        if (opts.cwd && this.cwds.get(sessionId) !== opts.cwd) {
          mkdirSync(opts.cwd, { recursive: true })
          await this.rpc!.request('session/working-directory/set', { sessionId, path: opts.cwd }, 30_000)
          this.cwds.set(sessionId, opts.cwd)
        }
        return await this.turn(sessionId, text, onEvent, signal)
      }
      try {
        return await run()
      } catch (e: any) {
        // dsh 把会话持久化在 home 里：dsh 进程重启（崩溃 / patch 变化 / 应用重启）后内存里没有这个任务会话 id，
        // 但盘上还在 → 懒创建撞 `session "..." already exists`。恢复这条已存在的会话再重试一次，历史不丢。
        if (!/already exists/i.test(String(e?.message ?? e))) throw e
        this.ctx.log?.('[dsh] 会话已存在于持久化存储，恢复后重试：' + sessionId)
        await this.rpc!.request('session/resume', { sessionId }, 30_000)
        this.cwds.delete(sessionId)
        return await run()
      }
    } finally {
      this.active--
    }
  }

  private async turn(sessionId: string, text: string, onEvent: (e: AgentEvent) => void, signal?: AbortSignal) {
    const rpc = this.rpc!
    const callNames = new Map<string, string>()
    let failure: string | undefined
    let last = ''
    const off = rpc.onNotification((method, params) => {
      if (method !== 'session.event' || params?.sessionId !== sessionId) return
      const ev = params.event
      switch (ev?.type) {
        case 'assistant/message': {
          const t = (ev.data?.message?.content ?? []).filter((b: any) => b.type === 'text' && b.text).map((b: any) => b.text).join('')
          if (t) {
            last = t
            onEvent({ type: 'text', delta: t })
          }
          break
        }
        case 'tool/call': {
          const name = this.bridge.originalName(ev.data.name)
          callNames.set(ev.data.callId, name)
          onEvent({ type: 'tool_call', id: ev.data.callId, name, input: safeParse(ev.data.arguments) })
          break
        }
        case 'tool/result': {
          const m = ev.data?.message ?? {}
          const name = callNames.get(m.toolCallId) ?? 'unknown'
          const raw = (m.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('')
          const output = safeParse(raw)
          onEvent({ type: 'tool_result', id: m.toolCallId, name, output: m.isError ? { error: raw } : output, error: Boolean(m.isError) })
          break
        }
        case 'turn/end': {
          const r = ev.data?.reason
          if (r && r.kind !== 'completed' && r.kind !== 'max-tokens') failure = describeReason(r)
          break
        }
      }
    })
    try {
      await rpc.request('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] }, 30_000)
      // session/wait 在会话空闲后返回；协议保证之前的通知先于响应到达
      const wait = rpc.request('session/wait', { sessionId })
      if (signal) {
        if (signal.aborted) throw new Error('已取消')
        await Promise.race([wait, new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('已取消')), { once: true }))])
      } else await wait
    } finally {
      off()
    }
    if (failure) throw new Error(failure)
    return { text: last }
  }
}

/** 新会话：把此前的历史（AgentCore 是无状态的全量历史）折叠进第一条提示 */
function composeFirstPrompt(messages: ChatMessage[]) {
  const last = [...messages].reverse().find((m) => m.role === 'user')!
  const prior = messages.slice(0, messages.lastIndexOf(last)).filter((m) => m.role !== 'tool' && m.content)
  if (!prior.length) return last.content
  const label = { system: '系统', user: '用户', assistant: '助手', tool: '工具' } as const
  const history = prior.map((m) => `【${label[m.role]}】${m.content}`).join('\n')
  return `以下是此前的对话记录，供参考：\n${history}\n\n当前请求：\n${last.content}`
}

function describeReason(r: any) {
  if (r.kind === 'error') return `DeepSeek Harness 会话出错：${r.error?.message ?? r.error?.code ?? 'unknown'}`
  if (r.kind === 'aborted') return 'DeepSeek Harness 会话被中断'
  if (r.kind === 'blocked') return 'DeepSeek Harness 会话被策略拦截'
  return `DeepSeek Harness 会话异常结束：${r.kind}`
}

function safeParse(s: string) {
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}

function toolKeyOf(tools: ToolDefinition[]) {
  return tools.map((t) => toWireName(t.name)).sort().join(',')
}

function checkVersion(binJs: string) {
  const pkg = join(dirname(binJs), '..', 'package.json')
  const v = JSON.parse(readFileSync(pkg, 'utf8')).version
  if (v !== DSH_VERSION) throw new Error(`DeepSeek Harness 版本不匹配：需要 ${DSH_VERSION}，找到 ${v}（${binJs}）`)
  return binJs
}

function nodeVersion(cmd: string): string | undefined {
  const r = spawnSync(cmd, ['-p', 'process.versions.node'], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
  return r.status === 0 ? r.stdout.trim() : undefined
}

export function nodeSatisfies(v: string) {
  const [maj, min] = v.split('.').map(Number)
  return (maj === 22 && min >= 19) || maj >= 24
}
