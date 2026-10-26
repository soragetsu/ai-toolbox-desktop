import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, parse } from 'node:path'
import { definePlugin, defineTool, quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import {
  buildMixCommand,
  extractCover,
  ffprobeFrom,
  probeMedia,
  resolveClip,
  runFfmpeg,
  totalDuration,
  RATIO_SIZES,
  type ClipInput,
  type FitMode,
  type MediaInfo,
  type Ratio,
  type ResolvedClip,
} from './ffmpeg'
import { parseSrt, srtToAss, SUBTITLE_STYLES, type Cue, type SubtitleStyleId } from './styles'
import { cuesToSrt, extractAudioArgs, offsetClipCues, splitSegments } from './speech'
import { createSpeechClient, type TtsSentence, type Voice } from './speech-client'
import { mapLimit, scanFolder, type ScanFolderInput, type ScanFolderResult } from './folder'
import { planVariants, type VariantPlan } from './plan'
import { copywrite, COPY_STYLES, type CopywriteInput, type CopywriteResult } from './copywrite'
import { makeThumbs, type ThumbsInput, type ThumbsResult } from './thumbs'

export * from './ffmpeg'
export * from './styles'
export * from './speech'
export * from './folder'
export { planVariant, planVariants, planKey, makeOrders, MERGE_TAIL, type PlanClip, type PlanInput, type PlanSegment, type VariantPlan } from './plan'
export * from './copywrite'
export * from './thumbs'
export { createSpeechClient, SpeechNotConfiguredError, parseVolcAsr, parseOpenAiAsr, parseVolcTtsWords, openAiSupportsWords, volcAsrRequest, readSpeechSettings, stripId3, type SpeechSettings, type AsrResult, type AsrSegment, type AsrWord, type TranscribeOptions, type TtsResult, type TtsSentence, type TtsWord, type Voice } from './speech-client'

export interface BatchMixInput {
  clips: (string | ClipInput)[]
  intro?: string | ClipInput
  outro?: string | ClipInput
  bgm?: string
  /** 多首 BGM 时按版本轮换 */
  bgms?: string[]
  bgmVolume?: number
  keepOriginalAudio?: boolean
  subtitles?: string
  /** 按片段字幕（与 clips 一一对应，时间相对素材文件开头）：每个版本按实际顺序与裁剪重新计算，优先于 subtitleCues / subtitles */
  clipCues?: (Cue[] | null)[]
  /** 编辑后的整片字幕（时间相对正片开头），优先于 subtitles 文件 */
  subtitleCues?: Cue[]
  /** 配音音频（editor.tts 生成），从片头结束处开始 */
  voiceover?: string
  /** replace=替换正片原声（默认）；mix=原声降低后与配音混合 */
  voiceoverMode?: 'replace' | 'mix'
  voiceoverVolume?: number
  subtitleStyle?: SubtitleStyleId
  /** 多个样式时按版本轮换 */
  subtitleStyles?: SubtitleStyleId[]
  ratio?: Ratio
  width?: number
  height?: number
  fps?: number
  fit?: FitMode
  variants?: number
  /** 第一个版本是否保持原始顺序，默认 true */
  keepFirstOrder?: boolean
  /** 封面截取时间点（秒，相对成片），默认 1s；传 -1 不截封面 */
  coverAt?: number
  /** 图片素材默认停留秒数 */
  imageSeconds?: number
  seed?: number
  outDir?: string
  prefix?: string
  taskId?: string
  /** 抽片：每个版本随机抽取片段凑够 seconds 秒（不含片头片尾）；不传 = 用全部片段 */
  pick?: { seconds: number }
  /** 'voiceover'：每个版本的正片长度跟随该版本配音（优先于 pick）；默认 'clips' */
  fitTo?: 'clips' | 'voiceover'
  /** 按版本轮换的配音，优先于 voiceover；cues 优先于 subtitleCues / subtitles，低于 clipCues */
  voiceovers?: VoiceoverInput[]
}

export interface VoiceoverInput {
  path: string
  /** 秒；以实际读取的音频时长为准，读不到时才用它 */
  duration?: number
  /** 本条配音的字幕（时间相对正片开头） */
  cues?: Cue[]
}

export interface MixResult {
  path: string
  cover?: string
  duration: number
  /** 本版本用到的片段下标（同 clips） */
  order: number[]
  /** 本版本实际用到的片段下标，按出现顺序，素材不够循环时可重复 */
  clips?: number[]
  style?: SubtitleStyleId
  bgm?: string
  voiceover?: string
  /** 如「素材不够，已循环使用」 */
  warning?: string
}

const ffmpegOf = (ctx: PluginContext) => (ctx.settings.ffmpegPath as string) ?? 'ffmpeg'
const ffprobeOf = (ctx: PluginContext) => (ctx.settings.ffprobePath as string) ?? ffprobeFrom(ffmpegOf(ctx))
const pathOf = (c: string | ClipInput) => (typeof c === 'string' ? c : c.path)
const stampOf = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_')
const speechPrefs = (ctx: PluginContext) => (ctx.settings['editor.speech'] ?? {}) as { defaultVoice?: string; defaultSpeed?: number }

/**
 * 信息流视频剪辑插件：脚本 → 素材 → 字幕/配音 → 模板合成 → 批量导出。
 * 卖点：一组素材批量混剪出 N 个版本（调整片段顺序 + 换 BGM + 换字幕样式）。
 */
export default definePlugin({
  id: 'editor',
  name: '信息流剪辑',
  version: '0.2.0',
  tools: [
    defineTool<{ paths: string[] }, { items: MediaInfo[] }>({
      name: 'editor.probe',
      description: '读取视频/音频/图片的时长、分辨率、是否有音轨',
      parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } }, required: ['paths'] },
      async run(i, ctx) {
        // 几百个文件同时起 ffprobe 会卡死，限制并发
        return { items: await mapLimit(i.paths, 4, (p) => probeMedia(p, ffprobeOf(ctx))) }
      },
    }),
    defineTool<Record<string, never>, { styles: (typeof SUBTITLE_STYLES)[SubtitleStyleId][]; ratios: typeof RATIO_SIZES }>({
      name: 'editor.styles',
      description: '列出可用的字幕样式模板和输出比例',
      parameters: { type: 'object', properties: {} },
      async run() {
        return { styles: Object.values(SUBTITLE_STYLES), ratios: RATIO_SIZES }
      },
    }),
    defineTool<{ video: string; at?: number; output?: string }, { cover: string }>({
      name: 'editor.cover',
      description: '从视频中截取一帧作为封面图（JPG）',
      parameters: {
        type: 'object',
        properties: { video: { type: 'string' }, at: { type: 'number', description: '截取时间点（秒）' }, output: { type: 'string' } },
        required: ['video'],
      },
      async run(i, ctx) {
        const info = await probeMedia(i.video, ffprobeOf(ctx))
        const at = Math.min(i.at ?? 1, Math.max(0, info.duration - 0.1))
        const p = parse(i.video)
        const out = i.output ?? join(p.dir, `${p.name}_cover_${Date.now()}.jpg`)
        return { cover: await extractCover(i.video, at, out, ffmpegOf(ctx)) }
      },
    }),
    defineTool<
      { source: string; start?: number; duration?: number; language?: string; maxChars?: number },
      { cues: Cue[]; srtPath: string; duration: number }
    >({
      name: 'editor.asr',
      requiresApproval: true,
      estimate: (_i, route) => quoteCalls('editor.asr', route, 1),
      description: 'AI 识别字幕：抽取视频/音频的音轨做语音识别，按标点和每行字数拆成字幕。返回的时间相对素材文件开头（已加上 start），同时保存一份 SRT',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: '视频或音频路径' },
          start: { type: 'number', description: '只识别从该时间点开始（秒）' },
          duration: { type: 'number', description: '只识别这么长（秒）' },
          language: { type: 'string', description: '语言，默认自动（中文）' },
          maxChars: { type: 'number', description: '每行最多字数，默认 16' },
        },
        required: ['source'],
      },
      async run(i, ctx) {
        const info = await probeMedia(i.source, ffprobeOf(ctx))
        if (!info.hasAudio) throw new Error(`素材没有音轨，无法识别字幕：${parse(i.source).base}`)
        const start = Math.max(0, i.start ?? 0)
        const duration = Math.max(0, Math.min(i.duration && i.duration > 0 ? i.duration : Infinity, info.duration - start))
        if (!(duration > 0.2)) throw new Error('识别区间太短')
        if (duration > 3600) throw new Error('单次最多识别 60 分钟，请先裁剪')
        const client = createSpeechClient(ctx)
        const tmp = join(tmpdir(), `toolbox-asr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp3`)
        try {
          await runFfmpeg(extractAudioArgs(i.source, tmp, { start, duration }), ffmpegOf(ctx))
          const r = await client.transcribe(await readFile(tmp), 'mp3', { language: i.language })
          const cues = splitSegments(r.segments, i.maxChars ?? 16).map((c) => ({ ...c, start: c.start + start, end: c.end + start }))
          const dir = join(ctx.dataDir, 'subtitles')
          await mkdir(dir, { recursive: true })
          const srtPath = join(dir, `${safeName(parse(i.source).name)}_${stampOf()}.srt`)
          await writeFile(srtPath, cuesToSrt(cues), 'utf8')
          return { cues, srtPath, duration }
        } finally {
          await rm(tmp, { force: true })
        }
      },
    }),
    defineTool<{ cues: Cue[]; path?: string; name?: string }, { path: string }>({
      name: 'editor.saveSrt',
      description: '把字幕列表保存为 SRT 文件（默认保存到数据目录 subtitles）',
      parameters: {
        type: 'object',
        properties: {
          cues: { type: 'array', items: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' }, text: { type: 'string' } } } },
          path: { type: 'string', description: '保存路径（.srt）' },
          name: { type: 'string', description: '文件名前缀' },
        },
        required: ['cues'],
      },
      async run(i, ctx) {
        const dir = join(ctx.dataDir, 'subtitles')
        const path = i.path ?? join(dir, `${safeName(i.name ?? 'subtitles')}_${stampOf()}.srt`)
        await mkdir(parse(path).dir, { recursive: true })
        await writeFile(path, cuesToSrt(i.cues ?? []), 'utf8')
        return { path }
      },
    }),
    defineTool<{ path: string }, { cues: Cue[] }>({
      name: 'editor.readSrt',
      description: '读取 SRT 字幕文件为可编辑的字幕列表（自动识别 UTF-8 / GBK）',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      async run(i) {
        return { cues: parseSrt(decodeText(await readFile(i.path))) }
      },
    }),
    defineTool<
      { text: string; voice?: string; speed?: number; name?: string },
      { path: string; duration: number; sentences: TtsSentence[]; format: 'mp3' | 'wav' }
    >({
      name: 'editor.tts',
      requiresApproval: true,
      estimate: (_i, route) => quoteCalls('editor.tts', route, 1),
      description: 'AI 配音：把文案合成为语音，保存到数据目录 voiceovers，返回音频路径、时长与每句时间（可直接生成字幕）',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '配音文案（≤5000 字）' },
          voice: { type: 'string', description: '音色 ID（见 editor.voices），默认用设置里的默认音色' },
          speed: { type: 'number', description: '语速 0.5-2，默认 1' },
        },
        required: ['text'],
      },
      async run(i, ctx) {
        const text = String(i.text ?? '').trim()
        if (!text) throw new Error('请填写配音文案')
        if (text.length > 5000) throw new Error('配音文案最多 5000 字')
        const prefs = speechPrefs(ctx)
        const speed = Math.max(0.5, Math.min(2, i.speed ?? prefs.defaultSpeed ?? 1))
        const r = await createSpeechClient(ctx).synthesize(text, { voice: i.voice || prefs.defaultVoice || '', speed })
        const dir = join(ctx.dataDir, 'voiceovers')
        await mkdir(dir, { recursive: true })
        const path = join(dir, `${safeName(i.name ?? 'tts')}_${stampOf()}.${r.format}`)
        await writeFile(path, r.audio)
        return { path, duration: r.duration, sentences: r.sentences, format: r.format }
      },
    }),
    defineTool<Record<string, never>, { voices: Voice[] }>({
      name: 'editor.voices',
      description: '列出可用的配音音色',
      parameters: { type: 'object', properties: {} },
      async run(_i, ctx) {
        return { voices: await createSpeechClient(ctx).voices() }
      },
    }),
    defineTool<BatchMixInput, { outputs: string[]; items: MixResult[] }>({
      name: 'editor.batchMix',
      description:
        '把多个视频/图片片段批量混剪成多个版本：自动统一分辨率（9:16 / 16:9 / 1:1），可裁剪每段时长、加片头片尾、BGM、SRT 字幕（多种样式模板），每个版本打乱片段顺序并截取封面',
      parameters: {
        type: 'object',
        properties: {
          clips: {
            type: 'array',
            description: '片段：文件路径，或 { path, start, duration } 裁剪（秒）',
            items: {
              anyOf: [
                { type: 'string' },
                {
                  type: 'object',
                  properties: { path: { type: 'string' }, start: { type: 'number' }, duration: { type: 'number' } },
                  required: ['path'],
                },
              ],
            },
          },
          intro: { type: 'string', description: '片头视频/图片路径' },
          outro: { type: 'string', description: '片尾视频/图片路径' },
          bgm: { type: 'string' },
          bgms: { type: 'array', items: { type: 'string' }, description: '多首 BGM，按版本轮换' },
          keepOriginalAudio: { type: 'boolean', default: true },
          subtitles: { type: 'string', description: 'SRT 文件路径' },
          subtitleCues: { type: 'array', description: '编辑后的整片字幕 [{start,end,text}]（秒，相对正片开头），优先于 subtitles', items: { type: 'object' } },
          clipCues: { type: 'array', description: '按片段字幕，与 clips 一一对应（时间相对素材开头），跟随每个版本的片段顺序', items: { type: ['array', 'null'] } },
          voiceover: { type: 'string', description: '配音音频路径（editor.tts 生成）' },
          voiceoverMode: { type: 'string', enum: ['replace', 'mix'], description: 'replace=替换原声，mix=与原声混合' },
          voiceoverVolume: { type: 'number' },
          voiceovers: {
            type: 'array',
            description: '按版本轮换的配音（优先于 voiceover），每项可带自己的字幕 cues',
            items: {
              type: 'object',
              properties: { path: { type: 'string' }, duration: { type: 'number' }, cues: { type: 'array', items: { type: 'object' } } },
              required: ['path'],
            },
          },
          pick: {
            type: 'object',
            description: '抽片：每个版本随机抽取片段凑够 seconds 秒；不传 = 用全部片段',
            properties: { seconds: { type: 'number' } },
            required: ['seconds'],
          },
          fitTo: { type: 'string', enum: ['clips', 'voiceover'], description: 'voiceover=每个版本画面长度跟随配音（优先于 pick）' },
          seed: { type: 'number', description: '随机种子，相同参数 + 种子可复现' },
          subtitleStyle: { type: 'string', enum: Object.keys(SUBTITLE_STYLES) },
          subtitleStyles: { type: 'array', items: { type: 'string', enum: Object.keys(SUBTITLE_STYLES) }, description: '按版本轮换的样式' },
          ratio: { type: 'string', enum: Object.keys(RATIO_SIZES), default: '9:16' },
          fit: { type: 'string', enum: ['crop', 'pad', 'blur'], default: 'blur' },
          variants: { type: 'number', default: 3 },
          outDir: { type: 'string', description: '导出目录，默认数据目录下 exports' },
        },
        required: ['clips'],
      },
      async run(input, ctx) {
        if (!input.clips?.length) throw new Error('请至少导入一个片段')
        const taskId = input.taskId ?? 'editor'
        const ffmpeg = ffmpegOf(ctx)
        const probe = (c: string | ClipInput) => probeMedia(pathOf(c), ffprobeOf(ctx)).then((m) => resolveClip(c, m, input.imageSeconds))
        ctx.progress(taskId, 0, '读取素材信息…')
        const clips = await Promise.all(input.clips.map(probe))
        const intro = input.intro ? await probe(input.intro) : undefined
        const outro = input.outro ? await probe(input.outro) : undefined

        const size = input.width && input.height ? { width: input.width, height: input.height } : RATIO_SIZES[input.ratio ?? '9:16']
        const outDir = input.outDir ?? join(ctx.dataDir, 'exports')
        await mkdir(outDir, { recursive: true })
        const n = Math.max(1, Math.min(50, Math.round(input.variants ?? 3)))
        const seed = input.seed ?? Date.now()
        const keepFirstOrder = input.keepFirstOrder ?? true
        // 配音：voiceovers 优先于 voiceover，按版本轮换；时长以实际音频为准
        const vos: VoiceoverInput[] = input.voiceovers?.length ? input.voiceovers : input.voiceover ? [{ path: input.voiceover }] : []
        const voDur = await Promise.all(
          vos.map((o) =>
            probeMedia(o.path, ffprobeOf(ctx))
              .then((m) => (m.duration > 0 ? m.duration : (o.duration ?? 0)))
              .catch((e) => {
                if (o.duration && o.duration > 0) return o.duration
                throw e
              }),
          ),
        )
        const fitVo = input.fitTo === 'voiceover' && vos.length > 0
        const pickSec = input.pick && input.pick.seconds > 0 ? input.pick.seconds : undefined
        // 每条配音各自一个目标时长；同一目标的版本一起规划以便去重
        const plans: VariantPlan[] = new Array(n)
        const groups = new Map<string, number[]>()
        for (let v = 0; v < n; v++) {
          const target = fitVo ? voDur[v % vos.length] : pickSec
          const k = String(target ?? '')
          groups.set(k, [...(groups.get(k) ?? []), v])
        }
        for (const [k, vs] of groups) {
          const ps = planVariants({ clips, seed, keepFirstOrder, target: k ? Number(k) : undefined }, Math.max(...vs) + 1)
          for (const v of vs) plans[v] = ps[v]
        }
        const bgms = input.bgms?.length ? input.bgms : input.bgm ? [input.bgm] : []
        const styles = input.subtitleStyles?.length ? input.subtitleStyles : [input.subtitleStyle ?? 'classic']
        const stamp = stampOf()
        const prefix = (input.prefix ?? 'mix').replace(/[\\/:*?"<>|]/g, '_')

        // 字幕：SRT 按样式模板 + 输出分辨率转换为 ASS（每种样式一份），.ass 原样使用。
        // 按片段字幕（clipCues）跟随每个版本的片段顺序，每个顺序单独生成。
        const assFiles = new Map<string, string>()
        const hasClipCues = !!input.clipCues?.some((c) => c?.length)
        const fixedSrt = hasClipCues
          ? ''
          : input.subtitleCues?.length
            ? cuesToSrt(input.subtitleCues)
            : input.subtitles && extname(input.subtitles).toLowerCase() !== '.ass'
              ? decodeText(await readFile(input.subtitles))
              : ''
        const subFor = async (style: SubtitleStyleId, seq: ResolvedClip[], plan: VariantPlan, vo?: VoiceoverInput) => {
          let srt = fixedSrt
          let key = `${style}|`
          if (hasClipCues) {
            srt = cuesToSrt(offsetClipCues(plan.clips.map((k) => input.clipCues![k]), seq, seq.map((_, i) => i)))
            key += plan.segments.map((s) => `${s.index}:${s.duration}`).join('-')
          } else if (vo?.cues?.length) {
            srt = cuesToSrt(vo.cues)
            key += `vo:${vos.indexOf(vo)}`
          } else if (!srt) return input.subtitles && extname(input.subtitles).toLowerCase() === '.ass' ? input.subtitles : undefined
          if (!assFiles.has(key)) {
            const f = join(outDir, `.${prefix}_${stamp}_${style}_${assFiles.size}.ass`)
            await writeFile(f, srtToAss(srt, style, ctx.settings.subtitleFont, size.width, size.height), 'utf8')
            assFiles.set(key, f)
          }
          return assFiles.get(key)
        }

        const items: MixResult[] = []
        try {
          for (let v = 0; v < n; v++) {
            const plan = plans[v]
            const vo = vos.length ? vos[v % vos.length] : undefined
            const seq: ResolvedClip[] = plan.segments.map((s) => ({ ...clips[s.index], duration: s.duration }))
            const spec = {
              clips: seq,
              intro,
              outro,
              bgm: bgms.length ? bgms[v % bgms.length] : undefined,
              bgmVolume: input.bgmVolume,
              keepOriginalAudio: input.keepOriginalAudio,
              subtitles: await subFor(styles[v % styles.length], seq, plan, vo),
              voiceover: vo?.path,
              voiceoverMode: input.voiceoverMode,
              voiceoverVolume: input.voiceoverVolume,
              ...size,
              fps: input.fps,
              fit: input.fit,
              output: join(outDir, `${prefix}_${stamp}_v${v + 1}.mp4`),
            }
            const duration = totalDuration(spec)
            const warnings: string[] = []
            if (plan.looped) {
              const all = clips.reduce((a, c) => a + c.duration, 0)
              warnings.push(`素材总长 ${all.toFixed(1)} 秒不够 ${plan.duration.toFixed(1)} 秒，已循环使用`)
            }
            const voLen = vo ? voDur[v % vos.length] : 0
            const mainLen = duration - (intro?.duration ?? 0) - (outro?.duration ?? 0)
            if (vo && voLen - mainLen > 0.05) warnings.push(`配音比画面长 ${(voLen - mainLen).toFixed(1)} 秒，超出部分被截断；可打开「画面长度跟随配音」`)
            await runFfmpeg(buildMixCommand(spec), {
              ffmpegPath: ffmpeg,
              duration,
              onProgress: (p) => ctx.progress(taskId, (v + p * 0.95) / n, `正在导出第 ${v + 1}/${n} 个版本`),
            })
            let cover: string | undefined
            if ((input.coverAt ?? 1) >= 0) {
              cover = spec.output.replace(/\.mp4$/, '.jpg')
              await extractCover(spec.output, Math.min(input.coverAt ?? 1, Math.max(0, duration - 0.1)), cover, ffmpeg)
            }
            items.push({
              path: spec.output,
              cover,
              duration,
              order: plan.clips,
              clips: plan.clips,
              style: spec.subtitles ? styles[v % styles.length] : undefined,
              bgm: spec.bgm,
              voiceover: vo?.path,
              warning: warnings.length ? warnings.join('；') : undefined,
            })
            ctx.progress(taskId, (v + 1) / n, `已导出 ${v + 1}/${n}`)
          }
        } finally {
          await Promise.all([...assFiles.values()].map((f) => rm(f, { force: true })))
        }
        return { outputs: items.map((i) => i.path), items }
      },
    }),
    defineTool<ScanFolderInput, ScanFolderResult>({
      name: 'editor.scanFolder',
      description:
        '扫描本地素材文件夹：视频 / 图片 → 片段，音频 → BGM，.srt/.ass → 字幕；第一层子目录 片头 / 片尾 / BGM / 字幕（intro / outro / music / subtitles）自动归类，自然排序',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '文件夹路径' },
          recursive: { type: 'boolean', default: true, description: '是否扫描子目录' },
          maxFiles: { type: 'number', default: 500, description: '最多收录的文件数' },
          exclude: { type: 'array', items: { type: 'string' }, description: '额外跳过的目录' },
        },
        required: ['dir'],
      },
      async run(i, ctx) {
        return scanFolder({ ...i, exclude: [...(i.exclude ?? []), join(ctx.dataDir, 'exports')] })
      },
    }),
    defineTool<CopywriteInput, CopywriteResult>({
      name: 'editor.copywrite',
      description: 'AI 写文案：按产品信息生成多条短视频口播配音文案（钩子 / 正文 / 结尾），附字数与预估时长',
      parameters: {
        type: 'object',
        properties: {
          product: { type: 'string', description: '产品 / 服务' },
          sellingPoints: { type: 'array', items: { type: 'string' }, description: '卖点' },
          audience: { type: 'string', description: '目标人群' },
          style: { type: 'string', enum: Object.keys(COPY_STYLES), description: 'talk=口播 seed=种草 pain=痛点 story=剧情 promo=促销，默认 talk' },
          seconds: { type: 'number', description: '目标时长（秒），默认 30' },
          count: { type: 'number', description: '条数 1-5，默认 3' },
          extra: { type: 'string', description: '补充要求' },
          context: { type: 'string', description: '参考素材：片段文件名与片段字幕（最多 2000 字）' },
        },
        required: ['product'],
      },
      async run(i, ctx) {
        return copywrite(i, ctx)
      },
    }),
    defineTool<ThumbsInput, ThumbsResult>({
      name: 'editor.thumbs',
      description: '生成素材缩略图（JPG，带缓存）：视频截一帧、图片缩小；结果与 paths 一一对应，单个失败只影响自己',
      parameters: {
        type: 'object',
        properties: {
          paths: { type: 'array', items: { type: 'string' } },
          width: { type: 'number', default: 160, description: '缩略图宽度（像素）' },
          at: { type: 'number', default: 0.3, description: '视频截取秒数，超出时长时取中间' },
        },
        required: ['paths'],
      },
      async run(i, ctx) {
        return makeThumbs(i, { dataDir: ctx.dataDir, ffmpegPath: ffmpegOf(ctx), ffprobePath: ffprobeOf(ctx) })
      },
    }),
  ],
})

/** 字幕文本解码：UTF-8 优先，乱码时按 GBK（国内 Windows 记事本常见）重试 */
function decodeText(buf: Buffer) {
  const utf8 = buf.toString('utf8')
  if (!utf8.includes('\ufffd')) return utf8
  try {
    return new TextDecoder('gbk').decode(buf)
  } catch {
    return utf8
  }
}
