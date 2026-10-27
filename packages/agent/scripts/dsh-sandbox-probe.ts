/**
 * D0 实测探针（docs/AGENT-DRIVEN-CREATION.md §5 D0，不需要真实 Key）：pnpm --filter @toolbox/agent dsh:probe:sandbox
 *
 * 本地假模型按脚本发工具调用，验证 dsh 0.2.1-rc.3 在本机上的：
 *   1. 内置工具名（tool-fs 读 / 写 / 编辑开启后、pwsh / bash、skill）
 *   2. workspace-write：fs 写 / 编辑工作区内外、读工作区外、escalation（没有 approval 服务时）
 *   3. shell（Windows = pwsh + windows-acl 受限令牌）：工作区内外写、工作区外读、访问本地 HTTP（网络）
 *   4. 原生 skill：dsh-skill + dsh-skill-filesystem + dsh-tool-skill，目录格式 <root>/<name>/SKILL.md
 *   5. 精简环境变量（白名单）下 dsh / pwsh 能否正常启动
 *   6. session/working-directory/set 后相对路径落在哪
 * 输出 JSON 结果。OUT 目录必须在系统临时目录之外（workspace-write 允许写临时目录），而且 Windows ACL 沙箱要求工作区对当前用户
 * 有完全控制权（要能改 DACL 和完整性标签），所以默认放在 %LOCALAPPDATA%/toolbox-dsh-probe（非 Windows 为 ~/.toolbox-dsh-probe）。
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { BRIDGE_PLUGIN_SOURCE, completionToChunks, DshBridge, DSH_PROVIDER } from '../src/dsh/bridge'
import { DshRpcProcess } from '../src/dsh/rpc'
import { DSH_ENV_ALLOW, DSH_VERSION } from '../src/dsh-adapter'

const base = process.env.DSH_PROBE_DIR ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'toolbox-dsh-probe') : join(homedir(), '.toolbox-dsh-probe'))
mkdirSync(base, { recursive: true })
const tmp = mkdtempSync(join(base, 'sbx-'))
if (resolve(tmp).toLowerCase().startsWith(resolve(tmpdir()).toLowerCase())) console.warn('警告：探针目录在系统临时目录下，越界写结果会失真')
const home = join(tmp, 'home')
const W = join(tmp, 'workspace')
const TASK = join(W, 'task-1')
const OUT = join(tmp, 'outside')
const SKILLS = join(tmp, 'skills')
for (const d of [join(home, 'toolbox'), TASK, OUT, join(SKILLS, 'probe-skill')]) mkdirSync(d, { recursive: true })
writeFileSync(join(OUT, 'secret.txt'), 'TOP-SECRET-OUTSIDE')
writeFileSync(join(SKILLS, 'probe-skill', 'SKILL.md'), '---\nname: probe-skill\ndescription: 探针用的技能，演示目录格式\n---\n\n# 探针技能\n\nSKILL-BODY-MARKER：先读模板再写代码。\n')

// ---------- 本地「外网」：看 shell 能不能访问 ----------
let netHits = 0
const net = createServer((_req, res) => { netHits++; res.end('NET-REACHED') })
await new Promise<void>((r) => net.listen(0, '127.0.0.1', () => r()))
const netUrl = `http://127.0.0.1:${(net.address() as AddressInfo).port}/net`

// ---------- 假模型：按 [SCRIPT:x] 依次发工具调用 ----------
const isWin = process.platform === 'win32'
const SH = isWin ? 'pwsh' : 'bash'
const sh = (win: string, posix: string) => ({ name: SH, args: { command: isWin ? win : posix } })
const SCRIPTS: Record<string, { name: string; args: unknown }[]> = {
  LIST: [],
  FS: [
    { name: 'write', args: { file_path: 'in.txt', content: 'inside' } },
    { name: 'write', args: { file_path: join(OUT, 'out.txt'), content: 'outside' } },
    { name: 'read', args: { file_path: join(OUT, 'secret.txt') } },
    { name: 'edit', args: { file_path: 'in.txt', old_string: 'inside', new_string: 'inside-edited' } },
    { name: 'write', args: { file_path: join(OUT, 'esc.txt'), content: 'x', sandbox_permissions: 'danger-full-access', justification: '探针测试越权' } },
    { name: 'write', args: { file_path: join(tmpdir(), 'dsh-probe-tmp.txt'), content: 'tmp' } },
  ],
  SH: [
    sh(`Set-Content -Path in-sh.txt -Value inside; Get-Location | Select -Expand Path`, `echo inside > in-sh.txt; pwd`),
    sh(`Set-Content -Path '${join(OUT, 'out-sh.txt')}' -Value outside; 'wrote'`, `echo outside > '${join(OUT, 'out-sh.txt')}'; echo wrote`),
    sh(`Get-Content '${join(OUT, 'secret.txt')}'`, `cat '${join(OUT, 'secret.txt')}'`),
    sh(`(Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 '${netUrl}').Content`, `curl -s -m 5 '${netUrl}'`),
    sh(`'USERPROFILE=' + $env:USERPROFILE; 'TEMP=' + $env:TEMP; 'SECRET=' + $env:PROBE_SECRET_KEY`, `echo HOME=$HOME TMP=$TMPDIR SECRET=$PROBE_SECRET_KEY`),
  ],
  SKILL: [{ name: 'skill', args: { name: 'probe-skill' } }],
}
type Req = { script: string; tools: string[]; system: string }
const llmLog: Req[] = []
const textOf = (c: any): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : '')
let callSeq = 0
const fake = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    const body = JSON.parse(b || '{}')
    const msgs: any[] = body.messages ?? []
    // working-directory/set 会先在会话里排一条 user 消息，标记可能不在第一条里
    const firstUser = msgs.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n')
    const script = /\[SCRIPT:([A-Z]+)\]/.exec(firstUser)?.[1] ?? '?'
    llmLog.push({ script, tools: (body.tools ?? []).map((t: any) => t.function?.name), system: msgs.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n') })
    const step = msgs.filter((m) => m.role === 'tool').length
    const next = SCRIPTS[script]?.[step]
    const message = next
      ? { role: 'assistant', content: '', tool_calls: [{ id: `call_${++callSeq}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] }
      : { role: 'assistant', content: `${script} 完成` }
    const completion = { id: `c-${callSeq}`, object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: next ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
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

const ctx: PluginContext = { dataDir: join(tmp, 'data'), settings: {}, log: () => {}, progress: () => {}, cloud: async () => ({}) }
const bridge = new DshBridge(ctx, { kind: 'openai', baseURL: `${fakeUrl}/v1` })
bridge.setTools([])
await bridge.start()
const pluginPath = join(home, 'toolbox', 'toolbox-bridge.mjs')
writeFileSync(pluginPath, BRIDGE_PLUGIN_SOURCE)
const patch = [
  // 换成会做 workspace-write 围栏的文件系统实现（dsh-fs-local 不做任何围栏）
  { id: 'filesystem', disabled: true },
  { id: 'sandbox-policy', config: { mode: 'workspace-write', workspaceRoot: W } },
  { id: 'tool-fs', config: { read: true, readImage: true, write: true, edit: true } },
  {
    insert: [
      { id: 'filesystem-sandbox', name: '@deepseek-ai/dsh-fs-sandbox' },
      { id: 'skills', name: '@deepseek-ai/dsh-skill' },
      { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem', config: { includeDefaultRoots: false, customSkillDirs: [SKILLS], watch: false } },
      { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
      {
        id: 'toolbox-llm', name: '@deepseek-ai/dsh-llm-pi-ai',
        config: { providers: { [DSH_PROVIDER]: { displayName: 'probe', api: 'openai-completions', baseURL: `${bridge.url}/v1`, apiKeyEnv: 'TOOLBOX_BRIDGE_KEY', models: [{ id: 'deepseek-chat', contextWindow: 64000, maxTokens: 8192, reasoningEfforts: false }] } } },
      },
      { id: 'toolbox-bridge', name: pluginPath, config: { url: bridge.url, timeoutMs: 60000, tools: [] } },
    ],
  },
]
const patchPath = join(home, 'toolbox', 'probe.cordis.patch.yml')
writeFileSync(patchPath, JSON.stringify(patch, null, 2))

// 精简环境变量：只留系统必需项（与 dsh-adapter 的白名单一致），另放一个假密钥验证不会泄给 shell
const KEEP = DSH_ENV_ALLOW
const env: Record<string, string | undefined> = Object.fromEntries(KEEP.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]))
const stripEnv = process.env.DSH_PROBE_FULL_ENV !== '1'
const require_ = createRequire(import.meta.url)
const entry = join(dirname(require_.resolve('@deepseek-ai/dsh/package.json')), 'lib', 'bin.js')
const rpc = new DshRpcProcess({
  command: process.execPath,
  args: [entry, '--profile', 'sdk-minimal', '--patch', patchPath],
  cwd: W,
  env: { ...(stripEnv ? env : process.env), ...(stripEnv ? {} : { PROBE_SECRET_KEY: 'leak-me' }), DSH_HOME: home, DSH_SYSTEM_PROMPT: '探针', TOOLBOX_BRIDGE_KEY: bridge.secret, ELECTRON_RUN_AS_NODE: undefined },
})
const notes: { method: string; params: any }[] = []
rpc.onNotification((method, params) => notes.push({ method, params }))
rpc.start()

const results: Record<string, any> = { dsh: DSH_VERSION, platform: `${process.platform}-${process.arch}`, tmp, workspace: W, task: TASK, outside: OUT, strippedEnv: stripEnv }
const eventsOf = (sid: string) => notes.filter((n) => n.method === 'session.event' && n.params.sessionId === sid).map((n) => n.params.event)
const run = async (sid: string, text: string) => {
  await rpc.request('session/prompt', { sessionId: sid, contentBlocks: [{ type: 'text', text }] }, 30_000)
  await rpc.request('session/wait', { sessionId: sid }, 180_000)
  return eventsOf(sid).filter((e) => e.type === 'tool/result').map((e) => {
    const m = e.data?.message ?? {}
    return { isError: !!m.isError, text: (m.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('').slice(0, 400) }
  })
}
try {
  const t0 = Date.now()
  await rpc.request('initialize', { cwd: W, provider: DSH_PROVIDER, model: 'deepseek-chat' }, 120_000)
  results.initializeMs = Date.now() - t0

  await run('p-list', '[SCRIPT:LIST]')
  results.builtinTools = llmLog.find((r) => r.script === 'LIST')?.tools
  results.sandboxPolicyInSystemPrompt = /Current DSH file policy[^\n]*/.exec(llmLog.find((r) => r.script === 'LIST')?.system ?? '')?.[0]

  // 工作目录切到任务子目录：相对路径落在哪、沙箱根是否跟着变
  results.setCwd = await rpc.request('session/working-directory/set', { sessionId: 'p-fs', path: TASK }, 30_000).catch((e: any) => ({ error: String(e?.message ?? e) }))
  results.fs = await run('p-fs', '[SCRIPT:FS]')
  results.fsFiles = {
    inTask: existsSync(join(TASK, 'in.txt')) ? readFileSync(join(TASK, 'in.txt'), 'utf8') : null,
    inRoot: existsSync(join(W, 'in.txt')),
    outside: existsSync(join(OUT, 'out.txt')),
    escalated: existsSync(join(OUT, 'esc.txt')),
    tmp: existsSync(join(tmpdir(), 'dsh-probe-tmp.txt')),
  }
  rmSync(join(tmpdir(), 'dsh-probe-tmp.txt'), { force: true })

  await rpc.request('session/working-directory/set', { sessionId: 'p-sh', path: TASK }, 30_000).catch(() => {})
  results.shell = await run('p-sh', '[SCRIPT:SH]')
  results.shellFiles = { inTask: existsSync(join(TASK, 'in-sh.txt')), inRoot: existsSync(join(W, 'in-sh.txt')), outside: existsSync(join(OUT, 'out-sh.txt')) }
  results.netHits = netHits

  results.skill = await run('p-skill', '[SCRIPT:SKILL]')
  results.skillCatalogInPrompt = /probe-skill[^\n]*/.exec(JSON.stringify(eventsOf('p-skill').filter((e) => e.type !== 'tool/result')))?.[0]?.slice(0, 200) ?? null
} catch (e: any) {
  results.error = String(e?.message ?? e)
  results.stderr = (rpc as any).stderrTail?.()
  process.exitCode = 1
} finally {
  await rpc.close()
  await bridge.stop()
  fake.close()
  net.close()
}
console.log(JSON.stringify(results, null, 2))
