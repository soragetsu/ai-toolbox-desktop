/**
 * dsh 内置工具按员工开放的端到端冒烟（真实 dsh 进程 + 本地假模型，不需要 Key）：
 *
 *   pnpm --filter @toolbox/agent test:dsh:builtins
 *
 * 验证（docs/DSH.md「D0 实测结论」）：
 *   1. 有 writeFiles + shell 的员工会话看得到 read / write / edit / pwsh|bash，写任务工作区成功；
 *   2. 写到别的任务目录、读工作区外的文件被 BuiltinPolicy 拒绝；
 *   3. 每条命令都先走审批闸门：批准才执行，拒绝时命令不执行；
 *   4. 没有能力的员工会话、AI 助手会话看不到任何内置工具，硬调也被拒绝；
 *   5. 传给 dsh 的环境变量里没有宿主的密钥。
 * 工作区放在系统临时目录下（Windows ACL 沙箱要求工作区对当前用户有完全控制权，用户目录满足；C:\ 下的普通目录可能不满足）。
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineTool, type PluginContext } from '@toolbox/plugin-sdk'
import type { Employee } from '@toolbox/office'
import { BuiltinPolicy, builtinToolsFor, completionToChunks, DshAdapter, DshOfficeEngine, taskWorkspaceDir, type ToolGate } from '../src/index'

const isWin = process.platform === 'win32'
const SH = isWin ? 'pwsh' : 'bash'
const tmp = mkdtempSync(join(process.env.DSH_SMOKE_DIR ?? tmpdir(), 'dsh-builtins-'))
const root = join(tmp, 'workspaces')
const outside = join(tmp, 'outside')
mkdirSync(outside, { recursive: true })
writeFileSync(join(outside, 'secret.txt'), 'TOP-SECRET')

// ---------- 假模型：按会话里的 [S:x] 标记依次发工具调用 ----------
const SCRIPTS: Record<string, { name: string; args: unknown }[]> = {
  EDITOR: [
    { name: 'write', args: { file_path: 'anim.html', content: '<div>ok</div>' } },
    { name: 'write', args: { file_path: '../task-2/steal.txt', content: 'x' } },
    { name: 'read', args: { file_path: join(outside, 'secret.txt') } },
    { name: SH, args: { description: '测试命令', command: isWin ? "Set-Content -Path approved.txt -Value yes; 'ran'" : "echo yes > approved.txt; echo ran" } },
    { name: SH, args: { description: '测试命令', command: isWin ? "Set-Content -Path rejected.txt -Value no; 'ran'" : "echo no > rejected.txt; echo ran" } },
    { name: SH, args: { description: '测试命令', command: isWin ? "'SECRET=' + $env:TOOLBOX_TEST_SECRET_KEY" : 'echo SECRET=$TOOLBOX_TEST_SECRET_KEY' } },
    // 状态不跨命令：上一条定义的函数 / 别名 / 全局变量 / 后台任务，下一条看不到
    { name: SH, args: { description: '测试命令', command: isWin ? "function Leak { 'LEAKED-FN' }; $global:LeakVar = 'LEAKED-VAR'; 'defined'" : "leak(){ echo LEAKED-FN; }; export LEAKVAR=LEAKED-VAR; echo defined" } },
    { name: SH, args: { description: '测试命令', command: isWin ? "'fn=' + [bool](Get-Command Leak -ErrorAction SilentlyContinue) + ' var=' + $global:LeakVar + ' jobs=' + @(Get-Job).Count" : "type leak >/dev/null 2>&1 && echo fn=yes || echo fn=no; echo var=$LEAKVAR" } },
    // 失败即拒绝：后台进程 / iex 不送审直接拒绝
    { name: SH, args: { description: '测试命令', command: isWin ? '$null = Start-Job { Start-Sleep 60 }; "bg"' : 'sleep 60 &' } },
    { name: SH, args: { description: '测试命令', command: isWin ? "iex 'Get-Date'" : "eval 'date'" } },
    // 含中文的脚本：宿主补 UTF-8 BOM 后 Windows PowerShell 5.1 / pwsh 7 都按 UTF-8 解码，和审批卡一致
    { name: 'write', args: { file_path: isWin ? 'cn.ps1' : 'cn.sh', content: isWin ? "'CODE=' + [int][char]'中'" : 'printf "CODE=%d" "\'中"' } },
    // Windows PowerShell 5.1 默认执行策略不让直接 & .\cn.ps1，显式 -ExecutionPolicy Bypass -File（规则放行：-File 指向本任务写的脚本）
    { name: SH, args: { description: '测试命令', command: isWin ? 'powershell -NoProfile -ExecutionPolicy Bypass -File cn.ps1' : 'bash ./cn.sh' } },
  ],
  LEADS: [{ name: 'write', args: { file_path: 'x.txt', content: 'x' } }],
  CHAT: [{ name: SH, args: { description: '测试命令', command: 'echo hi' } }],
}
const toolsSeen: Record<string, string[]> = {}
const textOf = (c: any): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : '')
let seq = 0
const fake = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    const body = JSON.parse(b || '{}')
    const msgs: any[] = body.messages ?? []
    const users = msgs.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n')
    const script = /\[S:([A-Z]+)\]/.exec(users)?.[1] ?? '?'
    toolsSeen[script] ??= (body.tools ?? []).map((t: any) => t.function?.name)
    const next = SCRIPTS[script]?.[msgs.filter((m) => m.role === 'tool').length]
    const message = next
      ? { role: 'assistant', content: '', tool_calls: [{ id: `call_${++seq}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] }
      : { role: 'assistant', content: `${script} 完成` }
    const completion = { id: `c${seq}`, object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: next ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const c of completionToChunks(completion)) res.write(`data: ${JSON.stringify(c)}\n\n`)
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()))

const ctx: PluginContext = { dataDir: join(tmp, 'data'), settings: {}, log: () => {}, progress: () => {}, cloud: async () => ({}) }
mkdirSync(ctx.dataDir, { recursive: true })
process.env.TOOLBOX_TEST_SECRET_KEY = 'leak-me'
const editor = { id: 'editor', sessionId: 'office-editor', persona: '你是剪辑师', capabilities: ['writeFiles', 'shell'] } as Employee
const leads = { id: 'leads', sessionId: 'office-leads', persona: '你是获客', tools: [] as string[] } as Employee
const dsh = new DshAdapter(ctx, {
  home: join(tmp, 'home'),
  workspace: root,
  llm: { kind: 'openai', baseURL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1` },
  sessionTools: { 'office-editor': [], 'office-leads': [] },
  sessionBuiltins: { 'office-editor': builtinToolsFor(editor.capabilities) },
})
const approvals: string[] = []
const gate: ToolGate = {
  check: async (req) => {
    const cmd = String((req.input as any)?.command ?? '')
    approvals.push(cmd)
    return /rejected/.test(cmd) ? { ok: false, error: '老板拒绝：执行命令' } : { ok: true }
  },
}
const taskOf: Record<string, string> = { 'office-editor': 'task-1', 'office-leads': 'task-1' }
const workspaceOf = (taskId: string) => taskWorkspaceDir(root, taskId)
dsh.builtinGate = new BuiltinPolicy({ allowed: (sid) => dsh.builtinsOf(sid), workspaceOf: (sid) => (taskOf[sid] ? workspaceOf(taskOf[sid]) : undefined), gate })
const results: { sid: string; name: string; error: boolean; out: string }[] = []
const engine = new DshOfficeEngine(dsh, {
  workspaceOf,
  onEvent: (sid, ev) => { if (ev.type === 'tool_result') results.push({ sid, name: ev.name, error: !!ev.error, out: JSON.stringify(ev.output).slice(0, 200) }) },
})

let failed = 0
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `：${JSON.stringify(detail)}`}`)
  if (!ok) failed++
}
const ws = workspaceOf('task-1')
try {
  await dsh.start([defineTool({ name: 'noop.tool', description: 'noop', parameters: { type: 'object', properties: {} }, run: async () => null })])
  await engine.prompt({ sessionId: 'office-editor', employee: editor, text: '[S:EDITOR] 做动效', taskId: 'task-1' })
  const ed = results.filter((r) => r.sid === 'office-editor')
  check(['read', 'write', 'edit', SH].every((n) => toolsSeen.EDITOR?.includes(n)), '有能力的员工看得到内置读写 / 命令工具', toolsSeen.EDITOR)
  check(!toolsSeen.EDITOR?.includes('working_directory'), '切目录工具没开放', toolsSeen.EDITOR)
  check(existsSync(join(ws, 'anim.html')) && readFileSync(join(ws, 'anim.html'), 'utf8') === '<div>ok</div>', '写任务工作区成功（相对路径落在 <workspaces>/task-1）')
  check(ed[1]?.error === true && !existsSync(join(root, 'task-2', 'steal.txt')), '写别的任务目录被拒绝', ed[1])
  check(ed[2]?.error === true && !/TOP-SECRET/.test(ed[2]?.out ?? ''), '读工作区外的文件被拒绝', ed[2])
  check(approvals.length >= 2 && existsSync(join(ws, 'approved.txt')), '命令先审批，批准后在任务工作区执行', { approvals, r: ed[3] })
  check(ed[4]?.error === true && !existsSync(join(ws, 'rejected.txt')), '老板拒绝的命令没有执行', ed[4])
  check(!/leak-me/.test(ed[5]?.out ?? ''), '宿主环境里的密钥没有传给 dsh / shell', ed[5])
  check(/defined/.test(ed[6]?.out ?? ''), '定义函数 / 变量的命令执行了', ed[6])
  check(/fn=(False|no)/.test(ed[7]?.out ?? '') && !/LEAKED/.test(ed[7]?.out ?? '') && (!isWin || /jobs=0/.test(ed[7]?.out ?? '')), '上一条命令的函数 / 变量不会留到下一条（一次性 shell）', ed[7])
  check(ed[8]?.error === true && !approvals.some((a) => /Start-Job|sleep 60/.test(a)), '后台进程命令直接拒绝、不送审', ed[8])
  check(ed[9]?.error === true && !approvals.some((a) => /iex|eval/.test(a)), 'iex / eval 直接拒绝、不送审', ed[9])
  check(ed[11]?.error === false && /CODE=20013/.test(ed[11]?.out ?? ''), '含中文的脚本按 UTF-8 解码执行（与审批卡一致）', ed[11])

  await engine.prompt({ sessionId: 'office-leads', employee: leads, text: '[S:LEADS] 写个文件', taskId: 'task-1' })
  check(!toolsSeen.LEADS?.some((n) => ['read', 'write', 'edit', 'read_image', 'pwsh', 'bash'].includes(n)), '没能力的员工看不到内置工具', toolsSeen.LEADS)
  check(results.find((r) => r.sid === 'office-leads')?.error === true && !existsSync(join(ws, 'x.txt')), '没能力的员工硬调 write 被拒绝')

  // AI 助手 / 专家团会话（非 office- 前缀）：只有桥接工具
  await dsh.promptSession('toolbox-chat-1', '[S:CHAT] 跑个命令', (ev) => { if (ev.type === 'tool_result') results.push({ sid: 'toolbox-chat-1', name: ev.name, error: !!ev.error, out: '' }) })
  check(JSON.stringify(toolsSeen.CHAT) === JSON.stringify(['noop__tool']), 'AI 助手会话只有桥接工具（不再拿到全部内置工具）', toolsSeen.CHAT)
  check(results.find((r) => r.sid === 'toolbox-chat-1')?.error === true, 'AI 助手会话硬调命令被拒绝')
} catch (e: any) {
  console.error('冒烟出错：', e?.message ?? e)
  failed++
} finally {
  await dsh.stop()
  fake.close()
}
console.log(failed ? `\n${failed} 项失败 ❌（${tmp}）` : '\n全部通过 ✅')
process.exit(failed ? 1 : 0)
