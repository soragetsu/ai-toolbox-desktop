/**
 * reduce() 跑原型同款脚本（demo-script）后的最终状态，离线运行：pnpm --filter @toolbox/office test
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPLOYEES, cuesFor, flattenDemo, initialState, reduce, type ApprovalDecision, type OfficeEvent } from '../src/index'

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v) }
  return o
}

test('原型脚本全部批准：任务完成，8 步 done，失败重试 1 次，调用次数和产出对得上，积分为 0', () => {
  const { state, ended, events } = flattenDemo()
  assert.ok(ended)
  const t = state.tasks.t1
  assert.equal(t.status, 'done')
  assert.deepEqual(t.steps.map((s) => s.status), Array(8).fill('done'))
  assert.equal(t.steps.find((s) => s.id === 's6')!.retries, 1)
  assert.deepEqual(state.today, { credits: 0, ownCalls: 9, cloudCalls: 8, outputs: 8 })
  assert.deepEqual(t.spent, { credits: 0, ownCalls: 9, cloudCalls: 8 })
  assert.equal(t.outputs.length, 8)
  for (const e of Object.values(state.employees)) { assert.equal(e.status, 'idle', e.id); assert.equal(e.pending, 0, e.id) }
  const aps = state.inbox.filter((x) => x.type === 'approval')
  assert.deepEqual(aps.map((a) => a.id), ['A0', 'A1', 'A31', 'A32', 'A33', 'A4'])
  assert.ok(aps.every((a) => a.state === 'approved'))
  assert.ok(state.inbox.some((x) => x.type === 'report'))
  assert.equal(state.briefs.t1.title, '任务完成 · 简报')
  assert.ok(events.some((e) => e.type === 'step.retry'))
})

test('原型脚本：文案和画师并行工作（同时都是 working）', () => {
  const { events } = flattenDemo()
  let s = initialState(EMPLOYEES), both = false
  for (const ev of events) {
    s = reduce(s, ev)
    if (s.employees.writer.status === 'working' && s.employees.painter.status === 'working') both = true
  }
  assert.ok(both)
})

test('报价拒绝：任务取消，只有拆解一步，没有其他员工开工', () => {
  const { state, ended } = flattenDemo((a) => (a.kind === 'quote' ? 'reject' : 'approve'))
  assert.ok(ended)
  const t = state.tasks.t1
  assert.equal(t.status, 'canceled')
  assert.equal(t.reason, '老板取消报价')
  assert.deepEqual(t.steps.filter((s) => s.status !== 'pending').map((s) => s.id), ['s1'])
  assert.equal(state.briefs.t1.title, '任务已取消')
  assert.equal(state.employees.director.logs.length, 0)
})

test('字幕选「本任务内同类都批准」：后两条自动通过，不再停下', () => {
  const { state } = flattenDemo((a): ApprovalDecision => (a.cls === 'editor.asr' ? 'approve_same_kind' : 'approve'))
  const asr = state.inbox.filter((x) => x.type === 'approval' && x.cls === 'editor.asr')
  assert.equal(asr.length, 3)
  assert.deepEqual(asr.map((a) => a.type === 'approval' && !!a.auto), [false, true, true])
  assert.equal(state.tasks.t1.status, 'done')
})

test('拒绝生图走素材库分支；拒绝上传则 s7 skipped，任务仍完成', () => {
  const { state } = flattenDemo((a) => (a.id === 'A1' || a.id === 'A4' ? 'reject' : 'approve'))
  const t = state.tasks.t1
  assert.equal(t.steps.find((s) => s.id === 's4')!.note, '改用素材库图')
  assert.equal(t.steps.find((s) => s.id === 's7')!.status, 'skipped')
  assert.equal(t.status, 'done')
  assert.ok(state.briefs.t1.todo.some((x) => x.includes('上传到抖音草稿箱')))
})

test('reduce 是纯函数：不改入参，无变化时返回原引用，有变化时 ver+1', () => {
  const { events } = flattenDemo()
  let s = deepFreeze(initialState(EMPLOYEES))
  for (const ev of events) {
    const next = reduce(s, deepFreeze(ev))
    if (next !== s) assert.equal(next.ver, s.ver + 1)
    s = deepFreeze(next)
  }
  const noop: OfficeEvent = { type: 'step.done', at: 0, taskId: 'nope', stepId: 'x' }
  assert.equal(reduce(s, noop), s)
})

test('审批让员工排队等候：同一员工两项待批显示「2 项待批」，批完回到 working', () => {
  let s = initialState(EMPLOYEES)
  const ap = (id: string) => ({ id, taskId: 't', employeeId: 'painter', kind: 'credits' as const, cls: 'image.generate', batch: true, blockAll: false, title: '生图', credits: 0, createdAt: 0 })
  s = reduce(s, { type: 'employee.status', at: 0, employeeId: 'painter', status: 'working', activity: '生成封面', stepId: 's4', taskId: 't' })
  s = reduce(s, { type: 'approval.requested', at: 1, approval: ap('a') })
  s = reduce(s, { type: 'approval.requested', at: 2, approval: ap('b') })
  assert.equal(s.employees.painter.status, 'waiting')
  assert.equal(s.employees.painter.activity, '2 项待批')
  s = reduce(s, { type: 'approval.resolved', at: 3, approvalId: 'a', decision: 'approve' })
  assert.equal(s.employees.painter.status, 'waiting')
  s = reduce(s, { type: 'approval.resolved', at: 4, approvalId: 'b', decision: 'reject' })
  assert.equal(s.employees.painter.status, 'working')
  assert.equal(s.employees.painter.activity, '生成封面')
})

test('cuesFor：working → work（道具是员工图标），handoff / needApproval / deliver', () => {
  const { events } = flattenDemo()
  let s = initialState(EMPLOYEES)
  const cues = []
  for (const ev of events) { const n = reduce(s, ev); cues.push(...cuesFor(s, ev, n, EMPLOYEES)); s = n }
  assert.ok(cues.some((c) => c.do === 'work' && c.actor === 'painter' && c.prop === 'brush'))
  assert.ok(cues.some((c) => c.do === 'handoff' && c.actor === 'writer' && c.to === 'editor'))
  assert.equal(cues.filter((c) => c.do === 'needApproval').length, 6)
  assert.equal(cues.filter((c) => c.do === 'deliver').length, 8)
})
