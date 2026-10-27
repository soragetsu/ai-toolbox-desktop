/**
 * 自定义层端到端（需要 Electron 二进制 + FFmpeg + 得意黑，缺一个就跳过）：
 * 真实离屏窗口跑 3 个内置示例的预览与确定性自检；运行时守卫 / rk-layer 协议拦 ../ 与 file:（含 UNC 主机）/ 新 realm / WebRTC /
 * 超大 canvas / 内存炸弹 / 死循环杀进程 / 全透明 / 跨帧状态都返回对应 report；宿主侧核对分区代理是黑洞、窗口全部关闭；
 * counter 示例叠进成片渲两次逐帧一致。离线单测见 custom.test.ts（假宿主 / 假 Electron）与 custom-chromium.test.ts（本机 Chromium 跑页面运行时）。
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
const skip = !electron ? '没有 Electron 二进制（ELECTRON_SKIP_BINARY_DOWNLOAD 安装）：rk-layer 协议 / 分区默认拒绝 file: / 黑洞代理 / WebRTC 策略 / 杀进程 / 内存看门狗只能在这里验证' : !ff ? '没有 ffmpeg / ffprobe' : !font ? '找不到得意黑字体' : false

test('自定义层端到端：示例预览 + 守卫 / 拦截 / 超时报告 + 叠进成片两次一致', { skip, timeout: 600_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'render-kit-custom-e2e-'))
  const r = await runElectronJob(electron!, { script: 'custom', outDir: out, ffmpeg: ff!.ffmpeg, ffprobe: ff!.ffprobe, fontPath: font })
  assert.equal(r.schemeOk, true)
  for (const [name, p] of Object.entries<any>(r.examples)) {
    assert.equal(p.ok, true, `${name}：${JSON.stringify(p.report)}`)
    assert.equal(p.determinism, 'ok')
    assert.ok(p.frames.length >= 3)
  }
  // 宿主侧：分区代理不是 DIRECT（黑洞 socks5）
  assert.match(r.host.proxy, /SOCKS5?\s+127\.0\.0\.1:9/i, JSON.stringify(r.host))
  const g = r.guards
  const failed = (x: any, stages: string[], re?: RegExp) => {
    assert.equal(x.ok, false, JSON.stringify(x))
    assert.ok(stages.includes(x.report.stage), JSON.stringify(x.report))
    if (re) assert.match(`${x.report.message} ${(x.report.blocked ?? []).join(' ')}`, re)
  }
  failed(g.random, ['frame'], /Math\.random/)
  failed(g.clock, ['frame'], /Date\.now/)
  failed(g.dateCtor, ['frame'], /new Date/)
  failed(g.fetch, ['frame', 'blocked'], /fetch/)
  failed(g.webrtc, ['frame', 'blocked'], /RTCPeerConnection/)
  failed(g.iframe, ['blocked'], /不允许创建|子 frame/)
  failed(g.iframeParser, ['blocked'], /不允许创建|子 frame/)
  // 文件：file: 绝对路径、../ 越界、CSS url(../)、file://主机（UNC / SMB）都拿不到（协议 403 / CSP / webRequest）
  failed(g.fileRead, ['blocked', 'setup'])
  failed(g.dotdot, ['blocked', 'setup'])
  failed(g.cssDotdot, ['blocked', 'setup'], /背景图|assets/)
  failed(g.unc, ['blocked', 'setup'])
  failed(g.canvas, ['frame'], /canvas 尺寸/)
  failed(g.memory, ['memory', 'crashed', 'timeout'])
  failed(g.loop, ['timeout']); assert.equal(g.loop.report.frame, 6, 'fixture 在 f>5 时进入死循环，首个超时帧是 6')
  failed(g.blank, ['blank'])
  failed(g.stateful, ['nondeterministic'])
  failed(g.throws, ['frame']); assert.equal(g.throws.report.where?.split(':').slice(0, 2).join(':'), 'main.js:3', 'fixture 的 __frame 在第 2 行，抛错语句在第 3 行')
  // 报告里不出现本机路径（页面经 rk-layer://layer/ 加载）
  const { snapshot: _s, ...rest } = g.throws.report
  assert.ok(!/[A-Za-z]:[\\/]|file:\/\/\//.test(JSON.stringify(rest)), JSON.stringify(rest))
  assert.equal(r.allClosed, true, '自定义层窗口没有全部销毁')
  assert.equal(r.compositeIdentical, true)
  assert.equal(r.customIdentical, true)
})
