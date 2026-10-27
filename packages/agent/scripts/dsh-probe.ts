/**
 * dsh P0 摸底探针（不需要真实 Key）：pnpm --filter @toolbox/agent dsh:probe
 *
 * 起一个本地假模型（OpenAI 兼容、SSE 流式）+ 本地桥 + dsh 子进程，验证：
 *   1. 同一进程内两个会话是否真正并行（假模型每次请求 sleep 1.5s，看两路请求是否重叠）
 *   2. 每个会话能否有不同工具子集（探针插件在 agent/created 里调 agent.ctx.tools.restrict）
 *   3. tools/pre-execute 钩子能否拦截内置 bash 工具（不经过本地桥 /tools/invoke）
 *   4. subagent.* 通知长什么样（挂载 dsh-subagent + spawn 后端 + subagent 工具）
 * 所有通知原样写到 <tmp>/notifications.jsonl，便于贴样例。
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { appendFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { defineTool, type PluginContext } from '@toolbox/plugin-sdk'
import { BRIDGE_PLUGIN_SOURCE, buildPatch, completionToChunks, DshBridge, DSH_PROVIDER } from '../src/dsh/bridge'
import { DshRpcProcess } from '../src/dsh/rpc'
import { DSH_VERSION } from '../src/dsh-adapter'

const tmp = mkdtempSync(join(process.env.DSH_PROBE_DIR ?? tmpdir(), 'dsh-probe-'))
const home = join(tmp, 'home')
mkdirSync(join(home, 'toolbox'), { recursive: true })
const notesFile = join(tmp, 'notifications.jsonl')

// ---------- 假模型 ----------
type Req = { marker: string; t0: number; t1: number; tools: string[]; lastRole: string }
const llmLog: Req[] = []
const textOf = (c: any): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : '')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let callSeq = 0

function decide(body: any): { content?: string; tool?: { name: string; args: unknown } } {
  const msgs: any[] = body.messages ?? []
  const firstUser = textOf(msgs.find((m) => m.role === 'user')?.content)
  const last = msgs[msgs.length - 1]
  const lastText = textOf(last?.content)
  const marker = /\[([A-Z-]+)\]/.exec(firstUser)?.[1] ?? '?'
  if (marker === 'CHILD') return { content: 'CHILD-ANSWER：夏日冰饮，一口清凉' }
  if (marker === 'SUB') {
    if (msgs.some((m) => m.role === 'user' && /CHILD-ANSWER/.test(textOf(m.content)))) return { content: '经理收到子代理结果' }
    if (last?.role === 'tool') return { content: '已派出子代理，等待结果' }
    return { tool: { name: 'subagent', args: { description: '写一句口号', prompt: '[CHILD] 给冰饮写一句口号' } } }
  }
  if (marker === 'BASH') {
    if (last?.role === 'tool') return { content: `bash 结果：${lastText.slice(0, 120)}` }
    return { tool: { name: 'bash', args: { command: 'echo probe-bash-ran' } } }
  }
  if (marker === 'TOOLA' || marker === 'TOOLB') {
    if (last?.role === 'tool') return { content: `工具结果：${lastText.slice(0, 120)}` }
    // 故意调用“不在本会话子集里”的工具，看 dsh 怎么处理
    return { tool: { name: marker === 'TOOLA' ? 'copy__write' : 'image__generate', args: { prompt: 'x' } } }
  }
  return { content: `${marker} 完成` }
}

const fake = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', async () => {
    const body = JSON.parse(b || '{}')
    const firstUser = textOf(body.messages?.find((m: any) => m.role === 'user')?.content)
    const marker = /\[([A-Z-]+)\]/.exec(firstUser)?.[1] ?? '?'
    const entry: Req = { marker, t0: Date.now(), t1: 0, tools: (body.tools ?? []).map((t: any) => t.function?.name), lastRole: body.messages?.at(-1)?.role }
    llmLog.push(entry)
    if (marker.startsWith('PAR')) await sleep(1500)
    const d = decide(body)
    entry.t1 = Date.now()
    const message = d.tool
      ? { role: 'assistant', content: '', tool_calls: [{ id: `call_${++callSeq}`, type: 'function', function: { name: d.tool.name, arguments: JSON.stringify(d.tool.args) } }] }
      : { role: 'assistant', content: d.content }
    const completion = { id: `cmpl-${callSeq}`, object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: d.tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify(completion))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const c of completionToChunks(completion)) res.write(`data: ${JSON.stringify(c)}\n\n`)
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()))
const fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`

// ---------- 钩子回调（模拟宿主 ApprovalGate） ----------
const hookLog: any[] = []
const restrictLog: any[] = []
const hook = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    const body = JSON.parse(b || '{}')
    if (req.url === '/restrict') {
      restrictLog.push(body)
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end('{}')
    }
    hookLog.push(body)
    // 模拟审批：内置 bash 拒绝，其它放行
    const deny = body.name === 'bash' ? '宿主审批拒绝：内置 bash 未开放' : undefined
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ deny }))
  })
})
await new Promise<void>((r) => hook.listen(0, '127.0.0.1', () => r()))
const hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}`

// 每个会话的工具子集（会话 id → 允许的全局工具名）
const RESTRICT: Record<string, string[]> = {
  'probe-toola': ['image__generate'],
  'probe-toolb': ['copy__write'],
}
const PROBE_PLUGIN = `
export const name = 'toolbox-probe'
export const inject = ['tools']
export function apply(ctx, config) {
  ctx.on('agent/created', async ({ agent, source }) => {
    const sid = String(agent.session?.id ?? agent.id)
    const allow = config.restrict[sid]
    let restricted = false, error
    if (allow) { try { agent.ctx.tools.restrict({ allow }); restricted = true } catch (e) { error = String(e?.message ?? e) } }
    await fetch(config.hookUrl + '/restrict', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sid, agentId: String(agent.id), source: source?.kind ?? source, allow, restricted, error }) })
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    const r = await fetch(config.hookUrl + '/approve', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: exec.name, callId: exec.callId, agent: exec.agent ? String(exec.agent.id) : null, args: exec.arguments }), signal: exec.signal })
    const j = await r.json()
    if (j.deny) return { kind: 'deny', reason: j.deny }
    return next()
  })
}
`

// ---------- 宿主侧：两个假工具 + 本地桥 ----------
const ctx: PluginContext = {
  dataDir: join(tmp, 'data'),
  settings: {},
  log: () => {},
  progress: () => {},
  cloud: async () => ({}),
}
mkdirSync(ctx.dataDir, { recursive: true })
const tools = [
  defineTool<{ prompt: string }, unknown>({ name: 'image.generate', description: '生图', parameters: { type: 'object', properties: { prompt: { type: 'string' } } }, run: async (i) => ({ url: `file:///fake/${i.prompt}.png` }) }),
  defineTool<{ prompt: string }, unknown>({ name: 'copy.write', description: '写文案', parameters: { type: 'object', properties: { prompt: { type: 'string' } } }, run: async (i) => ({ text: `文案：${i.prompt}` }) }),
]
const bridge = new DshBridge(ctx, { kind: 'openai', baseURL: `${fakeUrl}/v1` })
bridge.setTools(tools)
await bridge.start()
const pluginPath = join(home, 'toolbox', 'toolbox-bridge.mjs')
const probePath = join(home, 'toolbox', 'toolbox-probe.mjs')
writeFileSync(pluginPath, BRIDGE_PLUGIN_SOURCE)
writeFileSync(probePath, PROBE_PLUGIN)
const patch: any[] = buildPatch({
  bridgeUrl: bridge.url, pluginPath, tools: bridge.wireTools(), model: 'deepseek-chat',
  contextWindow: 64_000, maxTokens: 8192, toolTimeoutMs: 60_000,
  // 只给 probe-bash 会话保留内置 bash，验证钩子能拦截（toolbox-bridge 的 precheck 也会拒绝：探针没设 builtinGate）
  builtin: { workspaceRoot: ctx.dataDir, allow: { 'probe-bash': ['bash', 'pwsh'] }, dshHome: home },
})
patch.push({
  insert: [
    { id: 'subagent', name: '@deepseek-ai/dsh-subagent' },
    { id: 'subagent-spawn', name: '@deepseek-ai/dsh-subagent-spawn-in-process' },
    { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn', toolName: 'subagent' } },
    { id: 'toolbox-probe', name: probePath, config: { hookUrl, restrict: RESTRICT } },
  ],
})
const patchPath = join(home, 'toolbox', 'probe.cordis.patch.yml')
writeFileSync(patchPath, JSON.stringify(patch, null, 2))

const require_ = createRequire(import.meta.url)
const entry = join(dirname(require_.resolve('@deepseek-ai/dsh/package.json')), 'lib', 'bin.js')
const rpc = new DshRpcProcess({
  command: process.execPath,
  args: [entry, '--profile', 'sdk-minimal', '--patch', patchPath],
  cwd: ctx.dataDir,
  env: { ...process.env, DSH_HOME: home, DSH_SYSTEM_PROMPT: '探针', TOOLBOX_BRIDGE_KEY: bridge.secret },
})
const notes: { method: string; params: any }[] = []
rpc.onNotification((method, params) => {
  notes.push({ method, params })
  appendFileSync(notesFile, JSON.stringify({ method, params }) + '\n')
})
rpc.start()

const results: Record<string, unknown> = { dsh: DSH_VERSION, tmp }
const prompt = (sessionId: string, text: string) => rpc.request('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] }, 30_000)
const wait = (sessionId: string) => rpc.request('session/wait', { sessionId }, 120_000)
const eventsOf = (sid: string) => notes.filter((n) => n.method === 'session.event' && n.params.sessionId === sid).map((n) => n.params.event)
try {
  const t = Date.now()
  await rpc.request('initialize', { cwd: ctx.dataDir, provider: DSH_PROVIDER, model: 'deepseek-chat' }, 90_000)
  results.initializeMs = Date.now() - t

  // 1. 并行
  const p0 = Date.now()
  await Promise.all([prompt('probe-par-a', '[PAR-A] 你好'), prompt('probe-par-b', '[PAR-B] 你好')])
  await Promise.all([wait('probe-par-a'), wait('probe-par-b')])
  const par = llmLog.filter((r) => r.marker.startsWith('PAR'))
  results.parallel = {
    wallMs: Date.now() - p0,
    requests: par.map((r) => ({ marker: r.marker, startMs: r.t0 - p0, endMs: r.t1 - p0 })),
    overlapped: par.length === 2 && par[0].t0 < par[1].t1 && par[1].t0 < par[0].t1,
  }

  // 2. 工具子集
  await Promise.all([prompt('probe-toola', '[TOOLA] 试试工具'), prompt('probe-toolb', '[TOOLB] 试试工具')])
  await Promise.all([wait('probe-toola'), wait('probe-toolb')])
  const toolsSeen = (m: string) => llmLog.find((r) => r.marker === m)?.tools
  results.toolSubsets = {
    restrictLog,
    toolsSeenByModel: { TOOLA: toolsSeen('TOOLA'), TOOLB: toolsSeen('TOOLB'), PAR_A: toolsSeen('PAR-A') },
    toolResultA: eventsOf('probe-toola').find((e) => e.type === 'tool/result')?.data,
  }

  // 3. 内置 bash 走 tools/pre-execute
  await prompt('probe-bash', '[BASH] 跑个命令')
  await wait('probe-bash')
  results.bashHook = {
    hookLog: hookLog.filter((h) => h.name === 'bash'),
    toolResult: eventsOf('probe-bash').find((e) => e.type === 'tool/result')?.data,
  }
  results.hookSawBridgeTools = hookLog.filter((h) => h.name !== 'bash').map((h) => h.name)

  // 4. 子代理
  await prompt('probe-sub', '[SUB] 派个子代理')
  await wait('probe-sub')
  results.subagent = {
    notifications: notes.filter((n) => n.method.startsWith('subagent.')),
    parentEventTypes: eventsOf('probe-sub').map((e) => e.type),
    childEventTypes: (() => {
      const started = notes.find((n) => n.method === 'subagent.started')
      return started ? eventsOf(started.params.childSessionId).map((e) => e.type) : []
    })(),
    statusNotes: notes.filter((n) => n.method === 'session.status').length,
  }
  results.notificationMethods = [...new Set(notes.map((n) => n.method))]
  results.sessionEventTypes = [...new Set(notes.filter((n) => n.method === 'session.event').map((n) => n.params.event?.type))]
} catch (e: any) {
  results.error = String(e?.message ?? e)
  process.exitCode = 1
} finally {
  await rpc.close()
  await bridge.stop()
  fake.close()
  hook.close()
}
console.log(JSON.stringify(results, null, 2))
console.log(`\n全部通知：${notesFile}`)
