/**
 * render-kit 纯函数部分：组件排期与逐帧快照、时间线 → 组件映射、分片、FFmpeg 参数。全部离线，不需要 Electron / FFmpeg。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginContext } from '@toolbox/plugin-sdk'
import renderKit, {
  COMPONENTS, LayerError, activeEnd, alphaEncodeArgs, buildCues, captions, defaultConcurrency, entryPhases, formatNumber, frameBatches, frameHtml,
  frameTable, frameToSample, h, iconFor, layerInputArgs, makeStage, mergeParams, num, overlayArgs, parseCounterText, planId, planLayer, rankingSchedule,
  rankingSfxEvents, runBatches, runLayer, scheduleCaptions, setRenderHost, sfxTrackArgs, shardCount, splitEmphasis, splitLines, toHtml, wipeSpan,
  withDeterminismGuard, type CaptionUnit, type FrameCtx,
} from '../src/index'
import { makeTimeline } from './fixture'

const stage = makeStage(1080, 1920, 30, 300)
const ctxAt = (frame: number, startFrame = 0, endFrame = 300): FrameCtx => ({ frame, stage, startFrame, endFrame })
const units = (spec: [string, number, number, string?][]): CaptionUnit[] => spec.map(([text, s, e, role]) => ({ text, startFrame: s, endFrame: e, ...(role ? { role } : {}) }))

// ---------- html ----------

test('html：转义、数字去浮点尾巴、不允许事件属性 / 奇怪标签', () => {
  assert.equal(toHtml(h('div', { opacity: 0.1 + 0.2, left: 10 }, ['<b>&"'])), '<div style="opacity:0.3;left:10px">&lt;b&gt;&amp;&quot;</div>')
  assert.equal(num(-0.0001), '0')
  assert.equal(toHtml(h('svg', undefined, [], { viewBox: '0 0 24 24' })), '<svg viewBox="0 0 24 24"></svg>')
  assert.throws(() => toHtml(h('div', undefined, [], { onclick: 'x' })), /不允许的属性/)
  assert.throws(() => toHtml(h('scr ipt')), /不允许的标签/)
})

test('参数合并：只收默认值里有的键，类型不对用默认并提示', () => {
  const w: string[] = []
  const p = mergeParams({ a: 1, b: { c: 'x', d: true }, e: [1] }, { a: 'no', b: { c: 'y', z: 1 }, e: [2, 3], f: 1 }, '', w)
  assert.deepEqual(p, { a: 1, b: { c: 'y', d: true }, e: [2, 3] })
  assert.equal(w.length, 3)
})

// ---------- 字幕（SPEC Q4） ----------

test('字幕排期：提前 / 拖尾只放大可见包络，不改单元时间；cut 截断到下一块开口', () => {
  const us = units([['一', 10, 15], ['二', 15, 20], ['三', 22, 30], ['四', 30, 36]])
  const before = JSON.stringify(us)
  const s = scheduleCaptions(us, [{ units: [0, 1] }, { units: [2, 3] }], { leadFrames: 3, tailFrames: 8, handoff: 'cut' }, 100)
  assert.equal(JSON.stringify(us), before)
  assert.deepEqual(s[0].timed, [10, 20])
  assert.deepEqual(s[0].visible, [7, 22]) // 拖尾 28 被截到下一块开口 22
  assert.deepEqual(s[1].visible, [22, 44])
  const o = scheduleCaptions(us, [{ units: [0, 1] }, { units: [2, 3] }], { leadFrames: 3, tailFrames: 8, handoff: 'overlap' }, 100)
  assert.deepEqual(o[0].visible, [7, 28])
  assert.deepEqual(o[1].visible, [19, 44])
})

test('字幕排期：cut 按说话人分开算，不同说话人互不截断；包不住念白直接报错', () => {
  const us = units([['甲', 10, 20, 'A'], ['乙', 15, 25, 'B'], ['丙', 22, 30, 'A']])
  const s = scheduleCaptions(us, [{ units: [0, 0], role: 'A' }, { units: [1, 1], role: 'B' }, { units: [2, 2], role: 'A' }], { leadFrames: 0, tailFrames: 10, handoff: 'cut' }, 100)
  assert.deepEqual(s[0].visible, [10, 22])
  assert.deepEqual(s[1].visible, [15, 35])
  const bad = units([['甲', 10, 30], ['乙', 20, 40]])
  assert.throws(() => scheduleCaptions(bad, [{ units: [0, 0] }, { units: [1, 1] }], { leadFrames: 0, tailFrames: 0, handoff: 'cut' }, 100), /包不住念白/)
})

test('字幕：当前词独占（识别词时间重叠时，下一个开始上一个立刻失去「当前」）', () => {
  const us = units([['千', 10, 20], ['万', 16, 24], ['别', 24, 30]])
  assert.equal(activeEnd(us, 0), 16)
  assert.equal(activeEnd(us, 1), 24)
  assert.equal(activeEnd(us, 2), 30)
})

test('字幕：自动切块（句末必断、逗号够长才断、上限）+ 结构化折行 + 超限报错', () => {
  const us = units([...'今天说三件事，第一件很重要。第二件'].map((c, i) => [c, i * 5, i * 5 + 5] as [string, number, number]))
  // 标点附着在前一个单元上（与 clone 的显示单元一致）
  const merged: CaptionUnit[] = []
  for (const u of us) /[，。]/.test(u.text) ? (merged[merged.length - 1].text += u.text) : merged.push(u)
  const cues = buildCues(merged, { maxUnits: 24 })
  assert.deepEqual(cues.map((c) => merged.slice(c.units[0], c.units[1] + 1).map((u) => u.text).join('')), ['今天说三件事，', '第一件很重要。', '第二件'])
  assert.deepEqual(buildCues(merged, { maxUnits: 4 }).map((c) => c.units[1] - c.units[0] + 1), [4, 4, 4, 3])
  assert.deepEqual(splitLines(0, 13, 12), [[0, 11], [12, 13]])
  const r = captions.normalize({ units: merged, cues: [{ units: [0, 14] }], layout: { maxUnitsPerLine: 6, maxLines: 2 } }, stage, [0, 300])
  assert.match(r.errors.join(), /超过每行 6 × 2 行/)
  const reg = captions.normalize({ units: merged, regions: { default: [null, null] } }, stage, [0, 300])
  assert.match(reg.errors.join(), /必须等于全片 300 帧/)
})

test('字幕逐帧：current 只亮当前词、trail 说过的保持亮、wipe 按词时长裁切；cut 交接后同一时刻只有一块', () => {
  const us = units([['千', 10, 20], ['万', 20, 30], ['别', 30, 40], ['买', 50, 60]])
  const mk = (motion: object) => captions.normalize({ units: us, cues: [{ units: [0, 2] }, { units: [3, 3] }], motion, timing: { leadFrames: 0, tailFrames: 30, handoff: 'cut' } }, stage, [0, 300]).params
  const hot = '#ffd84a'
  const count = (html: string) => html.split(`color:${hot}`).length - 1
  const cur = mk({ highlight: 'current', cueIn: 'none' })
  const at = (p: any, f: number) => toHtml(captions.renderFrame(p, 0, ctxAt(f)))
  assert.equal(count(at(cur, 25)), 1)
  assert.match(at(cur, 25), new RegExp(`color:${hot}[^>]*>万<`))
  const trail = mk({ highlight: 'trail', cueIn: 'none' })
  assert.equal(count(at(trail, 35)), 3)
  assert.equal(count(at(trail, 5)), 0)
  const wipe = mk({ highlight: 'current', highlightTransition: 'wipe', cueIn: 'none' })
  assert.match(at(wipe, 24), /clip-path:inset\(0 50% 0 0\)/)
  assert.equal((at(cur, 52).match(/data-cue/g) ?? []).length, 1)
  assert.match(at(cur, 52), /data-cue="c2"/)
  assert.equal(captions.renderFrame(cur, 0, ctxAt(95)), null)
})

test('字幕：styleRules 按角色 / 时间窗覆盖样式；windows 之外不出字幕', () => {
  const us = units([['甲', 0, 10, 'A'], ['乙', 20, 30, 'B']])
  const p = captions.normalize({ units: us, styleRules: [{ role: 'B', style: { color: '#00ff00' } }, { window: [25, 30], style: { color: '#0000ff' } }], windows: [[0, 28]], motion: { cueIn: 'none', highlight: 'off' } }, stage, [0, 300]).params
  assert.match(toHtml(captions.renderFrame(p, 0, ctxAt(5))), /color:#ffffff/)
  assert.match(toHtml(captions.renderFrame(p, 0, ctxAt(22))), /color:#00ff00/)
  assert.match(toHtml(captions.renderFrame(p, 0, ctxAt(26))), /color:#0000ff/)
  assert.equal(captions.renderFrame(p, 0, ctxAt(29)), null)
})

// ---------- 榜单（SPEC Q5） ----------

test('榜单入场两相：长窗口用期望值、短窗口按比例、1 帧窗口无动画；下落型 / 竖排落位放末尾', () => {
  assert.deepEqual(entryPhases(30, 6, 8, false), { appear: 6, moveStart: 6, move: 8 })
  assert.deepEqual(entryPhases(30, 6, 8, true), { appear: 6, moveStart: 22, move: 8 })
  assert.deepEqual(entryPhases(7, 6, 8, false), { appear: 3, moveStart: 3, move: 4 })
  assert.deepEqual(entryPhases(2, 6, 8, false), { appear: 1, moveStart: 1, move: 1 })
  assert.deepEqual(entryPhases(1, 6, 8, false), { appear: 0, moveStart: 0, move: 0 })
})

test('榜单排期：窗口必须在外窗口内、互不重叠；分档板至少 2 帧；预置条目开头就在', () => {
  const base = { mode: 'column' as const, appearFrames: 6, moveFrames: 8, drop: false }
  assert.throws(() => rankingSchedule({ ...base, items: [{ label: 'a', window: [10, 30] }, { label: 'b', window: [20, 40] }] }, [0, 100]), /重叠/)
  assert.throws(() => rankingSchedule({ ...base, items: [{ label: 'a', window: [90, 120] }] }, [0, 100]), /不在外窗口/)
  assert.throws(() => rankingSchedule({ ...base, mode: 'tiers', items: [{ label: 'a', window: [10, 11] }] }, [0, 100]), /至少 2 帧/)
  const s = rankingSchedule({ ...base, items: [{ label: '预置', preset: true }, { label: 'a', window: [10, 40] }, { label: 'b', window: [40, 45] }] }, [0, 100])
  assert.deepEqual(s.items[0].hold, [0, 100])
  assert.deepEqual(s.items[1].appear, [10, 16])
  assert.deepEqual(s.items[1].move, [32, 40]) // 竖排：落位 = 窗口止点 − 移动帧
  assert.deepEqual(s.items[1].hold, [10, 100])
  assert.deepEqual(s.items[2].appear, [40, 42])
  assert.deepEqual(s.items[2].move, [42, 45])
})

test('领奖台：触发严格递增、在 [外窗口起点, 终止) 内；独占段 / 累积段', () => {
  const base = { mode: 'podium' as const, appearFrames: 4, moveFrames: 4, drop: false }
  assert.throws(() => rankingSchedule({ ...base, items: [{ label: '三', at: 20 }, { label: '二', at: 20 }] }, [0, 100], 90), /严格递增/)
  assert.throws(() => rankingSchedule({ ...base, items: [{ label: '三', at: 95 }] }, [0, 100], 90), /不在/)
  const s = rankingSchedule({ ...base, items: [{ label: '三', at: 10, rank: 3 }, { label: '二', at: 30, rank: 2 }, { label: '一', at: 60, rank: 1 }] }, [0, 100], 90)
  assert.deepEqual(s.items.map((x) => x.window), [[10, 30], [30, 60], [60, 90]])
  assert.deepEqual(s.items.map((x) => x.hold), [[10, 100], [30, 100], [60, 100]])
})

test('榜单音效 = 同一张排期推出：出现在窗口第一帧、落位在落位起点，按帧排序', () => {
  const s = rankingSchedule({ mode: 'column', appearFrames: 6, moveFrames: 8, drop: false, items: [{ label: 'a', window: [10, 40] }, { label: 'b', window: [50, 51] }, { label: 'p', preset: true }] }, [0, 100])
  assert.deepEqual(rankingSfxEvents(s, 'r').map((e) => [e.frame, e.kind]), [[10, 'appear'], [32, 'move'], [50, 'appear']])
  // 画面同帧：第 10 帧前看不到 a，第 10 帧起出现
  const p = COMPONENTS.ranking.normalize({ items: [{ label: '甲条', window: [10, 40] }], outer: [0, 100] }, stage, [0, 100]).params
  assert.doesNotMatch(toHtml(COMPONENTS.ranking.renderFrame(p, 0, ctxAt(9, 0, 100))), /甲条/)
  assert.match(toHtml(COMPONENTS.ranking.renderFrame(p, 0, ctxAt(10, 0, 100))), /甲条/)
  assert.match(toHtml(COMPONENTS.ranking.renderFrame(p, 0, ctxAt(99, 0, 100))), /甲条/)
})

// ---------- 其他组件 ----------

test('大字 / 贴纸 / 计数器 / 转场：纯函数小件', () => {
  assert.deepEqual(splitEmphasis('到手价19.9元', ['19.9']), [{ text: '到手价', hot: false }, { text: '19.9', hot: true }, { text: '元', hot: false }])
  assert.deepEqual(parseCounterText('涨了 98%'), { prefix: '涨了 ', value: 98, suffix: '%', decimals: 0 })
  assert.deepEqual(parseCounterText('¥1,299.50 到手'), { prefix: '¥', value: 1299.5, suffix: ' 到手', decimals: 2 })
  assert.equal(parseCounterText('没有数字'), null)
  assert.equal(formatNumber(1234567.891, 1, true), '1,234,567.9')
  assert.equal(iconFor('点个关注'), 'plus')
  assert.equal(iconFor('小黄车'), 'cart')
  assert.deepEqual(wipeSpan(0), [0, 0])
  assert.deepEqual(wipeSpan(0.5), [0, 1])
  assert.deepEqual(wipeSpan(1), [1, 1])
  const head = COMPONENTS.headline.normalize({ text: '' }, stage, [0, 10])
  assert.match(head.errors.join(), /没有文字/)
  const st = COMPONENTS.sticker.normalize({ text: '好耶😀' }, stage, [0, 10])
  assert.match(st.warnings.join(), /系统表情字体/)
  // 计数器在窗口末尾停在终值
  const c = COMPONENTS.progress.normalize({ mode: 'counter', from: 0, to: 98, suffix: '%', countFrames: 10 }, stage, [0, 30]).params
  assert.match(toHtml(COMPONENTS.progress.renderFrame(c, 0, ctxAt(29, 0, 30))), />98%</)
  assert.match(toHtml(COMPONENTS.progress.renderFrame(c, 0, ctxAt(0, 0, 30))), />\d{1,2}%</)
  assert.doesNotMatch(toHtml(COMPONENTS.progress.renderFrame(c, 0, ctxAt(0, 0, 30))), />98%</)
})

// ---------- 时间线 → 动画层 ----------

test('planLayer：模板事件映射到组件；榜单窗口来自语义标记，音效与揭晓同帧；素材 / 音乐跳过', () => {
  const t = makeTimeline(20)
  assert.ok(Math.abs(t.durationMs - 20000) < 1500, `时长 ${t.durationMs}`)
  const plan = planLayer(t, { width: 540, height: 960 })
  const kinds = plan.instances.map((x) => x.component).sort()
  assert.deepEqual(kinds, ['captions', 'headline', 'ranking'])
  const rank = plan.instances.find((x) => x.component === 'ranking')!
  const items = rank.params.schedule.items as any[]
  assert.deepEqual(items.map((x) => x.label), ['电池不到四千', '没有防抖', '发烫的旗舰机'])
  assert.equal(items[2].window[0], t.marks.reveal.startFrame)
  assert.equal(items[2].window[1], t.marks.reveal.endFrame)
  const appear = plan.sfx.filter((e) => e.kind === 'appear').map((e) => e.frame)
  assert.deepEqual(appear, items.map((x) => x.window[0]))
  // 模板的 sfx 事件（揭晓前 120ms）变成音效点
  const hit = plan.sfx.find((e) => e.kind === 'hit')!
  assert.equal(hit.frame, t.marks.reveal.startFrame - Math.round(120 / (1000 / 30)))
  const head = plan.instances.find((x) => x.component === 'headline')!
  assert.equal(head.params.text, '三')
  const cap = plan.instances.find((x) => x.component === 'captions')!
  // 标记后紧跟的「，」挂回前一个字，逗号处断块
  const texts = cap.params.schedule.map((c: any) => cap.params.units.slice(c.units[0], c.units[1] + 1).map((u: any) => u.text).join(''))
  assert.ok(texts.includes('发烫的旗舰机，'), texts.join(' / '))
  // 槽位边界强制断块：没有一块跨两个槽位
  for (const c of cap.params.schedule) {
    const slots = new Set(t.units.slice(c.units[0], c.units[1] + 1).map((u) => u.slot))
    assert.equal(slots.size, 1)
  }
})

test('planLayer：参数覆盖、额外组件、错误汇总成中文 LayerError', () => {
  const t = makeTimeline(12)
  const plan = planLayer(t, {
    width: 540, height: 960, captions: { paint: { activeColor: '#ff0000' } }, progressBar: true,
    extra: [{ component: 'sticker', startFrame: 30, endFrame: 90, params: { text: '点个关注' } }, { component: 'transition', startFrame: 100, endFrame: 110, params: { kind: 'flash' } }],
  })
  assert.equal(plan.instances.find((x) => x.component === 'captions')!.params.paint.activeColor, '#ff0000')
  assert.ok(plan.instances.some((x) => x.id === 'progress-bar'))
  assert.equal(plan.instances[plan.instances.length - 1].component, 'transition') // 转场在最上层
  assert.throws(() => planLayer(t, { extra: [{ component: 'headline', startFrame: 0, endFrame: 10, params: { text: '' } }] }), LayerError)
  assert.throws(() => planLayer(t, { width: 1081 }), /尺寸/)
})

test('确定性：同一计划逐帧 HTML 与渲染顺序无关；planId 稳定；空白帧为空串；去重表正确', () => {
  const t = makeTimeline(10)
  const plan = planLayer(t, { width: 540, height: 960, progressBar: true })
  const fwd = Array.from({ length: plan.totalFrames }, (_, f) => frameHtml(plan, f))
  const rev = Array.from({ length: plan.totalFrames }, (_, k) => frameHtml(plan, plan.totalFrames - 1 - k)).reverse()
  assert.deepEqual(fwd, rev)
  const again = planLayer(makeTimeline(10), { width: 540, height: 960, progressBar: true })
  assert.equal(planId(plan), planId(again))
  assert.notEqual(planId(plan), planId(planLayer(t, { width: 540, height: 960 })))
  const tb = frameTable(plan)
  assert.equal(tb.index.length, plan.totalFrames)
  for (let f = 0; f < plan.totalFrames; f += 7) assert.equal(tb.unique[tb.index[f]], fwd[f])
  const quiet = planLayer(t, { width: 540, height: 960, captions: false })
  assert.equal(frameHtml(quiet, 0), '') // 第一个事件之前全透明
})

test('确定性守卫：组件里调 Date.now / Math.random / fetch 直接抛错，守卫结束后恢复', () => {
  const plan = planLayer(makeTimeline(6), { width: 540, height: 960 })
  const orig = COMPONENTS.captions.renderFrame
  try {
    COMPONENTS.captions.renderFrame = () => { Math.random(); return null }
    assert.throws(() => frameHtml(plan, 10), /不允许调用 Math\.random/)
    COMPONENTS.captions.renderFrame = () => { Date.now(); return null }
    assert.throws(() => frameHtml(plan, 10), /Date\.now/)
  } finally {
    COMPONENTS.captions.renderFrame = orig
  }
  assert.equal(typeof Math.random(), 'number')
  assert.ok(Date.now() > 0)
  assert.equal(withDeterminismGuard(() => 1 + 1), 2)
})

// ---------- 分片 ----------

test('并发：CPU 核数一半起步，受「核数 − 2」与「内存一半 ÷ 1 GB」约束，至少 1', () => {
  const GB = 1024 ** 3
  assert.equal(defaultConcurrency(4, 4 * GB), 2)
  assert.equal(defaultConcurrency(16, 16 * GB), 8)
  assert.equal(defaultConcurrency(16, 4 * GB), 2)
  assert.equal(defaultConcurrency(2, 8 * GB), 1)
  assert.equal(defaultConcurrency(1, 1 * GB), 1)
  assert.deepEqual(frameBatches(65, 30), [[0, 30], [30, 60], [60, 65]])
  assert.equal(shardCount(8, 3), 3)
})

test('分批执行：空闲 worker 领下一批；失败的批次换新 worker 重试一次；结果与 worker 无关', async () => {
  const out: number[] = []
  let opened = 0
  let flaky = true
  await runBatches(frameBatches(10, 3), 3, async (i) => { opened++; return { i } }, async (_w, [a, b]) => {
    if (a === 3 && flaky) { flaky = false; throw new Error('窗口崩了') }
    for (let k = a; k < b; k++) out[k] = k * k
  }, async () => {})
  assert.deepEqual(out, Array.from({ length: 10 }, (_, k) => k * k))
  assert.equal(opened, 4)
  await assert.rejects(runBatches(frameBatches(4, 2), 2, async () => ({}), async () => { throw new Error('一直坏') }, async () => {}), /一直坏/)
})

// ---------- FFmpeg 参数 ----------

test('FFmpeg：透明层编码 / overlay / 音效轨 / VP9 alpha 解码器', () => {
  assert.deepEqual(alphaEncodeArgs({ pattern: 'seq/%06d.png', fps: 30, codec: 'qtrle', out: 'l.mov' }).slice(-6), ['-c:v', 'qtrle', '-pix_fmt', 'argb', '-an', 'l.mov'])
  const vp9 = alphaEncodeArgs({ pattern: 'seq/%06d.png', fps: 30, codec: 'vp9', out: 'l.webm' })
  assert.ok(vp9.includes('yuva420p') && vp9.includes('libvpx-vp9'))
  assert.deepEqual(layerInputArgs('a.webm'), ['-c:v', 'libvpx-vp9', '-i', 'a.webm'])
  assert.deepEqual(layerInputArgs('a.mov'), ['-i', 'a.mov'])
  const ov = overlayArgs({ base: 'b.mp4', layer: 'l.mov', out: 'o.mp4', width: 1080, height: 1920, fps: 30, sfx: 's.wav', baseHasAudio: true })
  const fc = ov[ov.indexOf('-filter_complex') + 1]
  assert.match(fc, /overlay=0:0:eof_action=pass/)
  assert.match(fc, /\[0:a\]\[2:a\]amix=inputs=2:normalize=0/)
  const ov2 = overlayArgs({ base: 'b.mp4', layer: 'l.mov', out: 'o.mp4', width: 1080, height: 1920, fps: 30, baseHasAudio: false })
  assert.ok(!ov2.includes('-c:a'))
  assert.equal(frameToSample(45, 30), 72000)
  assert.equal(frameToSample(1, 29.97), 1602)
  const sfx = sfxTrackArgs({ events: [{ frame: 30, kind: 'appear', source: 'a' }, { frame: 45, kind: 'move', source: 'a' }, { frame: 60, kind: 'appear', source: 'b' }], fps: 30, totalFrames: 90, out: 's.wav' })!
  const sfc = sfx[sfx.indexOf('-filter_complex') + 1]
  assert.match(sfc, /asplit=2\[appear0\]\[appear1\]/)
  assert.match(sfc, /adelay=delays=48000S:all=1/)
  assert.match(sfc, /adelay=delays=72000S:all=1/)
  assert.match(sfc, /amix=inputs=3:normalize=0.*apad=whole_len=144000,atrim=end_sample=144000/)
  assert.equal(sfxTrackArgs({ events: [], fps: 30, totalFrames: 90, out: 's.wav' }), null)
})

// ---------- 工具 ----------

test('render.layer：没有注入离屏渲染宿主时给中文错误；报价为本机', async () => {
  const tool = renderKit.tools.find((x) => x.name === 'render.layer')!
  assert.equal(tool.estimate!({}, 'local').totalCredits, 0)
  setRenderHost(undefined)
  const ctx = { dataDir: '.', settings: {}, log() {}, progress() {}, cloud: async () => ({}) } as unknown as PluginContext
  await assert.rejects(runLayer({ timeline: makeTimeline(3) }, ctx), /离屏窗口/)
})
