/**
 * 接力（E1 修正）：点名任务第一棒做完后由管家续拆、员工 handoff_to 主动交接、续拆上限、取消与报价暂停。
 * 全部离线：假引擎按会话回答，续拆 / 交接走真实的 TaskService 状态机与 ApprovalGate。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ApprovalGate, EMPLOYEES, TaskService, bindHandoffCaller, createHandoffTool, taskSessionIdOf,
  type Employee, type OfficeEngine, type OfficeEvent, type Task, type TaskStore,
} from '../src/index'

class MemStore implements TaskStore {
  data = new Map<string, Task>()
  async list() { return [...this.data.values()].map((t) => JSON.parse(JSON.stringify(t))) }
  async save(t: Task) { this.data.set(t.id, JSON.parse(JSON.stringify(t))) }
}

const until = async (fn: () => boolean, ms = 2000) => {
  const t0 = Date.now()
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('等待超时'); await new Promise((r) => setTimeout(r, 2)) }
}
const statusOf = (svc: TaskService, id: string) => svc.getTask(id)!.status
const EMPTY = '```json\n{"steps":[]}\n```'
const json = (v: unknown) => '```json\n' + JSON.stringify(v) + '\n```'

/** 点名导演复刻：文案改写 → 配音 → 出片 */
const RELAY_PLAN = json({
  steps: [
    { id: 'c1', title: '按模板改写口播文案', expert: 'writer', tools: ['clone.script'], needs: ['s1'], brief: '保留 {reveal} 标记', calls: 1 },
    { id: 'c2', title: '按槽位配音', expert: 'editor', tools: ['clone.voice'], needs: ['c1'], calls: 1 },
    { id: 'c3', title: '合成成片', expert: 'editor', tools: ['clone.build'], needs: ['c2'], calls: 1 },
  ],
})

function setup(handler: (req: Parameters<OfficeEngine['prompt']>[0]) => Promise<{ text: string }>, opts: { maxContinuations?: number; maxRelays?: number } = {}) {
  const prompts: { sessionId: string; text: string }[] = []
  const engine: OfficeEngine = {
    prompt: (req) => { prompts.push({ sessionId: req.sessionId, text: req.text }); return handler(req) },
    endSession: async () => {},
  }
  const events: OfficeEvent[] = []
  const svc = new TaskService({ engine, store: new MemStore(), gate: new ApprovalGate(), employees: EMPLOYEES, maxContinuations: opts.maxContinuations, maxRelays: opts.maxRelays })
  svc.onEvent((e) => events.push(e))
  return { svc, events, prompts }
}

test('点名任务：第一棒完成后管家续拆，付费步骤先报价，确认后接力到出片', async () => {
  let rounds = 0
  const { svc, events, prompts } = setup(async (req) => {
    if (req.employee.id === 'butler') {
      if (/最后确认一次/.test(req.text)) return { text: EMPTY }
      rounds++
      return { text: rounds === 1 ? RELAY_PLAN : EMPTY }
    }
    if (req.employee.id === 'director') return { text: '拆片 + 模板完成：structure.json / template.json 已存到项目文件夹。' }
    return { text: `${req.employee.name}完成` }
  })
  const t = await svc.createTask({ goal: '复刻这条参考片的动效，重新拟文案', assignTo: 'director', files: [{ path: 'D:\\素材\\reference.mp4', name: 'reference.mp4', kind: 'video' }] })
  await until(() => svc.gate.pending(t.id).length === 1)
  assert.equal(svc.getTask(t.id)!.steps.length, 1, '点名只排第一棒')
  await svc.confirmQuote(t.id, true)

  // 第一棒做完 → 管家续拆 → 追加的步骤要先报价，报价确认前不开工
  await until(() => svc.gate.pending(t.id).some((a) => a.kind === 'quote'))
  const mid = svc.getTask(t.id)!
  assert.equal(mid.status, 'waiting_approval')
  assert.equal(mid.steps.length, 1, '报价确认前不追加步骤')
  assert.match(mid.steps[0].summary ?? '', /拆片 \+ 模板完成/)
  assert.equal(prompts.some((p) => p.sessionId === taskSessionIdOf('writer', t.id)), false, '没确认前文案不开工')
  assert.ok(events.some((e) => e.type === 'step.done' && e.stepId === 's1' && /拆片/.test(e.summary ?? '')))

  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const done = svc.getTask(t.id)!
  assert.equal(done.status, 'done')
  assert.deepEqual(done.steps.map((s) => s.expert), ['director', 'writer', 'editor', 'editor'])
  assert.deepEqual(done.steps.map((s) => s.status), ['done', 'done', 'done', 'done'])
  assert.equal(done.continuations, 1)
  assert.ok(events.some((e) => e.type === 'task.continued' && e.steps.length === 4))
  assert.equal(done.steps[1].summary, '文案完成')

  // 续拆提示带上了第一棒的汇报；后续步骤的提示带上一棒的汇报
  const cont = prompts.find((p) => p.sessionId === taskSessionIdOf('butler', t.id))!
  assert.match(cont.text, /接着往下拆/)
  assert.match(cont.text, /拆片 \+ 模板完成/)
  const writer = prompts.find((p) => p.sessionId === taskSessionIdOf('writer', t.id))!
  assert.match(writer.text, /汇报：拆片 \+ 模板完成/)
  const editor = prompts.find((p) => p.sessionId === taskSessionIdOf('editor', t.id))!
  assert.match(editor.text, /汇报：文案完成/)
  assert.equal(new Set(prompts.map((p) => p.sessionId)).size, 4, '四位员工各自一个任务会话，续拆不新增会话')
})

test('续拆上限：管家还想排活时任务以「需老板确认」结束，点继续才再来一轮', async () => {
  let calls = 0
  const { svc, events } = setup(async (req) => {
    if (req.employee.id === 'butler') {
      calls++
      return { text: json({ steps: [{ id: `c${calls}`, title: `续做第 ${calls} 批`, expert: 'writer', tools: ['editor.copywrite'], needs: [], calls: 1 }] }) }
    }
    if (req.employee.id === 'director') return { text: '第一棒完成' }
    return { text: 'ok' }
  }, { maxContinuations: 1 })
  const t = await svc.createTask({ goal: '复刻', assignTo: 'director' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await until(() => svc.gate.pending(t.id).some((a) => a.kind === 'quote'))
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const fin = svc.getTask(t.id)!
  assert.equal(fin.status, 'failed')
  assert.match(fin.reason!, /需老板确认/)
  assert.match(fin.reason!, /续拆 1 轮/)
  assert.equal(calls, 2, '一轮追加 + 一次「还有没有活」的确认')
  assert.equal(fin.steps.length, 2, '超过上限的步骤不再追加')
  assert.equal(fin.continuations, 1)
  assert.ok(events.some((e) => e.type === 'say' && /确认后点「继续」/.test(e.text)))
})

test('员工 handoff_to：不能交给自己；交给剪辑师后按指示追加步骤并接着做', async () => {
  const planner = { id: 's1', title: '写口播文案', expert: 'writer', tools: ['editor.copywrite'], needs: [] }
  let svcRef!: TaskService
  const { svc, events, prompts } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: json({ steps: [planner] }) }
    if (req.employee.id === 'writer' && !events.some((e) => e.type === 'handoff')) {
      const tool = createHandoffTool({ employees: () => EMPLOYEES, handoff: (sid, to, reason) => svcRef.handoff(sid, to, reason) })
      const self = { to: 'writer', reason: '试试交给自己' }
      bindHandoffCaller(self, req.sessionId)
      const bad = await tool.run(self, {} as never)
      assert.equal((bad as { ok: boolean }).ok, false)
      assert.match((bad as { error: string }).error, /不能把工作交给自己/)
      const unknown = await svcRef.handoff(req.sessionId, 'nobody', '交给不存在的人')
      assert.equal(unknown.ok, false)
      assert.match(unknown.error ?? '', /没有这位同事/)
      const next = { to: 'editor', reason: '文案好了，按槽位配音出片' }
      bindHandoffCaller(next, req.sessionId)
      const ok = await tool.run(next, {} as never)
      assert.equal((ok as { ok: boolean }).ok, true)
    }
    return { text: `${req.employee.name}完成` }
  })
  svcRef = svc
  const t = await svc.createTask({ goal: '写一条口播并出片' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await until(() => svc.gate.pending(t.id).some((a) => a.kind === 'quote'))
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  const fin = svc.getTask(t.id)!
  assert.equal(fin.status, 'done')
  assert.deepEqual(fin.steps.map((s) => s.expert), ['writer', 'editor'])
  assert.equal(fin.steps[1].needs[0], 's1')
  assert.match(fin.steps[1].title, /剪辑师接手/)
  assert.equal(fin.relays, 1)
  assert.ok(events.some((e) => e.type === 'handoff' && e.from === 'writer' && e.to === 'editor' && /配音出片/.test(e.what)))
  assert.ok(events.some((e) => e.type === 'task.continued' && e.steps.length === 2))
  assert.ok(prompts.some((p) => p.sessionId === taskSessionIdOf('editor', t.id)))
})

test('取消：续拆报价等确认时取消，任务不再追加步骤、员工也不再开工', async () => {
  let rounds = 0
  const { svc, prompts } = setup(async (req) => {
    if (req.employee.id === 'butler') {
      rounds++
      return { text: rounds === 1 ? RELAY_PLAN : EMPTY }
    }
    return { text: 'ok' }
  })
  const t = await svc.createTask({ goal: '复刻', assignTo: 'director' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await until(() => svc.gate.pending(t.id).some((a) => a.kind === 'quote'))
  await svc.cancelTask(t.id)
  await svc.settled(t.id)
  const fin = svc.getTask(t.id)!
  assert.equal(fin.status, 'canceled')
  assert.equal(fin.steps.length, 1, '取消后不再追加步骤')
  assert.equal(rounds, 1, '取消后不再续拆')
  assert.equal(prompts.some((p) => p.sessionId === taskSessionIdOf('writer', t.id)), false)
  assert.equal(svc.gate.pending(t.id).length, 0)
})

test('续拆报价被拒绝：停在当前进度（failed 说明原因），点继续可再来一轮', async () => {
  const { svc } = setup(async (req) => {
    if (req.employee.id === 'butler') return { text: /- c1「/.test(req.text) ? EMPTY : RELAY_PLAN }
    if (req.employee.id === 'director') return { text: '第一棒完成' }
    return { text: 'ok' }
  })
  const t = await svc.createTask({ goal: '复刻', assignTo: 'director' })
  await until(() => svc.gate.pending(t.id).length === 1)
  await svc.confirmQuote(t.id, true)
  await until(() => svc.gate.pending(t.id).some((a) => a.kind === 'quote'))
  await svc.confirmQuote(t.id, false)
  await svc.settled(t.id)
  const paused = svc.getTask(t.id)!
  assert.equal(paused.status, 'failed')
  assert.match(paused.reason!, /没确认后续报价/)
  assert.equal(paused.steps.length, 1)
  assert.equal(paused.continuations, undefined)

  // 继续：预算重置，重新续拆并再问一次报价，确认后做完
  await svc.resumeTask(t.id)
  await until(() => svc.gate.pending(t.id).some((a) => a.kind === 'quote'))
  assert.equal(svc.getTask(t.id)!.status, 'waiting_approval')
  await svc.confirmQuote(t.id, true)
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'done')
  assert.equal(svc.getTask(t.id)!.steps.length, 4)
})

test('任务结束（没在跑步骤）的会话不能再交接', async () => {
  const { svc } = setup(async (req) => ({ text: req.employee.id === 'butler' ? EMPTY : 'ok' }))
  const t = await svc.createTask({ goal: 'x', assignTo: 'writer' })
  await until(() => svc.gate.pending(t.id).length === 1)
  // 报价阶段还没开工：这个会话不在任何正在做的步骤上
  const r = await svc.handoff(taskSessionIdOf('writer', t.id), 'editor', '接着配音')
  assert.equal(r.ok, false)
  assert.match(r.error ?? '', /交接只在办公室任务里可用/)
  await svc.confirmQuote(t.id, false)
  await svc.settled(t.id)
  assert.equal(statusOf(svc, t.id), 'canceled')
})
