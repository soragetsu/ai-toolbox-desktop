/**
 * 办公室端到端（P1-2 验收，离线）：pnpm --filter @toolbox/agent test
 *
 * 本地假模型（OpenAI 兼容，同 dsh:probe 的做法）+ 假工具 + 真 TaskService / ApprovalGate / CostRouter，跑完
 * 「下任务 → 报价 → 审批 → 两员工并行 → 一步失败重试 → 简报」：
 *   1. Direct：DirectOfficeEngine（DirectAdapter + 员工工具子集）
 *   2. dsh：同一 dsh 进程、员工任务会话 office-<id>@<taskId>，toolbox-bridge 按员工 restrict；本机没有 dsh 运行时则跳过
 *   3. dsh 不可用（入口不存在）→ FallbackOfficeEngine 走 Direct
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineTool, type PluginContext, type ToolDefinition } from '@toolbox/plugin-sdk'
import { ApprovalGate, CostRouter, TaskService, buildEmployees, type OfficeEvent, type Task, type TaskStore } from '@toolbox/office'
import {
  DirectAdapter, DirectOfficeEngine, DshAdapter, DshOfficeEngine, FallbackOfficeEngine, OpenAICompatProvider, SessionGuard, ToolActivity,
  completionToChunks, type ToolGate,
} from '../src/index'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const textOf = (c: any): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : '')

// ───────── 假模型 ─────────
type Req = { who: string; t0: number; t1: number; tools: string[] }
function fakeModel() {
  const log: Req[] = []
  let failedEditor = false
  let seq = 0
  const PLAN = {
    title: '护手霜种草',
    steps: [
      { id: 's1', title: '写口播文案', expert: 'writer', tools: ['editor.copywrite'], needs: [], brief: '3 版', calls: 1 },
      { id: 's2', title: '画封面', expert: 'painter', tools: ['image.generate'], needs: [], brief: '竖版', calls: 1 },
      { id: 's3', title: '配音', expert: 'editor', tools: ['editor.tts'], needs: ['s1'], brief: '女声', calls: 1 },
      { id: 's4', title: '汇总简报', expert: 'butler', tools: [], needs: ['s2', 's3'], calls: 0 },
    ],
  }
  const decide = (body: any): { status?: number; content?: string; tool?: { name: string; args: unknown } } => {
    const msgs: any[] = body.messages ?? []
    const users = msgs.filter((m) => m.role === 'user').map((m) => textOf(m.content))
    const all = users.join('\n')
    const last = msgs[msgs.length - 1]
    // 经理拆解（dsh 还会额外请求一次会话标题，同样回拆解结果，无害）
    if (/老板下达了一个任务，请拆成步骤/.test(all) && !msgs.some((m) => m.role === 'assistant' && /```json/.test(textOf(m.content)))) return { content: '好的，拆解如下：\n```json\n' + JSON.stringify(PLAN) + '\n```' }
    const who = /你是「文案」/.test(all) ? 'writer' : /你是「画师」/.test(all) ? 'painter' : /你是「剪辑师」/.test(all) ? 'editor' : 'butler'
    if (last?.role === 'tool') return { content: `${who} 完成：${textOf(last.content).slice(0, 80)}` }
    if (who === 'writer') return { tool: { name: 'editor__copywrite', args: { topic: '护手霜' } } }
    if (who === 'painter') return { tool: { name: 'image__generate', args: { prompt: '山茶花护手霜封面', count: 1 } } }
    if (who === 'editor') {
      if (!failedEditor) {
        failedEditor = true
        return { status: 400, content: '模拟的配音模型错误' }
      }
      return { tool: { name: 'editor__tts', args: { text: '口播' } } }
    }
    return { content: '简报：全部完成' }
  }
  const server = createServer((req, res) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', async () => {
      const body = JSON.parse(b || '{}')
      const entry: Req = { who: '', t0: Date.now(), t1: 0, tools: (body.tools ?? []).map((t: any) => t.function?.name) }
      const d = decide(body)
      const all = (body.messages ?? []).filter((m: any) => m.role === 'user').map((m: any) => textOf(m.content)).join('\n')
      entry.who = /你是「文案」/.test(all) ? 'writer' : /你是「画师」/.test(all) ? 'painter' : /你是「剪辑师」/.test(all) ? 'editor' : 'butler'
      log.push(entry)
      // 文案 / 画师的第一次请求放慢，用来验证两员工并行
      if ((entry.who === 'writer' || entry.who === 'painter') && body.messages?.at(-1)?.role === 'user') await sleep(600)
      entry.t1 = Date.now()
      if (d.status) {
        res.writeHead(d.status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: d.content, type: 'invalid_request_error' } }))
      }
      const message = d.tool
        ? { role: 'assistant', content: '', tool_calls: [{ id: `call_${++seq}`, type: 'function', function: { name: d.tool.name, arguments: JSON.stringify(d.tool.args) } }] }
        : { role: 'assistant', content: d.content }
      const completion = { id: `c${seq}`, object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: d.tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(completion))
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const c of completionToChunks(completion)) res.write(`data: ${JSON.stringify(c)}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  return {
    log,
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
    },
    stop: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) }),
  }
}

// ───────── 假工具 ─────────
function fakeTools(ran: string[]): ToolDefinition[] {
  const t = (name: string, approval: boolean, out: unknown) =>
    defineTool<any, unknown>({ name, description: name, parameters: { type: 'object', properties: {} }, requiresApproval: approval, run: async () => (ran.push(name), out) })
  return [
    t('editor.copywrite', false, { versions: ['山茶花香，一抹就润'] }),
    t('image.generate', true, { images: ['/fake/cover.png'], seed: 1 }),
    t('editor.tts', true, { path: '/fake/voice.mp3', duration: 28 }),
    t('editor.batchMix', false, { outputs: [] }),
  ]
}

/** 版本不符的假 dsh 入口：DshAdapter.start 必然失败（模拟没装 / 装坏了） */
function brokenDsh() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-broken-'))
  mkdirSync(join(dir, 'lib'))
  writeFileSync(join(dir, 'lib', 'bin.js'), '')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.0.0-broken' }))
  return join(dir, 'lib', 'bin.js')
}

const ctx: PluginContext = { dataDir: mkdtempSync(join(tmpdir(), 'office-e2e-')), settings: {}, log: () => {}, progress: () => {}, cloud: async () => { throw new Error('不应调用云端') } }

class MemoryStore implements TaskStore {
  tasks = new Map<string, Task>()
  async list() { return [...this.tasks.values()].map((t) => structuredClone(t)) }
  async save(t: Task) { this.tasks.set(t.id, structuredClone(t)) }
  async remove(id: string) { this.tasks.delete(id) }
}

/** 组装宿主（与 apps/desktop/src/main/office.ts 相同的接法），跑一条任务直到 brief.ready */
async function runOffice(kind: 'direct' | 'dsh' | 'dsh-broken', baseURL: string) {
  const ran: string[] = []
  const tools = fakeTools(ran)
  const employees = buildEmployees()
  const router = new CostRouter({ settings: () => ({}) })
  const gate = new ApprovalGate()
  const guard = new SessionGuard()
  const activity = new ToolActivity()
  let svc!: TaskService
  const sink = activity.sink((sid, ev) => svc.onAgentEvent(sid, ev as any))
  const hostGate: ToolGate = guard.wrap({ check: (req, opts) => gate.check({ ...req, route: router.route(req.tool.name) }, opts) })
  const direct = new DirectAdapter(ctx, () => ({ provider: new OpenAICompatProvider({ baseUrl: baseURL }), model: 'fake' }), 8)
  direct.gate = hostGate
  const directEngine = new DirectOfficeEngine(direct, () => tools, { onEvent: sink, guard })
  let dsh: DshAdapter | undefined
  let dshHealthy: boolean | undefined
  let engine: any = directEngine
  if (kind !== 'direct') {
    dsh = new DshAdapter(ctx, {
      home: mkdtempSync(join(tmpdir(), 'office-dsh-')),
      llm: { kind: 'openai', baseURL },
      model: 'fake',
      sessionTools: Object.fromEntries(employees.map((e) => [e.sessionId, e.tools])),
      ...(kind === 'dsh-broken' ? { dshEntry: brokenDsh() } : {}),
      startTimeoutMs: 60_000,
    })
    dsh.gate = hostGate
    await dsh.start(tools).catch(() => {})
    dshHealthy = dsh.healthy
    const d = dsh
    engine = new FallbackOfficeEngine(new DshOfficeEngine(d, { onEvent: sink, guard }), directEngine, { usable: () => d.healthy, activity })
  }
  svc = new TaskService({ engine, store: new MemoryStore(), gate, router, employees })
  const events: OfficeEvent[] = []
  let done!: () => void
  const finished = new Promise<void>((r) => (done = r))
  svc.onEvent((ev) => {
    events.push(ev)
    if (process.env.OFFICE_DBG) console.log(Date.now() % 100000, JSON.stringify(ev).slice(0, 260))
    if (ev.type === 'approval.requested' && !ev.auto) {
      const a = ev.approval
      setTimeout(() => void (a.kind === 'quote' ? svc.confirmQuote(a.taskId, true) : svc.resolveApproval(a.id, 'approve')), 20)
    }
    if (ev.type === 'brief.ready' || (ev.type === 'task.status' && (ev.status === 'failed' || ev.status === 'canceled'))) done()
  })
  await svc.init()
  const task = await svc.createTask({ goal: '山茶花护手霜上新：做一条 30 秒种草视频' })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('超时：' + JSON.stringify(events.map((e) => e.type)))), 90_000)))
  try {
    await Promise.race([finished, timeout])
  } finally {
    clearTimeout(timer)
  }
  const final = (await svc.listTasks()).find((t) => t.id === task.id)!
  await dsh?.stop()
  return { events, final, ran, dshHealthy: dshHealthy }
}

function assertFlow(r: Awaited<ReturnType<typeof runOffice>>, log: Req[]) {
  const types = r.events.map((e) => e.type)
  const reasons = r.events.filter((e) => e.type === 'task.status').map((e: any) => `${e.status}${e.reason ? ':' + e.reason : ''}`)
  assert.equal(r.final.status, 'done', `任务应完成，实际 ${r.final.status}；状态序列 ${reasons.join(' → ')}`)
  // 报价 → 审批
  assert.ok(types.includes('task.quoted'), '有报价')
  const approvals = r.events.filter((e): e is Extract<OfficeEvent, { type: 'approval.requested' }> => e.type === 'approval.requested').map((e) => e.approval)
  assert.ok(approvals.some((a) => a.kind === 'quote'), '报价确认是一次审批')
  assert.deepEqual(approvals.filter((a) => a.kind !== 'quote').map((a) => a.tool).sort(), ['editor.tts', 'image.generate'], '扣费工具都经过审批')
  assert.ok(types.includes('approval.resolved'))
  // 审批过的工具执行了且只执行一次
  assert.deepEqual([...r.ran].sort(), ['editor.copywrite', 'editor.tts', 'image.generate'])
  // 两员工并行：文案和画师的首个模型请求时间重叠
  const w = log.find((x) => x.who === 'writer')!
  const p = log.find((x) => x.who === 'painter')!
  assert.ok(w && p && w.t0 < p.t1 && p.t0 < w.t1, `文案 / 画师应并行：writer ${w?.t0}-${w?.t1}，painter ${p?.t0}-${p?.t1}`)
  // 一步失败重试
  const failed = r.events.find((e) => e.type === 'step.failed') as any
  assert.ok(failed && failed.stepId === 's3' && failed.willRetry, '剪辑师第一次失败且会重试')
  assert.ok(r.events.some((e) => e.type === 'step.retry' && (e as any).stepId === 's3'))
  assert.equal(r.final.steps.find((s) => s.id === 's3')!.status, 'done')
  assert.ok(r.final.steps.find((s) => s.id === 's3')!.retries >= 1)
  // 简报
  const brief = r.events.find((e) => e.type === 'brief.ready') as any
  assert.ok(brief?.brief?.lines?.length >= 0 && brief.brief.taskId === r.final.id, '有简报')
  assert.equal(brief.brief.credits, 0, '积分先不算')
  // 操作窗口日志里有工具调用
  assert.ok(r.events.some((e) => e.type === 'log' && e.entry.kind === 'tool'), '有工具调用日志')
  assert.ok(r.events.some((e) => e.type === 'spend'), '记了调用次数')
}

test('办公室 · Direct：下任务 → 报价 → 审批 → 两员工并行 → 一步失败重试 → 简报', async () => {
  const m = fakeModel()
  const url = await m.start()
  try {
    const r = await runOffice('direct', url)
    assertFlow(r, m.log)
    // 员工只拿到自己的工具
    assert.deepEqual(m.log.find((x) => x.who === 'writer')!.tools, ['editor__copywrite'])
    assert.deepEqual(m.log.find((x) => x.who === 'butler')!.tools, [])
  } finally {
    await m.stop()
  }
})

const dshAvailable = (() => {
  try {
    const [maj, min] = process.versions.node.split('.').map(Number)
    if (!((maj === 22 && min >= 19) || maj >= 24)) return false
    import.meta.resolve?.('@deepseek-ai/dsh/package.json')
    return true
  } catch {
    return false
  }
})()

test('办公室 · dsh：员工任务会话按 taskId 隔离，按员工 restrict 工具', { skip: !dshAvailable && '本机没有 dsh 运行时', timeout: 180_000 }, async () => {
  const m = fakeModel()
  const url = await m.start()
  try {
    const r = await runOffice('dsh', url)
    assertFlow(r, m.log)
    // dsh 会话里模型可见的工具 = 员工注册表 ∩ 已注册工具（内置 bash / 文件工具已禁用）
    assert.deepEqual(m.log.find((x) => x.who === 'writer')!.tools, ['editor__copywrite'])
    assert.deepEqual(m.log.find((x) => x.who === 'painter')!.tools, ['image__generate'])
    assert.deepEqual(m.log.find((x) => x.who === 'butler')!.tools, [])
  } finally {
    await m.stop()
  }
})

test('办公室 · dsh 不可用时 Direct 跑通同一条流程', async () => {
  const m = fakeModel()
  const url = await m.start()
  try {
    const r = await runOffice('dsh-broken', url)
    assertFlow(r, m.log)
    assert.equal(r.dshHealthy, false, 'dsh 应启动失败，由 Direct 跑完')
  } finally {
    await m.stop()
  }
})
