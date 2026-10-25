import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { definePlugin, defineTool, quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import { createSpeechClient, cuesToSrt, extractAudioArgs, ffprobeFrom, runFfmpeg, splitSegments, SpeechNotConfiguredError } from '@toolbox/plugin-editor'
import { detectCuts, grabFrame, makeGrids, probeVideo } from './media'
import { aspectOf, assembleStructure, buildShots, frameAt, pickFrameShots, summarize, type Structure } from './structure'

export * from './structure'
export { parseSceneOutput, probeVideo, detectCuts } from './media'

export interface AnalyzeInput {
  /** 本机视频路径 */
  source: string
  /** 产物目录名（ctx.dataDir/assets/<taskId>/），不传自动生成 */
  taskId?: string
  /**
   * 识别口播：不传 = 只在「剪辑 · 语音」选了自用 Key 时识别（不扣积分）；
   * true = 云端也识别（扣积分，办公室里先审批）；false = 不识别
   */
  asr?: boolean
  language?: string
  /** 画面变化阈值 0.1–0.9，默认 0.35；越小切得越碎 */
  threshold?: number
  /** 最多抽几张关键帧，默认 24，最多 60 */
  maxFrames?: number
}

export interface AnalyzeResult {
  /** structure.json 路径（办公室把它挂成步骤产出） */
  path: string
  dir: string
  taskId: string
  summary: ReturnType<typeof summarize>
  frames: string[]
  grids: string[]
}

/** 云端识别一次最多送多长（server 请求体上限 2MB，32kbps mp3 约 6 分钟） */
export const MAX_ASR_SECONDS = 300
export const MAX_DURATION_SECONDS = 30 * 60

const ffmpegOf = (ctx: PluginContext) => (ctx.settings.ffmpegPath as string) ?? 'ffmpeg'
const ffprobeOf = (ctx: PluginContext) => (ctx.settings.ffprobePath as string) ?? ffprobeFrom(ffmpegOf(ctx))
const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d)
const safeId = (s: unknown) => (typeof s === 'string' && /^[\w-]{1,64}$/.test(s) ? s : '')
const newId = () => `analyze-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`
const secs = (ms: number) => (ms / 1000).toFixed(1)

/** asr 不传时：只有「剪辑 · 语音」选了自用 Key（不扣积分）才识别；判断规则同剪辑插件 readSpeechSettings */
export const shouldAsr = (i: Pick<AnalyzeInput, 'asr'>, settings: Record<string, any>) =>
  i.asr === undefined ? (settings?.['editor.speech'] ?? settings?.editor?.speech)?.mode === 'own' : Boolean(i.asr)

export async function analyzeVideo(i: AnalyzeInput, ctx: PluginContext): Promise<AnalyzeResult> {
  const src = typeof i?.source === 'string' ? i.source.trim() : ''
  if (!src) throw new Error('请提供要拆解的本机视频路径（source）')
  if (/^https?:\/\//i.test(src)) throw new Error('analyze.video 只拆本机视频文件，不下载网络视频；请老板先把参考片保存到本机再给路径')
  if (!existsSync(src)) throw new Error(`找不到视频文件：${src}`)
  const taskId = safeId(i.taskId) || newId()
  const dir = join(ctx.dataDir, 'assets', taskId)
  const framesDir = join(dir, 'frames')
  await mkdir(framesDir, { recursive: true })
  const progress = (v: number, note: string) => ctx.progress(taskId, Math.min(0.99, v), note)
  const ffmpeg = ffmpegOf(ctx)
  const warnings: string[] = []

  progress(0.02, '读取视频信息')
  const info = await probeVideo(src, ffprobeOf(ctx))
  if (!info.hasVideo || info.isImage) throw new Error(`不是视频文件：${basename(src)}`)
  if (!(info.duration > 0.3)) throw new Error('视频太短，无法拆解')
  if (info.duration > MAX_DURATION_SECONDS) throw new Error(`视频太长（${Math.round(info.duration / 60)} 分钟），最多拆 ${MAX_DURATION_SECONDS / 60} 分钟，请先裁剪`)
  const durationMs = Math.round(info.duration * 1000)
  progress(0.05, `视频 ${secs(durationMs)} 秒 · ${info.width}×${info.height} · ${info.fps || '?'} fps`)

  // 1. 镜头切分（占进度 5%–45%）
  const threshold = clamp(i.threshold, 0.1, 0.9, 0.35)
  const cuts = await detectCuts(src, ffmpeg, {
    threshold,
    durationSec: info.duration,
    onProgress: (done) => progress(0.05 + 0.4 * (done / info.duration), `镜头切分 ${done.toFixed(1)}/${info.duration.toFixed(1)} 秒`),
  })
  const shots = buildShots(cuts, durationMs)
  progress(0.45, `镜头切分完成：${cuts.length} 个候选点 → ${shots.length} 个镜头`)

  // 2. 关键帧 + 拼图（45%–65%）
  const picked = pickFrameShots(shots, Math.round(clamp(i.maxFrames, 1, 60, 24)))
  if (picked.length < shots.length) warnings.push(`镜头 ${shots.length} 个，只给其中 ${picked.length} 个抽了关键帧`)
  const frames: string[] = []
  for (const [n, idx] of picked.entries()) {
    const name = `f${String(n + 1).padStart(3, '0')}.jpg`
    await grabFrame(src, frameAt(shots[idx]), join(framesDir, name), ffmpeg)
    shots[idx].frame = `frames/${name}`
    frames.push(`frames/${name}`)
    progress(0.45 + 0.2 * ((n + 1) / picked.length), `抽帧 ${n + 1}/${picked.length}`)
  }
  let grids: string[] = []
  try {
    grids = (await makeGrids(framesDir, frames.length, ffmpeg)).map((g) => `frames/${g}`)
  } catch (e: any) {
    warnings.push(`拼图失败：${String(e?.message ?? e).split('\n')[0]}`)
  }

  // 3. 口播识别（65%–90%），复用剪辑插件的语音客户端（云端 / 自用 Key 由「剪辑 · 语音」设置决定）
  const speech: Structure['speech'] = { status: 'skipped', segments: [], words: [], wordLevel: false }
  let subtitles: Structure['subtitles'] = []
  let srt: string | undefined
  if (!info.hasAudio) {
    speech.status = 'no_audio'
    speech.note = '视频没有音轨'
  } else if (!shouldAsr(i, ctx.settings)) {
    speech.note = '未识别口播：云端识别会扣积分，需要时传 asr: true（办公室里会先请老板审批）'
  } else {
    const seconds = Math.min(info.duration, MAX_ASR_SECONDS)
    if (info.duration > MAX_ASR_SECONDS) warnings.push(`口播只识别了前 ${MAX_ASR_SECONDS / 60} 分钟`)
    progress(0.66, `识别口播 ${secs(seconds * 1000)} 秒音频`)
    const tmp = join(tmpdir(), `toolbox-analyze-${Date.now()}-${randomBytes(3).toString('hex')}.mp3`)
    try {
      await runFfmpeg(extractAudioArgs(src, tmp, { duration: seconds }), ffmpeg)
      const r = await createSpeechClient(ctx).transcribe(await readFile(tmp), 'mp3', { language: i.language })
      speech.status = 'ok'
      speech.language = i.language ?? 'zh'
      speech.segments = r.segments.map((g) => ({ startMs: Math.round(g.start * 1000), endMs: Math.round(g.end * 1000), text: g.text }))
      const cues = splitSegments(r.segments, 16)
      subtitles = cues.map((c) => ({ startMs: Math.round(c.start * 1000), endMs: Math.round(c.end * 1000), text: c.text }))
      if (cues.length) {
        await writeFile(join(dir, 'subtitles.srt'), cuesToSrt(cues), 'utf8')
        srt = 'subtitles.srt'
      }
      progress(0.9, `识别口播完成：${speech.segments.length} 段 · ${subtitles.length} 行字幕`)
    } catch (e: any) {
      speech.status = 'failed'
      speech.note = e instanceof SpeechNotConfiguredError ? e.message : `口播识别失败：${String(e?.message ?? e).slice(0, 200)}`
      warnings.push(speech.note)
    } finally {
      await rm(tmp, { force: true })
    }
  }

  // 4. 组装
  progress(0.95, '组装结构卡素材 structure.json')
  const structure = assembleStructure({
    source: { path: src, durationMs, width: info.width, height: info.height, fps: info.fps, hasAudio: info.hasAudio, aspect: aspectOf(info.width, info.height) },
    shots,
    speech,
    subtitles,
    evidence: { frames, grids, ...(srt ? { srt } : {}) },
    warnings,
  })
  const path = join(dir, 'structure.json')
  await writeFile(path, JSON.stringify(structure, null, 2), 'utf8')
  await writeFile(join(dir, 'meta.json'), JSON.stringify({ kind: 'analyze', tool: 'analyze.video', source: src, createdAt: structure.createdAt, structure: relative(dir, path) }, null, 2), 'utf8')
  ctx.progress(taskId, 1, `完成：${shots.length} 个镜头 · ${frames.length} 张关键帧 · 口播 ${structure.metrics.speechChars} 字`)
  return { path, dir, taskId, summary: summarize(structure), frames: frames.map((f) => join(dir, f)), grids: grids.map((g) => join(dir, g)) }
}

export default definePlugin({
  id: 'analyze',
  name: '拆片',
  version: '0.1.0',
  tools: [
    defineTool<AnalyzeInput, AnalyzeResult>({
      name: 'analyze.video',
      description:
        '拆片取证（本机执行）：读取本机视频的时长 / 尺寸 / 帧率，切镜头、抽关键帧和拼图，可选识别口播，组装 structure.json（镜头、字幕、口播词、时间轴、开场 3 秒指标）。只接受本机文件路径，不下载网络视频',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: '本机视频路径' },
          asr: { type: 'boolean', description: '识别口播：不传=只在自用语音 Key 时识别；true=云端也识别（扣积分，会先请老板审批）；false=不识别' },
          language: { type: 'string', description: '口播语言，默认中文' },
          threshold: { type: 'number', description: '镜头切分灵敏度 0.1–0.9，默认 0.35，越小切得越碎' },
          maxFrames: { type: 'number', description: '最多抽几张关键帧，默认 24' },
          taskId: { type: 'string', description: '产物目录名（可选）' },
        },
        required: ['source'],
      },
      // 本机执行不审批；显式要求识别口播（asr: true）时可能走云端 ASR 扣积分，按 TALENT-MARKET-PLAN S7 先审批
      requiresApproval: (i) => i?.asr === true,
      estimate: (i, route) => quoteCalls('analyze.video', route, i?.asr === true ? 1 : 0, i?.asr === true ? '本机拆片 + 口播识别（云端识别按剪辑语音计费）' : '本机 · 不扣积分'),
      run: (i, ctx) => analyzeVideo(i, ctx),
    }),
  ],
})
