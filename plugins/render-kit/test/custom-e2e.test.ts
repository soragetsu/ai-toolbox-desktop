/**
 * 自定义层端到端（需要 Electron 二进制 + FFmpeg + 得意黑，缺一个就跳过）：
 * 真实离屏窗口跑 3 个内置示例的预览与确定性自检；运行时守卫 / CSP / file: 请求白名单 / 超时 / 全透明 / 跨帧状态都返回对应 report；
 * counter 示例叠进成片渲两次逐帧一致。离线单测（假宿主）见 custom.test.ts。
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { findElectron, findFfmpeg, fontPath, runElectronJob } from './electron'

const electron = findElectron()
const ff = findFfmpeg()
const font = fontPath()
const skip = !electron ? '没有 Electron 二进制（ELECTRON_SKIP_BINARY_DOWNLOAD 安装）' : !ff ? '没有 ffmpeg / ffprobe' : !font ? '找不到得意黑字体' : false

test('自定义层端到端：示例预览 + 守卫 / 拦截 / 超时报告 + 叠进成片两次一致', { skip, timeout: 600_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'render-kit-custom-e2e-'))
  const r = await runElectronJob(electron!, { script: 'custom', outDir: out, ffmpeg: ff!.ffmpeg, ffprobe: ff!.ffprobe, fontPath: font })
  for (const [name, p] of Object.entries<any>(r.examples)) {
    assert.equal(p.ok, true, `${name}：${JSON.stringify(p.report)}`)
    assert.equal(p.determinism, 'ok')
    assert.ok(p.frames.length >= 3)
  }
  const g = r.guards
  assert.equal(g.random.report.stage, 'frame'); assert.match(g.random.report.message, /Math\.random/)
  assert.match(g.clock.report.message, /Date\.now/)
  assert.match(g.fetch.report.message, /fetch/)
  // file: 越界读图：CSP 放行 file:，靠 webRequest 白名单拦（[未核] 项：Electron 对 file: 是否触发 onBeforeRequest）
  assert.equal(g.fileRead.ok, false, JSON.stringify(g.fileRead))
  assert.ok(['blocked', 'setup', 'frame'].includes(g.fileRead.report.stage))
  assert.equal(g.loop.report.stage, 'timeout'); assert.equal(g.loop.report.frame, 9)
  assert.equal(g.blank.report.stage, 'blank')
  assert.ok(['nondeterministic'].includes(g.stateful.report.stage), JSON.stringify(g.stateful.report))
  assert.equal(g.throws.report.stage, 'frame'); assert.equal(g.throws.report.where?.split(':').slice(0, 2).join(':'), 'main.js:2')
  assert.equal(r.compositeIdentical, true)
  assert.equal(r.customIdentical, true)
})
