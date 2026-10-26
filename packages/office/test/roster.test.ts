/**
 * 名单：默认名单、容错读取、座位分配、招聘 / 停用 / 解雇 / 更新、在岗判断、宿主硬校验（越权测试）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPLOYEES, HANDOFF_TOOL, MANAGER_ID, SEAT_COUNT, checkSessionTool, defaultRoster, dutyError, fireInRoster, freeSeat, hireInRoster,
  isOnDuty, mergeEmployees, onDuty, pauseInRoster, rosterEmployees, rosterOf, sanitizeCard, updateHireInRoster, type RosterFile,
} from '../src/index'

const customs = mergeEmployees([
  { id: 'cust-aaaa1', name: '复核员', role: '事实核查', duty: '核查事实', tools: ['web.search'] },
  { id: 'cust-bbbb2', name: '标题官', role: '标题', duty: '起标题', tools: ['editor.copywrite'] },
], [], ['web.search', 'editor.copywrite']).filter((e) => e.id.startsWith('cust-'))

const card = sanitizeCard({
  schema: 1, id: 'xhs-writer', version: '1.0.0', kind: 'skill', name: '小红书文案', role: '种草笔记', summary: '写种草笔记',
  abilities: ['写种草笔记'], duty: '你负责小红书种草笔记。', sop: ['列卖点', '写钩子'], tools: [{ name: 'editor.copywrite' }],
  category: 'content', prop: 'glasses', icon: 'pencil', pro: false,
})

test('默认名单：7 名内置按原序号就座，已有自建员工接着坐；没有名单字段 = 默认名单', () => {
  const r = rosterOf(undefined, customs)
  assert.deepEqual(r.hired.map((h) => [h.id, h.seat]), [
    ['butler', 0], ['director', 1], ['writer', 2], ['painter', 3], ['editor', 4], ['leads', 5], ['service', 6], ['cust-aaaa1', 7],
  ])
  assert.equal(r.hired.length, SEAT_COUNT, '档 A 坐满 8 人就不再加')
  const list = rosterEmployees(rosterOf(undefined), {})
  assert.deepEqual(list.map((e) => e.id), EMPLOYEES.map((e) => e.id))
  assert.deepEqual(list.map((e) => e.persona), EMPLOYEES.map((e) => e.persona), '人设不变')
  assert.ok(list.every((e) => e.state === 'active' && e.seat === e.desk && e.kind === 'builtin'))
})

test('rosterOf 容错：坏条目跳过、缺 butler 补回 0 号、重复 id 留第一个、座位冲突改坐空位、已删除的自建员工丢掉', () => {
  const raw = {
    v: 1,
    hired: [
      { id: 'writer', state: 'active', seat: 0, at: 1 },
      { id: 'writer', state: 'paused', seat: 5, at: 2 },
      { id: 'painter', state: 'paused', seat: 0, at: 3 },
      { id: 'cust-gone1', state: 'active', seat: 4, at: 4 },
      { id: 'xhs-writer', state: 'active', seat: 99, at: 5, card },
      { id: 'evil', state: 'active', seat: 6, card: { ...card, id: 'evil', tools: [{ name: 'leads.unbindAccount' }] } },
      { id: 'cust-aaaa1', state: 'whatever', seat: 2 },
      null, 42, { seat: 1 },
    ],
    alumni: [{ id: 'leads', name: '获客专员', role: '评论获客', at: 1 }, { bad: true }],
  }
  const r = rosterOf(raw, customs)
  const seat = Object.fromEntries(r.hired.map((h) => [h.id, h.seat]))
  assert.equal(seat.butler, 0)
  assert.equal(r.hired.find((h) => h.id === 'butler')!.state, 'active')
  assert.equal(r.hired.filter((h) => h.id === 'writer').length, 1)
  assert.equal(r.hired.find((h) => h.id === 'painter')!.state, 'paused')
  assert.equal(seat['cust-aaaa1'], 2)
  assert.equal(r.hired.find((h) => h.id === 'cust-aaaa1')!.state, 'active', '未知状态按在岗')
  assert.equal(seat['cust-gone1'], undefined)
  assert.equal(seat.evil, undefined, '快照里的坏卡重新校验后丢掉')
  assert.ok(seat['xhs-writer'] >= 0 && seat['xhs-writer'] < SEAT_COUNT)
  assert.equal(new Set(Object.values(seat)).size, r.hired.length, '座位不重复')
  assert.deepEqual(r.alumni.map((a) => a.id), ['leads'])
  assert.deepEqual(rosterOf({ v: 2 }), defaultRoster())
})

test('招聘：内置回原座位、新人坐最小空号、满了拒绝；停用不腾座位、解雇才腾', () => {
  let r: RosterFile = defaultRoster()
  r = fireInRoster(r, 'director', { name: '爆款导演', role: '拆片' }, 10)
  assert.equal(r.hired.some((h) => h.id === 'director'), false)
  assert.deepEqual(r.alumni.map((a) => a.id), ['director'])
  r = hireInRoster(r, 'xhs-writer', { card, at: 11 })
  assert.equal(r.hired.find((h) => h.id === 'xhs-writer')!.seat, 1, '最小空号')
  assert.deepEqual(r.hired.find((h) => h.id === 'xhs-writer')!.card, card, '存卡快照')
  r = hireInRoster(r, 'director', { at: 12 })
  assert.equal(r.hired.find((h) => h.id === 'director')!.seat, 7, '原座位被占，坐最小空号')
  assert.equal(r.alumni.length, 0, '招回来就不算离职')
  assert.equal(freeSeat(r), undefined)
  assert.throws(() => hireInRoster(r, 'cust-aaaa1', { at: 13 }), /工位已满（8\/8）/)
  r = pauseInRoster(r, 'painter', true)
  assert.equal(freeSeat(r), undefined, '停用不腾工位')
  assert.throws(() => hireInRoster(r, 'painter', { at: 14 }), /已经在岗/)
  assert.throws(() => hireInRoster(r, 'nobody', { at: 14 }), /没有这张岗位卡/)
  r = fireInRoster(r, 'painter', { name: '画师', role: '封面' }, 15)
  assert.equal(freeSeat(r), 3)
  // 内置员工被解雇后招回来：原座位空着就回原座位
  r = hireInRoster(r, 'painter', { at: 16 })
  assert.equal(r.hired.find((h) => h.id === 'painter')!.seat, 3)
})

test('经理不能停用 / 解雇；离职快照最多 50 条', () => {
  const r = defaultRoster()
  assert.throws(() => pauseInRoster(r, MANAGER_ID, true), /经理/)
  assert.throws(() => fireInRoster(r, MANAGER_ID, { name: '管家', role: '经理' }, 1), /经理/)
  let x = r
  for (let i = 0; i < 60; i++) {
    x = hireInRoster(x, 'cust-aaaa1', { at: i })
    x = fireInRoster(x, 'cust-aaaa1', { name: `复核员${i}`, role: '核查' }, i)
  }
  assert.equal(x.alumni.length, 1, '同一个人只留最新快照')
  assert.equal(x.alumni[0].name, '复核员59')
})

test('updateHire：只有目录卡能换版本；员工人设跟着快照走', () => {
  let r = hireInRoster(fireInRoster(defaultRoster(), 'service', { name: '客服', role: '私信' }, 1), 'xhs-writer', { card, at: 2 })
  const v2 = { ...card, version: '1.1.0', duty: '新版职责' }
  r = updateHireInRoster(r, 'xhs-writer', v2)
  const e = rosterEmployees(r).find((x) => x.id === 'xhs-writer')!
  assert.equal(e.cardVersion, '1.1.0')
  assert.match(e.persona, /新版职责/)
  assert.match(e.persona, /做法：1\. 列卖点；2\. 写钩子/)
  assert.match(e.persona, /会扣费或对外发送的操作会先停下来等老板审批/, 'RULES 永远在最后')
  assert.ok(e.persona.trim().endsWith('完成后用几句话交代产出。'))
  assert.equal(e.kind, 'skill')
  assert.throws(() => updateHireInRoster(r, 'writer', v2), /不需要手动更新/)
})

test('rosterEmployees：缺必需工具 = 待上岗，休假 / 下架不在岗；onDuty 只留能派活的人', () => {
  const r = pauseInRoster(defaultRoster(), 'leads', true)
  const reg = EMPLOYEES.flatMap((e) => e.tools).filter((t) => !t.startsWith('analyze.') && t !== 'douyin.draftUpload')
  const list = rosterEmployees(r, { registered: reg, revoked: ['service', MANAGER_ID] })
  const by = Object.fromEntries(list.map((e) => [e.id, e]))
  assert.deepEqual(by.director.missing, ['analyze.video'])
  assert.equal(by.editor.missing, undefined, 'douyin.draftUpload 是 optional')
  assert.equal(by.leads.state, 'paused')
  assert.equal(by.service.state, 'paused', '下架卡自动停用')
  assert.equal(by.butler.state, 'active', '经理不受下架影响')
  assert.deepEqual(onDuty(list).map((e) => e.id), ['butler', 'writer', 'painter', 'editor'])
  assert.match(dutyError(by.director)!, /缺少工具/)
  assert.match(dutyError(by.leads)!, /休假/)
  assert.equal(isOnDuty({}), true, '没有名单字段的旧员工算在岗')
})

test('宿主硬校验：员工只能调自己声明的工具（越权测试：导演发 image.generate 被拒）', () => {
  const team = rosterEmployees(pauseInRoster(defaultRoster(), 'leads', true))
  assert.deepEqual(checkSessionTool(team, 'office-painter', 'image.generate'), { ok: true })
  assert.deepEqual(checkSessionTool(team, 'office-director', HANDOFF_TOOL), { ok: true })
  const denied = checkSessionTool(team, 'office-director', 'image.generate')
  assert.equal(denied.ok, false)
  assert.match((denied as { error: string }).error, /没有这个工具的权限/)
  assert.equal(checkSessionTool(team, 'office-butler', 'image.generate').ok, false, '经理不调业务工具')
  assert.equal(checkSessionTool(team, 'office-leads', 'leads.keywordScan').ok, false, '休假中')
  assert.equal(checkSessionTool(team, 'office-fired1', 'image.generate').ok, false, '不在名单里的会话')
  assert.deepEqual(checkSessionTool(team, 'chat-123', 'image.generate'), { ok: true }, '非办公室会话不管')
  assert.deepEqual(checkSessionTool(team, undefined, 'image.generate'), { ok: true })
})

test('自建员工不能拿到设置 / 账号类工具', () => {
  const [e] = mergeEmployees([{ id: 'cust-cccc3', name: '管理员', role: '账号', duty: '管账号', tools: ['leads.unbindAccount', 'leads.list', 'service.saveConfig'] }], [], ['leads.unbindAccount', 'leads.list', 'service.saveConfig']).filter((x) => x.id.startsWith('cust-'))
  assert.deepEqual(e.tools, ['leads.list'])
})
