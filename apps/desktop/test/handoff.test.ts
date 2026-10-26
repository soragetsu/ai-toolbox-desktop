import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editorHandoff, imageHandoff, leadsHandoff, serviceHandoff, videoHandoff } from '../src/renderer/src/lib/handoff'

test('生图：带描述、比例、数量与参考图', () => {
  assert.equal(imageHandoff({ prompt: '咖啡店海报', ratio: '3:4', count: 4, ref: true }), '帮我生成 4 张：咖啡店海报（比例 3:4，带一张参考图）')
})
test('生图：没写描述也能交接', () => {
  assert.equal(imageHandoff({ prompt: '  ' }), '帮我生成图片，画面我来补充')
})
test('描述过长会截断并压缩空白', () => {
  const t = imageHandoff({ prompt: `a\n\n${'字'.repeat(300)}` })
  assert.ok(t.includes('…'))
  assert.ok(!t.includes('\n'))
})
test('生视频：模式 / 比例 / 时长', () => {
  assert.equal(videoHandoff({ prompt: '推镜头', mode: '首帧', ratio: '9:16', seconds: 5 }), '帮我生成一条视频：推镜头（首帧，比例 9:16，5 秒）')
  assert.equal(videoHandoff({ prompt: '' }), '帮我生成一条视频，画面我来补充')
})
test('剪辑 / 客服 / 获客', () => {
  assert.equal(editorHandoff({ clips: 6, variants: 8, ratio: '9:16', hasVoice: true }), '帮我把 6 段素材混剪成 8 个版本（比例 9:16，要配音）')
  assert.equal(editorHandoff({ clips: 0 }), '帮我把素材混剪成多个版本')
  assert.ok(serviceHandoff().includes('知识库'))
  assert.equal(leadsHandoff({ mode: '官方企业号', keywords: 3 }), '帮我看看抖音获客的线索（官方企业号，3 个关键词），挑出最值得先跟进的')
})
