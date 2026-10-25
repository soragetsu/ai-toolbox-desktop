/**
 * 爆款导演端到端（TALENT-MARKET-PLAN §12.3 第 3 条，离线）：
 *   「找 3 条扫地机爆款并写一版口播」→ 经理拆成 导演（web.search + analyze.video）→ 文案（editor.copywrite）→ 简报。
 * 真的部分：TaskService / ApprovalGate / CostRouter / DirectOfficeEngine（与 main/office.ts 同样接法）、
 *   plugins/web、plugins/analyze（ffmpeg 现场生成样片）、plugins/editor 的 copywrite、server（真 buildApp 监听本地端口，
 *   /v1/tools/search 与 /v1/asr/transcribe 都走真路由）。
 * 假的部分：大模型（本地 OpenAI 兼容假模型）、DeepSeek Search 与火山 ASR 上游（server 的 cfg.fetch mock）、copywrite 的 ctx.llm。
 * OFFICE_E2E_PRINT=1 时打印导演 / 文案的实际输出与报价单。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import { ApprovalGate, CostRouter, TaskService, buildEmployees, type OfficeEvent, type Task, type TaskStore } from '@toolbox/office'
import { DirectAdapter, DirectOfficeEngine, OpenAICompatProvider, SessionGuard, ToolActivity, type ToolGate } from '@toolbox/agent'
import editorPlugin, { ffprobeFrom } from '@toolbox/plugin-editor'
import webPlugin from '@toolbox/plugin-web'
import { buildApp } from '../../../server/src/app'
import { loadConfig } from '../../../server/src/config'
import analyzePlugin from '../src/index'
import { makeSample } from './sample'

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const hasFfmpeg = (() => { try { execFileSync(FFMPEG, ['-version']); return true } catch { return false } })()
const textOf = (c: any): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : '')
const GOAL = '找 3 条扫地机爆款并写一版口播'

// ───────── 云端：真 server + mock 上游（DeepSeek Search、火山 ASR） ─────────
async function startCloud() {
  const upstream: string[] = []
  const fetchMock = (async (input: any, init: any = {}) => {
    const url = new URL(String(input))
    upstream.push(url.pathname)
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : {}
    if (url.pathname === '/v1/tools/search') {
      const results = Array.from({ length: Math.min(3, body.count) }, (_, i) => ({
        title: `扫地机器人爆款 #${i + 1}：${['30 秒扫完客厅', '宠物毛发一次吸净', '自动集尘一个月不倒'][i]}`,
        url: `https://v.example/robot-${i + 1}`,
        snippet: ['开场直接甩脏地板对比', '猫毛特写 + 前后对比', '倒计时字幕制造紧迫感'][i],
        summary: '…', date: `2026-10-2${i}T08:00:00Z`, site_name: '示例视频站', rerank_score: 2.4 - i * 0.2,
      }))
      return Response.json({ results })
    }
    if (url.pathname.includes('/auc/')) {
      return new Response(JSON.stringify({ audio_info: { duration: 6000 }, result: { utterances: [
        { start_time: 200, end_time: 1800, text: '扫地机还在绕圈？' },
        { start_time: 2100, end_time: 3400, text: '这台三十秒扫完客厅。' },
        { start_time: 3600, end_time: 5800, text: '今晚下单送滤网！' },
      ] } }), { status: 200, headers: { 'content-type': 'application/json', 'x-api-status-code': '20000000', 'x-api-message': 'OK' } })
    }
    return Response.json({ error: 'not mocked' }, { status: 404 })
  }) as typeof fetch
  const base = loadConfig({ JWT_SECRET: 'test-secret-test-secret-test-secret', ADMIN_TOKEN: 'admin', DEEPSEEK_API_KEY: 'sk-server', VOLC_APP_ID: 'app', VOLC_ACCESS_TOKEN: 'tok', VOLC_API_BASE: 'https://volc.test' })
  const app = buildApp({ ...base, dbPath: ':memory:', logger: false, fetch: fetchMock, tokenRefreshIntervalMs: 0 })
  const reg = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { account: 'boss001', password: 'password123', machineId: 'machine-0001' } })
  const { token, user } = reg.json()
  await app.inject({ method: 'POST', url: `/admin/users/${user.id}/credits`, headers: { 'x-admin-token': 'admin' }, payload: { delta: 20 } })
  await app.listen({ port: 0, host: '127.0.0.1' })
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const balance = async () => Number((await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: { authorization: `Bearer ${token}` } })).headers['x-credits-balance'])
  return { app, url, token, upstream, balance }
}

// ───────── 假模型：按会话人设和已有工具结果决定下一步 ─────────
function fakeModel(sample: string) {
  const seen: { who: string; tools: string[] }[] = []
  const PLAN = {
    title: '扫地机爆款口播',
    steps: [
      { id: 's1', title: '找 3 条扫地机爆款并拆片', expert: 'director', tools: ['web.search', 'analyze.video'], needs: [], brief: `搜 3 条同类高赞视频；参考片在本机：${sample}`, calls: 1 },
      { id: 's2', title: '按结构卡写一版口播', expert: 'writer', tools: ['editor.copywrite'], needs: ['s1'], brief: '30 秒、1 版', calls: 1 },
      { id: 's3', title: '汇总简报', expert: 'butler', tools: [], needs: ['s2'], calls: 0 },
    ],
  }
  const decide = (body: any): { content?: string; tool?: { name: string; args: unknown } } => {
    const msgs: any[] = body.messages ?? []
    const users = msgs.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n')
    const results = msgs.filter((m) => m.role === 'tool').map((m) => JSON.parse(textOf(m.content) || '{}'))
    if (/老板下达了一个任务，请拆成步骤/.test(users) && !msgs.some((m) => m.role === 'assistant')) return { content: '拆解如下：\n```json\n' + JSON.stringify(PLAN) + '\n```' }
    if (/你是「爆款导演」/.test(users)) {
      // 越权探测：模型试图调用不属于导演的生图工具（Direct 只给导演自己的工具，应报「未知工具」）
      if (!results.length) return { tool: { name: 'image__generate', args: { prompt: '扫地机封面' } } }
      if (results.length === 1) return { tool: { name: 'web__search', args: { query: '扫地机器人 爆款 短视频', count: 3, question: GOAL } } }
      if (results.length === 2) return { tool: { name: 'analyze__video', args: { source: sample, asr: true } } }
      const hits = results[1].results as { title: string; url: string; snippet: string }[]
      const a = results[2].summary
      return {
        content: [
          '结构卡（扫地机 · 口播带货）',
          `参考爆款：${hits.map((h, i) => `${i + 1}. ${h.title}（${h.url}）`).join('；')}`,
          `钩子：开场 3 秒「${a.metrics.hookSpeech}」——反问 + 痛点（原片 0:00–0:03）`,
          `节奏：${a.metrics.shotCount} 个镜头，平均 ${(a.metrics.avgShotMs / 1000).toFixed(1)} 秒，第一次切镜 ${(a.metrics.firstCutMs / 1000).toFixed(1)} 秒`,
          `段落：${a.timeline.join(' / ')}`,
          '引导：结尾限时赠品促单（出处：参考片 0:03.5 起、搜索结果 3）',
        ].join('\n'),
      }
    }
    if (/你是「文案」/.test(users)) {
      if (!results.length) return { tool: { name: 'editor__copywrite', args: { product: '扫地机器人', style: 'talk', seconds: 30, count: 1, context: users.slice(users.indexOf('结构卡'), users.indexOf('结构卡') + 600) } } }
      return { content: `口播 1 版：${results[0].scripts[0].text}` }
    }
    return { content: '简报：导演找了 3 条参考并拆完片，文案按结构卡写好 1 版口播。' }
  }
  const server = createServer((req, res) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => {
      const body = JSON.parse(b || '{}')
      const users = (body.messages ?? []).filter((m: any) => m.role === 'user').map((m: any) => textOf(m.content)).join('\n')
      seen.push({ who: /你是「爆款导演」/.test(users) ? 'director' : /你是「文案」/.test(users) ? 'writer' : 'butler', tools: (body.tools ?? []).map((t: any) => t.function?.name) })
      const d = decide(body)
      const message = d.tool
        ? { role: 'assistant', content: '', tool_calls: [{ id: `call_${seen.length}`, type: 'function', function: { name: d.tool.name, arguments: JSON.stringify(d.tool.args) } }] }
        : { role: 'assistant', content: d.content }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'fake', choices: [{ index: 0, message, finish_reason: d.tool ? 'tool_calls' : 'stop' }], usage: { total_tokens: 2 } }))
    })
  })
  return {
    seen,
    start: () => new Promise<string>((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`))),
    stop: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) }),
  }
}

class MemoryStore implements TaskStore {
  tasks = new Map<string, Task>()
  async list() { return [...this.tasks.values()].map((t) => structuredClone(t)) }
  async save(t: Task) { this.tasks.set(t.id, structuredClone(t)) }
}

test('爆款导演端到端：经理拆解 → 导演搜索 + 拆片 → 文案写口播 → 简报', { skip: !hasFfmpeg && '没有 ffmpeg', timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'director-e2e-'))
  const sample = makeSample(root)
  const cloud = await startCloud()
  const model = fakeModel(sample)
  const baseURL = await model.start()
  const copyPrompts: string[] = []
  const ctx: PluginContext = {
    dataDir: join(root, 'data'),
    settings: { ffmpegPath: FFMPEG, ffprobePath: ffprobeFrom(FFMPEG) },
    log: () => {},
    progress: () => {},
    cloudFetch: (path, init = {}) => {
      const headers = new Headers(init.headers)
      headers.set('authorization', `Bearer ${cloud.token}`)
      return fetch(cloud.url + path, { ...init, headers })
    },
    cloud: async () => { throw new Error('应走 cloudFetch') },
    llm: async (_feature, req) => {
      copyPrompts.push(req.messages.map((m) => m.content).join('\n'))
      return { provider: '假模型', model: 'fake', content: JSON.stringify({ scripts: [{ title: '三十秒扫完客厅', hook: '扫地机还在绕圈？', body: '这台激光导航三十秒扫完客厅，猫毛一次吸干净，自动集尘一个月不用倒。', cta: '今晚下单送滤网，点左下角！' }] }) }
    },
  }
  const tools: ToolDefinition[] = [...editorPlugin.tools, ...webPlugin.tools, ...analyzePlugin.tools]
  try {
    // 与 apps/desktop/src/main/office.ts 相同的接法
    const employees = buildEmployees()
    const router = new CostRouter({ settings: () => ctx.settings })
    const gate = new ApprovalGate()
    const guard = new SessionGuard()
    const activity = new ToolActivity()
    let svc!: TaskService
    const sink = activity.sink((sid, ev) => svc.onAgentEvent(sid, ev as any))
    const hostGate: ToolGate = guard.wrap({ check: (req, opts) => gate.check({ tool: req.tool, input: req.input, sessionId: req.sessionId, callId: req.callId, route: router.route(req.tool.name) }, opts) })
    const direct = new DirectAdapter(ctx, () => ({ provider: new OpenAICompatProvider({ baseUrl: baseURL }), model: 'fake' }), 8)
    direct.gate = hostGate
    const toolResults: { tool: string; output: any }[] = []
    const engine = new DirectOfficeEngine(direct, () => tools, {
      onEvent: (sid, ev) => {
        if (ev.type === 'tool_result') toolResults.push({ tool: (ev as any).name, output: (ev as any).output })
        sink(sid, ev)
      },
      guard,
    })
    svc = new TaskService({ engine, store: new MemoryStore(), gate, router, employees })
    const events: OfficeEvent[] = []
    let done!: () => void
    const finished = new Promise<void>((r) => (done = r))
    svc.onEvent((ev) => {
      events.push(ev)
      if (ev.type === 'approval.requested' && !ev.auto) {
        const a = ev.approval
        setTimeout(() => void (a.kind === 'quote' ? svc.confirmQuote(a.taskId, true) : svc.resolveApproval(a.id, 'approve')), 5)
      }
      if (ev.type === 'brief.ready' || (ev.type === 'task.status' && (ev.status === 'failed' || ev.status === 'canceled'))) done()
    })
    await svc.init()
    const task = await svc.createTask({ goal: GOAL })
    await finished
    const final = (await svc.listTasks()).find((t) => t.id === task.id)!
    const reasons = events.filter((e) => e.type === 'task.status').map((e: any) => `${e.status}${e.reason ? ':' + e.reason : ''}`)
    assert.equal(final.status, 'done', reasons.join(' → '))

    // 拆解：导演（搜索 + 拆片）→ 文案 → 经理简报
    assert.deepEqual(final.steps.map((s) => [s.expert, s.tools]), [['director', ['web.search', 'analyze.video']], ['writer', ['editor.copywrite']], ['butler', []]])
    // 报价单：导演那步联网搜索写「云端 · 暂不计费」，拆片本机
    const q = final.quote!
    assert.equal(q.totalCredits, 0)
    assert.deepEqual(q.items.filter((i) => i.stepId === 's1').map((i) => [i.tool, i.route, i.note]), [['web.search', 'cloud', '云端 · 暂不计费'], ['analyze.video', 'local', '本机 · 不扣积分']])

    // 越权：导演会话只拿到自己的工具；模型硬要调 image.generate → Direct 报未知工具，没执行
    assert.deepEqual(model.seen.find((x) => x.who === 'director')!.tools.sort(), ['analyze__cut', 'analyze__fetchRef', 'analyze__frames', 'analyze__tiles', 'analyze__video', 'web__fetch', 'web__search'])
    assert.deepEqual(model.seen.find((x) => x.who === 'writer')!.tools, ['editor__copywrite'])
    const denied = toolResults.find((r) => r.tool === 'image.generate' || r.tool === 'image__generate')
    assert.match(String(denied?.output?.error ?? ''), /未知工具/)

    // 审批：web.search 不审批；analyze.video 传了 asr: true（云端识别扣积分）→ 审批一次
    const approvals = events.filter((e): e is Extract<OfficeEvent, { type: 'approval.requested' }> => e.type === 'approval.requested').map((e) => e.approval)
    assert.deepEqual(approvals.filter((a) => a.kind !== 'quote').map((a) => a.tool), ['analyze.video'])

    // 搜索与 ASR 都经过真 server：上游各被调一次；搜索单价 0 不扣积分，ASR 按分钟扣 1 次（6 秒 → 1 积分）
    assert.deepEqual(cloud.upstream.filter((p) => p === '/v1/tools/search'), ['/v1/tools/search'])
    assert.equal(cloud.upstream.filter((p) => p.includes('/auc/')).length, 1)
    assert.equal(await cloud.balance(), 19)

    // 拆片产物：structure.json 挂成导演那步的产出
    const analyzed = toolResults.find((r) => r.tool === 'analyze.video')!.output
    const structure = JSON.parse(readFileSync(analyzed.path, 'utf8'))
    assert.equal(structure.shots.length, 3)
    assert.equal(structure.transcript, '扫地机还在绕圈？这台三十秒扫完客厅。今晚下单送滤网！')
    const outs = (await svc.listTasks()).find((t) => t.id === task.id)!
    const directorText = events.filter((e): e is Extract<OfficeEvent, { type: 'step.output' }> => e.type === 'step.output' && e.stepId === 's1').map((e) => e.output)
    assert.ok(directorText.some((o) => o.kind === 'text' && /结构卡/.test(o.preview ?? '') && /https:\/\/v\.example\/robot-1/.test(o.preview ?? '')), JSON.stringify(directorText))
    // 文案拿到了导演的结构卡（stepPrompt 的「前面同事交来的」），copywrite 的 context 里带着它
    assert.match(copyPrompts[0] ?? '', /结构卡/)
    const writerText = events.filter((e): e is Extract<OfficeEvent, { type: 'step.output' }> => e.type === 'step.output' && e.stepId === 's2').map((e) => e.output.preview ?? '')
    assert.ok(writerText.some((t) => /扫地机还在绕圈？/.test(t)))
    const brief = events.find((e) => e.type === 'brief.ready') as Extract<OfficeEvent, { type: 'brief.ready' }>
    assert.equal(brief.brief.credits, 0)

    if (process.env.OFFICE_E2E_PRINT) {
      console.log('\n== 报价单 ==\n' + q.items.map((i) => `${i.stepId} ${i.tool} ${i.route} ×${i.calls} ${i.note}`).join('\n'))
      console.log('\n== 导演产出 ==\n' + directorText.map((o) => o.preview ?? o.name).join('\n---\n'))
      console.log('\n== 文案产出 ==\n' + writerText.join('\n'))
      console.log('\n== 简报 ==\n' + [brief.brief.title, ...brief.brief.lines, ...brief.brief.todo].join('\n'))
      console.log('\n== 审批 ==\n' + approvals.map((a) => `${a.kind} ${a.tool ?? ''}`).join('\n'))
      console.log('\n== 步骤 ==\n' + outs.steps.map((s) => `${s.id} ${s.expert} ${s.status}`).join('\n'))
    }
  } finally {
    await model.stop()
    await cloud.app.close()
  }
})

// TALENT-MARKET-PLAN §12.3 第 4 条 / §6.3：宿主按员工的硬校验属于 feat/office-roster，本分支不做；合并 roster 后去掉 todo
test('越权（宿主硬校验）：导演会话经宿主 gate 调 image.generate 应被拒绝', { todo: '依赖 feat/office-roster 的宿主硬校验' }, async () => {
  const router = new CostRouter({ settings: () => ({}) })
  const gate = new ApprovalGate()
  const image = { name: 'image.generate', description: '', parameters: { type: 'object' as const, properties: {} }, requiresApproval: true, run: async () => ({}) }
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 50)
  const verdict = await gate.check({ tool: image, input: {}, sessionId: 'office-director', callId: 'c1', route: router.route('image.generate') }, { signal: ac.signal }).catch((e) => ({ ok: false, error: String(e) }))
  assert.equal(verdict.ok, false)
  assert.match(String((verdict as any).error ?? ''), /不在.*工具|越权|不能使用/)
})
