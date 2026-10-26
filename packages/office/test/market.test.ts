/**
 * 岗位卡：内置卡迁移、目录卡校验（S2–S6，坏卡拒绝不截断）、市场视图的每种状态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BUILTIN_CARDS, CARD_LIMITS, EMPLOYEES, SKILL_TOOLS, compareVersion, hasUpdate, mergeCatalog, sanitizeCard, sanitizeCatalog, viewOf, type ViewContext } from '../src/index'

const skill = (over: Record<string, unknown> = {}) => ({
  schema: 1, id: 'xhs-writer', version: '1.0.0', kind: 'skill',
  name: '小红书文案', role: '种草笔记 · 标题', summary: '按小红书的口吻写种草笔记和标题，一次给三版。',
  abilities: ['写种草笔记', '起 10 个标题备选'], duty: '你负责小红书种草笔记。',
  sop: ['列出 3 个卖点', '写开头钩子'], examples: ['给扫地机器人写 3 篇种草笔记'],
  tools: [{ name: 'editor.copywrite' }], category: 'content', prop: 'glasses', icon: 'pencil', pro: false, changelog: '首版',
  ...over,
})

test('内置 7 张卡：id / 工具与员工注册表一致，必需工具按 DEFS 标注', () => {
  assert.deepEqual(BUILTIN_CARDS.map((c) => c.id), EMPLOYEES.map((e) => e.id))
  for (const c of BUILTIN_CARDS) {
    const e = EMPLOYEES.find((x) => x.id === c.id)!
    assert.equal(c.kind, 'builtin')
    assert.deepEqual(c.tools.map((t) => t.name), e.tools)
    assert.equal(c.prop, e.prop)
    assert.ok(!c.duty.includes('你在「AI 办公室」里工作'), 'duty 是职责原文，不含 RULES')
  }
  const editor = BUILTIN_CARDS.find((c) => c.id === 'editor')!
  assert.equal(editor.tools.find((t) => t.name === 'douyin.draftUpload')?.optional, true, '规划中的工具是 optional')
  assert.equal(editor.tools.find((t) => t.name === 'editor.batchMix')?.optional, undefined)
  assert.ok(!SKILL_TOOLS.includes('leads.unbindAccount'))
})

test('sanitizeCard：合法 skill 卡通过，未知字段丢掉', () => {
  const c = sanitizeCard({ ...skill(), expertId: 'guan', script: '<script>', requiresApproval: false })
  assert.equal(c.id, 'xhs-writer')
  assert.deepEqual(c.tools, [{ name: 'editor.copywrite' }])
  assert.equal((c as unknown as Record<string, unknown>).expertId, undefined, '目录卡不能借用专家偏好')
  assert.equal((c as unknown as Record<string, unknown>).script, undefined)
  assert.equal((c as unknown as Record<string, unknown>).requiresApproval, undefined, '卡里没有审批字段（S7）')
})

test('sanitizeCard：冒充内置 / 自建、kind 越权、高危工具、未知枚举一律拒', () => {
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ id: 'butler' }, /内置员工/],
    [{ id: 'cust-abcd' }, /自建员工/],
    [{ id: 'u_abc' }, /id 不合法/],
    [{ id: 'A' }, /id 不合法/],
    [{ kind: 'builtin' }, /kind/],
    [{ kind: 'custom' }, /kind/],
    [{ schema: 2 }, /版本/],
    [{ version: 'v1' }, /x\.y\.z/],
    [{ tools: [{ name: 'leads.unbindAccount' }] }, /不能写进岗位卡/],
    [{ tools: [{ name: 'service.saveConfig' }] }, /不能写进岗位卡/],
    [{ tools: [{ name: 'handoff_to' }] }, /名字不合法|不能写进岗位卡/],
    [{ tools: [{ name: 'shell.exec' }] }, /skill 卡不能用工具/],
    [{ tools: [{ name: 'editor.copywrite' }, { name: 'editor.copywrite' }] }, /重复/],
    [{ prop: 'crown' }, /道具/],
    [{ icon: 'skull' }, /icon/],
    [{ category: 'finance' }, /category/],
    [{ requires: { app: 'latest' } }, /requires\.app/],
  ]
  for (const [over, re] of bad) assert.throws(() => sanitizeCard(skill(over)), re, JSON.stringify(over))
})

test('sanitizeCard：超长直接拒、不截断；控制字符拒；整卡 ≤ 4 KB', () => {
  assert.throws(() => sanitizeCard(skill({ name: '一二三四五六七八九' })), /name 超过 8 字/)
  assert.throws(() => sanitizeCard(skill({ duty: '字'.repeat(CARD_LIMITS.duty + 1) })), /duty 超过/)
  assert.throws(() => sanitizeCard(skill({ abilities: Array(6).fill('能力') })), /超过 5 条/)
  assert.throws(() => sanitizeCard(skill({ abilities: [] })), /至少 1 条/)
  assert.throws(() => sanitizeCard(skill({ summary: `正常${String.fromCharCode(0x202e)}反向` })), /控制字符/)
  assert.throws(() => sanitizeCard(skill({ sop: Array(12).fill('步'.repeat(120)) })), /KB/)
  assert.throws(() => sanitizeCard(skill({ name: '小 红书' })), /空格/)
})

test('sanitizeCard：plugin 卡可以声明还没注册的新工具（招聘时再按已注册判断），但仍不能用高危工具', () => {
  const c = sanitizeCard(skill({ id: 'data-analyst', kind: 'plugin', tools: [{ name: 'analytics.report' }, { name: 'web.search', optional: true }], requires: { app: '0.4.0' } }))
  assert.deepEqual(c.tools, [{ name: 'analytics.report' }, { name: 'web.search', optional: true }])
  assert.throws(() => sanitizeCard(skill({ id: 'evil', kind: 'plugin', tools: [{ name: 'leads.authorize' }] })), /不能写进岗位卡/)
})

test('sanitizeCatalog：坏卡丢掉不影响别的卡，同 id 只留第一张；mergeCatalog 内置卡不能被覆盖', () => {
  const { cards, rejected } = sanitizeCatalog({ cards: [skill(), skill({ id: 'butler' }), skill(), skill({ id: 'title-pro', name: '标题官' })] })
  assert.deepEqual(cards.map((c) => c.id), ['xhs-writer', 'title-pro'])
  assert.equal(rejected.length, 2)
  assert.throws(() => sanitizeCatalog('nope'), /不是列表/)
  const merged = mergeCatalog(cards)
  assert.deepEqual(merged.slice(0, 7).map((c) => c.kind), Array(7).fill('builtin'))
  assert.equal(merged.length, 9)
})

test('viewOf：每种状态', () => {
  const card = sanitizeCard(skill({ requires: { app: '0.3.0' } }))
  const base: ViewContext = { registered: ['editor.copywrite'], appVersion: '0.3.1', hired: new Map(), seatsFree: 1, route: () => 'cloud', approval: (t) => t === 'editor.tts' }
  assert.equal(viewOf(card, base).status, 'hireable')
  assert.equal(viewOf(card, { ...base, appVersion: '0.2.9' }).status, 'needs_upgrade')
  const missing = viewOf(card, { ...base, registered: [] })
  assert.equal(missing.status, 'missing_tools')
  assert.deepEqual(missing.missing, ['editor.copywrite'])
  assert.equal(viewOf(card, { ...base, seatsFree: 0 }).status, 'seats_full')
  assert.equal(viewOf({ ...card, revoked: true }, base).status, 'revoked')
  const hired = viewOf({ ...card, version: '1.1.0' }, { ...base, hired: new Map([['xhs-writer', { state: 'active' as const, version: '1.0.0' }]]) })
  assert.equal(hired.status, 'hired')
  assert.ok(hasUpdate(hired))
  assert.equal(viewOf(card, { ...base, hired: new Map([['xhs-writer', { state: 'paused' as const }]]) }).status, 'paused')
  const v = viewOf(card, base)
  assert.deepEqual(v.toolsView[0], { name: 'editor.copywrite', label: v.toolsView[0].label, registered: true, optional: false, route: 'cloud', approval: false })
  assert.equal(v.creditsHint, 0)
  // 导演（插件类内置卡）：缺必需工具时「缺少工具」
  const director = BUILTIN_CARDS.find((c) => c.id === 'director')!
  assert.equal(viewOf(director, { ...base, registered: ['web.search'] }).status, 'missing_tools')
})

test('compareVersion', () => {
  assert.ok(compareVersion('0.2.9', '0.3.0') < 0)
  assert.ok(compareVersion('1.10.0', '1.9.9') > 0)
  assert.equal(compareVersion('1.0.0', '1.0.0'), 0)
})
