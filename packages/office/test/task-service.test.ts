/**
 * TaskService：状态机、拆解 → 报价 → 并行 → 重试 → 简报、审批阻塞、取消、重启恢复、文件持久化。全部离线（假引擎）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApprovalGate, EMPLOYEES, pendingApprovals, TaskService, canTransition, initialState, reduceAll, sanitizeEmployee, taskSessionIdOf, type OfficeEngine, type OfficeEvent, type Task, type TaskStore } from '../src/index'
import { FileTaskStore } from '../src/node'

class MemStore implements TaskStore {
  data = new Map<string, Task>()
  async list() { return [...this.data.values()].map((t) => JSON.parse(JSON.stringify(t))) }
  async save(t: Task) { this.data.set(t.id, JSON.parse(JSON.stringify(t))) }
}

const PLAN = '```json\n' + JSON.stringify({
  title: '护手霜种草',
  steps: [
    { id: 's1', title: '写 3 版口播', expert: 'writer', tools: ['editor.copywrite'], calls: 3 },
    { id: 's2', title: '生成 3 张封面', expert: 'painter', tools: ['image.generate'], calls: 3 },
    { id: 's3', title: '配音出片', expert: 'editor', tools: ['editor.tts', 'editor.batchMix'], needs: ['s1', 's2'] },
  ],
}) + '\n```'

type Handler = (req: Parameters<OfficeEngine['prompt']>[0]) => Promise<{ text: string }>
function setup(handler: Handler, store: TaskStore = new MemStore()) {
  const ended: string[] = []
  const prompts: { sessionId: string; text: string }[] = []
  const engine: OfficeEngine = {
    prompt: (req) => { prompts.push({ sessionId: req.sessionId, text: req.text }); return handler(req) },
    endSession: async (sid) => { ended.push(sid) },
  }
  const events: OfficeEvent[] = []
  const svc = new TaskService({ engine, store, gate: new ApprovalGate(), employees: EMPLOYEES })
  svc.onEvent((e) => events.push(e))
  return { svc, events, ended, prompts, store }
}
const until = async (fn: () => boolean, ms = 2000) => {
  const t0 = Date.now()
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('等待超时'); await new Promise((r) => setTimeout(r, 2)) }
}
const statusOf = (svc: TaskService, id: string) => svc.getTask(id)!.status

test('状态机：合法 / 非法转换', () => {
  assert.ok(canTransition('draft', 'quoted'))
  assert.ok(canTransition('running', 'waiting_approval') && canTransition('waiting_approval', 'running'))
  assert.ok(canTransition('failed', 'running'))
  assert.ok(!canTransition('done', 'running'))
  assert.ok(!canTransition('canceled', 'running'))
  assert.ok(!canTransition('draft', 'done'))
  assert.ok(!canTransition('quoted', 'done'))
})

test('完整流程：拆解 → 报价确认 → 两员工并行 → 一步失败自动重试 → 完成并出简报', async () => {
  let live = 0, maxLive = 0, editorFails = 1
  const { svc, events, prompts } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: '好的，拆解如下：\n' + PLAN }
    live++; maxLive = Math.max(maxLive, live)
    await new Promise((r) => setTimeout(r, 15))
    live--
    if (req.employee.id === 'editor' && editorFails-- > 0) throw new Error('ffmpeg 退出码 1')
    return { text: `${req.employee.name}完成了` }
  })
  const t = await svc.createTask({ goal: '山茶花护手霜种草' })
  assert.equal(t.status, 'draft')
  await until(() => statusOf(svc, t.id) === 'quoted' && svc.gate.pending(t.id).length === 1)
  const q = svc.getTask(t.id)!.quote!
  assert.equal(q.totalCredits, 0)
  assert.equal(svc.gate.pending(t.id)[0].kind, 'quote')
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const done = svc.getTask(t.id)!
  assert.equal(done.status, 'done')
  assert.deepEqual(done.steps.map((s) => s.status), ['done', 'done', 'done'])
  assert.equal(done.steps[2].retries, 1)
  assert.equal(maxLive, 2, '文案和画师并行')
  assert.ok(events.some((e) => e.type === 'step.retry' && e.stepId === 's3'))
  assert.ok(events.some((e) => e.type === 'handoff' && e.from === 'writer' && e.to === 'editor'))
  assert.ok(events.some((e) => e.type === 'brief.ready'))
  // 人设只在每个会话的第一条提示里
  const editorPrompts = prompts.filter((p) => p.sessionId === taskSessionIdOf('editor', t.id))
  assert.equal(editorPrompts.length, 2)
  assert.ok(editorPrompts[0].text.startsWith('你是「剪辑师」'))
  assert.ok(!editorPrompts[1].text.startsWith('你是'))
  // 事件流归约后的状态与 TaskService 一致
  const s = reduceAll(initialState(EMPLOYEES), events)
  assert.equal(s.tasks[t.id].status, 'done')
  assert.deepEqual(s.tasks[t.id].steps.map((x) => x.status), ['done', 'done', 'done'])
  assert.ok(Object.values(s.employees).every((e) => e.status === 'idle'))
})

test('工具审批只阻塞一个员工：画师等审批时文案照常完成；批准后继续；计费记到步骤上', async () => {
  let svcRef!: TaskService
  const { svc, events } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'painter') {
      const r = await svcRef.gate.check({ tool: { name: 'image.generate', requiresApproval: true }, input: { n: 3 }, sessionId: req.sessionId, callId: 'c1', route: 'cloud' })
      if (!r.ok) throw new Error(r.error)
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'image.generate', input: { n: 3 } })
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'image.generate', output: { ok: 1 } })
    }
    return { text: 'ok' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await until(() => svc.gate.pending(t.id).some((a) => a.tool === 'image.generate'))
  const mid = svc.getTask(t.id)!
  assert.equal(mid.status, 'waiting_approval')
  assert.equal(mid.steps[1].status, 'waiting_approval')
  await until(() => svc.getTask(t.id)!.steps[0].status === 'done')
  assert.equal(svc.getTask(t.id)!.steps[2].status, 'pending')
  const s = reduceAll(initialState(EMPLOYEES), events)
  assert.equal(s.employees.painter.status, 'waiting')
  const ap = svc.gate.pending(t.id)[0]
  await svc.resolveApproval(ap.id, 'approve')
  await svc.settled(t.id)
  await new Promise((r) => setTimeout(r, 5))
  const fin = svc.getTask(t.id)!
  assert.equal(fin.status, 'done')
  assert.equal(fin.steps[1].spent.cloudCalls, 1)
  assert.equal(fin.spent.credits, 0)
  assert.ok(events.some((e) => e.type === 'spend' && e.tool === 'image.generate' && e.credits === 0))
  assert.ok(events.some((e) => e.type === 'log' && e.entry.kind === 'tool'))
})

test('assignTo 直达：跳过管家拆解，报价审批仍保留，指定员工收到本机文件上下文', async () => {
  // 点名员工做完第一棒后，管家会给一次「还有没有后续」的续拆（这里回答已完成）
  const { svc, prompts } = setup(async (req) => ({
    text: req.employee.id === 'butler' ? '```json\n{"steps":[]}\n```' : '导演已完成',
  }))
  const t = await svc.createTask({
    goal: '@爆款导演 复刻这条参考片',
    assignTo: 'director',
    files: [{ path: 'D:\\素材\\reference.mp4', name: 'reference.mp4', kind: 'video' }],
    workDir: 'D:\\项目\\爆款复刻',
  })
  await until(() => statusOf(svc, t.id) === 'quoted' && svc.gate.pending(t.id).length === 1)
  const quoted = svc.getTask(t.id)!
  assert.equal(quoted.assignTo, 'director')
  assert.equal(quoted.workDir, 'D:\\项目\\爆款复刻')
  assert.deepEqual(quoted.steps.map((s) => s.expert), ['director'])
  assert.equal(prompts.length, 0, '报价前不调用管家模型拆解')
  assert.equal(svc.gate.pending(t.id)[0].kind, 'quote')
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'done')
  assert.deepEqual(prompts.map((p) => p.sessionId), [taskSessionIdOf('director', t.id), taskSessionIdOf('butler', t.id)])
  assert.match(prompts[0].text, /老板附带的本机文件/)
  assert.match(prompts[0].text, /reference\.mp4/)
  assert.match(prompts[0].text, /D:\\素材\\reference\.mp4/)
  assert.match(prompts[0].text, /视频可用于拆片 \/ 复刻/)
  assert.match(prompts[0].text, /本任务的项目文件夹：D:\\项目\\爆款复刻/)
  assert.match(prompts[0].text, /素材、成片等产出优先保存到这里/)
  assert.match(prompts[0].text, /outDir 且你未明确指定时，默认传入此路径/)
  assert.match(prompts[1].text, /接着往下拆/)
  assert.equal(prompts.filter((p) => p.sessionId === taskSessionIdOf('butler', t.id)).length, 1)
})

test('连续任务轮换员工会话，同一任务内的员工与管家各自使用稳定会话', async () => {
  const { svc, prompts } = setup(async (req) => ({ text: req.employee.id === 'butler' ? '```json\n{"steps":[]}\n```' : 'ok' }))
  const run = async (goal: string) => {
    const t = await svc.createTask({ goal, assignTo: 'writer' })
    await until(() => svc.gate.pending(t.id).length === 1)
    await svc.confirmQuote(t.id, true)
    await svc.settled(t.id)
    assert.equal(statusOf(svc, t.id), 'done')
    return t
  }
  const a = await run('任务 A')
  const b = await run('任务 B')
  const workerSessions = prompts.filter((p) => p.sessionId.startsWith('office-writer@')).map((p) => p.sessionId)
  assert.deepEqual(workerSessions, [taskSessionIdOf('writer', a.id), taskSessionIdOf('writer', b.id)])
  assert.notEqual(a.id, b.id)
  assert.notEqual(workerSessions[0], workerSessions[1])
  assert.ok(prompts.some((p) => p.sessionId === taskSessionIdOf('butler', a.id)))
  assert.ok(prompts.some((p) => p.sessionId === taskSessionIdOf('butler', b.id)))
})

test('files 进入普通拆解任务的每个执行步骤提示', async () => {
  const { svc, prompts } = setup(async (req) => ({ text: req.employee.id === 'butler' ? PLAN : 'ok' }))
  const t = await svc.createTask({ goal: '根据资料做种草视频', files: [{ path: '/tmp/brief.pdf', name: 'brief.pdf', kind: 'file' }] })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const workers = prompts.filter((p) => p.sessionId !== taskSessionIdOf('butler', t.id))
  assert.equal(workers.length, 3)
  for (const prompt of workers) {
    assert.match(prompt.text, /老板附带的本机文件/)
    assert.match(prompt.text, /brief\.pdf/)
    assert.match(prompt.text, /路径：\/tmp\/brief\.pdf/)
  }
})

test('assignTo 校验员工存在，不创建无效任务', async () => {
  const { svc } = setup(async () => ({ text: 'ok' }))
  await assert.rejects(svc.createTask({ goal: 'x', assignTo: 'nobody' }), /没有这位员工/)
  assert.deepEqual(await svc.listTasks(), [])
})

test('删除自建员工不影响已创建任务的报价与执行', async () => {
  const { svc, events, prompts } = setup(async (req) => ({
    text: req.employee.id === 'butler' ? '```json\n{"steps":[]}\n```' : '复核完成',
  }))
  const custom = sanitizeEmployee({ id: 'cust-check1', name: '复核员', role: '核查', duty: '核查事实', tools: [] }, EMPLOYEES)
  svc.updateEmployees([...EMPLOYEES, custom])
  const t = await svc.createTask({ goal: '核查资料', assignTo: custom.id })
  await until(() => svc.gate.pending(t.id).length === 1)
  svc.updateEmployees(EMPLOYEES)
  assert.equal((await svc.employees()).some((e) => e.id === custom.id), false)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'done')
  assert.ok(events.some((e) => e.type === 'employees.changed'))
  assert.ok(prompts.some((p) => p.sessionId === taskSessionIdOf(custom.id, t.id)))
})

test('报价拒绝 = 任务取消，没有员工开工', async () => {
  const { svc, prompts } = setup(async () => ({ text: PLAN }))
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, false)
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'canceled')
  assert.equal(svc.getTask(t.id)!.reason, '老板取消报价')
  assert.equal(prompts.length, 1)
})

test('重试 2 次仍失败 → failed；继续 → 从失败步骤重跑，已完成的步骤不重跑', async () => {
  let painterOk = false
  const calls: Record<string, number> = {}
  const { svc, prompts } = setup(async (req) => {
    calls[req.employee.id] = (calls[req.employee.id] ?? 0) + 1
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'painter' && !painterOk) throw new Error('grsai 超时')
    return { text: 'ok' }
  })
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const f = svc.getTask(t.id)!
  assert.equal(f.status, 'failed')
  assert.match(f.reason!, /第 2 步失败：grsai 超时/)
  assert.equal(calls.painter, 3)
  assert.equal(f.steps[0].status, 'done')
  assert.equal(f.steps[2].status, 'pending')
  await assert.rejects(svc.resumeTask('nope'))
  painterOk = true
  await svc.resumeTask(t.id)
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'done')
  assert.equal(calls.writer, 1)
  assert.equal(calls.painter, 4)
  const painterSessions = prompts.filter((p) => p.sessionId.includes('@') && p.sessionId.startsWith('office-painter@')).map((p) => p.sessionId)
  assert.deepEqual(painterSessions, Array(4).fill(taskSessionIdOf('painter', t.id)), '自动重试与同 taskId 继续复用同一会话')
  await assert.rejects(svc.resumeTask(t.id), /只有失败的任务/)
})

test('取消：结束在跑的员工会话，拒绝待批项，任务 canceled', async () => {
  let svcRef!: TaskService
  const { svc, ended } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'painter') {
      const r = await svcRef.gate.check({ tool: { name: 'image.generate', requiresApproval: true }, input: {}, sessionId: req.sessionId, route: 'cloud' })
      return { text: r.ok ? 'ok' : r.error }
    }
    return new Promise((_, rej) => req.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.cancelTask(t.id)
  await svc.settled(t.id)
  const c = svc.getTask(t.id)!
  assert.equal(c.status, 'canceled')
  assert.ok(c.steps.every((s) => s.status === 'canceled' || s.status === 'done'))
  assert.equal(svc.gate.pending(t.id).length, 0)
  assert.ok(ended.includes(taskSessionIdOf('writer', t.id)) && ended.includes(taskSessionIdOf('painter', t.id)))
})

test('取消 waiting_approval 的任务：任务 canceled，状态里 pendingApprovals 为空（取消不走审批）', async () => {
  let svcRef!: TaskService
  const { svc, events } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'painter') {
      const r = await svcRef.gate.check({ tool: { name: 'image.generate', requiresApproval: true }, input: {}, sessionId: req.sessionId, route: 'cloud' })
      return { text: r.ok ? 'ok' : r.error }
    }
    return new Promise((_, rej) => req.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await until(() => svc.getTask(t.id)!.status === 'waiting_approval' && svc.gate.pending(t.id).length === 1)
  assert.equal(pendingApprovals(reduceAll(initialState(EMPLOYEES), events, EMPLOYEES)).filter((a) => a.taskId === t.id).length, 1, '取消前确有一条待批')
  const before = events.length
  await svc.cancelTask(t.id)
  await svc.settled(t.id)
  assert.equal(svc.getTask(t.id)!.status, 'canceled')
  assert.equal(pendingApprovals(reduceAll(initialState(EMPLOYEES), events, EMPLOYEES)).filter((a) => a.taskId === t.id).length, 0)
  assert.ok(!events.slice(before).some((e) => e.type === 'approval.requested'), '取消本身不产生新的审批请求')
})

test('改派：pending 的步骤可以改派，已开始的不行', async () => {
  const { svc, events } = setup(async (req) => ({ text: req.employee.id === 'butler' ? PLAN : 'ok' }))
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.assignStep({ taskId: t.id, stepId: 's1', employeeId: 'director' })
  assert.equal(svc.getTask(t.id)!.steps[0].expert, 'director')
  assert.ok(events.some((e) => e.type === 'step.assigned' && e.from === 'writer' && e.to === 'director'))
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  await assert.rejects(svc.assignStep({ taskId: t.id, stepId: 's1', employeeId: 'writer' }))
})

test('拆解输出不合法：重试 2 次后任务 failed', async () => {
  const { svc } = setup(async () => ({ text: '我不会输出 JSON' }))
  const t = await svc.createTask({ goal: 'x' })
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'failed')
  assert.match(svc.getTask(t.id)!.reason!, /拆解失败/)
})

test('重启恢复：未完成任务标 failed「应用重启」，在跑的步骤标失败；继续后从该步重跑（文件持久化）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-'))
  try {
    const store = new FileTaskStore(dir)
    // 第一次启动：跑到画师卡在审批时“崩溃”
    let svcRef!: TaskService
    const a = setup(async (req) => {
      if (req.employee.id === 'butler') return { text: PLAN }
      if (req.employee.id === 'painter') { await svcRef.gate.check({ tool: { name: 'image.generate', requiresApproval: true }, input: {}, sessionId: req.sessionId, route: 'cloud' }); return { text: 'ok' } }
      return { text: 'ok' }
    }, store)
    svcRef = a.svc
    const t = await a.svc.createTask({ goal: 'x' })
    await until(() => a.svc.gate.pending(t.id).length === 1)
    await a.svc.confirmQuote(t.id, true)
    await until(() => a.svc.gate.pending(t.id).length === 1 && a.svc.getTask(t.id)!.steps[0].status === 'done')
    await new Promise((r) => setTimeout(r, 20))
    const files = await readdir(join(dir, 'office', 'tasks'))
    assert.deepEqual(files, [t.id + '.json'], '只有正式文件，没有残留的临时文件')
    assert.equal(JSON.parse(await readFile(join(dir, 'office', 'tasks', files[0]), 'utf8')).status, 'waiting_approval')

    // 第二次启动
    const b = setup(async () => ({ text: 'ok' }), new FileTaskStore(dir))
    await b.svc.init()
    const r = b.svc.getTask(t.id)!
    assert.equal(r.status, 'failed')
    assert.equal(r.reason, '应用重启')
    assert.equal(r.steps[1].status, 'failed')
    assert.equal(r.steps[0].status, 'done')
    assert.ok(b.events.some((e) => e.type === 'task.snapshot'))
    await b.svc.resumeTask(t.id)
    await b.svc.settled(t.id)
    assert.equal(b.svc.getTask(t.id)!.status, 'done')
    assert.deepEqual(b.prompts.map((p) => p.sessionId), [taskSessionIdOf('painter', t.id), taskSessionIdOf('editor', t.id)])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('工具连续失败 → 步骤与任务失败、原因可见；继续后重跑成功，空汇报补兜底文案', async () => {
  let svcRef!: TaskService
  let fail = true
  const { svc, events } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'writer' && fail) {
      // 第一次带 error 标记，第二次只有构建记录的 outcome: failed（两条都要算失败）
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'clone.build', input: {} })
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.build', output: 'base 失败：没有主视觉素材：请给 assets、base 或 clips', error: true })
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'clone.build', input: {} })
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.build', output: JSON.stringify({ outcome: 'failed', error: 'base 失败：没有主视觉素材：请给 assets、base 或 clips', artifacts: { log: 'build.log' } }) })
      return { text: '我试过了' }
    }
    if (req.employee.id === 'writer') {
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.build', output: { outcome: 'complete' } })
      return { text: '' }
    }
    return { text: 'ok' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)

  const f = svc.getTask(t.id)!
  assert.equal(f.status, 'failed', '工具连续失败不能当完成')
  assert.equal(f.steps[0].status, 'failed')
  assert.match(f.steps[0].error!, /工具连续失败 2 次：clone.build/)
  assert.match(f.steps[0].error!, /没有主视觉素材/)
  assert.match(f.reason!, /第 1 步失败：工具连续失败 2 次/)
  assert.equal(f.steps[2].status, 'pending', '失败后不再往下派')
  assert.ok(events.some((e) => e.type === 'step.failed' && e.stepId === 's1' && /工具连续失败/.test(e.error)))

  fail = false
  await svc.resumeTask(t.id)
  await svc.settled(t.id)
  const done = svc.getTask(t.id)!
  assert.equal(done.status, 'done')
  assert.deepEqual(done.steps.map((s) => s.status), ['done', 'done', 'done'])
  assert.equal(done.steps[0].summary, '本步没有文字汇报，产出 0 件')
  assert.equal(done.steps[0].error, null)
})

test('单个工具失败但随后成功 → 步骤照常完成', async () => {
  let svcRef!: TaskService
  const { svc } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'writer') {
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.build', output: '临时失败', error: true })
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.build', output: { outcome: 'complete' } })
    }
    return { text: '做完了' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const done = svc.getTask(t.id)!
  assert.equal(done.status, 'done')
  assert.equal(done.steps[0].status, 'done')
  assert.equal(done.steps[0].summary, '做完了')
})

test('同一工具连续 3 次失败且输入没变 → 立即结束该步、不再重试，错误带最后一次提示', async () => {
  let svcRef!: TaskService
  const { svc, events, ended, prompts } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'writer') {
      for (let k = 0; k < 3; k++) {
        // 只是键顺序不同：归一后仍算同一输入
        svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'clone.voice', input: k % 2 ? { project: 'p', taskId: 't1' } : { taskId: 't1', project: 'p' } })
        svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.voice', output: '克隆配音失败：模板不能用：标记 m1 的槽位「」不存在（未调用付费接口）', error: true })
      }
      return { text: '我再检查一下' }
    }
    return { text: 'ok' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)

  const f = svc.getTask(t.id)!
  assert.equal(f.status, 'failed')
  assert.equal(f.steps[0].status, 'failed')
  assert.match(f.steps[0].error!, /工具 clone\.voice 连续 3 次失败且输入没有实质变化/)
  assert.match(f.steps[0].error!, /标记 m1 的槽位「」不存在/, '错误里带最后一次可行动提示')
  assert.match(f.reason!, /第 1 步失败/)
  assert.equal(events.filter((e) => e.type === 'step.retry' && e.stepId === 's1').length, 0, '刹车后不再重试')
  assert.equal(prompts.filter((p) => p.sessionId === taskSessionIdOf('writer', t.id)).length, 1, '不再让 agent 空转第二回合')
  assert.ok(ended.includes(taskSessionIdOf('writer', t.id)), '触发刹车时立即结束会话')
  assert.equal(f.steps[0].summary, undefined, '不能当完成')

  // 刹车结束了会话：继续后新会话的第一条提示要重新带上人设
  await svc.resumeTask(t.id)
  await until(() => prompts.filter((p) => p.sessionId === taskSessionIdOf('writer', t.id)).length === 2)
  const again = prompts.filter((p) => p.sessionId === taskSessionIdOf('writer', t.id))[1]
  assert.ok(again.text.startsWith('你是'), '刹车后重开的会话要重新注入人设')
})

test('同一工具失败但输入有变化 → 不触发刹车，按原策略重试', async () => {
  let svcRef!: TaskService
  let writerCalls = 0
  const { svc, prompts } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'writer') {
      writerCalls++
      if (writerCalls === 1) {
        for (const [i, input] of [{ taskId: 't1' }, { taskId: 't2' }, { taskId: 't3' }].entries()) {
          svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'clone.voice', input })
          svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.voice', output: `参数 ${i} 失败（未调用付费接口）`, error: true })
        }
        return { text: '我先试了三种参数' }
      }
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.voice', output: { ok: true } })
      return { text: '这次成了' }
    }
    return { text: 'ok' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)

  const done = svc.getTask(t.id)!
  assert.equal(done.status, 'done')
  assert.equal(done.steps[0].status, 'done')
  assert.equal(done.steps[0].summary, '这次成了')
  assert.equal(prompts.filter((p) => p.sessionId === taskSessionIdOf('writer', t.id)).length, 2, '失败一次后按原策略重试')
  assert.ok(!done.steps[0].error)
})

test('工具只失败一次、之后模型直接收尾 → 步骤仍失败（不能假装做完）', async () => {
  let svcRef!: TaskService
  const { svc, events } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'writer') {
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'clone.build', input: {} })
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.build', output: 'base 失败：没有主视觉素材：请给 assets、base 或 clips', error: true })
    }
    return { text: '我试过了' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const f = svc.getTask(t.id)!
  assert.equal(f.status, 'failed')
  assert.equal(f.steps[0].status, 'failed')
  assert.match(f.steps[0].error!, /^工具失败：clone\.build：base 失败/)
  assert.match(f.reason!, /第 1 步失败：工具失败/)
  assert.equal(events.filter((e) => e.type === 'step.retry').length, 2, '按既有策略重试 2 次')
})

// ── 付费工具失败不自动重试（SPEC Q13）：上面两条 clone.voice 用例的失败带「未调用付费接口」（输入校验没过、没扣费），仍按 #83 的 3 次刹车处理 ──

test('付费工具失败（没有未扣费标记）→ 立即停止该步、不重试、不让 agent 再提交，错误说明可能已扣费', async () => {
  let svcRef!: TaskService
  let painterCalls = 0
  const { svc, events, ended, prompts } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'painter') {
      painterCalls++
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'clone.assets', input: { project: 'p' } })
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.assets', output: 'main/main 生成失败：云端错误 502: bad gateway', error: true })
      return { text: '生成失败了，我再试一次' }
    }
    return { text: 'ok' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const f = svc.getTask(t.id)!
  assert.equal(f.status, 'failed')
  assert.equal(f.steps[1].status, 'failed')
  assert.match(f.steps[1].error!, /付费工具 复刻素材（clone\.assets）失败，可能已产生费用/)
  assert.match(f.steps[1].error!, /不自动重试/)
  assert.match(f.steps[1].error!, /云端错误 502/)
  assert.equal(painterCalls, 1, '整步不自动重试')
  assert.equal(events.filter((e) => e.type === 'step.retry' && e.stepId === 's2').length, 0)
  assert.ok(events.some((e) => e.type === 'step.failed' && e.stepId === 's2' && e.willRetry === false))
  assert.ok(ended.includes(taskSessionIdOf('painter', t.id)), '第一次付费失败就结束会话')
  assert.equal(prompts.filter((p) => p.sessionId === taskSessionIdOf('painter', t.id)).length, 1)
  assert.equal(svc.isPaidTool('clone.assets'), true)
  assert.equal(svc.isPaidTool('clone.build'), false)
})

test('付费工具失败后「同类都批准」失效：继续时重新提交要老板再批一次', async () => {
  let svcRef!: TaskService
  let fail = true
  const { svc, prompts } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'painter') {
      const r = await svcRef.gate.check({ tool: { name: 'clone.assets', requiresApproval: true }, input: {}, sessionId: req.sessionId, callId: 'c1', route: 'cloud' })
      if (!r.ok) throw new Error(r.error)
      svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'clone.assets', input: {} })
      svcRef.onAgentEvent(req.sessionId, fail
        ? { type: 'tool_result', name: 'clone.assets', output: '轮询超时', error: true }
        : { type: 'tool_result', name: 'clone.assets', output: { ok: 1 } })
    }
    return { text: 'ok' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await until(() => svc.gate.pending(t.id).some((a) => a.tool === 'clone.assets'))
  await svc.resolveApproval(svc.gate.pending(t.id)[0].id, 'approve_same_kind')
  await svc.settled(t.id)
  assert.equal(svc.getTask(t.id)!.status, 'failed')
  assert.equal(svc.gate.approvalTools.has('clone.assets'), true)

  fail = false
  await svc.resumeTask(t.id)
  // 之前点过「同类都批准」，但失败后不能自动放行重提：必须再出一张待批卡
  await until(() => svc.gate.pending(t.id).some((a) => a.tool === 'clone.assets'))
  await svc.resolveApproval(svc.gate.pending(t.id)[0].id, 'approve')
  await svc.settled(t.id)
  assert.equal(svc.getTask(t.id)!.status, 'done')
  // 付费失败时结束了会话：继续后新会话的第一条提示要重新带上人设
  const painter = prompts.filter((p) => p.sessionId === taskSessionIdOf('painter', t.id))
  assert.equal(painter.length, 2)
  assert.ok(painter[1].text.startsWith('你是'), '付费失败后重开的会话要重新注入人设')
})

test('非付费工具失败仍按原策略整步重试（付费判定不影响本机工具）', async () => {
  let svcRef!: TaskService
  let editorCalls = 0
  const { svc } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'editor') {
      editorCalls++
      if (editorCalls === 1) {
        svcRef.onAgentEvent(req.sessionId, { type: 'tool_call', name: 'clone.build', input: {} })
        svcRef.onAgentEvent(req.sessionId, { type: 'tool_result', name: 'clone.build', output: 'FFmpeg 失败', error: true })
        return { text: '失败了' }
      }
    }
    return { text: 'ok' }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: 'x' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  assert.equal(svc.getTask(t.id)!.status, 'done')
  assert.equal(editorCalls, 2)
})

function setupFree(handler: Handler) {
  const events: OfficeEvent[] = []
  const engine: OfficeEngine = { prompt: (req) => handler(req), endSession: async () => {} }
  const svc = new TaskService({ engine, store: new MemStore(), gate: new ApprovalGate(), employees: EMPLOYEES, freeMode: () => true })
  svc.onEvent((e) => events.push(e))
  return { svc, events }
}
const quoteAsks = (events: OfficeEvent[]) => events.filter((e) => e.type === 'approval.requested' && e.approval.kind === 'quote').length

test('免费模式：新建任务不产生 quote 审批，draft 直接 running，仍保留 quote 与 task.quoted', async () => {
  const { svc, events } = setupFree(async (req) => (req.employee.id === 'butler' ? { text: PLAN } : { text: `${req.employee.name}完成` }))
  const t = await svc.createTask({ goal: '山茶花护手霜种草' })
  await svc.settled(t.id)
  const done = svc.getTask(t.id)!
  assert.equal(done.status, 'done')
  assert.ok(done.quote, '报价仍保留')
  assert.equal(quoteAsks(events), 0)
  assert.ok(events.some((e) => e.type === 'task.quoted'))
  const sts = events.filter((e) => e.type === 'task.status').map((e) => (e as { status: string }).status)
  assert.ok(!sts.includes('quoted'), '跳过 quoted')
})

test('免费模式：步骤已重建的失败任务点继续，不再问报价', async () => {
  let fail = true
  const { svc, events } = setupFree(async (req) => {
    if (req.employee.id === 'butler') return { text: PLAN }
    if (req.employee.id === 'painter' && fail) throw new Error('boom')
    return { text: 'ok' }
  })
  const t = await svc.createTask({ goal: 'x' })
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'failed')
  fail = false
  // 模拟「报价阶段被打断」：步骤全部 pending（resumeTask 的重问分支）
  const task = svc.getTask(t.id)!
  for (const s of task.steps) { s.status = 'pending'; s.error = null }
  await svc.resumeTask(t.id)
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'done')
  assert.equal(quoteAsks(events), 0)
})
