/**
 * 层叠卡片展示 deck：排期、窗口过短报错、逐帧状态、横竖屏版式、压力用例、确定性。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPONENTS, deckLayout, deckSchedule, frameHtml, makeStage, parseDeckItem, planLayer, toHtml, type FrameCtx } from '../src/index'
import { makeTimeline } from './fixture'

const stage = makeStage(1080, 1920, 30, 300)
const land = makeStage(1920, 1080, 30, 300)
const ctxAt = (frame: number, startFrame = 0, endFrame = 300, st = stage): FrameCtx => ({ frame, stage: st, startFrame, endFrame })
const ITEMS = ['一键成片|丢进素材，自动剪出爆款节奏', '智能字幕|逐词高亮', '爆款复刻']
const P = { title: '三大亮点', items: ITEMS }

test('卡片排期：逐张顺延、整体放进窗口、平移不变', () => {
  const s = deckSchedule(3, [0, 300])
  for (let i = 1; i < 3; i++) assert.ok(s.flips[i][0] > s.flips[i - 1][0])
  assert.ok(s.flips[2][1] + 30 <= 300)
  assert.deepEqual(deckSchedule(3, [100, 400]).flips.map((x) => [x[0] - 100, x[1] - 100]), s.flips)
})

test('卡片：张数不对 / 窗口过短 / 文字放不下 中文报错，不静默加速', () => {
  assert.throws(() => deckSchedule(1, [0, 300]), /需要 2–5 张/)
  assert.throws(() => deckSchedule(6, [0, 900]), /需要 2–5 张/)
  assert.throws(() => deckSchedule(5, [0, 60]), /至少需要 \d+ 帧，窗口只有 60 帧/)
  const n = COMPONENTS.deck.normalize
  assert.match(n(P, stage, [0, 50]).errors.join(), /至少需要/)
  assert.match(n({ items: ['单张'] }, stage, [0, 300]).errors.join(), /需要 2–5 张/)
  assert.match(n({ items: ['|说明', '乙'] }, stage, [0, 300]).errors.join(), /标题不能为空/)
  assert.match(n({ items: ['字'.repeat(13), '乙'] }, stage, [0, 300]).errors.join(), /12 个字/)
  assert.match(n({ items: ['甲|' + '说'.repeat(73), '乙'] }, stage, [0, 300]).errors.join(), /72 个字/)
  assert.match(n({ title: '题'.repeat(17), items: ['甲', '乙'] }, stage, [0, 300]).errors.join(), /16 个字/)
  assert.deepEqual(n(P, stage, [0, 300]).errors, [])
})

test('卡片：逐帧状态（未到场不出现 / 翻入 / 退后淡出说明 / 淡出）', () => {
  const r = COMPONENTS.deck.normalize(P, stage, [0, 300])
  const at = (f: number) => { const x = COMPONENTS.deck.renderFrame(r.params, 0, ctxAt(f)); return x ? toHtml(x) : '' }
  const s = deckSchedule(3, [0, 300])
  assert.ok(!at(s.flips[0][0] - 2).includes('一键成片'))
  assert.ok(at(s.flips[0][0] + 5).includes('一键成片'))
  assert.ok(!at(s.flips[1][0] - 2).includes('智能字幕'))
  assert.match(at(s.flips[1][0] + 4), /rotateY\(-/)
  assert.ok(!/rotateY/.test(at(s.flips[2][1] + 10)))
  assert.ok(at(s.flips[2][1] + 10).includes('爆款复刻'))
  assert.equal(at(299), '')
  assert.equal(at(150), at(150))
})

test('卡片：版式横竖屏都在画面内且水平居中，尺寸随 u 缩放', () => {
  const its = ITEMS.map(parseDeckItem)
  for (const st of [stage, land, makeStage(540, 960, 30, 300)]) {
    for (const n of [2, 3, 5]) {
      const L = deckLayout(st, its.concat(its).slice(0, n), '标题', 54)
      assert.ok(L.fits)
      const gh = L.titleH + L.ch + (n - 1) * L.off
      assert.ok(gh <= st.height, `${st.width}x${st.height} n=${n}`)
      assert.ok((st.width - L.cw) / 2 >= 0 && L.cw <= st.width)
    }
  }
  const a = deckLayout(stage, its, '', 54)
  const b = deckLayout(makeStage(540, 960, 30, 300), its, '', 54)
  assert.ok(Math.abs(a.ft / 2 - b.ft) < 1e-6 && Math.abs(a.cw / 2 - b.cw) < 1e-6)
  assert.deepEqual(parseDeckItem('甲|乙'), { head: '甲', desc: '乙' })
  assert.deepEqual(parseDeckItem('甲'), { head: '甲', desc: '' })
})

test('卡片：压力用例（5 张 / 说明 72 字）不越界，确定性与渲染顺序无关', () => {
  const d = '说'.repeat(72)
  const items = ['标题十二个字一二三四五六|' + d, '乙|' + d, '丙|' + d, '丁|' + d, '戊|' + d]
  const big = { title: '十六个字的标题十六个字的标题', items }
  assert.deepEqual(COMPONENTS.deck.normalize(big, stage, [0, 300]).errors, [])
  // 横屏 5 张 + 满长说明会撑出画面：必须中文报错，不静默缩放
  assert.match(COMPONENTS.deck.normalize(big, land, [0, 300]).errors.join(), /放不进画面|放不下/)
  assert.deepEqual(COMPONENTS.deck.normalize({ title: '五类人群', items: ['甲|短说明', '乙|短说明', '丙|短说明', '丁|短说明', '戊|短说明'] }, land, [0, 300]).errors, [])
  const t = makeTimeline(10)
  const mk = () => planLayer(t, { width: 540, height: 960, captions: false, extra: [{ id: 'd', component: 'deck', startFrame: 10, endFrame: 200, params: P }] })
  const plan = mk()
  assert.ok(plan.instances.some((x) => x.component === 'deck'))
  const total = Math.min(plan.totalFrames, 210)
  const fwd = Array.from({ length: total }, (_, f) => frameHtml(plan, f))
  const rev = Array.from({ length: total }, (_, k) => frameHtml(plan, total - 1 - k)).reverse()
  assert.deepEqual(fwd, rev)
  assert.deepEqual(fwd, Array.from({ length: total }, (_, f) => frameHtml(mk(), f)))
  assert.throws(() => planLayer(t, { extra: [{ component: 'deck', startFrame: 0, endFrame: 40, params: P }] }), /至少需要/)
})
