import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { extname, join, parse } from 'node:path'
import { definePlugin, defineTool, type PluginContext } from '@toolbox/plugin-sdk'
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
import { srtToAss, SUBTITLE_STYLES, type SubtitleStyleId } from './styles'

export * from './ffmpeg'
export * from './styles'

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
}

export interface MixResult {
  path: string
  cover?: string
  duration: number
  order: number[]
  style?: SubtitleStyleId
  bgm?: string
}

const ffmpegOf = (ctx: PluginContext) => (ctx.settings.ffmpegPath as string) ?? 'ffmpeg'
const ffprobeOf = (ctx: PluginContext) => (ctx.settings.ffprobePath as string) ?? ffprobeFrom(ffmpegOf(ctx))
const pathOf = (c: string | ClipInput) => (typeof c === 'string' ? c : c.path)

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
        return { items: await Promise.all(i.paths.map((p) => probeMedia(p, ffprobeOf(ctx)))) }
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
        const orders = makeOrders(clips.length, n, input.keepFirstOrder ?? true, input.seed ?? Date.now())
        const bgms = input.bgms?.length ? input.bgms : input.bgm ? [input.bgm] : []
        const styles = input.subtitleStyles?.length ? input.subtitleStyles : [input.subtitleStyle ?? 'classic']
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
        const prefix = (input.prefix ?? 'mix').replace(/[\\/:*?"<>|]/g, '_')

        // 字幕：SRT 按样式模板 + 输出分辨率转换为 ASS（每种样式一份），.ass 原样使用
        const assFiles = new Map<SubtitleStyleId, string>()
        const subText = input.subtitles ? decodeText(await readFile(input.subtitles)) : ''
        const subFor = async (style: SubtitleStyleId) => {
          if (!input.subtitles) return undefined
          if (extname(input.subtitles).toLowerCase() === '.ass') return input.subtitles
          if (!assFiles.has(style)) {
            const f = join(outDir, `.${prefix}_${stamp}_${style}.ass`)
            await writeFile(f, srtToAss(subText, style, ctx.settings.subtitleFont, size.width, size.height), 'utf8')
            assFiles.set(style, f)
          }
          return assFiles.get(style)
        }

        const items: MixResult[] = []
        try {
          for (let v = 0; v < n; v++) {
            const order = orders[v]
            const spec = {
              clips: order.map((k) => clips[k]) as ResolvedClip[],
              intro,
              outro,
              bgm: bgms.length ? bgms[v % bgms.length] : undefined,
              bgmVolume: input.bgmVolume,
              keepOriginalAudio: input.keepOriginalAudio,
              subtitles: await subFor(styles[v % styles.length]),
              ...size,
              fps: input.fps,
              fit: input.fit,
              output: join(outDir, `${prefix}_${stamp}_v${v + 1}.mp4`),
            }
            const duration = totalDuration(spec)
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
              order,
              style: spec.subtitles ? styles[v % styles.length] : undefined,
              bgm: spec.bgm,
            })
            ctx.progress(taskId, (v + 1) / n, `已导出 ${v + 1}/${n}`)
          }
        } finally {
          await Promise.all([...assFiles.values()].map((f) => rm(f, { force: true })))
        }
        return { outputs: items.map((i) => i.path), items }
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

/** 生成 n 个尽量互不相同的片段顺序（可复现的伪随机） */
export function makeOrders(len: number, n: number, keepFirst: boolean, seed: number) {
  const rnd = mulberry32(seed >>> 0)
  const base = Array.from({ length: len }, (_, i) => i)
  const seen = new Set<string>()
  const out: number[][] = []
  for (let v = 0; v < n; v++) {
    let o = base
    if (!(v === 0 && keepFirst)) {
      for (let tries = 0; tries < 30; tries++) {
        o = shuffle(base, rnd)
        if (!seen.has(o.join())) break
      }
    }
    seen.add(o.join())
    out.push(o)
  }
  return out
}

function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle<T>(a: T[], rnd: () => number) {
  const b = [...a]
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[b[i], b[j]] = [b[j], b[i]]
  }
  return b
}
