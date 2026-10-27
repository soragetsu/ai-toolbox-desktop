/** ApprovalGate：单次批准 / 同类都批准 / 拒绝 / 只阻塞一个员工 / 撤销，离线运行 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ApprovalGate, approvalKindOf, type OfficeEvent } from '../src/index'

const tool = { name: 'image.generate', description: '生图', requiresApproval: true }
function setup() {
  const events: OfficeEvent[] = []
  const gate = new ApprovalGate({
    emit: (e) => events.push(e),
    lookup: (sid) => ({ 'office-painter': { taskId: 't1', stepId: 's4', employeeId: 'painter' }, 'office-editor': { taskId: 't1', stepId: 's6', employeeId: 'editor' } } as any)[sid],
  })
  const requested = () => events.filter((e): e is Extract<OfficeEvent, { type: 'approval.requested' }> => e.type === 'approval.requested')
  return { gate, events, requested }
}
const tick = () => new Promise((r) => setImmediate(r))

test('不需要审批的工具、非办公室会话直接放行', async () => {
  const { gate, events } = setup()
  assert.deepEqual(await gate.check({ tool: { name: 'editor.probe' }, input: {}, sessionId: 'office-painter', route: 'local' }), { ok: true })
  assert.deepEqual(await gate.check({ tool: { name: 'x', requiresApproval: (i: any) => i.n > 1 }, input: { n: 1 }, sessionId: 'office-painter', route: 'cloud' }), { ok: true })
  assert.deepEqual(await gate.check({ tool, input: {}, sessionId: 'expert-chat-1', route: 'cloud' }), { ok: true })
  assert.equal(events.length, 0)
})

test('单次批准：发 approval.requested，批准后放行，下一次仍要问', async () => {
  const { gate, requested } = setup()
  const p = gate.check({ tool, input: {}, sessionId: 'office-painter', callId: 'c1', route: 'cloud' })
  await tick()
  const a = requested()[0].approval
  assert.equal(a.employeeId, 'painter'); assert.equal(a.taskId, 't1'); assert.equal(a.kind, 'credits'); assert.equal(a.callId, 'c1'); assert.equal(a.credits, 0)
  gate.resolve(a.id, 'approve')
  assert.deepEqual(await p, { ok: true })
  const p2 = gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' })
  await tick()
  assert.equal(gate.pending().length, 1)
  gate.resolve(gate.pending()[0].id, 'approve')
  await p2
})

test('本任务内同类都批准：同任务同工具自动通过；clearTask 后失效', async () => {
  const { gate, requested } = setup()
  const p = gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' })
  await tick()
  gate.resolve(requested()[0].approval.id, 'approve_same_kind')
  await p
  assert.deepEqual(await gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' }), { ok: true })
  assert.equal(requested()[1].auto, true)
  gate.clearTask('t1')
  const p3 = gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' })
  await tick()
  assert.equal(gate.pending().length, 1)
  gate.clearTask('t1')
  assert.equal((await p3).ok, false)
})

test('拒绝：返回「老板拒绝：…」错误；对外发送类工具 kind=external', async () => {
  const { gate, requested } = setup()
  const p = gate.check({ tool: { name: 'douyin.draftUpload', requiresApproval: true }, input: {}, sessionId: 'office-editor', route: 'local' })
  await tick()
  assert.equal(requested()[0].approval.kind, 'external')
  gate.resolve(requested()[0].approval.id, 'reject')
  const r = await p
  assert.equal(r.ok, false)
  assert.match((r as any).error, /^老板拒绝：/)
})

test('只阻塞这一个员工：画师等审批时剪辑师的审批可以先批完', async () => {
  const { gate, requested } = setup()
  let painterDone = false
  const p1 = gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' }).then((r) => { painterDone = true; return r })
  const p2 = gate.check({ tool: { name: 'editor.asr', requiresApproval: true }, input: {}, sessionId: 'office-editor', route: 'cloud' })
  await tick()
  gate.resolve(requested().find((e) => e.approval.employeeId === 'editor')!.approval.id, 'approve')
  assert.deepEqual(await p2, { ok: true })
  assert.equal(painterDone, false)
  gate.resolve(requested().find((e) => e.approval.employeeId === 'painter')!.approval.id, 'approve')
  await p1
  assert.equal(painterDone, true)
})

test('signal 中止时撤掉待批项', async () => {
  const { gate, events } = setup()
  const ac = new AbortController()
  const p = gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' }, { signal: ac.signal })
  await tick()
  ac.abort()
  assert.equal((await p).ok, false)
  assert.equal(gate.pending().length, 0)
  assert.ok(events.some((e) => e.type === 'approval.resolved' && e.decision === 'reject'))
})

test('approvalKindOf：抖音取片（analyze.fetchRef）按对外请求审批，其余拆片工具不算对外', () => {
  assert.equal(approvalKindOf('analyze.fetchRef'), 'external')
  assert.equal(approvalKindOf('analyze.video'), 'credits')
})

test('revokeSameKind：付费工具失败后撤掉它的「同类都批准」，其它工具不受影响；approvalTools 记下需审批的工具', async () => {
  const { gate, requested } = setup()
  const other = { name: 'clone.voice', requiresApproval: true }
  const p1 = gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' })
  await tick()
  gate.resolve(requested()[0].approval.id, 'approve_same_kind')
  await p1
  const p2 = gate.check({ tool: other, input: {}, sessionId: 'office-painter', route: 'cloud' })
  await tick()
  gate.resolve(gate.pending()[0].id, 'approve_same_kind')
  await p2
  assert.deepEqual(await gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' }), { ok: true }, '同类已批准时自动通过')
  gate.revokeSameKind('t1', tool.name)
  const p3 = gate.check({ tool, input: {}, sessionId: 'office-painter', route: 'cloud' })
  await tick()
  assert.equal(gate.pending().length, 1, '撤销后要重新审批')
  gate.resolve(gate.pending()[0].id, 'approve')
  await p3
  assert.deepEqual(await gate.check({ tool: other, input: {}, sessionId: 'office-painter', route: 'cloud' }), { ok: true }, '别的工具仍按同类批准')
  assert.ok(gate.approvalTools.has('image.generate') && gate.approvalTools.has('clone.voice'))
  assert.ok(!gate.approvalTools.has('editor.probe'))
})

test('命令审批（dsh.shell）：审批单带完整命令 / 目录 / 脚本，batch=false，「同类都批准」不放行后续命令', async () => {
  const { gate, requested } = setup()
  const shell = { name: 'dsh.shell', description: '执行命令', requiresApproval: true }
  const command = 'Get-ChildItem\n' + 'x'.repeat(3000)
  const input = { command, cwd: 'C:\ws\t1', files: [{ path: 'run.ps1', content: 'Write-Output 1' }] }
  const p = gate.check({ tool: shell, input, sessionId: 'office-editor', route: 'local' })
  await tick()
  const a = requested()[0].approval
  assert.equal(a.batch, false)
  assert.equal(a.kind, 'external')
  assert.deepEqual(a.shell, input, '完整命令原样带给界面，不截断')
  gate.resolve(a.id, 'approve_same_kind')
  assert.deepEqual(await p, { ok: true })
  const p2 = gate.check({ tool: shell, input: { command: 'echo 2', cwd: 'C:\ws\t1' }, sessionId: 'office-editor', route: 'local' })
  await tick()
  assert.equal(gate.pending().length, 1, '下一条命令仍要老板单独批')
  assert.notEqual(requested()[1].auto, true)
  gate.resolve(gate.pending()[0].id, 'reject')
  assert.equal((await p2).ok, false)
  // 直接走 request() 想带 batch:true 也不行
  const p3 = gate.request({ taskId: 't1', employeeId: 'editor', kind: 'external', cls: 'dsh.shell', tool: 'dsh.shell', batch: true, blockAll: false, title: 'x', credits: 0 })
  await tick()
  assert.equal(gate.pending()[0].batch, false)
  gate.resolve(gate.pending()[0].id, 'approve_same_kind')
  await p3
  const p4 = gate.request({ taskId: 't1', employeeId: 'editor', kind: 'external', cls: 'dsh.shell', tool: 'dsh.shell', batch: true, blockAll: false, title: 'x', credits: 0 })
  await tick()
  assert.equal(gate.pending().length, 1)
  gate.clearTask('t1')
  await p4
})

test('命令审批（dsh.shell）：没有完整命令、不在办公室任务里一律拒绝', async () => {
  const { gate, events } = setup()
  const shell = { name: 'dsh.shell', requiresApproval: true }
  assert.equal((await gate.check({ tool: shell, input: { command: 'echo' }, sessionId: 'office-editor', route: 'local' })).ok, false, '缺 cwd')
  assert.equal((await gate.check({ tool: shell, input: {}, sessionId: 'office-editor', route: 'local' })).ok, false)
  assert.equal((await gate.check({ tool: shell, input: { command: 'echo', cwd: '/w' }, sessionId: 'expert-chat-1', route: 'local' })).ok, false)
  assert.equal(events.length, 0)
})

test('完全权限模式：全部审批放行（含命令行与对外发送），且不记入 approvalTools', async () => {
  const events: OfficeEvent[] = []
  const gate = new ApprovalGate({
    emit: (e) => events.push(e),
    lookup: () => ({ taskId: 't1', stepId: 's1', employeeId: 'editor' }),
    fullAccess: () => true,
  })
  // 扣积分类
  assert.deepEqual(await gate.check({ tool, input: {}, sessionId: 'office-editor', route: 'cloud' }), { ok: true })
  // 对外发送类
  assert.deepEqual(await gate.check({ tool: { name: 'douyin.reply', description: '回复', requiresApproval: true }, input: {}, sessionId: 'office-editor', route: 'cloud' }), { ok: true })
  // 命令行类（本来永远要逐条审）
  assert.deepEqual(await gate.check({ tool: { name: 'dsh.shell', description: '命令', requiresApproval: true }, input: { command: 'dir', cwd: 'C:\\' }, sessionId: 'office-editor', route: 'local' }), { ok: true })
  assert.equal(gate.pending().length, 0, '一张审批卡都没发')
  assert.equal(gate.approvalTools.size, 0, '没有把工具记成付费工具（失败按普通工具处理）')
  assert.equal(events.length, 0)
})

test('完全权限模式关闭时，命令行与对外发送仍然要审批', async () => {
  const gate = new ApprovalGate({ lookup: () => ({ taskId: 't1', stepId: 's1', employeeId: 'editor' }), fullAccess: () => false })
  void gate.check({ tool: { name: 'dsh.shell', description: '命令', requiresApproval: true }, input: { command: 'dir', cwd: 'C:\\' }, sessionId: 'office-editor', route: 'local' })
  await tick()
  assert.equal(gate.pending().length, 1)
})
