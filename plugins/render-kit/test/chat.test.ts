/**
 * 对话演示 chat：排期、窗口过短报错、折行、逐帧状态、横竖屏版式、确定性。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPONENTS, chatLayout, chatRoles, chatSchedule, frameHtml, makeStage, planLayer, toHtml, wrapText, type FrameCtx } from '../src/index'
import { makeTimeline } from './fixture'

const stage = makeStage(1080, 1920, 30, 300)
const land = makeStage(1920, 1080, 30, 300)
const ctxAt = (frame: number, startFrame = 0, endFrame = 300, st = stage): FrameCtx => ({ frame, stage: st, startFrame, endFrame })
const MSGS = ['帮我写一条爆款短视频开头', '开头三秒先抛结果，再讲过程。', '再给我三个备选标题', '1. 别再乱拍了\n2. 一周涨粉十万\n3. 新手必看']

test('对话演示排期：角色交替、逐条顺延、整体放进窗口、平移不变', () => {
  assert.deepEqual(chatRoles(4, 'user'), ['user', 'ai', 'user', 'ai'])
  assert.deepEqual(chatRoles(3, 'ai'), ['ai', 'user', 'ai'])
  const lens = MSGS.map((m) => [...m].length)
  const roles = chatRoles(4, 'user')
  const s = chatSchedule(lens, roles, [0, 300])
  assert.equal(s.slots.length, 4)
  for (let i = 1; i < 4; i++) assert.ok(s.slots[i].start > s.slots[i - 1].end)
  assert.ok(s.slots[3].end + 24 <= 300)
  assert.ok(s.slots[1].typeStart - s.slots[1].start === 16 && s.slots[1].end > s.slots[1].typeStart)
  assert.deepEqual(chatSchedule(lens, roles, [100, 400]).slots.map((x) => x.start - 100), s.slots.map((x) => x.start))
  // 窗口越长，打字越慢（每字帧数不降）
  assert.ok(chatSchedule(lens, roles, [0, 900]).perChar >= s.perChar)
})

test('对话演示：条数不对 / 窗口过短中文报错，不静默加速', () => {
  const roles = chatRoles(4, 'user')
  assert.throws(() => chatSchedule([5], ['user'], [0, 300]), /2–6/)
  assert.throws(() => chatSchedule([1, 1, 1, 1, 1, 1, 1], chatRoles(7, 'user'), [0, 900]), /2–6/)
  assert.throws(() => chatSchedule(MSGS.map((m) => [...m].length), roles, [0, 100]), /至少需要 \d+ 帧，窗口只有 100 帧/)
  assert.match(COMPONENTS.chat.normalize({ messages: MSGS }, stage, [0, 100]).errors.join(), /至少需要/)
  assert.match(COMPONENTS.chat.normalize({ messages: ['只有一条'] }, stage, [0, 300]).errors.join(), /至少要 2 条/)
  assert.match(COMPONENTS.chat.normalize({ messages: ['1', '2', '3', '4', '5', '6', '7'] }, stage, [0, 900]).errors.join(), /最多 6 条/)
  const long = '很长很长的文字'.repeat(40)
  assert.match(COMPONENTS.chat.normalize({ messages: [long, long, long, long, long, long] }, land, [0, 3000]).errors.join(), /放不下/)
  assert.deepEqual(COMPONENTS.chat.normalize({ messages: MSGS }, stage, [0, 300]).errors, [])
  assert.match(COMPONENTS.chat.normalize({ messages: MSGS, first: 'x' }, stage, [0, 300]).warnings.join(), /first/)
})

test('折行：按宽度、尊重 \\n、行首不放收尾标点、末行不孤字', () => {
  assert.deepEqual(wrapText('甲乙\n丙', 1000, 40), ['甲乙', '丙'])
  const lines = wrapText('一二三四五六七八九十，再来', 40 * 0.8 * 5, 40)
  assert.ok(lines.length >= 2)
  for (const l of lines) assert.ok(!'，。！？、'.includes([...l][0]), l)
  const bal = wrapText('帮我写一条爆款短视频开头', 40 * 0.8 * 11, 40)
  assert.equal(bal.length, 2)
  assert.ok([...bal[1]].length >= 4, bal.join('|'))
  assert.equal(wrapText('短', 500, 40).length, 1)
})

test('对话演示：逐帧状态（弹出 / 正在输入 / 逐字 / 保持）与淡出', () => {
  const r = COMPONENTS.chat.normalize({ title: '和 AI 对话', messages: MSGS }, stage, [0, 300])
  const at = (f: number, st = stage) => { const n = COMPONENTS.chat.renderFrame(r.params, 0, ctxAt(f, 0, 300, st)); return n ? toHtml(n) : '' }
  const s = chatSchedule(MSGS.map((m) => [...m].length), chatRoles(4, 'user'), [0, 300])
  assert.doesNotMatch(at(1), /帮我写/)
  assert.match(at(s.slots[0].typeStart + 2), /帮我写/)
  assert.doesNotMatch(at(s.slots[0].typeStart + 2), /开头三秒/)
  // AI 开始前：在线；「正在输入」期间头部写「正在输入…」，气泡还没出文字
  assert.match(at(s.slots[0].end), /在线/)
  const think = at(s.slots[1].start + 4)
  assert.match(think, /正在输入…/)
  assert.doesNotMatch(think, /开头三秒/)
  // 逐字：中途只有一半
  const mid = at(Math.floor((s.slots[1].typeStart + s.slots[1].end) / 2))
  assert.match(mid, /开头三/)
  assert.doesNotMatch(mid, /再讲过程/)
  assert.match(at(s.slots[3].end + 2), /新手必看/)
  assert.match(at(290), /在线/)
  assert.equal(at(299), '')
  assert.equal(at(120), at(120))
})

test('对话演示：横竖屏版式在画面内、竖屏撑满、内容水平居中', () => {
  for (const st of [stage, land, makeStage(540, 960, 30, 300)]) {
    for (const n of [2, 4, 6]) {
      const texts = (st.width > st.height && n > 4 ? ['问一句', '答一句', '再问', '再答', '补充', '好的'] : MSGS.concat(['再来一条', '补充一句'])).slice(0, n)
      const L = chatLayout(st, texts, true, 64)
      assert.ok(L.fits, `${st.width}x${st.height} n=${n}`)
      assert.ok(L.panel.y > L.titleY && L.panel.y + L.panel.h <= st.height, `${st.width}x${st.height} n=${n}`)
      assert.ok(Math.abs(L.panel.x * 2 + L.panel.w - st.width) < 1e-6)
      for (const b of L.bubbles) assert.ok(b.w <= L.panel.w - 2 * L.pad - L.avatar)
    }
  }
  // 竖屏面板宽占画面九成以上，尺寸随 u 缩放
  const a = chatLayout(stage, MSGS, false, 64)
  const b = chatLayout(makeStage(540, 960, 30, 300), MSGS, false, 64)
  assert.ok(a.panel.w / 1080 > 0.9)
  assert.ok(Math.abs(a.fs / 2 - b.fs) < 1e-6)
})

test('对话演示：压力用例（6 条长文案）不越界，且确定性与渲染顺序无关', () => {
  const long = '这是一段特别特别长的消息文字内容用来测试折行和面板溢出的情况是否正常，包含 English words 和数字 12345。'
  const r = COMPONENTS.chat.normalize({ title: '标题', messages: Array(6).fill(long) }, stage, [0, 300])
  assert.deepEqual(r.errors, [])
  const L = chatLayout(stage, r.params.messages, true, 64)
  assert.ok(L.fits && L.panel.y + L.panel.h <= 1920)

  const t = makeTimeline(10)
  const mk = () => planLayer(t, { width: 540, height: 960, captions: false, extra: [{ id: 'c', component: 'chat', startFrame: 10, endFrame: 260, params: { messages: MSGS, first: 'ai' } }] })
  const plan = mk()
  assert.ok(plan.instances.some((x) => x.component === 'chat'))
  const total = Math.min(plan.totalFrames, 270)
  const fwd = Array.from({ length: total }, (_, f) => frameHtml(plan, f))
  const rev = Array.from({ length: total }, (_, k) => frameHtml(plan, total - 1 - k)).reverse()
  assert.deepEqual(fwd, rev)
  assert.deepEqual(fwd, Array.from({ length: total }, (_, f) => frameHtml(mk(), f)))
  assert.throws(() => planLayer(t, { extra: [{ component: 'chat', startFrame: 0, endFrame: 40, params: { messages: MSGS } }] }), /至少需要/)
})
