/**
 * 数据强调 stat：解析、数字滚动、排期、窗口过短报错、逐帧状态、横竖屏版式、确定性。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPONENTS, formatStat, frameHtml, makeStage, parseStat, planLayer, statLayout, statSchedule, statValueAt, toHtml, type FrameCtx } from '../src/index'
import { makeTimeline } from './fixture'

const stage = makeStage(1080, 1920, 30, 300)
const land = makeStage(1920, 1080, 30, 300)
const ctxAt = (frame: number, startFrame = 0, endFrame = 300, st = stage): FrameCtx => ({ frame, stage: st, startFrame, endFrame })
const ITEMS = ['播放量|128.6万|↑ 320%', '涨粉|+3.2万|较上周 ↑ 86%', '完播率|68%|↓ 4.2%']

test('数值解析：前后缀 / 千分位 / 小数 / 涨跌；无数字返回 null', () => {
  const a = parseStat('累计播放|¥1,286,430|↑ 320%')!
  assert.deepEqual([a.label, a.prefix, a.digits, a.suffix, a.decimals, a.commas, a.value, a.down], ['累计播放', '¥', '1,286,430', '', 0, true, 1286430, false])
  const b = parseStat('涨粉|+3.2万|较上周 ↓ 8%')!
  assert.deepEqual([b.prefix, b.suffix, b.decimals, b.value, b.down], ['+', '万', 1, 3.2, true])
  assert.equal(parseStat('转化率|12.8%')!.delta, '')
  assert.equal(parseStat('标签|没有数字'), null)
  assert.equal(formatStat(1286430, 0, true), '1,286,430')
  assert.equal(formatStat(3.2, 1, false), '3.2')
})

test('数字滚动：单调、起点 0、终点精确落在目标值', () => {
  const it = parseStat('x|128.6万')!
  assert.equal(statValueAt(it, 0), 0)
  assert.equal(statValueAt(it, 1), 128.6)
  let prev = -1
  for (let i = 0; i <= 20; i++) { const v = statValueAt(it, i / 20); assert.ok(v >= prev); prev = v }
  assert.equal(formatStat(statValueAt(it, 1), it.decimals, it.commas), '128.6')
})

test('数据强调排期：逐张顺延、整体放进窗口、平移不变；窗口越长滚得越慢', () => {
  const s = statSchedule(3, [0, 300])
  assert.equal(s.slots.length, 3)
  for (let i = 1; i < 3; i++) assert.ok(s.slots[i].start > s.slots[i - 1].start)
  for (const sl of s.slots) assert.ok(sl.start < sl.countStart && sl.countStart < sl.countEnd && sl.pillStart < sl.end)
  assert.ok(s.slots[2].end + 24 <= 300)
  assert.deepEqual(statSchedule(3, [100, 400]).slots.map((x) => x.start - 100), s.slots.map((x) => x.start))
  assert.ok(statSchedule(3, [0, 900]).count >= s.count)
})

test('数据强调：条数不对 / 窗口过短 / 文字放不下 中文报错，不静默加速', () => {
  assert.throws(() => statSchedule(0, [0, 300]), /1–3/)
  assert.throws(() => statSchedule(4, [0, 900]), /1–3/)
  assert.throws(() => statSchedule(3, [0, 80]), /至少需要 \d+ 帧，窗口只有 80 帧/)
  const n = COMPONENTS.stat.normalize
  assert.match(n({ items: ITEMS }, stage, [0, 80]).errors.join(), /至少需要/)
  assert.match(n({ items: [] }, stage, [0, 300]).errors.join(), /至少要 1 项/)
  assert.match(n({ items: ['a|1', 'b|2', 'c|3', 'd|4'] }, stage, [0, 300]).errors.join(), /最多 3 项/)
  assert.match(n({ items: ['标签|没有数字'] }, stage, [0, 300]).errors.join(), /没有数字/)
  assert.match(n({ items: ['|5'] }, stage, [0, 300]).errors.join(), /缺少标签/)
  assert.match(n({ items: ['标签|1234567890123'] }, stage, [0, 300]).errors.join(), /12 位/)
  assert.match(n({ items: ['这是一个超过十六个字的特别特别长的标签文字|5'] }, stage, [0, 300]).errors.join(), /16 个字/)
  assert.deepEqual(n({ items: ITEMS }, stage, [0, 300]).errors, [])
})

test('数据强调：逐帧状态（未出现 / 滚动中 / 落定 / 变化胶囊 / 淡出）', () => {
  const r = COMPONENTS.stat.normalize({ title: '战绩', items: ITEMS }, stage, [0, 300])
  const at = (f: number, st = stage) => { const n = COMPONENTS.stat.renderFrame(r.params, 0, ctxAt(f, 0, 300, st)); return n ? toHtml(n) : '' }
  const s = statSchedule(3, [0, 300])
  assert.doesNotMatch(at(1), /播放量/)
  assert.match(at(s.slots[0].start + 2), /播放量/)
  assert.doesNotMatch(at(s.slots[0].start + 2), /涨粉/)
  assert.match(at(s.slots[1].start + 2), /涨粉/)
  // 滚动中尚未到 128.6：不含完整数字；落定后含
  const mid = at(Math.floor((s.slots[0].countStart + s.slots[0].countEnd) / 2))
  assert.doesNotMatch(mid, />8<\/span>.*>6<\/span>.*万/)
  const done = at(s.slots[2].end + 6)
  for (const k of ['>1<', '>2<', '>8<', '>.<', '>6<', '万', '320%', '4.2%', '#ff7a7a', '#4ade80']) assert.ok(done.includes(k), k)
  // 胶囊在数字滚完前后淡入
  const pill = (f: number) => /opacity:([\d.]+)[^>]*><span style="color:#4ade80">↑ 320%/.exec(at(f))?.[1]
  assert.equal(pill(s.slots[0].pillStart - 1), '0')
  assert.equal(pill(s.slots[0].end + 2), '1')
  assert.equal(at(299), '')
  assert.equal(at(120), at(120))
})

test('数据强调：版式横竖屏都在画面内、水平居中、不互相重叠，尺寸随 u 缩放', () => {
  const sets = [['标签|128.6万|↑ 320%'], ITEMS.slice(0, 2), ITEMS]
  for (const st of [stage, land, makeStage(540, 960, 30, 300)]) {
    for (const raw of sets) {
      const L = statLayout(st, raw.map((x) => parseStat(x)!), true, 64)
      assert.ok(L.fits, `${st.width}x${st.height} n=${raw.length}`)
      L.cards.forEach((c, i) => {
        assert.ok(c.x >= 0 && c.x + c.w <= st.width && c.y > L.titleY && c.y + c.h <= st.height, `${st.width}x${st.height} n=${raw.length}`)
        if (i) assert.ok(L.land ? c.x >= L.cards[i - 1].x + L.cards[i - 1].w : c.y >= L.cards[i - 1].y + L.cards[i - 1].h)
      })
      const x0 = L.cards[0].x
      const x1 = L.cards[L.cards.length - 1].x + L.cards[L.cards.length - 1].w
      assert.ok(Math.abs(x0 + x1 - st.width) < 1e-6)
    }
  }
  const a = statLayout(stage, ITEMS.map((x) => parseStat(x)!), false, 64)
  const b = statLayout(makeStage(540, 960, 30, 300), ITEMS.map((x) => parseStat(x)!), false, 64)
  assert.ok(Math.abs(a.cards[0].numFs / 2 - b.cards[0].numFs) < 1e-6)
  assert.ok(a.cards[0].w / 1080 > 0.9)
})

test('数据强调：压力用例（最大位数 / 长标签）不越界，确定性与渲染顺序无关', () => {
  const stress = ['这是一个很长很长的指标标签呀|9,999,999,999|较上周同期 ↑ 3200%', '第二个很长的标签文字内容|¥88,888.88万|↓ 99.99%', '三|0.5|↑ 1']
  const r = COMPONENTS.stat.normalize({ title: '标题', items: stress }, stage, [0, 300])
  assert.deepEqual(r.errors, [])
  const L = statLayout(stage, r.params.items.map((x: string) => parseStat(x)!), true, 64)
  assert.ok(L.fits)
  // 过宽的数字在 3 项横屏放不下报错而不是溢出
  const wide = '标签|999,999,999,999亿亿亿亿亿亿|↑ 1'
  assert.match(COMPONENTS.stat.normalize({ items: [wide, wide, wide] }, land, [0, 300]).errors.join(), /放不下/)
  assert.deepEqual(COMPONENTS.stat.normalize({ items: stress }, land, [0, 300]).errors, [])

  const t = makeTimeline(10)
  const mk = () => planLayer(t, { width: 540, height: 960, captions: false, extra: [{ id: 's', component: 'stat', startFrame: 10, endFrame: 260, params: { items: ITEMS } }] })
  const plan = mk()
  assert.ok(plan.instances.some((x) => x.component === 'stat'))
  const total = Math.min(plan.totalFrames, 270)
  const fwd = Array.from({ length: total }, (_, f) => frameHtml(plan, f))
  const rev = Array.from({ length: total }, (_, k) => frameHtml(plan, total - 1 - k)).reverse()
  assert.deepEqual(fwd, rev)
  assert.deepEqual(fwd, Array.from({ length: total }, (_, f) => frameHtml(mk(), f)))
  assert.throws(() => planLayer(t, { extra: [{ component: 'stat', startFrame: 0, endFrame: 40, params: { items: ITEMS } }] }), /至少需要/)
})
