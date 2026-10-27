/**
 * 渲染一条动画层：计划 → 逐帧 HTML（去重）→ 分片离屏窗口截 PNG → PNG 序列 → 透明层视频（qtrle / VP9 alpha）
 * → 可选：按排期合成音效轨、overlay 到主轨。
 */
import { availableParallelism, totalmem } from 'node:os'
import { copyFile, link, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { frameTable, planId, type LayerPlan } from './layer'
import { pageHtml } from './page'
import { defaultConcurrency, frameBatches, runBatches, shardCount } from './shard'
import { LAYER_EXT, alphaEncodeArgs, hasAudio, overlayArgs, runFfmpeg, sfxTrackArgs, type LayerCodec } from './ffmpeg'
import type { CaptureSurface, RenderHost } from './host'
import type { SfxEvent } from './components/ranking'
import { writeEventWavs } from './synth/files'

export interface RenderOptions {
  /** 输出目录（构建目录） */
  outDir: string
  host: RenderHost
  ffmpeg: string
  ffprobe?: string
  fontPath: string
  codec?: LayerCodec
  /** 并发窗口数；默认 CPU 核数一半（受内存与核数上限约束） */
  concurrency?: number
  /** 每批帧数；默认 1 秒 */
  batchFrames?: number
  /** 主轨视频：给了就 overlay 出成片 */
  base?: string
  /** 合成音效轨（默认有音效事件就合成） */
  sfx?: boolean
  /** 保留 PNG 序列（默认编码后删掉） */
  keepFrames?: boolean
  onProgress?(done: number, total: number, note: string): void
}

export interface RenderResult {
  id: string
  dir: string
  layer: string
  composite?: string
  sfxTrack?: string
  sfx: SfxEvent[]
  width: number
  height: number
  fps: number
  totalFrames: number
  /** 实际截图的帧数（相同内容只截一次） */
  uniqueFrames: number
  shards: number
  timings: { planMs: number; captureMs: number; encodeMs: number; sfxMs: number; compositeMs: number; totalMs: number }
}

const pad = (n: number) => String(n).padStart(6, '0')

export async function renderLayer(plan: LayerPlan, o: RenderOptions): Promise<RenderResult> {
  const t0 = performance.now()
  const id = planId(plan)
  const dir = o.outDir
  const framesDir = join(dir, 'frames')
  const seqDir = join(dir, 'seq')
  await rm(framesDir, { recursive: true, force: true })
  await rm(seqDir, { recursive: true, force: true })
  await mkdir(framesDir, { recursive: true })
  await mkdir(seqDir, { recursive: true })
  await writeFile(join(dir, 'plan.json'), JSON.stringify(plan), 'utf8')
  const pagePath = join(dir, 'page.html')
  await writeFile(pagePath, pageHtml({ width: plan.width, height: plan.height, fontPath: o.fontPath }), 'utf8')

  // 1. 逐帧 HTML + 去重
  const table = frameTable(plan)
  const t1 = performance.now()

  // 2. 分片截图：连续短批次，空闲窗口领下一批
  const batches = frameBatches(table.unique.length, o.batchFrames ?? Math.max(1, Math.round(plan.fps)))
  const shards = shardCount(o.concurrency ?? defaultConcurrency(availableParallelism(), totalmem()), batches.length)
  let done = 0
  await runBatches<CaptureSurface>(
    batches,
    shards,
    () => o.host.open({ width: plan.width, height: plan.height, pagePath }),
    async (surface, [a, b]) => {
      // Chromium 只重绘变动的区域，抗锯齿边缘会受「上一帧是什么」影响（实测 alpha 差 1）。
      // 每批先摆一张空白帧，让每批的起始状态都相同：哪个窗口领到这一批，结果都逐字节一致。
      await surface.capture('')
      for (let k = a; k < b; k++) {
        const png = await surface.capture(table.unique[k])
        await writeFile(join(framesDir, `u${pad(k)}.png`), png)
        done++
        if (done % 10 === 0 || done === table.unique.length) o.onProgress?.(done, table.unique.length, `截图 ${done} / ${table.unique.length}`)
      }
    },
    (surface) => surface.close(),
  )
  // PNG 序列：重复帧用硬链接指向同一张图
  for (let f = 0; f < table.index.length; f++) {
    const src = join(framesDir, `u${pad(table.index[f])}.png`)
    const dst = join(seqDir, `${pad(f)}.png`)
    await link(src, dst).catch(() => copyFile(src, dst))
  }
  const t2 = performance.now()

  // 3. 透明层编码
  const codec = o.codec ?? 'qtrle'
  const layer = join(dir, `layer${LAYER_EXT[codec]}`)
  await runFfmpeg(o.ffmpeg, alphaEncodeArgs({ pattern: join(seqDir, '%06d.png'), fps: plan.fps, codec, out: layer }))
  const t3 = performance.now()

  // 4. 音效轨（与画面同一张排期）
  let sfxTrack: string | undefined
  if (o.sfx !== false) {
    const out = join(dir, 'sfx.wav')
    // 先用代码合成的音色；合成或混音失败就整体回退到 aevalsrc，不让音效拖垮渲染
    let wavs: Record<string, string> = {}
    try { wavs = (await writeEventWavs(plan.sfx, join(dir, 'sfx-parts'))).wavs } catch { wavs = {} }
    const args = sfxTrackArgs({ events: plan.sfx, fps: plan.fps, totalFrames: plan.totalFrames, out, wavs })
    if (args) {
      try { await runFfmpeg(o.ffmpeg, args) } catch (err) {
        if (!Object.keys(wavs).length) throw err
        await runFfmpeg(o.ffmpeg, sfxTrackArgs({ events: plan.sfx, fps: plan.fps, totalFrames: plan.totalFrames, out })!)
      }
      sfxTrack = out
    }
  }
  await writeFile(join(dir, 'sfx.json'), JSON.stringify(plan.sfx.map((e) => ({ ...e, ms: Math.round((e.frame * 1000) / plan.fps) })), null, 2), 'utf8')
  const t4 = performance.now()

  // 5. overlay 到主轨
  let composite: string | undefined
  if (o.base) {
    composite = join(dir, 'composite.mp4')
    const baseHasAudio = await hasAudio(o.ffprobe ?? o.ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')), o.base).catch(() => false)
    await runFfmpeg(o.ffmpeg, overlayArgs({ base: o.base, layer, out: composite, width: plan.width, height: plan.height, fps: plan.fps, sfx: sfxTrack, baseHasAudio }))
  }
  const t5 = performance.now()
  if (!o.keepFrames) {
    await rm(seqDir, { recursive: true, force: true })
    await rm(framesDir, { recursive: true, force: true })
  }
  const ms = (a: number, b: number) => Math.round(b - a)
  return {
    id, dir, layer, ...(composite ? { composite } : {}), ...(sfxTrack ? { sfxTrack } : {}), sfx: plan.sfx,
    width: plan.width, height: plan.height, fps: plan.fps, totalFrames: plan.totalFrames, uniqueFrames: table.unique.length, shards,
    timings: { planMs: ms(t0, t1), captureMs: ms(t1, t2), encodeMs: ms(t2, t3), sfxMs: ms(t3, t4), compositeMs: ms(t4, t5), totalMs: ms(t0, t5) },
  }
}
