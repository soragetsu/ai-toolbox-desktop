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
import { CustomLayerError, customChildPath, type LoadedCustom } from './custom'
import { renderCustom } from './custom-render'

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
  /** 计划里自定义层的加载结果（prepareCustoms / attachCustoms）；计划有自定义层时必须给 */
  customs?: Map<string, LoadedCustom>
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
  /** 自定义层的透明层（局部帧 0 起；有 base 时已按 z 叠进 composite） */
  customLayers?: { id: string; dir: string; file: string; startFrame: number; endFrame: number; z: number; frames: number; hash?: string }[]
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
  const codec = o.codec ?? 'qtrle'
  // 0. 自定义层（先渲：代码有错时尽早失败，不白跑内置层）：各自一个独立窗口逐帧截图，编成 custom-<id>.mov（失败抛 CustomLayerError，信息是报告摘要）
  const customLayers: NonNullable<RenderResult['customLayers']> = []
  for (const c of plan.customs ?? []) {
    const loaded = o.customs?.get(c.id)
    if (!loaded) throw new CustomLayerError({ layer: c.dir, stage: 'host', message: `自定义层 ${c.id} 没有加载`, hint: '先调用 prepareCustoms（render.layer / clone.build 会自动做）' })
    const end = c.endFrame ?? Math.min(plan.totalFrames, c.startFrame + loaded.manifest.durationFrames)
    // id 校验 + 越界断言在任何 rm / 写入之前（id 来自智能体给的时间线）
    const customRoot = join(dir, 'custom')
    const r = await renderCustom({
      layer: loaded, params: { ...(loaded.manifest.params ?? {}), ...c.params }, env: { host: o.host, fontPath: o.fontPath, width: plan.width, height: plan.height, fps: plan.fps },
      dir: customChildPath(customRoot, c.id), root: customRoot, out: customChildPath(dir, c.id, 'custom-'), frames: end - c.startFrame, ffmpeg: o.ffmpeg, codec,
      ...(o.concurrency ? { concurrency: o.concurrency } : {}), keepFrames: o.keepFrames,
      onProgress: (d, n) => { if (d % 10 === 0 || d === n) o.onProgress?.(d, n, `自定义层 ${c.id}：${d} / ${n}`) },
    })
    customLayers.push({ id: c.id, dir: c.dir, file: r.file, startFrame: c.startFrame, endFrame: c.startFrame + r.frames, z: c.z, frames: r.frames, ...(c.hash ? { hash: c.hash } : {}) })
  }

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
  const layer = join(dir, `layer${LAYER_EXT[codec]}`)
  await runFfmpeg(o.ffmpeg, alphaEncodeArgs({ pattern: join(seqDir, '%06d.png'), fps: plan.fps, codec, out: layer }))
  const t3 = performance.now()

  // 4. 音效轨（与画面同一张排期）
  let sfxTrack: string | undefined
  if (o.sfx !== false) {
    const args = sfxTrackArgs({ events: plan.sfx, fps: plan.fps, totalFrames: plan.totalFrames, out: join(dir, 'sfx.wav') })
    if (args) { await runFfmpeg(o.ffmpeg, args); sfxTrack = join(dir, 'sfx.wav') }
  }
  await writeFile(join(dir, 'sfx.json'), JSON.stringify(plan.sfx.map((e) => ({ ...e, ms: Math.round((e.frame * 1000) / plan.fps) })), null, 2), 'utf8')
  const t4 = performance.now()

  // 5. overlay 到主轨
  let composite: string | undefined
  if (o.base) {
    composite = join(dir, 'composite.mp4')
    const baseHasAudio = await hasAudio(o.ffprobe ?? o.ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')), o.base).catch(() => false)
    await runFfmpeg(o.ffmpeg, overlayArgs({ base: o.base, layer, out: composite, width: plan.width, height: plan.height, fps: plan.fps, sfx: sfxTrack, baseHasAudio, customs: customLayers.map((c) => ({ layer: c.file, startFrame: c.startFrame, z: c.z })) }))
  }
  const t5 = performance.now()
  if (!o.keepFrames) {
    await rm(seqDir, { recursive: true, force: true })
    await rm(framesDir, { recursive: true, force: true })
  }
  const ms = (a: number, b: number) => Math.round(b - a)
  return {
    id, dir, layer, ...(composite ? { composite } : {}), ...(sfxTrack ? { sfxTrack } : {}), sfx: plan.sfx,
    width: plan.width, height: plan.height, fps: plan.fps, totalFrames: plan.totalFrames, uniqueFrames: table.unique.length, shards, ...(customLayers.length ? { customLayers } : {}),
    timings: { planMs: ms(t0, t1), captureMs: ms(t1, t2), encodeMs: ms(t2, t3), sfxMs: ms(t3, t4), compositeMs: ms(t4, t5), totalMs: ms(t0, t5) },
  }
}
