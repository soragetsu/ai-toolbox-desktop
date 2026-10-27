/**
 * 动效数学与三个整场图解组件（steps / breakdown / balance / points）：纯函数、离线，含确定性。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import {
  COMPONENTS, back, balanceLayout, balanceSchedule, beamAngle, bezier, bezierPath, breakdownSchedule, cardFontSize, cardSlots, expo, frameHtml, frameTable, labelFontSize, linkPoints, makeStage, out5, pageHtml, planLayer, pointsLayout, pointsSchedule, settle, splitItem, stampMotion, stampPulse,
  smooth5, spring, stepsSchedule, strokeDash, toHtml, vis, type FrameCtx,
} from '../src/index'
import { makeTimeline } from './fixture'

const stage = makeStage(1080, 1920, 30, 200)
const ctxAt = (frame: number, startFrame = 0, endFrame = 200, st = stage): FrameCtx => ({ frame, stage: st, startFrame, endFrame })

// ---------- easing ----------

test('缓动：端点精确、单调段单调、回弹会过冲后落回', () => {
  for (const fn of [smooth5, out5, expo, back, spring, settle]) {
    assert.equal(fn(0), 0, fn.name)
    assert.ok(Math.abs(fn(1) - 1) < 1e-9, fn.name)
  }
  let prev = -1
  for (let i = 0; i <= 20; i++) { const v = smooth5(i / 20); assert.ok(v >= prev); prev = v }
  prev = -1
  for (let i = 0; i <= 20; i++) { const v = out5(i / 20); assert.ok(v >= prev); prev = v }
  assert.equal(smooth5(0.5), 0.5)
  assert.equal(smooth5(-3), 0)
  assert.equal(smooth5(9), 1)
  for (const fn of [back, spring, settle]) {
    const peak = Math.max(...Array.from({ length: 101 }, (_, i) => fn(i / 100)))
    assert.ok(peak > 1.01, `${fn.name} 应过冲，峰值 ${peak}`)
    assert.ok(Math.abs(fn(0.999) - 1) < 0.02, fn.name)
  }
  assert.equal(expo(1), 1)
})

test('可见度包络与贝塞尔 / 描边生长', () => {
  assert.equal(vis(10, 10, 50, 5), 0)
  assert.equal(vis(15, 10, 50, 5), 1)
  assert.equal(vis(30, 10, 50, 5), 1)
  assert.equal(vis(47.5, 10, 50, 5), 0.5)
  assert.equal(vis(50, 10, null, 5), 1)
  const a: [number, number] = [0, 0]
  const d: [number, number] = [100, 50]
  assert.deepEqual(bezier(a, [10, 0], [90, 50], d, 0), a)
  assert.deepEqual(bezier(a, [10, 0], [90, 50], d, 1), d)
  const mid = bezier(a, [0, 100], [100, -50], d, 0.5)
  assert.deepEqual(mid.map((v) => Math.round(v * 1000) / 1000), [50, 25])
  assert.equal(bezierPath(a, [10, 0.00004], [90, 50], d), 'M 0 0 C 10 0, 90 50, 100 50')
  assert.deepEqual(strokeDash(0), { pathLength: 1, 'stroke-dasharray': 1, 'stroke-dashoffset': '1' })
  assert.equal(strokeDash(0.25)['stroke-dashoffset'], '0.75')
  assert.equal(strokeDash(2)['stroke-dashoffset'], '0')
})

// ---------- steps ----------

test('流程图排期：自动分步 / 指定间隔 / 窗口放不下报错（不加速不补项）', () => {
  const s = stepsSchedule(4, [0, 120], { stepFrames: 0, popFrames: 10, doneFrames: 18, hasDone: true })
  assert.equal(s.step, Math.floor((120 - 18 - 6) / 4))
  assert.deepEqual(s.nodes.map((x) => x[0]), [0, 24, 48, 72])
  assert.deepEqual(s.links[0], [5, 24])
  assert.equal(s.checks.length, 4)
  assert.equal(s.checks[0][0], 96)
  assert.ok(s.done && s.done[1] <= 120)
  assert.equal(stepsSchedule(3, [0, 60], { stepFrames: 10, popFrames: 6, doneFrames: 18, hasDone: false }).checks.length, 0)
  assert.throws(() => stepsSchedule(4, [0, 30], { stepFrames: 0, popFrames: 10, doneFrames: 18, hasDone: true }), /放不下/)
  assert.throws(() => stepsSchedule(4, [0, 60], { stepFrames: 20, popFrames: 10, doneFrames: 18, hasDone: true }), /需要/)
})

test('流程图：校验步骤数；逐帧节点按排期出现、末尾定格全部打勾 + 完成胶囊', () => {
  const bad = COMPONENTS.steps.normalize({ steps: ['一'] }, stage, [0, 200])
  assert.match(bad.errors.join(), /至少要 2 个步骤/)
  assert.match(COMPONENTS.steps.normalize({ steps: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, stage, [0, 200]).errors.join(), /最多 6 个/)
  assert.match(COMPONENTS.steps.normalize({ steps: ['a', 'b', 'c', 'd'], done: '好' }, stage, [0, 20]).errors.join(), /放不下/)
  const r = COMPONENTS.steps.normalize({ steps: ['写文案', '生画面', '配音', '做剪辑'], done: '全搞定', title: '全自动' }, stage, [0, 200])
  assert.deepEqual(r.errors, [])
  const p = r.params
  const at = (f: number) => { const n = COMPONENTS.steps.renderFrame(p, 0, ctxAt(f)); return n ? toHtml(n) : '' }
  const sch = stepsSchedule(4, [0, 200], { stepFrames: p.stepFrames, popFrames: p.popFrames, doneFrames: p.doneFrames, hasDone: true })
  assert.doesNotMatch(at(0), /生画面/)
  assert.match(at(sch.nodes[1][0] + 6), /生画面/)
  assert.doesNotMatch(at(sch.nodes[1][0] - 1), /生画面/)
  assert.match(at(sch.links[0][0] + 3), /stroke-dashoffset/) // 连线在长
  assert.match(at(sch.links[0][0] + 3), /<circle/) // 线头圆点
  const end = at(190)
  assert.match(end, /全搞定/)
  assert.equal((end.match(/stroke-linejoin:round|stroke-linejoin="round"/g) ?? []).length, 4) // 4 个勾
  assert.equal(at(199), '') // 最后一帧淡出到全透明
})

test('流程图：竖屏竖排 / 横屏横排按画布自适应，尺寸随 u 缩放', () => {
  const [a, b, c, d] = linkPoints([100, 100], [100, 400], 40, 0.1)
  assert.deepEqual([a, d], [[100, 148], [100, 352]])
  assert.ok(b[0] !== c[0] || b[1] !== c[1])
  const p = COMPONENTS.steps.normalize({ steps: ['一', '二', '三'], done: '好' }, stage, [0, 200]).params
  const land = makeStage(1920, 1080, 30, 200)
  const half = makeStage(540, 960, 30, 200)
  const html = (st: typeof stage) => toHtml(COMPONENTS.steps.renderFrame(p, 0, ctxAt(150, 0, 200, st))!)
  assert.match(html(stage), /<svg[^>]*viewBox="0 0 1080 1920"/)
  assert.match(html(land), /viewBox="0 0 1920 1080"/)
  assert.match(html(half), /viewBox="0 0 540 960"/)
  // 竖屏：节点同一列（left 相同）；横屏：节点同一行（top 相同）
  const lefts = (s: string) => new Set([...s.matchAll(/left:([\d.]+)px;top:[\d.]+px;width:96px/g)].map((m) => m[1]))
  assert.equal(lefts(html(stage)).size, 1)
})

// ---------- breakdown ----------

test('拆解图排期：三个阶段各自放得下，否则中文报错', () => {
  const s = breakdownSchedule(3, [0, 200], 0.3, 0.7)
  assert.equal(s.split, 60)
  assert.equal(s.fold, 140)
  assert.deepEqual(s.fly.map((x) => x[0]), [60, 64, 68])
  assert.deepEqual(s.fold_.map((x) => x[0]), [140, 142, 144])
  assert.ok(s.panel[1] <= 200)
  assert.throws(() => breakdownSchedule(3, [0, 200], 0.7, 0.3), /splitAt/)
  assert.throws(() => breakdownSchedule(5, [0, 60], 0.3, 0.7), /拆解阶段/)
  assert.throws(() => breakdownSchedule(3, [0, 100], 0.3, 0.95), /收拢阶段/)
})

test('拆解图：校验；卡片落位不越界；概念 → 拆解 → 收拢逐帧状态', () => {
  assert.match(COMPONENTS.breakdown.normalize({ concept: '蒸馏', parts: ['字效'], conclusion: '方法' }, stage, [0, 200]).errors.join(), /至少要 2 个部分/)
  assert.match(COMPONENTS.breakdown.normalize({ concept: '', parts: ['a', 'b'], conclusion: '方法' }, stage, [0, 200]).errors.join(), /没有概念/)
  for (const n of [2, 3, 4, 5]) {
    const { slots, w, hgt } = cardSlots(n, stage, 230)
    for (const [x, y] of slots) assert.ok(x - w / 2 >= 0 && x + w / 2 <= 1080 && y - hgt / 2 > 0 && y + hgt / 2 < 1920, `n=${n}`)
  }
  const r = COMPONENTS.breakdown.normalize({ concept: '蒸馏', parts: ['字效', '排版', '路径'], conclusion: '剪辑手法 → Skill', note: '可复用' }, stage, [0, 200])
  assert.deepEqual(r.errors, [])
  const at = (f: number) => { const n = COMPONENTS.breakdown.renderFrame(r.params, 0, ctxAt(f)); return n ? toHtml(n) : '' }
  assert.match(at(5), /蒸馏/)
  assert.doesNotMatch(at(5), /字效/)
  assert.match(at(80), /字效/)
  assert.match(at(80), /路径/)
  assert.match(at(80), /蒸馏/) // 概念字缩成顶部标题并保留，不留大块空白
  assert.doesNotMatch(at(80), /剪辑手法/)
  assert.match(at(185), /剪辑手法 → Skill/)
  assert.doesNotMatch(at(185), /字效/) // 卡片已收拢进面板
  assert.equal(at(199), '')
})

// ---------- balance ----------

test('天平排期：三阶段放得下，窗口过短中文报错', () => {
  const s = balanceSchedule([0, 200], 0.35, 0.7, true)
  assert.equal(s.tilt[0], 70)
  assert.ok(s.panel![1] <= 200)
  assert.equal(balanceSchedule([0, 200], 0.35, 0.7, false).panel, null)
  assert.throws(() => balanceSchedule([0, 200], 0.7, 0.35, true), /tiltAt/)
  assert.throws(() => balanceSchedule([0, 60], 0.35, 0.7, true), /立起与落盘阶段/)
  assert.throws(() => balanceSchedule([0, 100], 0.35, 0.7, true), /倾斜阶段/)
  assert.throws(() => balanceSchedule([0, 200], 0.35, 0.95, true), /结论阶段/)
})

test('天平：横梁倾角方向 / 过冲 / 落定 / 打平回零；校验；逐帧状态；横竖屏不越界', () => {
  assert.equal(beamAngle('right', 0, 11), 0)
  assert.ok(Math.abs(beamAngle('right', 1, 11) - 11) < 1e-9)
  assert.ok(Math.abs(beamAngle('left', 1, 11) + 11) < 1e-9)
  assert.ok(Math.max(...Array.from({ length: 41 }, (_, i) => beamAngle('right', i / 40, 11))) > 11) // 过冲
  assert.ok(Math.abs(beamAngle('even', 1, 11)) < 1e-9)
  assert.match(COMPONENTS.balance.normalize({ left: '买', right: '' }, stage, [0, 200]).errors.join(), /左右两边/)
  assert.match(COMPONENTS.balance.normalize({ left: '买', right: '租' }, stage, [0, 50]).errors.join(), /立起与落盘/)
  const r = COMPONENTS.balance.normalize({ title: '买还是租', left: '买房', right: '租房', win: 'right', verdict: '先租后买', note: '看现金流' }, stage, [0, 200])
  assert.deepEqual(r.errors, [])
  const at = (f: number, st = stage) => { const n = COMPONENTS.balance.renderFrame(r.params, 0, ctxAt(f, 0, 200, st)); return n ? toHtml(n) : '' }
  assert.doesNotMatch(at(2), /买房/)
  assert.match(at(60), /买房/)
  assert.doesNotMatch(at(60), /更胜一筹/)
  assert.match(at(110), /更胜一筹/)
  assert.doesNotMatch(at(110), /先租后买/)
  assert.match(at(190), /先租后买/)
  assert.equal(at(199), '')
  for (const st of [stage, makeStage(1920, 1080, 30, 200), makeStage(540, 960, 30, 200)]) {
    const L = balanceLayout(st)
    assert.ok(L.pivot[0] - L.half - L.panW / 2 >= 0 && L.pivot[0] + L.half + L.panW / 2 <= st.width, `${st.width}`)
    assert.ok(L.verdictY < st.height && L.baseY < L.verdictY)
  }
})

// ---------- points ----------

test('要点清单排期：逐条间隔匀开、条数与窗口放不下中文报错', () => {
  const s = pointsSchedule(3, [0, 200])
  assert.equal(s.stamps.length, 3)
  assert.ok(s.gap >= 14 && s.gap <= 44)
  assert.ok(s.stamps[2] + 16 <= 200)
  assert.deepEqual(pointsSchedule(3, [100, 300]).stamps.map((x) => x - 100), s.stamps)
  assert.throws(() => pointsSchedule(1, [0, 200]), /2–6/)
  assert.throws(() => pointsSchedule(7, [0, 600]), /2–6/)
  assert.throws(() => pointsSchedule(6, [0, 90]), /至少需要/)
})

test('要点清单：落字形变端点、拆小注、校验、逐帧状态、横竖屏不越界、确定性', () => {
  assert.equal(stampPulse(0), 0)
  assert.equal(stampPulse(1), 0)
  const m0 = stampMotion(0, 1)
  assert.ok(m0.dy < 0 && m0.alpha === 0 && m0.reveal === 0)
  const m1 = stampMotion(1, 1)
  assert.ok(Math.abs(m1.dy) < 1e-9 && m1.scale === 1 && m1.alpha === 1 && m1.reveal === 1)
  assert.deepEqual(splitItem('开头抓人| 先给结果 '), { main: '开头抓人', note: '先给结果' })
  assert.deepEqual(splitItem('只有主词'), { main: '只有主词', note: '' })
  assert.match(COMPONENTS.points.normalize({ items: ['一条'] }, stage, [0, 200]).errors.join(), /至少要 2 条/)
  assert.match(COMPONENTS.points.normalize({ items: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, stage, [0, 600]).errors.join(), /最多 6 条/)
  assert.match(COMPONENTS.points.normalize({ items: ['a', 'b', 'c'] }, stage, [0, 50]).errors.join(), /至少需要/)
  const r = COMPONENTS.points.normalize({ title: '三个理由', items: ['快速上手|五分钟', '稳定可靠', '成本更低|省一半'] }, stage, [0, 200])
  assert.deepEqual(r.errors, [])
  const at = (f: number, st = stage) => { const n = COMPONENTS.points.renderFrame(r.params, 0, ctxAt(f, 0, 200, st)); return n ? toHtml(n) : '' }
  assert.doesNotMatch(at(1), /快速上手/)
  const s = pointsSchedule(3, [0, 200])
  assert.match(at(s.stamps[0] + 5), /快速上手/)
  assert.doesNotMatch(at(s.stamps[0] + 5), /稳定可靠/)
  assert.match(at(s.stamps[1] + 5), /稳定可靠/)
  assert.match(at(190), /省一半/)
  assert.equal(at(199), '')
  assert.equal(at(120), at(120))
  for (const st of [stage, makeStage(1920, 1080, 30, 200), makeStage(540, 960, 30, 200)]) {
    for (const n of [2, 3, 6]) {
      const L = pointsLayout(st, n, true)
      const bottom = L.top + n * L.rowH + (n - 1) * L.gap
      assert.ok(L.top > L.titleY && bottom <= st.height, `${st.width}x${st.height} n=${n}`)
      assert.ok(L.cardW <= st.width)
    }
  }
})

// ---------- 确定性 ----------

test('确定性：两个图解逐帧 HTML 与渲染顺序无关、两次计划一致，且全部走静态可序列化', () => {
  const t = makeTimeline(10)
  const mk = () => planLayer(t, {
    width: 540, height: 960, captions: false,
    extra: [
      { id: 'flow', component: 'steps', startFrame: 10, endFrame: 190, params: { steps: ['写文案', '生画面', '配音'], done: '搞定' } },
      { id: 'bal', component: 'balance', startFrame: 5, endFrame: 205, params: { left: '买房', right: '租房', win: 'even', verdict: '看情况' } },
      { id: 'bd', component: 'breakdown', startFrame: 20, endFrame: 200, params: { concept: '蒸馏', parts: ['字效', '排版', '路径'], conclusion: '方法' } },
    ],
  })
  const plan = mk()
  assert.ok(plan.instances.some((x) => x.component === 'steps') && plan.instances.some((x) => x.component === 'breakdown'))
  const total = Math.min(plan.totalFrames, 210)
  const fwd = Array.from({ length: total }, (_, f) => frameHtml(plan, f))
  const rev = Array.from({ length: total }, (_, k) => frameHtml(plan, total - 1 - k)).reverse()
  assert.deepEqual(fwd, rev)
  const again = mk()
  assert.deepEqual(fwd, Array.from({ length: total }, (_, f) => frameHtml(again, f)))
  assert.ok(frameTable(plan).unique.length > 10)
  assert.throws(() => planLayer(t, { extra: [{ component: 'steps', startFrame: 0, endFrame: 10, params: { steps: ['a', 'b', 'c'] } }] }), /放不下/)
})

// ---------- 截图页 ----------

test('截图页：脚本能编译，图片解码带「只等可见图、失败重试一次」', () => {
  const html = pageHtml({ width: 540, height: 960, fontPath: '/tmp/x.ttf' })
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]
  assert.doesNotThrow(() => new vm.Script(script))
  assert.match(script, /EncodingError/)
  assert.match(script, /图片解码重试失败/)
  assert.match(script, /painted/)
  assert.ok(readFileSync(join(import.meta.dirname, '..', 'THIRD-PARTY-NOTICES.md'), 'utf8').includes('Copyright (c) 2026 阿杜Next'))
})

// ---------- 真渲染（Chromium 截图）后发现的版式问题的回归 ----------

test('拆解图：卡片文字字号随卡片宽高收缩，最长的字一行放得下、序号 + 文字放得进卡高', () => {
  const land = makeStage(1920, 1080, 30, 200)
  const cases: [string, ReturnType<typeof makeStage>, string[]][] = [
    ['竖屏 3 张 6 字', stage, ['教师模型加', '学生模型加', '软标签加强']],
    ['横屏 5 张两行', land, ['教师模型', '学生模型', '软标签', '温度参数', '损失函数']],
  ]
  for (const [name, st, parts] of cases) {
    const { w, hgt } = cardSlots(parts.length, st, 230)
    const fs = cardFontSize(parts, w, hgt, 54 * st.u, st.u)
    assert.ok(fs * Math.max(...parts.map((t) => [...t].length)) <= w, `${name}：一行放不下`)
    assert.ok(fs * (0.5 + 1.15) + 8 * st.u <= hgt, `${name}：卡片高度放不下 ${fs} / ${hgt}`)
  }
  // 默认的 3 张 4 字竖屏卡片不受影响
  const { w, hgt } = cardSlots(3, stage, 230)
  assert.equal(cardFontSize(['大模型', '教小模型', '更快更省'], w, hgt, 54, 1), 54)
})

test('流程图：横排标签字号缩到一行放得下（不低于 6 成）；竖排不变；多行时 text-wrap: balance', () => {
  const land = makeStage(1920, 1080, 30, 210)
  const mk = (steps: string[], st: typeof land) => COMPONENTS.steps.normalize({ steps, done: '好' }, st, [0, 210]).params
  const pc = mk(['写文案', '生成画面', 'AI配音', '一键剪辑'], stage)
  assert.equal(labelFontSize(pc, { column: true, r: 48, centers: [], labels: [] }, stage), 56)
  const lay = (p: ReturnType<typeof mk>, st: typeof land) => {
    const n = p.steps.length
    const aw = p.area.width * st.width
    return { column: false, r: 48, centers: [], labels: Array.from({ length: n }, () => ({ x: 0, y: 0, w: aw / n, align: 'center' as const })) }
  }
  const four = mk(['写文案', '生成画面', 'AI配音', '一键剪辑'], land)
  const f4 = labelFontSize(four, lay(four, land), land)
  assert.ok(f4 * 4 <= (0.84 * 1920) / 4 && f4 <= 56 * land.u, `四步横排 ${f4}`)
  const six = mk(['确定选题方向', '写好口播文案', '生成画面素材', 'AI智能配音', '一键自动剪辑', '导出发布'], land)
  assert.equal(labelFontSize(six, lay(six, land), land), 56 * land.u * 0.6)
  const html = toHtml(COMPONENTS.steps.renderFrame(six, 0, ctxAt(150, 0, 210, land))!)
  assert.match(html, /text-wrap:balance/)
  assert.doesNotMatch(toHtml(COMPONENTS.steps.renderFrame(pc, 0, ctxAt(150, 0, 210))!), /text-wrap/)
})
