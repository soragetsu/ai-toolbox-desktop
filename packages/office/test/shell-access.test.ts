/**
 * 命令行能力（默认关闭）：总开关只读、按任务开启与失效、提示卡去重、request_shell 改不了开关、提示卡归约。全部离线。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bindHandoffCaller, createRequestShellTool, EMPLOYEES, initialState, reduceAll, REQUEST_SHELL_TOOL, SHELL_DISABLED_CODE, SHELL_DISABLED_MESSAGE, ShellAccess,
  type OfficeEvent,
} from '../src/index'

function setup(global = false) {
  const events: OfficeEvent[] = []
  let changes = 0
  const ctx: Record<string, { taskId: string; employeeId: string }> = {
    'office-editor': { taskId: 'task-1', employeeId: 'editor' },
    'office-writer': { taskId: 'task-2', employeeId: 'writer' },
  }
  const g = { on: global }
  const access = new ShellAccess({ global: () => g.on, lookup: (sid) => ctx[sid], emit: (ev) => events.push(ev), onChange: () => changes++, now: () => 1 })
  return { access, events, g, ctx, changes: () => changes }
}

test('ShellAccess：总开关默认关 → 拒绝并带 shell_disabled 与明确的中文说明，提示卡每个任务只发一张', () => {
  const { access, events } = setup()
  const a = access.check('office-editor', 'ffprobe a.mp4')
  assert.equal(a.ok, false)
  assert.equal((a as any).code, SHELL_DISABLED_CODE)
  assert.ok((a as any).error.startsWith(SHELL_DISABLED_MESSAGE))
  assert.match((a as any).error, /不要尝试绕过/)
  // 同一任务再被拦、再 request_shell：不再发卡
  access.check('office-editor', 'ffprobe b.mp4')
  access.request('office-editor', '读时长')
  const cards = events.filter((e) => e.type === 'shell.request')
  assert.equal(cards.length, 1)
  assert.deepEqual(cards[0], { type: 'shell.request', at: 1, taskId: 'task-1', employeeId: 'editor', purpose: '执行下面这条命令（已拦下，没有执行）', command: 'ffprobe a.mp4' })
  // 另一个任务各自一张
  access.request('office-writer', '跑一下脚本')
  assert.equal(events.filter((e) => e.type === 'shell.request').length, 2)
  assert.equal(access.pending().length, 2)
  // 没有任务上下文：拒绝，不发卡
  assert.equal(access.check('toolbox-abc', 'dir').ok, false)
  assert.equal(events.filter((e) => e.type === 'shell.request').length, 2)
})

test('ShellAccess：仅本任务开启只对这个任务生效，任务结束即失效（去重记录一起清掉）', () => {
  const { access, events, changes } = setup()
  access.check('office-editor', 'dir')
  assert.equal(access.exposed(), false)
  access.resolve('task-1', 'task')
  assert.equal(changes(), 1, '授予后通知宿主更新 dsh patch')
  assert.equal(access.exposed(), true)
  assert.deepEqual(access.check('office-editor', 'dir'), { ok: true })
  assert.equal(access.check('office-writer', 'dir').ok, false, '别的任务仍然没开')
  assert.deepEqual(events.filter((e) => e.type === 'shell.resolved').map((e: any) => [e.taskId, e.choice]), [['task-1', 'task']])
  access.endTask('task-1')
  assert.equal(changes(), 2)
  assert.equal(access.exposed(), false)
  assert.equal(access.check('office-editor', 'dir').ok, false)
  // 结束后同一个 taskId 再被拦：重新发卡（新的一轮）
  assert.equal(events.filter((e) => e.type === 'shell.request' && e.taskId === 'task-1').length, 2)
})

test('ShellAccess：不开启 → 本任务不再发卡，给模型的说明改成「老板已选择不开启」', () => {
  const { access, events } = setup()
  access.request('office-editor', '读时长')
  access.resolve('task-1', 'deny')
  const r = access.check('office-editor', 'dir') as any
  assert.equal(r.ok, false)
  assert.equal(r.code, SHELL_DISABLED_CODE)
  assert.match(r.error, /老板已选择本任务不开启/)
  assert.equal(events.filter((e) => e.type === 'shell.request').length, 1)
  assert.equal(access.pending().length, 0)
})

test('ShellAccess：一直开启只收卡，总开关只能由宿主改；宿主改开后所有卡按 always 收起', () => {
  const { access, events, g } = setup()
  access.request('office-editor', 'a')
  access.request('office-writer', 'b')
  access.resolve('task-1', 'always')
  assert.equal(access.enabledFor('task-1'), false, 'resolve(always) 自己改不了总开关')
  assert.equal(access.check('office-editor', 'dir').ok, false)
  g.on = true // 宿主（主进程专用 IPC）改总开关
  access.globalChanged()
  assert.deepEqual(events.filter((e) => e.type === 'shell.resolved').map((e: any) => [e.taskId, e.choice]), [['task-1', 'always'], ['task-2', 'always']])
  assert.deepEqual(access.check('office-writer', 'dir'), { ok: true })
  assert.equal(access.exposed(), true)
  assert.throws(() => access.resolve('task-1', 'yes' as any), /未知的选择/)
})

test('request_shell：只能申请，入参写什么都改不了开关或授予；没有宿主上下文直接说明', async () => {
  const { access, events, g } = setup()
  const tool = createRequestShellTool(() => access)
  assert.equal(tool.name, REQUEST_SHELL_TOOL)
  const input = { purpose: '读素材时长', enable: true, choice: 'always', global: true, taskId: 'task-1', 'creative.shell': true }
  bindHandoffCaller(input, 'office-editor')
  const out = (await tool.run(input, {} as any)) as any
  assert.equal(out.ok, true)
  assert.match(out.message, /命令行能力未开启/)
  assert.equal(g.on, false)
  assert.equal(access.enabledFor('task-1'), false)
  assert.equal(access.exposed(), false)
  assert.equal(events.filter((e) => e.type === 'shell.request').length, 1)
  assert.equal(typeof (access as any).setGlobal, 'undefined')
  // 没绑定会话（非办公室调用）
  assert.match(((await tool.run({ purpose: 'x' }, {} as any)) as any).message, /只能在办公室任务里/)
  // 开启后：告诉模型可能要等本步结束才加载命令工具
  access.resolve('task-1', 'task')
  const again = { purpose: 'x' }
  bindHandoffCaller(again, 'office-editor')
  assert.match(((await tool.run(again, {} as any)) as any).message, /已对本任务开启/)
})

test('提示卡归约：shell.request 进 shellPrompts，shell.resolved 或任务结束时移除', () => {
  const s0 = initialState(EMPLOYEES)
  const req: OfficeEvent = { type: 'shell.request', at: 5, taskId: 't1', employeeId: 'editor', purpose: '读时长' }
  const s1 = reduceAll(s0, [req])
  assert.deepEqual(s1.shellPrompts, { t1: { taskId: 't1', employeeId: 'editor', purpose: '读时长', at: 5 } })
  assert.deepEqual(reduceAll(s1, [{ type: 'shell.resolved', at: 6, taskId: 't1', choice: 'deny' }]).shellPrompts, {})
  assert.deepEqual(reduceAll(s1, [{ type: 'task.status', at: 6, taskId: 't1', status: 'done' }]).shellPrompts, {})
  assert.deepEqual(reduceAll(s1, [{ type: 'task.status', at: 6, taskId: 't1', status: 'running' }]).shellPrompts, s1.shellPrompts)
})

test('ShellAccess：只对进行中的任务接受提示卡选择，过期的授予被忽略、不残留', () => {
  const events: OfficeEvent[] = []
  let changes = 0
  const running = new Set(['task-1'])
  const access = new ShellAccess({ global: () => false, lookup: () => undefined, emit: (ev) => events.push(ev), onChange: () => changes++, isRunning: (id) => running.has(id), now: () => 1 })
  assert.equal(access.resolve('task-gone', 'task'), false)
  assert.equal(access.taskEnabled('task-gone'), false)
  assert.equal(access.exposed(), false)
  assert.equal(changes, 0)
  assert.equal(access.resolve('task-gone', 'deny'), false)
  assert.equal(access.resolve('task-1', 'task'), true)
  assert.equal(access.taskEnabled('task-1'), true)
  // 任务结束后再点（过期卡）：不会重新授予
  access.endTask('task-1'); running.delete('task-1')
  assert.equal(access.resolve('task-1', 'task'), false)
  assert.equal(access.exposed(), false)
})
