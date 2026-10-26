/**
 * TaskService × 名单（TALENT-MARKET-PLAN §5）：经理只看在岗的人和实际可用的工具、派给停用 / 离职 / 缺工具的人被拒、
 * 名单变化结束离开者的会话、未完成步骤的检查、离职员工的步骤先改派再继续。全部离线（假引擎）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ApprovalGate, EMPLOYEES, TaskService, defaultRoster, fireInRoster, pauseInRoster, rosterEmployees, type OfficeEngine, type Task, type TaskStore } from '../src/index'

class MemStore implements TaskStore {
  data = new Map<string, Task>()
  async list() { return [...this.data.values()].map((t) => JSON.parse(JSON.stringify(t))) }
  async save(t: Task) { this.data.set(t.id, JSON.parse(JSON.stringify(t))) }
}
const plan = (steps: object[]) => '```json\n' + JSON.stringify({ title: 't', steps }) + '\n```'
const until = async (fn: () => boolean, ms = 2000) => {
  const t0 = Date.now()
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('等待超时'); await new Promise((r) => setTimeout(r, 2)) }
}
/** 没有 analyze.*、没有 douyin.draftUpload 的「老版本」 */
const REGISTERED = EMPLOYEES.flatMap((e) => e.tools).filter((t) => !t.startsWith('analyze.') && t !== 'douyin.draftUpload')

type Handler = (req: Parameters<OfficeEngine['prompt']>[0]) => Promise<{ text: string }>
function setup(handler: Handler, team = rosterEmployees(pauseInRoster(defaultRoster(), 'leads', true), { registered: REGISTERED })) {
  const ended: string[] = []
  const prompts: { sessionId: string; text: string }[] = []
  const engine: OfficeEngine = {
    prompt: (req) => { prompts.push({ sessionId: req.sessionId, text: req.text }); return handler(req) },
    endSession: async (sid) => { ended.push(sid) },
  }
  const svc = new TaskService({ engine, store: new MemStore(), gate: new ApprovalGate(), employees: team, registered: () => REGISTERED, maxContinuations: 0 })
  return { svc, ended, prompts }
}

test('经理只看到在岗的人，工具只列已注册的；派给缺工具的导演 → 拆解报错重试', async () => {
  let n = 0
  const { svc, prompts } = setup(async (req) => {
    if (req.employee.id !== 'butler') return { text: '完成' }
    n++
    return { text: plan([{ id: 's1', title: '拆片', expert: 'director', tools: ['analyze.video'] }]) }
  })
  const t = await svc.createTask({ goal: '找爆款' })
  await svc.settled(t.id)
  const first = prompts.find((p) => p.sessionId === 'office-butler')!.text
  assert.doesNotMatch(first, /- director/, '缺 analyze.video 的导演不在可派名单里')
  assert.doesNotMatch(first, /- leads/, '休假的获客专员不在可派名单里')
  assert.match(first, /- editor（剪辑师 · 配音 · 字幕 · 出片）工具：/)
  assert.doesNotMatch(first, /douyin\.draftUpload/, '没注册的工具不列给经理')
  assert.equal(n, 3, '派给不在岗的人 → 重试 2 次')
  const task = svc.getTask(t.id)!
  assert.equal(task.status, 'failed')
  assert.match(task.reason ?? '', /不在团队里/)
})

test('点名 / 改派 / 交接给休假或缺工具的人都被拒', async () => {
  const { svc } = setup(async (req) => (req.employee.id === 'butler'
    ? { text: plan([{ id: 's1', title: '写文案', expert: 'writer', tools: ['editor.copywrite'] }, { id: 's2', title: '配音', expert: 'editor', needs: ['s1'] }]) }
    : { text: '完成' }))
  await assert.rejects(svc.createTask({ goal: 'x', assignTo: 'leads' }), /休假中/)
  await assert.rejects(svc.createTask({ goal: 'x', assignTo: 'director' }), /缺少工具/)
  const t = await svc.createTask({ goal: '写文案配音' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await assert.rejects(svc.assignStep({ taskId: t.id, stepId: 's2', employeeId: 'leads' }), /休假中/)
  await assert.rejects(svc.assignStep({ taskId: t.id, stepId: 's2', employeeId: 'director' }), /缺少工具/)
  await svc.assignStep({ taskId: t.id, stepId: 's2', employeeId: 'painter' })
  assert.equal(svc.getTask(t.id)!.steps[1].expert, 'painter')
  await svc.cancelTask(t.id)
})

test('点名任务的步骤工具按已注册过滤', async () => {
  const { svc } = setup(async () => ({ text: '完成' }))
  const t = await svc.createTask({ goal: 'x', assignTo: 'editor' })
  await until(() => svc.gate.pending(t.id).length === 1)
  assert.ok(!svc.getTask(t.id)!.steps[0].tools.includes('douyin.draftUpload'))
  await svc.cancelTask(t.id)
})

test('openStepsOf：有未完成步骤的人能查出来；名单变化时离开 / 转休假的员工结束会话', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { svc, ended } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: plan([{ id: 's1', title: '写文案', expert: 'writer', tools: ['editor.copywrite'] }]) }
    await gate
    return { text: '完成' }
  })
  const t = await svc.createTask({ goal: '写文案' })
  await until(() => svc.gate.pending(t.id).length === 1)
  assert.deepEqual(svc.openStepsOf('writer'), [{ taskId: t.id, stepId: 's1' }])
  assert.deepEqual(svc.openStepsOf('painter'), [])
  await svc.confirmQuote(t.id, true)
  release()
  await svc.settled(t.id)
  assert.deepEqual(svc.openStepsOf('writer'), [])

  const roster = fireInRoster(pauseInRoster(defaultRoster(), 'painter', true), 'service', { name: '客服', role: '私信 · 售后' }, 1)
  ended.length = 0
  svc.updateEmployees(rosterEmployees(roster, { registered: REGISTERED }), roster.alumni)
  assert.deepEqual(ended.sort(), ['office-painter', 'office-service'])
  assert.equal(svc.currentTeam().some((e) => e.id === 'service'), false)
})

test('离职员工的失败步骤：继续时提示改派；改派后能继续', async () => {
  let fail = true
  const { svc } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: plan([{ id: 's1', title: '回私信', expert: 'service', tools: ['service.reply'] }]) }
    if (fail) throw new Error('模型超时')
    return { text: '完成' }
  })
  const t = await svc.createTask({ goal: '回私信' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  assert.equal(svc.getTask(t.id)!.status, 'failed')
  const roster = fireInRoster(defaultRoster(), 'service', { name: '客服', role: '私信 · 售后' }, 1)
  svc.updateEmployees(rosterEmployees(roster, { registered: REGISTERED }), roster.alumni)
  await assert.rejects(svc.resumeTask(t.id), /「客服」已离职，请先改派/)
  fail = false
  await svc.assignStep({ taskId: t.id, stepId: 's1', employeeId: 'writer' })
  await svc.resumeTask(t.id)
  // 只有一步且没开工：继续 = 重新确认报价
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  assert.equal(svc.getTask(t.id)!.status, 'done')
})

test('启动后历史任务里的离职员工用离职快照显示（不抛错）', async () => {
  const store = new MemStore()
  const old: Task = {
    id: 'task_old', title: '旧任务', goal: '旧任务', owner: 'butler', status: 'done', createdAt: 1, updatedAt: 1, outputs: [],
    spent: { credits: 0, ownCalls: 0, cloudCalls: 0 },
    steps: [{ id: 's1', title: '回私信', expert: 'service', tools: [], route: 'local', needs: [], status: 'done', progress: 100, note: '', error: null, retries: 0, outputs: [], spent: { credits: 0, ownCalls: 0, cloudCalls: 0 } }],
  }
  await store.save(old)
  const roster = fireInRoster(defaultRoster(), 'service', { name: '客服', role: '私信 · 售后' }, 1)
  const engine: OfficeEngine = { prompt: async () => ({ text: '完成' }), endSession: async () => {} }
  const svc = new TaskService({ engine, store, employees: rosterEmployees(roster), alumni: roster.alumni })
  await svc.init()
  await assert.rejects(svc.createTask({ goal: 'x', assignTo: 'service' }), /「客服」已离职/)
})
