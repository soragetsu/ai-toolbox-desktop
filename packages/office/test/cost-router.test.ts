/** CostRouter 与拆解解析，离线运行 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CostRouter, EMPLOYEES, allowedTools, buildEmployees, parsePlan, routeFromSettings, toolLabel, visibleEmployees } from '../src/index'

test('按现有设置决定路由：生图 / 语音 / 大模型 / 联网搜索 / 本机', () => {
  assert.equal(routeFromSettings({}, 'image.generate'), 'cloud')
  assert.equal(routeFromSettings({ 'image.grsai': { mode: 'own' } }, 'video.generate'), 'own')
  assert.equal(routeFromSettings({ 'editor.speech': { mode: 'own' } }, 'editor.tts'), 'own')
  assert.equal(routeFromSettings({}, 'editor.asr'), 'cloud')
  const llm = { llmProviders: [{ id: 'ds' }], llmDefault: { providerId: 'ds' } }
  assert.equal(routeFromSettings(llm, 'llm.chat'), 'own')
  assert.equal(routeFromSettings({ ...llm, llmFeatures: { editor: { providerId: 'cloud' } } }, 'editor.copywrite'), 'cloud')
  assert.equal(routeFromSettings({ llmDefault: { providerId: 'gone' } }, 'llm.chat'), 'cloud')
  assert.equal(routeFromSettings({}, 'web.search'), 'cloud')
  assert.equal(routeFromSettings({ 'office.search': { mode: 'own' } }, 'web.search'), 'own')
  assert.equal(routeFromSettings({}, 'editor.batchMix'), 'local')
})

test('报价积分恒为 0，只统计调用次数；record 累计次数；宿主可覆盖路由', () => {
  const r = new CostRouter({ settings: () => ({ 'image.grsai': { mode: 'own' } }), resolve: (t) => (t === 'editor.tts' ? 'cloud' : undefined) })
  const q = r.quote([{ id: 's1', tools: ['image.generate'], calls: 3 }, { id: 's2', tools: ['editor.tts', 'editor.batchMix'] }])
  assert.equal(q.totalCredits, 0)
  assert.ok(q.items.every((i) => i.credits === 0))
  assert.equal(q.ownCalls, 3)
  assert.equal(q.cloudCalls, 1)
  r.record('image.generate', 2); r.record('image.generate')
  assert.deepEqual(r.totals(), [{ tool: 'image.generate', route: 'own', calls: 3, credits: 0 }])
  assert.equal(r.stepRoute(['editor.batchMix', 'image.generate']), 'own')
})

test('报价备注：联网搜索走云端写「云端 · 暂不计费」，自用 / 其他云端工具不变', () => {
  const q = new CostRouter({ settings: () => ({}) }).quote([{ id: 's1', tools: ['web.search', 'analyze.video'], calls: 3 }, { id: 's2', tools: ['image.generate'] }])
  assert.deepEqual(q.items.map((i) => [i.tool, i.route, i.calls, i.note]), [
    ['web.search', 'cloud', 3, '云端 · 暂不计费'],
    ['analyze.video', 'local', 0, '本机 · 不扣积分'],
    ['image.generate', 'cloud', 1, '云端 · 扣积分'],
  ])
  const own = new CostRouter({ settings: () => ({ 'office.search': { mode: 'own' } }) }).quote([{ id: 's1', tools: ['web.fetch'] }])
  assert.equal(own.items[0].note, '自用 API · 不扣积分')
})

test('员工注册表：7 位、固定 sessionId、复用专家提示词、少儿模式隐藏 pro、restrict 过滤', () => {
  assert.deepEqual(EMPLOYEES.map((e) => e.id), ['butler', 'director', 'writer', 'painter', 'editor', 'leads', 'service'])
  assert.ok(EMPLOYEES.every((e) => e.sessionId === 'office-' + e.id))
  const team = buildEmployees([{ id: 'ya', prompt: '偏好干净版式' }])
  assert.match(team.find((e) => e.id === 'painter')!.persona, /偏好干净版式/)
  assert.deepEqual(visibleEmployees(EMPLOYEES, true).map((e) => e.id), ['butler', 'director', 'writer', 'painter', 'editor'])
  assert.deepEqual(allowedTools(EMPLOYEES.find((e) => e.id === 'editor')!, ['editor.tts', 'leads.sendReply']), ['editor.tts'])
})

test('parsePlan：取最后一个 json 代码块，补 id、过滤工具；非法输入报中文错误', () => {
  const p = parsePlan('先想想\n```json\n{"bad":1}\n```\n最终：\n```json\n{"title":"T","steps":[{"title":"写文案","expert":"writer","tools":["editor.copywrite","image.generate"]},{"id":"s9","title":"出图","expert":"painter","needs":["s1"],"calls":3}]}\n```', EMPLOYEES)
  assert.equal(p.title, 'T')
  assert.deepEqual(p.steps.map((s) => s.id), ['s1', 's9'])
  assert.deepEqual(p.steps[0].tools, ['editor.copywrite'])
  assert.equal(p.steps[1].calls, 3)
  assert.deepEqual(parsePlan('{"steps":[{"title":"a","expert":"writer"}]}', EMPLOYEES).steps.length, 1)
  assert.throws(() => parsePlan('没有 JSON', EMPLOYEES), /JSON/)
  assert.throws(() => parsePlan('{"steps":[]}', EMPLOYEES), /没有步骤/)
  assert.throws(() => parsePlan('{"steps":[{"title":"a","expert":"ghost"}]}', EMPLOYEES), /不在团队里/)
  assert.throws(() => parsePlan('{"steps":[{"title":"a","expert":"writer","needs":["s2"]},{"title":"b","expert":"writer"}]}', EMPLOYEES), /不是前面的步骤/)
})

test('读片 clone.read：走「拆片 · 读图」板块，不跟随统一模型；导演可用', () => {
  const llm = { llmProviders: [{ id: 'ds' }], llmDefault: { providerId: 'ds' } }
  assert.equal(routeFromSettings({}, 'clone.read'), 'cloud')
  assert.equal(routeFromSettings(llm, 'clone.read'), 'cloud')
  assert.equal(routeFromSettings({ ...llm, llmFeatures: { 'clone.vision': { providerId: 'ds' } } }, 'clone.read'), 'own')
  assert.equal(routeFromSettings({ llmFeatures: { 'clone.vision': { providerId: 'gone' } } }, 'clone.read'), 'cloud')
  const director = EMPLOYEES.find((e) => e.tools.includes('clone.read'))
  assert.ok(director, '应有员工能用 clone.read')
})

test('复刻模板 clone.template：本机执行、导演可用、有中文名', () => {
  assert.equal(routeFromSettings({}, 'clone.template'), 'local')
  assert.equal(toolLabel('clone.template'), '复刻模板')
  assert.ok(EMPLOYEES.find((e) => e.id === 'director')!.tools.includes('clone.template'))
})

test('动画层渲染 render.layer：本机执行、剪辑师可用、有中文名', () => {
  assert.equal(routeFromSettings({}, 'render.layer'), 'local')
  assert.equal(toolLabel('render.layer'), '动画层渲染')
  assert.ok(EMPLOYEES.find((e) => e.id === 'editor')!.tools.includes('render.layer'))
})
