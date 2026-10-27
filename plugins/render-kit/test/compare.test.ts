/**
 * 前后对比 compare + 模板事件接线（别名 / 整场组件 params / 未知组件提示）：排期、报错、逐帧状态、确定性。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { LAYER_COMPONENT_HINTS, validateTemplate, templateFromFormat } from '@toolbox/plugin-clone'
import { COMPONENTS, CUSTOM_COMPONENTS, TEMPLATE_COMPONENT, compareLayout, compareSchedule, frameHtml, makeStage, planLayer, splitSide, toHtml, type FrameCtx } from '../src/index'
import { makeTimeline } from './fixture'

const stage = makeStage(1080, 1920, 30, 300)
const land = makeStage(1920, 1080, 30, 300)
const ctxAt = (frame: number, st = stage): FrameCtx => ({ frame, stage: st, startFrame: 0, endFrame: 300 })
const P = { left: '手工剪辑|一天一条', right: '自动成片|十分钟', labels: '之前|之后', winner: 'right' }

test('compare 排期：左先右后，VS 在两卡之后，放进窗口且平移不变；窗口过短中文报错', () => {
  const s = compareSchedule([0, 300])
  assert.ok(s.left[0] < s.right[0] && s.vs[0] < s.pick[0] && s.done + 24 <= 300)
  assert.deepEqual(compareSchedule([100, 400]).right.map((x) => x - 100), s.right)
  assert.throws(() => compareSchedule([0, 40]), /至少需要 \d+ 帧，窗口只有 40 帧/)
})

test('compare 校验：空主词 / 超长 / 标签 / winner 非法', () => {
  const n = COMPONENTS.compare.normalize
  assert.deepEqual(n(P, stage, [0, 300]).errors, [])
  assert.match(n({ left: '', right: 'b' }, stage, [0, 300]).errors.join(), /左侧主词不能为空/)
  assert.match(n({ left: 'a', right: '字'.repeat(9) }, stage, [0, 300]).errors.join(), /右侧主词超过 8/)
  assert.match(n({ left: 'a|' + '字'.repeat(15), right: 'b' }, stage, [0, 300]).errors.join(), /小注超过 14/)
  assert.match(n({ ...P, labels: '之前' }, stage, [0, 300]).errors.join(), /labels/)
  const r = n({ ...P, winner: 'mid' }, stage, [0, 300])
  assert.equal(r.params.winner, 'right')
  assert.match(r.warnings.join(), /winner/)
  assert.deepEqual(splitSide('甲|乙|丙'), { main: '甲', note: '乙|丙' })
})

test('compare 逐帧：未开始为空卡、胜出后高亮对勾、末尾淡出为空、确定性', () => {
  const r = COMPONENTS.compare.normalize(P, stage, [0, 300])
  const at = (f: number, st = stage) => { const n = COMPONENTS.compare.renderFrame(r.params, 0, ctxAt(f, st)); return n ? toHtml(n) : '' }
  const s = compareSchedule([0, 300])
  assert.ok(at(s.done + 2).includes('✓'))
  assert.ok(at(s.done + 2).includes('自动成片'))
  assert.equal(at(299), '')
  assert.equal(at(120), at(120))
  assert.notEqual(at(s.left[0] + 2), at(s.done + 2))
  const none = COMPONENTS.compare.normalize({ ...P, winner: 'none' }, stage, [0, 300]).params
  assert.ok(!toHtml(COMPONENTS.compare.renderFrame(none, 0, ctxAt(s.done + 2))!).includes('✓'))
})

test('compare 版式：竖横屏卡片都在画面内，随 u 缩放', () => {
  for (const st of [stage, land, makeStage(540, 960, 30, 300)]) {
    const L = compareLayout(st, P.left, P.right, 72)
    assert.ok(L.xL >= 0 && L.xR + L.cardW <= st.width && L.y >= 0 && L.y + L.cardH <= st.height)
  }
  assert.ok(Math.abs(compareLayout(makeStage(540, 960, 30, 1), 'a', 'b', 72).cardW * 2 - compareLayout(stage, 'a', 'b', 72).cardW) < 1e-6)
})

test('模板事件接线：别名 / params / 缺 params 报错 / 未知组件提示', () => {
  assert.equal(TEMPLATE_COMPONENT.chart, 'stat')
  assert.equal(TEMPLATE_COMPONENT.compare, 'compare')
  assert.equal(TEMPLATE_COMPONENT.quote, 'quote')
  const t = makeTimeline(10)
  const base = t.events[0]
  const ev = (id: string, component: string, extra: object = {}) => ({ ...base, id, track: id, component, startFrame: 10, endFrame: 130, text: '', style: undefined, ...extra })
  const withEvents = (events: any[]) => ({ ...t, events })
  // 文字推导 + params
  const ok = planLayer(withEvents([ev('p1', 'list', { text: '快，准，稳' }), ev('c1', 'compare', { params: P }), ev('q1', 'quote', { text: '慢就是快' })]), { captions: false })
  assert.deepEqual(ok.instances.map((x) => x.component).sort(), ['compare', 'points', 'quote'])
  assert.deepEqual(ok.instances.find((x) => x.component === 'points')!.params.items, ['快', '准', '稳'])
  // 缺 params：报错不跳过
  assert.throws(() => planLayer(withEvents([ev('c2', 'compare')]), { captions: false }), /必须给 params/)
  assert.throws(() => planLayer(withEvents([ev('c3', 'dialog')]), { captions: false }), /必须给 params/)
  // layer.params 也可
  assert.equal(planLayer(withEvents([ev('c4', 'compare')]), { captions: false, params: { c4: P } }).instances.length, 1)
  // 未知组件：warnings + unknownComponents，不进 skipped
  const bad = planLayer(withEvents([ev('h1', 'headine', { text: '标题' }), ev('x1', 'zzzzzzzz'), ev('b1', 'broll')]), { captions: false })
  assert.equal(bad.unknownComponents.length, 2)
  assert.deepEqual(bad.unknownComponents[0].suggest, ['headline'])
  assert.ok(bad.warnings.some((w) => /headine.*headline/.test(w)))
  assert.deepEqual(bad.skipped.map((x) => x.event), ['b1'])
  // 未知 style 值
  const st = planLayer(withEvents([ev('h2', 'headline', { text: '标题', style: { position: '斜着', sizeTier: 'huge', foo: 1, motion: 'spin' } })]), { captions: false })
  assert.equal(st.warnings.filter((w) => /style\./.test(w)).length, 4)
})

test('clone 与 render-kit 的组件名提示一致；validateTemplate 对未知名给 notes', () => {
  assert.deepEqual([...LAYER_COMPONENT_HINTS].sort(), [...Object.keys(TEMPLATE_COMPONENT), ...CUSTOM_COMPONENTS].sort())
  const tpl: any = JSON.parse(JSON.stringify(templateFromFormat('listicle')))
  tpl.events[0].component = 'headine'
  tpl.events[0].style = { colour: 'red' }
  const r = validateTemplate(tpl)
  assert.deepEqual(r.errors, [])
  assert.ok(r.notes.some((n) => /headine.*headline/.test(n)))
  assert.ok(r.notes.some((n) => /colour/.test(n)))
})

test('compare 版式：长文本字号缩小到卡内；left == right 仍可排期与渲染', () => {
  const short = compareLayout(stage, '短', '词', 72)
  const long = compareLayout(stage, '字'.repeat(8), '词', 72)
  assert.ok(long.fs < short.fs, '长主词字号应缩小')
  assert.ok(long.fs < short.fs && long.fs * 8 * 0.8 <= long.cardW, '缩小后放得进卡')
  const same = { left: '一样|注', right: '一样|注', labels: '之前|之后', winner: 'left' }
  const r = COMPONENTS.compare.normalize(same, stage, [0, 300])
  assert.deepEqual(r.errors, [])
  const html = toHtml(COMPONENTS.compare.renderFrame(r.params, 0, ctxAt(compareSchedule([0, 300]).done + 2))!)
  assert.ok(html.split('一样').length >= 3)
})

test('榜单读事件 params（优先级 layer.params > 事件 params）', () => {
  const t = makeTimeline(10)
  const base = t.events[0]
  const ev = (id: string, k: number, params?: object) => ({ ...base, id, track: 'r', component: 'ranking', startFrame: 10 + k * 40, endFrame: 130, text: `项${k + 1}`, style: undefined, ...(params ? { params } : {}) })
  const events = [ev('r1', 0, { title: '事件标题' }), ev('r2', 1)]
  const a = planLayer({ ...t, events } as any, { captions: false })
  assert.equal(JSON.stringify(a.instances.find((x) => x.component === 'ranking')!.params).includes('事件标题'), true)
  const b = planLayer({ ...t, events } as any, { captions: false, params: { r1: { title: '层标题' } } })
  const s = JSON.stringify(b.instances.find((x) => x.component === 'ranking')!.params)
  assert.ok(s.includes('层标题') && !s.includes('事件标题'))
})
