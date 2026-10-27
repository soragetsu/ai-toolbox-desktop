/**
 * 金句引用卡 quote：排期、窗口过短报错、逐帧状态、横竖屏版式、压力用例、确定性。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPONENTS, frameHtml, makeStage, planLayer, quoteLayout, quoteSchedule, splitHighlight, toHtml, type FrameCtx } from '../src/index'
import { makeTimeline } from './fixture'

const stage = makeStage(1080, 1920, 30, 300)
const land = makeStage(1920, 1080, 30, 300)
const ctxAt = (frame: number, startFrame = 0, endFrame = 300, st = stage): FrameCtx => ({ frame, stage: st, startFrame, endFrame })
const TEXT = '做内容，不是做更多，\n而是做对的那一件事'
const P = { text: TEXT, author: '某位操盘手', highlight: '对的那一件事' }

test('金句排期：逐行顺延、出处在线条之后、整体放进窗口、平移不变', () => {
  const s = quoteSchedule(3, true, [0, 300])
  for (let i = 1; i < 3; i++) assert.ok(s.lines[i][0] > s.lines[i - 1][0])
  assert.ok(s.rule[0] < s.author[0] && s.author[1] === s.done)
  assert.ok(s.done + 30 <= 300)
  assert.deepEqual(quoteSchedule(3, true, [100, 400]).lines.map((x) => [x[0] - 100, x[1] - 100]), s.lines)
  assert.ok(quoteSchedule(3, false, [0, 300]).done < s.done)
})

test('金句：行数不对 / 窗口过短 / 文字放不下 / 高亮词无效 中文报错，不静默加速', () => {
  assert.throws(() => quoteSchedule(0, true, [0, 300]), /最多 6 行/)
  assert.throws(() => quoteSchedule(7, true, [0, 900]), /最多 6 行/)
  assert.throws(() => quoteSchedule(6, true, [0, 60]), /至少需要 \d+ 帧，窗口只有 60 帧/)
  const n = COMPONENTS.quote.normalize
  assert.match(n(P, stage, [0, 50]).errors.join(), /至少需要/)
  assert.match(n({ text: '' }, stage, [0, 300]).errors.join(), /不能为空/)
  assert.match(n({ text: '字'.repeat(121) }, stage, [0, 300]).errors.join(), /120 个字/)
  assert.match(n({ text: '甲', author: '人'.repeat(25) }, stage, [0, 300]).errors.join(), /24 个字/)
  assert.match(n({ text: '甲\n乙\n丙\n丁\n戊\n己\n庚' }, stage, [0, 300]).errors.join(), /放不下/)
  assert.match(n({ text: TEXT, highlight: '不存在的词' }, stage, [0, 300]).errors.join(), /不在金句里/)
  assert.deepEqual(n(P, stage, [0, 300]).errors, [])
})

test('金句：逐帧状态（未开始淡入 / 逐行揭开 / 出处落定 / 淡出）', () => {
  const r = COMPONENTS.quote.normalize(P, stage, [0, 300])
  const at = (f: number, st = stage) => { const n = COMPONENTS.quote.renderFrame(r.params, 0, ctxAt(f, 0, 300, st)); return n ? toHtml(n) : '' }
  const s = quoteSchedule(2, true, [0, 300])
  const authorOpacity = (f: number) => /opacity:([\d.]+)[^>]*><span style="color:rgba\(214,223,255,0.92\)">—— 某位操盘手/.exec(at(f))?.[1]
  assert.equal(authorOpacity(s.author[0] - 1), '0')
  assert.equal(authorOpacity(s.author[1] + 2), '1')
  const line1 = (f: number) => /translateY\((-?[\d.]+)px\)[^>]*><span[^>]*>做内容/.exec(at(f))?.[1]
  assert.ok(Number(line1(s.lines[0][0] + 1)) > 0)
  assert.equal(Number(line1(s.lines[0][1] + 1)), 0)
  assert.ok(at(s.done + 2).includes('对的那一件事'))
  assert.equal(at(299), '')
  assert.equal(at(120), at(120))
})

test('金句：版式横竖屏都在画面内且水平居中，短句有最小卡高，尺寸随 u 缩放', () => {
  for (const st of [stage, land, makeStage(540, 960, 30, 300)]) {
    for (const text of ['慢就是快', TEXT, '真正拉开差距的从来不是你比别人多努力了多少，而是你在关键的几个节点上，做出了和大多数人不一样的选择。']) {
      const L = quoteLayout(st, text, '出处', 72)
      assert.ok(L.fits, `${st.width}x${st.height} ${text.slice(0, 4)}`)
      const c = L.card
      assert.ok(c.x >= 0 && c.x + c.w <= st.width && c.y >= 0 && c.y + c.h <= st.height)
      assert.ok(Math.abs(c.x * 2 + c.w - st.width) < 1e-6 && Math.abs(c.y * 2 + c.h - st.height) < 1e-6)
      assert.ok(c.h >= (L.land ? 0.6 : 0.44) * st.height - 1e-6)
    }
  }
  const a = quoteLayout(stage, TEXT, '', 72)
  const b = quoteLayout(makeStage(540, 960, 30, 300), TEXT, '', 72)
  assert.ok(Math.abs(a.fs / 2 - b.fs) < 1e-6)
  assert.deepEqual(splitHighlight('而是做对的那一件事', '对的'), ['而是做', '对的', '那一件事'])
  assert.equal(splitHighlight('abc', ''), null)
})

test('金句：压力用例（120 字 / 6 行）不越界，确定性与渲染顺序无关', () => {
  const long = '真正拉开差距的从来不是你比别人多努力了多少，而是你在关键的几个节点上，做出了和大多数人不一样的选择，并且坚持了足够长的时间，直到时间站在你这一边。'
  for (const st of [stage, land]) {
    const r = COMPONENTS.quote.normalize({ text: long, author: '一位长期主义者', highlight: '关键' }, st, [0, 300])
    assert.deepEqual(r.errors, [], `${st.width}`)
    assert.ok(quoteLayout(st, long, '一位长期主义者', 72).lines.length <= 6)
  }
  const t = makeTimeline(10)
  const mk = () => planLayer(t, { width: 540, height: 960, captions: false, extra: [{ id: 'q', component: 'quote', startFrame: 10, endFrame: 200, params: P }] })
  const plan = mk()
  assert.ok(plan.instances.some((x) => x.component === 'quote'))
  const total = Math.min(plan.totalFrames, 210)
  const fwd = Array.from({ length: total }, (_, f) => frameHtml(plan, f))
  const rev = Array.from({ length: total }, (_, k) => frameHtml(plan, total - 1 - k)).reverse()
  assert.deepEqual(fwd, rev)
  assert.deepEqual(fwd, Array.from({ length: total }, (_, f) => frameHtml(mk(), f)))
  assert.throws(() => planLayer(t, { extra: [{ component: 'quote', startFrame: 0, endFrame: 40, params: P }] }), /至少需要/)
})
