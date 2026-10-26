/**
 * 在真实 Electron 里跑：离屏窗口逐帧截图 → 透明层 → overlay 成片，同一计划渲 runs 次，比较逐帧 md5 并记录耗时。
 * 任务参数从环境变量 RK_JOB（JSON）读，结果打印一行「RESULT {...}」。
 */
import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { framemd5Args, planLayer, renderLayer, runFfmpeg, useElectronHost, renderHost, type LayerCodec } from '../src/index'
import { makeTimeline } from './fixture'

interface Job {
  outDir: string
  ffmpeg: string
  ffprobe: string
  fontPath: string
  width: number
  height: number
  seconds: number
  runs: number
  base: boolean
  codec?: LayerCodec
  concurrency?: number
  progressBar?: boolean
  keepFrames?: boolean
}

const job: Job = JSON.parse(process.env.RK_JOB ?? '{}')

async function md5s(ffmpeg: string, file: string) {
  const r = await runFfmpeg(ffmpeg, framemd5Args(file))
  return r.stdout.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop()!.trim())
}

// 离屏窗口用完就销毁：没有监听时 Electron 会在「所有窗口关闭」后自动退出
app.on('window-all-closed', () => {})

async function main() {
  await app.whenReady()
  useElectronHost({ BrowserWindow: BrowserWindow as any })
  mkdirSync(job.outDir, { recursive: true })
  const timeline = makeTimeline(job.seconds, 30)
  const T = timeline.totalFrames
  const plan = planLayer(timeline, {
    width: job.width,
    height: job.height,
    progressBar: !!job.progressBar,
    extra: [
      { component: 'sticker', startFrame: Math.round(T * 0.1), endFrame: Math.round(T * 0.3), params: { text: '点个关注', icon: 'plus' } },
      { component: 'progress', startFrame: Math.round(T * 0.32), endFrame: Math.round(T * 0.45), params: { mode: 'counter', from: 0, to: 98, suffix: '%', label: '好评率' } },
      { component: 'transition', startFrame: Math.round(T * 0.5) - 5, endFrame: Math.round(T * 0.5) + 5, params: { kind: 'wipe' } },
      { component: 'transition', startFrame: Math.round(T * 0.75) - 4, endFrame: Math.round(T * 0.75) + 4, params: { kind: 'flash' } },
    ],
  })
  let base: string | undefined
  if (job.base) {
    base = join(job.outDir, 'base.mp4')
    await runFfmpeg(job.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${job.width}x${job.height}:rate=30:duration=${(T / 30).toFixed(3)}`,
      '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=48000:duration=${(T / 30).toFixed(3)}`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', base])
  }
  const runs: any[] = []
  for (let k = 0; k < job.runs; k++) {
    const t0 = performance.now()
    const r = await renderLayer(plan, {
      outDir: join(job.outDir, `run${k + 1}`), host: renderHost()!, ffmpeg: job.ffmpeg, ffprobe: job.ffprobe, fontPath: job.fontPath,
      codec: job.codec ?? 'qtrle', keepFrames: !!job.keepFrames, ...(base ? { base } : {}), ...(job.concurrency ? { concurrency: job.concurrency } : {}),
    })
    const wallMs = Math.round(performance.now() - t0)
    const layer = await md5s(job.ffmpeg, r.layer)
    const composite = r.composite ? await md5s(job.ffmpeg, r.composite) : []
    runs.push({ ...r, wallMs, layerMd5: layer, compositeMd5: composite })
  }
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])
  const result = {
    machine: { cpu: cpus()[0]?.model, logical: availableParallelism(), memGB: Math.round(totalmem() / 1024 ** 3 * 10) / 10, electron: process.versions.electron, chrome: process.versions.chrome },
    totalFrames: plan.totalFrames, width: plan.width, height: plan.height, fps: plan.fps,
    instances: plan.instances.map((x) => x.component), sfx: plan.sfx.length,
    runs: runs.map((r) => ({ wallMs: r.wallMs, timings: r.timings, uniqueFrames: r.uniqueFrames, shards: r.shards, layerFrames: r.layerMd5.length, distinctLayerFrames: new Set(r.layerMd5).size, layer: r.layer, composite: r.composite, sfxTrack: r.sfxTrack })),
    layerIdentical: runs.length > 1 ? same(runs[0].layerMd5, runs[1].layerMd5) : null,
    compositeIdentical: runs.length > 1 && runs[0].compositeMd5.length ? same(runs[0].compositeMd5, runs[1].compositeMd5) : null,
  }
  // Windows 下管道 stdout 是异步的，app.exit 可能来不及刷出：结果写文件
  writeFileSync(join(job.outDir, "result.json"), JSON.stringify(result))
}

main().then(() => app.exit(0), (e) => { writeFileSync(join(job.outDir, "error.txt"), String(e?.stack ?? e)); app.exit(1) })
