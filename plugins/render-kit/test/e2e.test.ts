/**
 * 端到端（需要 Electron 二进制 + FFmpeg，缺一个就跳过）：真实离屏窗口逐帧截图 → qtrle 透明层 → 音效轨 → overlay 成片；
 * 同一计划渲两次，逐帧 md5 必须一致（CLONE-PLAN §4.5 验收的小尺寸版；全尺寸计时见 pnpm --filter @toolbox/plugin-render-kit bench）。
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runFfmpeg } from '../src/index'
import { findElectron, findFfmpeg, fontPath, runElectronJob } from './electron'

const electron = findElectron()
const ff = findFfmpeg()
const font = fontPath()
const skip = !electron ? '没有 Electron 二进制（ELECTRON_SKIP_BINARY_DOWNLOAD 安装）' : !ff ? '没有 ffmpeg / ffprobe' : !font ? '找不到得意黑字体' : false

test('render.layer 端到端：离屏截图 → 透明层 → overlay，两次渲染逐帧一致', { skip, timeout: 300_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'render-kit-e2e-'))
  const r = await runElectronJob(electron!, { outDir: out, ffmpeg: ff!.ffmpeg, ffprobe: ff!.ffprobe, fontPath: font, width: 360, height: 640, seconds: 6, runs: 2, base: true, concurrency: 2 })
  assert.equal(r.runs.length, 2)
  assert.ok(r.totalFrames >= 150 && r.totalFrames <= 210, `帧数 ${r.totalFrames}`)
  for (const run of r.runs) {
    assert.equal(run.layerFrames, r.totalFrames)
    assert.ok(run.distinctLayerFrames > 20, `透明层只有 ${run.distinctLayerFrames} 种画面`)
    assert.ok(run.uniqueFrames < r.totalFrames, '相同帧应去重')
  }
  assert.equal(r.layerIdentical, true, '透明层两次渲染逐帧 md5 不一致')
  assert.equal(r.compositeIdentical, true, '成片两次渲染逐帧 md5 不一致')
  // 透明层真的带 alpha；成片有音轨（主轨 + 音效）
  const probe = async (file: string, entries: string, stream = 'v:0') => (await runFfmpeg(ff!.ffprobe, ['-v', 'error', '-select_streams', stream, '-show_entries', entries, '-of', 'csv=p=0', file])).stdout.trim()
  assert.equal(await probe(r.runs[0].layer, 'stream=pix_fmt'), 'argb')
  assert.equal(await probe(r.runs[0].composite, 'stream=codec_name', 'a:0'), 'aac')
  assert.equal(await probe(r.runs[0].composite, 'stream=width,height'), '360,640')
  // 第 60 帧（2 秒）有字幕 / 榜单：透明层既不是全透明也不是全不透明；用 alphaextract 抽一帧算平均 alpha
  const alpha = await runFfmpeg(ff!.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', r.runs[0].layer, '-vf', 'select=eq(n\\,60),alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-frames:v', '1', '-f', 'null', '-'])
  const avg = Number(/YAVG=([\d.]+)/.exec(alpha.stderr + alpha.stdout)?.[1] ?? NaN)
  assert.ok(avg > 0.5 && avg < 200, `第 60 帧平均 alpha ${avg}：应部分透明`)
})
