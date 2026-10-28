import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CUSTOM_EMPLOYEE_PREFIX, EMPLOYEE_CAPABILITIES, EMPLOYEE_COLORS, EMPLOYEE_LIMITS, EMPLOYEE_PROPS, baseSessionIdOf, employeeBySession, hasCapability, isCustomEmployee, sanitizeCapabilities, mergeEmployees, newCustomEmployeeId, sanitizeEmployee, taskSessionIdOf, visibleEmployees } from '../src/employees'

const custom = (id = 'cust-copy01') => ({
  id, name: '复核员', role: '事实核查', duty: '检查事实与引用，不编造数据。', color: EMPLOYEE_COLORS[2], prop: 'glasses', tools: ['web.search', 'not.registered'], pro: true,
})

test('mergeEmployees 合并并校验自建员工，过滤未知工具并动态分配 desk', () => {
  const list = mergeEmployees([custom()], [], ['web.search'])
  assert.equal(list.length, 8)
  const e = list[7]
  assert.ok(isCustomEmployee(e))
  assert.deepEqual(e.tools, ['web.search'])
  assert.equal(e.desk, 7)
  assert.equal(e.sessionId, 'office-cust-copy01')
  assert.match(e.persona, /复核员/)
  assert.match(e.persona, /检查事实与引用/)
  assert.equal(e.prop, EMPLOYEE_PROPS[2])
  assert.equal(e.pro, true)
  assert.equal(visibleEmployees(list, true).some((x) => x.id === e.id), false)
  assert.equal(visibleEmployees(list, false).length, 8)
})

test('mergeEmployees 保护内置 id、重复 id 和重名，坏数据不影响其他员工', () => {
  const list = mergeEmployees([
    { ...custom(), id: 'butler' },
    { ...custom(), id: 'cust-same01' },
    { ...custom(), id: 'cust-same01', name: '另一个' },
    { ...custom(), id: 'cust-name01', name: '管家' },
    { ...custom(), id: 'cust-bad01', duty: '' },
    { ...custom(), id: 'cust-good1', name: '另一位' },
  ])
  assert.equal(list.filter((e) => e.id === 'cust-same01').length, 1)
  assert.equal(list.some((e) => e.id === 'cust-good1'), true)
  assert.equal(list.some((e) => e.id === 'cust-name01'), false)
  assert.equal(list.some((e) => e.id === 'cust-bad01'), false)
  assert.equal(list.filter((e) => e.id === 'butler').length, 1)
})

test('mergeEmployees 限制自建数量，专家偏好机制保持不变', () => {
  const many = Array.from({ length: EMPLOYEE_LIMITS.count + 5 }, (_, i) => ({ ...custom(`cust-x${String(i).padStart(4, '0')}`), name: `员工${i}` }))
  const list = mergeEmployees(many, [{ id: 'guan', prompt: '偏好简短回答' }])
  assert.equal(list.length, 7 + EMPLOYEE_LIMITS.count)
  assert.match(list[0].persona, /偏好简短回答/)
  assert.ok(list.every((e, i) => e.desk === i))
})

test('sanitizeEmployee 自动生成安全 id，并限制配饰和色板', () => {
  const e = sanitizeEmployee({ ...custom(), id: '../../bad', color: 'red', prop: 'crown' }, [], ['web.search'])
  assert.ok(e.id.startsWith(CUSTOM_EMPLOYEE_PREFIX))
  assert.match(e.id, /^cust-[a-z0-9]{4,16}$/)
  assert.equal(e.color, EMPLOYEE_COLORS[0])
  assert.equal(e.prop, 'bowtie')
  assert.notEqual(newCustomEmployeeId(), newCustomEmployeeId())
})

test('创作类内置员工默认有 dsh 内置能力，经理 / 获客 / 客服没有', () => {
  const byId = new Map(mergeEmployees([]).map((e) => [e.id, e]))
  for (const id of ['director', 'writer', 'painter', 'editor']) assert.deepEqual(byId.get(id)!.capabilities, ['writeFiles', 'shell'], id)
  for (const id of ['butler', 'leads', 'service']) assert.equal(hasCapability(byId.get(id)!, 'writeFiles') || hasCapability(byId.get(id)!, 'shell'), false, id)
})

test('自建员工的内置能力默认没有，只认识 writeFiles / shell，可勾选后保存', () => {
  assert.equal(sanitizeEmployee(custom(), []).capabilities, undefined)
  assert.deepEqual(sanitizeEmployee({ ...custom(), capabilities: ['shell', 'rootkit', 'writeFiles', 'shell', 42] }, []).capabilities, ['writeFiles', 'shell'])
  assert.deepEqual(sanitizeEmployee({ ...custom(), capabilities: { shell: true, writeFiles: false } }, []).capabilities, ['shell'])
  assert.deepEqual(sanitizeCapabilities('writeFiles'), [])
  assert.deepEqual(EMPLOYEE_CAPABILITIES, ['writeFiles', 'shell'])
  const merged = mergeEmployees([{ ...custom(), capabilities: ['writeFiles'] }])
  assert.deepEqual(merged.at(-1)!.capabilities, ['writeFiles'])
})

test('任务会话按员工与 taskId 隔离，旧会话兼容且不安全的动态 id 不回退授权', () => {
  const list = mergeEmployees([])
  const sid = taskSessionIdOf('editor', 'task_abc-1')
  assert.equal(sid, 'office-editor@task_abc-1')
  assert.equal(baseSessionIdOf(sid), 'office-editor')
  assert.equal(employeeBySession(list, sid)?.id, 'editor')
  assert.equal(employeeBySession(list, 'office-editor')?.id, 'editor')
  assert.equal(employeeBySession(list, 'office-unknown@task_abc-1'), undefined)
  assert.equal(baseSessionIdOf('toolbox-chat@task_abc-1'), 'toolbox-chat@task_abc-1')
  for (const taskId of ['', '../escape', 'task@other', 'task/1', 'x'.repeat(81)]) {
    assert.throws(() => taskSessionIdOf('editor', taskId), /任务 id/)
    const unsafe = `office-editor@${taskId}`
    assert.equal(baseSessionIdOf(unsafe), unsafe)
    assert.equal(employeeBySession(list, unsafe), undefined)
  }
})

test('剪辑师提示词快照：三条优先级 + 两条禁令 + 自检，且不把任何形态写死', async () => {
  const { EDITOR_PRIORITY_RULES, EDITOR_BANS } = await import('../src/employees')
  const editor = mergeEmployees([]).find((e) => e.id === 'editor')!
  assert.equal(EDITOR_PRIORITY_RULES.length, 3)
  assert.equal(EDITOR_BANS.length, 2)
  for (const line of [...EDITOR_PRIORITY_RULES, ...EDITOR_BANS]) assert.ok(editor.persona.includes(line), line)
  const p0 = editor.persona.indexOf('P0 用户指令')
  const p1 = editor.persona.indexOf('P1 读片证据')
  const p2 = editor.persona.indexOf('P2 默认')
  assert.ok(p0 >= 0 && p0 < p1 && p1 < p2, 'P0 > P1 > P2 顺序')
  assert.match(editor.persona, /同一任务后续步骤也按最新指令做/)
  assert.match(editor.persona, /禁止只出一层文字/)
  assert.match(editor.persona, /禁止把任何形态写死/)
  assert.match(editor.persona, /生效指令（P0\/P1\/P2）/)
  assert.match(editor.persona, /clone\.selfCheck/)
  assert.match(editor.persona, /不要用命令行拼 ffmpeg/)
  // 不写死形态：没有把「白底 / 原片」当成必须
  assert.doesNotMatch(editor.persona.replace(/「必须白底」「必须用原片」都不是规则/, ''), /必须(白底|用原片|原片)/)
  for (const t of ['clone.buildViaHypit', 'clone.selfCheck', 'analyze.frames', 'analyze.cut', 'image.generate', 'clone.build', 'editor.batchMix']) assert.ok(editor.tools.includes(t), t)
  assert.equal(editor.tools.some((t) => /shell/.test(t)), false, '不经工具清单开放命令行')
  // 快照：规则原文锁定，改动需同步更新本测试
  assert.deepEqual([...EDITOR_PRIORITY_RULES, ...EDITOR_BANS].map((s) => s.slice(0, 12)), ['P0 用户指令：老板在任', 'P1 读片证据：没有相关', 'P2 默认：没有指令、读', '禁止只出一层文字：除非 ', '禁止把任何形态写死：「必'])
})
