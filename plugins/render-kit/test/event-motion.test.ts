import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPONENTS, applyEventMotion, frameHtml, h, makeStage, toHtml, type EventMotion, type FrameCtx, type LayerPlan, type VNode } from '../src/index'

const stage = makeStage(1080, 1080, 30, 90)
const ctxAt = (frame: number): FrameCtx => ({ frame, stage, startFrame: 0, endFrame: 90 })
const base = () => h('div', undefined, [h('span', undefined, '一'), h('span', undefined, '二'), h('span', undefined, '三')])
const at = (node: VNode, motion: EventMotion, frame: number) => applyEventMotion(node, motion, ctxAt(frame))

test('motion.stagger：第 3 个子元素在 2×staggerMs 后开始，并在 durationMs 内完成', () => {
  const m: EventMotion = { kind: 'stagger', staggerMs: 100, durationMs: 200, easing: 'linear', from: 'bottom', target: 'items' }
  const at6 = at(base(), m, 6).children![2] as VNode
  const at9 = at(base(), m, 9).children![2] as VNode
  const at12 = at(base(), m, 12).children![2] as VNode
  assert.equal(at6.style?.opacity, '0')
  assert.equal(at9.style?.opacity, '0.5')
  assert.equal(at12.style?.opacity, '1')
  assert.match(String(at9.style?.transform), /translate\(0px, 32px\)/)
})

test('motion.reveal：逐字遮罩揭开，第 2 字在第 200ms 帧揭开一半', () => {
  const m: EventMotion = { kind: 'reveal', staggerMs: 100, durationMs: 200, easing: 'linear', target: 'words' }
  const text = h('div', undefined, 'AB')
  assert.match(toHtml(at(text, m, 6)), /opacity:0\.5/)
  assert.match(toHtml(at(text, m, 6)), /translateY\(50%\)/)
  assert.doesNotMatch(toHtml(at(text, m, 12)), /opacity:0(?:;|\")/)
  assert.doesNotMatch(toHtml(at(text, m, 12)), /translateY\((?:50|100)%\)/)
})

test('motion.emphasis：第 300ms 帧脉冲到 1.16 倍，结束保持变色加粗', () => {
  const m: EventMotion = { kind: 'emphasis', durationMs: 600, easing: 'linear', target: 'words' }
  const text = h('div', undefined, '关键词')
  assert.match(toHtml(at(text, m, 9)), /scale\(1\.16\)/)
  const done = toHtml(at(text, m, 18))
  assert.match(done, /color:#ffd84a/)
  assert.match(done, /font-weight:700/)
  assert.match(done, /scale\(1\)/)
})

test('motion.transition：第 0/9/18 帧从左侧推入到原位', () => {
  const m: EventMotion = { kind: 'transition', durationMs: 600, easing: 'linear', from: 'left', target: 'block' }
  assert.equal(at(base(), m, 0).style?.opacity, '0')
  assert.match(String(at(base(), m, 0).style?.transform), /translate\(-324px, 0px\)/)
  assert.equal(at(base(), m, 9).style?.opacity, '0.5')
  assert.match(String(at(base(), m, 9).style?.transform), /translate\(-162px, 0px\)/)
  assert.equal(at(base(), m, 18).style?.opacity, '1')
  assert.match(String(at(base(), m, 18).style?.transform), /translate\(0px, 0px\)/)
})

test('motion.count：第 0/15/30 帧数字为 0/50/100', () => {
  const m: EventMotion = { kind: 'count', durationMs: 1000, easing: 'linear', target: 'block' }
  const text = h('div', undefined, '销量 100 件')
  assert.match(toHtml(at(text, m, 0)), /销量 0 件/)
  assert.match(toHtml(at(text, m, 15)), /销量 50 件/)
  assert.match(toHtml(at(text, m, 30)), /销量 100 件/)
})

test('motion.follow：第 0/9/18 帧跟随横移 96/48/0px，不改变透明度', () => {
  const m: EventMotion = { kind: 'follow', durationMs: 600, easing: 'linear', from: 'right', target: 'block' }
  assert.match(String(at(base(), m, 0).style?.transform), /translate\(96px, 0px\)/)
  assert.match(String(at(base(), m, 9).style?.transform), /translate\(48px, 0px\)/)
  assert.match(String(at(base(), m, 18).style?.transform), /translate\(0px, 0px\)/)
  assert.equal(at(base(), m, 9).style?.opacity, undefined)
})

test('无 motion：frameHtml 与原组件逐帧输出完全一致', () => {
  const params = COMPONENTS.headline.normalize({ text: '逐帧回归' }, stage, [0, 30]).params
  const plan: LayerPlan = {
    version: '0.1.0', width: 1080, height: 1080, fps: 30, totalFrames: 30,
    instances: [{ id: 'h', component: 'headline', startFrame: 0, endFrame: 30, z: 40, params }],
    customs: [], sfx: [], skipped: [], unknownComponents: [], warnings: [],
  }
  for (let frame = 0; frame < 30; frame++) {
    const ctx = { frame, stage, startFrame: 0, endFrame: 30 }
    const oldNode = COMPONENTS.headline.renderFrame(params, (frame * 1000) / 30, ctx)
    const expected = oldNode ? `<div class="rk-layer" data-id="h" style="z-index:40">${toHtml(oldNode)}</div>` : ''
    assert.equal(frameHtml(plan, frame, stage), expected, `第 ${frame} 帧`)
  }
})
