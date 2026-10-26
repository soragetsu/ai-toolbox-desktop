/**
 * 验收基准（CLONE-PLAN §4.5）：1080×1920 / 30fps / 20 秒，6 个组件全上，叠到主轨出成片，同一计划渲两次比较逐帧 md5。
 * 用法：pnpm --filter @toolbox/plugin-render-kit bench [-- --seconds 20 --runs 2 --codec qtrle --concurrency N]
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { findElectron, findFfmpeg, fontPath, runElectronJob } from './electron'

const { values } = parseArgs({ options: { seconds: { type: 'string', default: '20' }, runs: { type: 'string', default: '2' }, codec: { type: 'string', default: 'qtrle' }, concurrency: { type: 'string' }, width: { type: 'string', default: '1080' }, height: { type: 'string', default: '1920' } } })
const electron = findElectron()
const ff = findFfmpeg()
if (!electron || !ff) {
  console.error(!electron ? '没有 Electron 二进制' : '没有 ffmpeg / ffprobe')
  process.exit(1)
}
const out = mkdtempSync(join(tmpdir(), 'render-kit-bench-'))
const r = await runElectronJob(electron, {
  outDir: out, ffmpeg: ff.ffmpeg, ffprobe: ff.ffprobe, fontPath: fontPath(), width: Number(values.width), height: Number(values.height),
  seconds: Number(values.seconds), runs: Number(values.runs), base: true, codec: values.codec, ...(values.concurrency ? { concurrency: Number(values.concurrency) } : {}),
}, 1_800_000)
console.log(JSON.stringify(r, null, 2))
for (const [k, run] of r.runs.entries()) console.log(`第 ${k + 1} 次：${(run.wallMs / 1000).toFixed(1)} 秒（截图 ${(run.timings.captureMs / 1000).toFixed(1)} · 编码 ${(run.timings.encodeMs / 1000).toFixed(1)} · 成片 ${(run.timings.compositeMs / 1000).toFixed(1)}）· ${run.uniqueFrames} 张截图 / ${r.totalFrames} 帧 · ${run.shards} 个窗口`)
console.log(`透明层逐帧一致：${r.layerIdentical}；成片逐帧一致：${r.compositeIdentical}；输出：${out}`)
