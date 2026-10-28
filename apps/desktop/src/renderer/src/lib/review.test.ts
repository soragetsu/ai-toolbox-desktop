/**
 * 交付审阅纯函数（lib/review.ts）单测：时间码格式化、逐帧步进、时间轴换算。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatTimecode, frameIndexAt, frameTime, progressOf, stepFrame, timeAtRatio, FRAME_MS } from './review'

test('时间码格式化：12400 → 00:12.400（毫秒三位）', () => {
  assert.equal(formatTimecode(12_400), '00:12.400')
  assert.equal(formatTimecode(0), '00:00.000')
  assert.equal(formatTimecode(999), '00:00.999')
  assert.equal(formatTimecode(3_200), '00:03.200')
  assert.equal(formatTimecode(39_000), '00:39.000')
  assert.equal(formatTimecode(59_999), '00:59.999')
  assert.equal(formatTimecode(60_000), '01:00.000')
  assert.equal(formatTimecode(3_600_000), '01:00:00.000')
  assert.equal(formatTimecode(3_723_456), '01:02:03.456')
})

test('时间码格式化：负数 / NaN / 小数不抛错，按 0 处理并取整', () => {
  assert.equal(formatTimecode(-5), '00:00.000')
  assert.equal(formatTimecode(Number.NaN), '00:00.000')
  assert.equal(formatTimecode(Number.POSITIVE_INFINITY), '00:00.000')
  assert.equal(formatTimecode(12_400.7), '00:12.401')
})

test('逐帧步进：→ 一帧、Shift+→ 十帧、← 回退、边界夹住', () => {
  assert.equal(FRAME_MS, 1000 / 30)
  assert.equal(frameIndexAt(3_200), 96)
  assert.equal(frameTime(97), 3_233)
  assert.equal(stepFrame(3_200, 1), 3_233, '→ 一帧：3.200s → 3.233s')
  assert.equal(stepFrame(3_200, 10), 3_533, 'Shift+→ 十帧：3.200s → 3.533s')
  assert.equal(stepFrame(3_233, -1), 3_200, '← 一帧回到上一帧')
  assert.equal(stepFrame(0, -1), 0, '不能退到负时间')
  assert.equal(stepFrame(100, -1), 67, '非整帧时间点回退到整帧')
  assert.equal(stepFrame(9_990, 1, 10_000), 10_000, '不能超过片长')
  assert.equal(stepFrame(9_990, 50, 10_000), 10_000)
  assert.equal(stepFrame(0, 90), 3_000, '90 帧 = 3 秒')
})

test('时间轴：进度与点击换算，时长未知时返回 0', () => {
  assert.equal(progressOf(0, 10_000), 0)
  assert.equal(progressOf(12_400, 39_000), 12_400 / 39_000)
  assert.equal(progressOf(50_000, 10_000), 1, '超出片长按片尾算')
  assert.equal(progressOf(1_000, 0), 0)
  assert.equal(timeAtRatio(0.5, 10_000), 5_000)
  assert.equal(timeAtRatio(1.5, 10_000), 10_000)
  assert.equal(timeAtRatio(-0.2, 10_000), 0)
  assert.equal(timeAtRatio(Number.NaN, 10_000), 0)
  assert.equal(timeAtRatio(0.3, Number.NaN), 0)
})
