import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { definePlugin, defineTool, quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import { createSpeechClient, cuesToSrt, extractAudioArgs, ffprobeFrom, openAiSupportsWords, readSpeechSettings, runFfmpeg, splitSegments, SpeechNotConfiguredError, type AsrSegment } from '@toolbox/plugin-editor'
import { cutEvidence, grabEvidenceFrame, locatePhrase, renderTiles, sampleTimes, fileTime, type TilePage, type TilesSource } from './evidence'
import { fetchRef, RefError, type FetchRefResult } from './fetch-ref'
import { resolveFont } from './font'
import { audioRhythm, detectCuts, diffPeaks, diffScores, ffmpegFilters, grabFrame, makeGrids, musicPresent, probeVideo } from './media'
import { aspectOf, assembleStructure, attachCandidates, buildShots, frameAt, pickFrameShots, summarize, type SpeechWord, type Structure, type WordLevel } from './structure'
import { alignUnits, interpolateWords, lexicalUnits } from './words'

export * from './structure'
export * from './words'
export * from './evidence'
export * from './fetch-ref'
export { resolveFont, loadMetrics, fitText, FONT_FILE } from './font'
export { parseSceneOutput, probeVideo, detectCuts, diffScores, diffPeaks, parseAudioLog, onsetsOf, musicPresent, audioRhythm, ffmpegFilters } from './media'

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
  /** 粗读拼图页（按时间印词，约 1 秒一格），默认 true */
  tiles?: boolean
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

/**
 * 段级转写 → 显示单元（带标点）的逐字时间：段里有 ASR 词就用对齐器对上，没有就按字数插值（approx）。
 * 返回的段带 id（u1…），词带 id（w1…）与所属段。
 */
export function buildSpeechWords(segments: AsrSegment[], o: { frameMs?: number } = {}): { segments: Structure['speech']['segments']; words: SpeechWord[]; wordLevel: WordLevel; approxSegments: number } {
  const segs = segments.map((g, k) => ({ id: `u${k + 1}`, startMs: Math.round(g.start * 1000), endMs: Math.round(g.end * 1000), text: g.text, ...(g.speaker ? { speaker: g.speaker } : {}) }))
  const words: SpeechWord[] = []
  let approxSegments = 0
  segments.forEach((g, k) => {
    const seg = segs[k]
    const asr = (g.words ?? []).map((w) => ({ text: w.text, startMs: Math.round(w.start * 1000), endMs: Math.round(w.end * 1000), confidence: w.confidence }))
    const units = asr.length
      ? alignUnits(lexicalUnits(g.text), asr, { startMs: seg.startMs, endMs: seg.endMs, frameMs: o.frameMs }).units
      : interpolateWords(seg, { frameMs: o.frameMs })
    if (!asr.length && units.length) approxSegments++
    for (const u of units) words.push({ id: `w${words.length + 1}`, seg: seg.id, text: u.text, startMs: u.startMs, endMs: u.endMs, ...(u.approx ? { approx: true } : {}) })
  })
  const wordLevel: WordLevel = !words.length ? 'none' : approxSegments ? 'approx' : 'exact'
  return { segments: segs, words, wordLevel, approxSegments }
}

/** 参考片来自 analyze.fetchRef（dataDir/refs/<id>.mp4 + 同名 .json）时带上来源 */
async function originOf(src: string, dataDir: string): Promise<Structure['source']['origin']> {
  const refs = resolve(dataDir, 'refs')
  if (resolve(dirname(src)) !== refs) return { kind: 'file' }
  try {
    const j = JSON.parse(await readFile(src.replace(/\.mp4$/i, '.json'), 'utf8'))
    if (j?.kind === 'douyin' && j.awemeId) return { kind: 'douyin', awemeId: String(j.awemeId), title: j.title, author: j.author, url: j.url }
  } catch { /* 没有来源记录按本机文件 */ }
  return { kind: 'file' }
}

export async function analyzeVideo(i: AnalyzeInput, ctx: PluginContext): Promise<AnalyzeResult> {
  const src = typeof i?.source === 'string' ? i.source.trim() : ''
  if (!src) throw new Error('请提供要拆解的本机视频路径（source）')
  if (/^https?:\/\//i.test(src)) throw new Error('analyze.video 只拆本机视频文件，不下载网络视频；抖音链接请先用 analyze.fetchRef 取到本机（会先请老板审批），其他网站请老板先把参考片保存到本机再给路径')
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

  // 1. 镜头切分（5%–35%）
  const threshold = clamp(i.threshold, 0.1, 0.9, 0.35)
  const cuts = await detectCuts(src, ffmpeg, {
    threshold,
    durationSec: info.duration,
    onProgress: (done) => progress(0.05 + 0.3 * (done / info.duration), `镜头切分 ${done.toFixed(1)}/${info.duration.toFixed(1)} 秒`),
  })
  let shots = buildShots(cuts, durationMs)
  progress(0.35, `镜头切分完成：${cuts.length} 个候选点 → ${shots.length} 个镜头`)

  // 2. 帧差分分数（35%–42%）：全量机械证据，峰值并入镜头候选
  let visual: Structure['visual']
  try {
    const diff = await diffScores(src, ffmpeg, { fps: 10, onProgress: (done) => progress(0.35 + 0.07 * Math.min(1, done / info.duration), `画面差分 ${done.toFixed(1)}/${info.duration.toFixed(1)} 秒`) })
    visual = { diff }
    shots = attachCandidates(shots, diffPeaks(diff))
  } catch (e: any) {
    warnings.push(`画面差分失败：${String(e?.message ?? e).split('\n')[0]}`)
  }

  // 3. 关键帧 + 拼图（42%–55%）
  const picked = pickFrameShots(shots, Math.round(clamp(i.maxFrames, 1, 60, 24)))
  if (picked.length < shots.length) warnings.push(`镜头 ${shots.length} 个，只给其中 ${picked.length} 个抽了关键帧`)
  const frames: string[] = []
  for (const [n, idx] of picked.entries()) {
    const name = `f${String(n + 1).padStart(3, '0')}.jpg`
    await grabFrame(src, frameAt(shots[idx]), join(framesDir, name), ffmpeg)
    shots[idx].frame = `frames/${name}`
    frames.push(`frames/${name}`)
    progress(0.42 + 0.13 * ((n + 1) / picked.length), `抽帧 ${n + 1}/${picked.length}`)
  }
  let grids: string[] = []
  try {
    grids = (await makeGrids(framesDir, frames.length, ffmpeg)).map((g) => `frames/${g}`)
  } catch (e: any) {
    warnings.push(`拼图失败：${String(e?.message ?? e).split('\n')[0]}`)
  }

  // 4. 音频节奏（55%–60%）
  let rhythm: Awaited<ReturnType<typeof audioRhythm>> | undefined
  if (info.hasAudio) {
    progress(0.56, '分析音频节奏（响度、停顿、起音点）')
    try {
      rhythm = await audioRhythm(src, ffmpeg, durationMs)
    } catch (e: any) {
      warnings.push(`音频节奏分析失败：${String(e?.message ?? e).split('\n')[0]}`)
    }
  }

  // 5. 口播识别 + 词级时间（60%–85%），复用剪辑插件的语音客户端（云端 / 自用 Key 由「剪辑 · 语音」设置决定）
  const speech: AssembleSpeech = { status: 'skipped', segments: [], words: [], wordLevel: 'none' }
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
    progress(0.61, `识别口播 ${secs(seconds * 1000)} 秒音频`)
    const tmp = join(tmpdir(), `toolbox-analyze-${Date.now()}-${randomBytes(3).toString('hex')}.mp3`)
    try {
      await runFfmpeg(extractAudioArgs(src, tmp, { duration: seconds }), ffmpeg)
      const r = await createSpeechClient(ctx).transcribe(await readFile(tmp), 'mp3', { language: i.language, words: true })
      speech.status = 'ok'
      speech.language = i.language ?? 'zh'
      const built = buildSpeechWords(r.segments)
      speech.segments = built.segments
      speech.words = built.words
      speech.wordLevel = built.wordLevel
      if (built.approxSegments) {
        const own = readSpeechSettings(ctx)
        const model = own.mode === 'own' && own.vendor === 'openai' ? own.openai?.asrModel || 'whisper-1' : ''
        speech.note = model && !openAiSupportsWords(model)
          ? `词级时间按字数插值（≈）：ASR 模型 ${model} 不返回时间，拆片请在「剪辑 · 语音」改用 whisper-1`
          : `${built.approxSegments} 段语音服务没给词级时间，按字数插值（≈）`
      }
      const cues = splitSegments(r.segments, 16)
      subtitles = cues.map((c) => ({ startMs: Math.round(c.start * 1000), endMs: Math.round(c.end * 1000), text: c.text }))
      if (cues.length) {
        await writeFile(join(dir, 'subtitles.srt'), cuesToSrt(cues), 'utf8')
        srt = 'subtitles.srt'
      }
      progress(0.85, `识别口播完成：${speech.segments.length} 段 · ${subtitles.length} 行字幕 · 词级 ${speech.wordLevel}`)
    } catch (e: any) {
      speech.status = 'failed'
      speech.note = e instanceof SpeechNotConfiguredError ? e.message : `口播识别失败：${String(e?.message ?? e).slice(0, 200)}`
      warnings.push(speech.note)
    } finally {
      await rm(tmp, { force: true })
    }
  }

  const audio: Structure['audio'] = rhythm ? { ...rhythm, music: musicPresent(rhythm, speech.segments) } : undefined

  // 6. 粗读拼图页（85%–95%）：全片均匀取样，每格印格号、源时间、此刻的字
  let pages: TilePage[] = []
  if (i.tiles !== false) {
    try {
      const r = await renderTiles({
        source: { path: src, width: info.width, height: info.height, fps: info.fps, durationMs },
        dir,
        name: 'overview',
        samples: sampleTimes(0, durationMs, { overview: true }),
        words: speech.words as SpeechWord[],
        ffmpeg,
        font: resolveFont(ctx.settings),
        onPage: (done, total) => progress(0.85 + 0.1 * (done / total), `粗读拼图 ${done}/${total} 页`),
      })
      pages = r.pages
      if (r.unlabeled) warnings.push(`拼图没有印标签：${r.unlabeled}`)
    } catch (e: any) {
      warnings.push(`粗读拼图失败：${String(e?.message ?? e).split('\n')[0]}`)
    }
  }

  // 7. 组装
  progress(0.96, '组装结构卡素材 structure.json')
  const structure = assembleStructure({
    source: { path: src, durationMs, width: info.width, height: info.height, fps: info.fps, hasAudio: info.hasAudio, aspect: aspectOf(info.width, info.height), origin: await originOf(src, ctx.dataDir) },
    shots,
    speech,
    subtitles,
    visual,
    audio,
    evidence: { frames, grids, pages: pages.map(pageEvidence), ...(srt ? { srt } : {}) },
    warnings,
  })
  const path = join(dir, 'structure.json')
  await writeFile(path, JSON.stringify(structure, null, 2), 'utf8')
  await writeFile(join(dir, 'meta.json'), JSON.stringify({ kind: 'analyze', tool: 'analyze.video', source: src, createdAt: structure.createdAt, structure: relative(dir, path) }, null, 2), 'utf8')
  ctx.progress(taskId, 1, `完成：${shots.length} 个镜头 · ${frames.length} 张关键帧 · 口播 ${structure.metrics.speechChars} 字`)
  return { path, dir, taskId, summary: summarize(structure), frames: frames.map((f) => join(dir, f)), grids: grids.map((g) => join(dir, g)) }
}

type AssembleSpeech = Omit<Structure['speech'], 'words'> & { words: SpeechWord[] }

const pageEvidence = (p: TilePage) => ({ id: p.id, path: p.path, startMs: p.startMs, endMs: p.endMs, samples: p.cells.map((c) => ({ atMs: c.atMs, wordIds: c.wordIds })) })

// ---------- 取证工具：拼图 / 单帧 / 截片段（读已拆过的任务目录） ----------

interface TaskRef {
  dir: string
  structure: Structure
  source: TilesSource & { hasAudio: boolean }
}

async function loadTask(ctx: PluginContext, taskId: unknown): Promise<TaskRef> {
  const id = safeId(taskId)
  if (!id) throw new Error('请提供 analyze.video 返回的 taskId')
  const dir = join(ctx.dataDir, 'assets', id)
  let structure: Structure
  try {
    structure = JSON.parse(await readFile(join(dir, 'structure.json'), 'utf8'))
  } catch {
    throw new Error(`找不到任务 ${id} 的 structure.json，请先用 analyze.video 拆片`)
  }
  const s = structure.source
  if (!existsSync(s.path)) throw new Error(`原视频不在了：${s.path}`)
  if (!Array.isArray(structure.speech?.words)) structure.speech = { ...structure.speech, words: [] }
  return { dir, structure, source: { path: s.path, width: s.width, height: s.height, fps: s.fps, durationMs: s.durationMs, hasAudio: s.hasAudio } }
}

const secToMs = (v: unknown, name: string) => {
  if (v === undefined || v === null) return undefined
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} 应为非负秒数`)
  return Math.round(n * 1000)
}

export interface TilesInput {
  taskId: string
  /** 秒 */
  start?: number
  end?: number
  /** 每隔几秒一格 */
  every?: number
  /** 一共几格 */
  frames?: number
  /** 按短语定位（需要该任务已有转写） */
  around?: string
  /** 短语出现多处时取第几处（从 1 开始） */
  occurrence?: number
  /** around 前后各加几秒，默认 0.3 */
  padding?: number
  columns?: number
  rows?: number
  /** 格内画面宽（缩放前），竖屏默认 320、横屏 448；读花字可用 2×2 + 540 */
  cell?: number
}

export interface TilesResult {
  taskId: string
  pages: { id: string; path: string; startMs: number; endMs: number; samples: { n: number; atMs: number; words: { id: string; text: string }[] }[] }[]
  warnings: string[]
}

export async function makeTiles(i: TilesInput, ctx: PluginContext): Promise<TilesResult> {
  const t = await loadTask(ctx, i?.taskId)
  const dur = t.source.durationMs
  const words = t.structure.speech.words
  let startMs = secToMs(i.start, 'start')
  let endMs = secToMs(i.end, 'end')
  let name: string
  if (typeof i.around === 'string' && i.around.trim()) {
    if (!words.length) throw new Error('这个任务没有逐字转写，不能按短语定位：重新 analyze.video 并传 asr: true')
    const hit = locatePhrase(words, i.around, i.occurrence === undefined ? undefined : Number(i.occurrence))
    const pad = secToMs(i.padding ?? 0.3, 'padding')!
    startMs = Math.max(0, hit.startMs - pad)
    endMs = Math.min(dur, hit.endMs + pad)
    name = `around-${fileTime(hit.startMs)}`
  } else {
    const whole = startMs === undefined && endMs === undefined
    startMs = Math.min(startMs ?? 0, dur)
    endMs = Math.min(endMs ?? dur, dur)
    name = whole ? 'overview' : `${fileTime(startMs)}-${fileTime(endMs)}`
  }
  if (!(endMs > startMs)) throw new Error('时间段为空：end 要大于 start')
  const everyMs = secToMs(i.every, 'every')
  const frames = i.frames === undefined ? undefined : Math.round(Number(i.frames))
  if (everyMs !== undefined && everyMs < 40) throw new Error('every 最小 0.04 秒')
  if (everyMs) name += `-every${(everyMs / 1000).toFixed(2).replace(/\.?0+$/, '')}`
  else if (frames) name += `-n${frames}`
  const style = { columns: i.columns, rows: i.rows, cell: i.cell }
  if (i.columns || i.rows || i.cell) name += `-${i.columns ?? 3}x${i.rows ?? 3}${i.cell ? `w${i.cell}` : ''}`
  const samples = sampleTimes(startMs, endMs, { everyMs, frames, overview: name.startsWith('overview') })
  const r = await renderTiles({ source: t.source, dir: t.dir, name, samples, words, style, ffmpeg: ffmpegOf(ctx), font: resolveFont(ctx.settings) })
  const byId = new Map(words.map((w) => [w.id, w]))
  return {
    taskId: safeId(i.taskId),
    pages: r.pages.map((p) => ({ id: p.id, path: join(t.dir, p.path), startMs: p.startMs, endMs: p.endMs, samples: p.cells.map((c) => ({ n: c.n, atMs: c.atMs, words: c.wordIds.map((id) => ({ id, text: byId.get(id)?.text ?? '' })) })) })),
    warnings: r.unlabeled ? [`拼图没有印标签：${r.unlabeled}`] : [],
  }
}

export interface FramesInput {
  taskId: string
  /** 秒，最多 60 个 */
  at?: number[]
  every?: number
  start?: number
  end?: number
}

export async function makeFrames(i: FramesInput, ctx: PluginContext) {
  const t = await loadTask(ctx, i?.taskId)
  let times: number[]
  if (Array.isArray(i.at) && i.at.length) times = i.at.map((v) => secToMs(v, 'at')!)
  else if (i.every) {
    const step = secToMs(i.every, 'every')!
    if (step < 40) throw new Error('every 最小 0.04 秒')
    const a = secToMs(i.start, 'start') ?? 0
    const b = Math.min(secToMs(i.end, 'end') ?? t.source.durationMs, t.source.durationMs)
    times = []
    for (let x = a; x < b && times.length <= 60; x += step) times.push(x)
  } else throw new Error('请给 at（秒数组）或 every（+ start / end）')
  if (times.length > 60) throw new Error('一次最多取 60 帧')
  const ffmpeg = ffmpegOf(ctx)
  const font = resolveFont(ctx.settings)
  const drawtext = Boolean(font) && (await ffmpegFilters(ffmpeg)).has('drawtext')
  const out: { path: string; atMs: number }[] = []
  for (const at of times) {
    const r = await grabEvidenceFrame({ source: t.source, dir: t.dir, atMs: Math.min(at, t.source.durationMs), ffmpeg, font, drawtext })
    if (!out.some((x) => x.path === r.path)) out.push(r)
  }
  return { taskId: safeId(i.taskId), frames: out.map((f) => ({ ...f, id: f.path, path: join(t.dir, f.path) })), ...(drawtext ? {} : { warnings: ['单帧没有烧时间码（FFmpeg 不带 drawtext 或找不到字体），时间见文件名'] }) }
}

export interface CutInput {
  taskId: string
  start: number
  end: number
  /** 烧源时间码，默认 true */
  labelTime?: boolean
}

export const MAX_CUT_SECONDS = 60

export async function makeCut(i: CutInput, ctx: PluginContext) {
  const t = await loadTask(ctx, i?.taskId)
  const a = secToMs(i.start, 'start')
  const b = secToMs(i.end, 'end')
  if (a === undefined || b === undefined || !(b > a)) throw new Error('请给 start < end（秒）')
  if (b - a > MAX_CUT_SECONDS * 1000) throw new Error(`一次最多截 ${MAX_CUT_SECONDS} 秒`)
  if (a >= t.source.durationMs) throw new Error('start 超出视频时长')
  const ffmpeg = ffmpegOf(ctx)
  const font = resolveFont(ctx.settings)
  const label = i.labelTime !== false && Boolean(font) && (await ffmpegFilters(ffmpeg)).has('drawtext')
  const r = await cutEvidence({ source: t.source, dir: t.dir, startMs: a, endMs: b, ffmpeg, font, labelTime: label })
  return { taskId: safeId(i.taskId), id: r.path, path: join(t.dir, r.path), startMs: r.startMs, endMs: r.endMs, labeled: label }
}

export const FETCH_REF_NOTE = '将用你的抖音登录态打开该视频并保存到本机，仅用于本机拆片，不上传、不二次分发'

export async function runFetchRef(i: { url: string }, ctx: PluginContext): Promise<FetchRefResult & { next: string }> {
  const taskId = `fetchref-${Date.now().toString(36)}`
  try {
    const r = await fetchRef(i, { dataDir: ctx.dataDir, maxDurationMs: MAX_DURATION_SECONDS * 1000, progress: (v, note) => ctx.progress(taskId, Math.min(0.99, v), note) })
    ctx.progress(taskId, 1, `已取到本机：${r.title || r.awemeId}`)
    return { ...r, next: `用 analyze.video 拆片：source = ${r.path}` }
  } catch (e) {
    if (e instanceof RefError) throw new Error(e.message)
    throw e
  }
}

const TASK_ID = { type: 'string', description: 'analyze.video 返回的 taskId' }

export default definePlugin({
  id: 'analyze',
  name: '拆片',
  version: '0.2.0',
  tools: [
    defineTool<AnalyzeInput, AnalyzeResult>({
      name: 'analyze.video',
      description:
        '拆片取证（本机执行）：读取本机视频的时长 / 尺寸 / 帧率，切镜头、帧差分、抽关键帧，可选识别口播（逐字时间），分析响度 / 停顿 / 起音点，生成按时间印字的粗读拼图，组装 structure.json。只接受本机文件路径；抖音链接先用 analyze.fetchRef 取到本机',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: '本机视频路径' },
          asr: { type: 'boolean', description: '识别口播：不传=只在自用语音 Key 时识别；true=云端也识别（扣积分，会先请老板审批）；false=不识别' },
          language: { type: 'string', description: '口播语言，默认中文' },
          threshold: { type: 'number', description: '镜头切分灵敏度 0.1–0.9，默认 0.35，越小切得越碎' },
          maxFrames: { type: 'number', description: '最多抽几张关键帧，默认 24' },
          tiles: { type: 'boolean', description: '生成粗读拼图页（约 1 秒一格），默认 true' },
          taskId: { type: 'string', description: '产物目录名（可选）' },
        },
        required: ['source'],
      },
      // 本机执行不审批；显式要求识别口播（asr: true）时可能走云端 ASR 扣积分，按 TALENT-MARKET-PLAN S7 先审批
      requiresApproval: (i) => i?.asr === true,
      estimate: (i, route) => quoteCalls('analyze.video', route, i?.asr === true ? 1 : 0, i?.asr === true ? '本机拆片 + 口播识别（云端识别按剪辑语音计费）' : '本机 · 不扣积分'),
      run: (i, ctx) => analyzeVideo(i, ctx),
    }),
    defineTool<TilesInput, TilesResult>({
      name: 'analyze.tiles',
      description:
        '拼图取证（本机执行）：从已拆过的任务里按时间段 / 每 N 秒 / 某句话（around）取画面拼成 3×3 页，每格下方印格号、源时间、此刻正在说的字和前后文。读片时细看某段、核对结论用。时间单位：秒',
      parameters: {
        type: 'object',
        properties: {
          taskId: TASK_ID,
          start: { type: 'number', description: '起点（秒），不给 = 片头' },
          end: { type: 'number', description: '终点（秒），不给 = 片尾' },
          every: { type: 'number', description: '每隔几秒一格（如 0.5）' },
          frames: { type: 'number', description: '一共取几格（与 every 二选一）' },
          around: { type: 'string', description: '按口播短语定位（去标点后连续相等），需要已有转写' },
          occurrence: { type: 'number', description: '短语出现多处时取第几处（从 1 开始）' },
          padding: { type: 'number', description: 'around 前后各加几秒，默认 0.3' },
          columns: { type: 'number', description: '每页几列，默认 3' },
          rows: { type: 'number', description: '每页几行，默认 3' },
          cell: { type: 'number', description: '格宽像素（缩放前），读小字可用 columns 2、rows 2、cell 540' },
        },
        required: ['taskId'],
      },
      estimate: (_i, route) => quoteCalls('analyze.tiles', route, 0, '本机 · 不扣积分'),
      run: (i, ctx) => makeTiles(i, ctx),
    }),
    defineTool<FramesInput, Awaited<ReturnType<typeof makeFrames>>>({
      name: 'analyze.frames',
      description: '单帧取证（本机执行）：按源时间取单帧 jpg（文件名如 t012.340.jpg，右下角烧时间码），核对某一时刻画面用。时间单位：秒',
      parameters: {
        type: 'object',
        properties: {
          taskId: TASK_ID,
          at: { type: 'array', items: { type: 'number' }, description: '要取的时刻（秒），最多 60 个' },
          every: { type: 'number', description: '或者每隔几秒取一帧（配合 start / end）' },
          start: { type: 'number', description: '起点（秒）' },
          end: { type: 'number', description: '终点（秒）' },
        },
        required: ['taskId'],
      },
      estimate: (_i, route) => quoteCalls('analyze.frames', route, 0, '本机 · 不扣积分'),
      run: (i, ctx) => makeFrames(i, ctx),
    }),
    defineTool<CutInput, Awaited<ReturnType<typeof makeCut>>>({
      name: 'analyze.cut',
      description: `截片段取证（本机执行）：截出一段 mp4（最多 ${MAX_CUT_SECONDS} 秒），默认在画面左上角烧源时间码，看动作连续性用。时间单位：秒`,
      parameters: {
        type: 'object',
        properties: {
          taskId: TASK_ID,
          start: { type: 'number', description: '起点（秒）' },
          end: { type: 'number', description: '终点（秒）' },
          labelTime: { type: 'boolean', description: '烧源时间码，默认 true' },
        },
        required: ['taskId', 'start', 'end'],
      },
      estimate: (_i, route) => quoteCalls('analyze.cut', route, 0, '本机 · 不扣积分'),
      run: (i, ctx) => makeCut(i, ctx),
    }),
    defineTool<{ url: string }, Awaited<ReturnType<typeof runFetchRef>>>({
      name: 'analyze.fetchRef',
      description: `抖音取片：${FETCH_REF_NOTE}。输入抖音分享链接 / 短链 / 视频页地址，返回本机路径，之后用 analyze.video 拆片。不批量、不搜索下载`,
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: '抖音分享链接（v.douyin.com/…）、视频页地址或分享口令原文' } },
        required: ['url'],
      },
      // 对外请求（用老板的抖音登录态访问抖音）：一律先审批（CLONE-PLAN R2）
      requiresApproval: () => true,
      estimate: (_i, route) => quoteCalls('analyze.fetchRef', route, 0, FETCH_REF_NOTE),
      run: (i, ctx) => runFetchRef(i, ctx),
    }),
  ],
})
