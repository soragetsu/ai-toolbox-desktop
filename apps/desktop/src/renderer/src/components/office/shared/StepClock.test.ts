/**
 * 运行中步骤：显示「已用 mm:ss」和阶段 note，不再画百分比（docs/TASK-PROGRESS-AND-CANCEL.md）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StepClock, fmtElapsed } from './StepClock'

const T0 = 1_700_000_000_000

test('fmtElapsed：mm:ss，过一小时带小时，负数当 0', () => {
  assert.equal(fmtElapsed(15_000), '00:15')
  assert.equal(fmtElapsed(754_000), '12:34')
  assert.equal(fmtElapsed(3_725_000), '1:02:05')
  assert.equal(fmtElapsed(-5), '00:00')
})

test('running 且有 startedAt：显示「已用 00:15」，不出现 0% / 进度条', () => {
  const html = renderToStaticMarkup(createElement(StepClock, { startedAt: T0, now: T0 + 15_000 }))
  assert.match(html, /已用 00:15/)
  assert.doesNotMatch(html, /%/)
})

test('note 有内容：显示阶段文字；没有 note 不渲染空行', () => {
  const withNote = renderToStaticMarkup(createElement(StepClock, { startedAt: T0, now: T0 + 75_000, note: '细读 3/5 段 · 核对 4/8 批' }))
  assert.match(withNote, /已用 01:15/)
  assert.match(withNote, /细读 3\/5 段 · 核对 4\/8 批/)
  assert.doesNotMatch(renderToStaticMarkup(createElement(StepClock, { startedAt: T0, now: T0 })), /step-note/)
})
