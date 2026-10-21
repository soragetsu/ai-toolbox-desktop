import { spawn } from 'node:child_process'
import { extname } from 'node:path'

export type Ratio = '9:16' | '16:9' | '1:1'
export const RATIO_SIZES: Record<Ratio, { width: number; height: number }> = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '1:1': { width: 1080, height: 1080 },
}

/** 画面适配：crop=裁切铺满；pad=黑边完整显示；blur=完整显示 + 模糊背景（横竖混剪推荐） */
export type FitMode = 'crop' | 'pad' | 'blur'

export const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp']

/** 片段输入：可裁剪起点 start 与时长 duration（秒） */
export interface ClipInput {
  path: string
  start?: number
  duration?: number
}

export interface MediaInfo {
  path: string
  duration: number
  hasVideo: boolean
  hasAudio: boolean
  width: number
  height: number
  isImage: boolean
}

/** 已解析（probe 之后）的片段，duration 为最终在成片中的时长 */
export interface ResolvedClip {
  path: string
  start: number
  duration: number
  hasAudio: boolean
  isImage: boolean
}

export interface BuildSpec {
  clips: ResolvedClip[]
  intro?: ResolvedClip
  outro?: ResolvedClip
  bgm?: string
  /** BGM 音量 0-1 */
  bgmVolume?: number
  /** 是否保留片段原声，默认 true */
  keepOriginalAudio?: boolean
  /** 字幕文件（.ass 最佳；batchMix 会先把 SRT 按样式模板转换为 ASS，见 srtToAss） */
  subtitles?: string
  /** 配音音频：从片头结束处开始混入，超出成片部分截断 */
  voiceover?: string
  /** replace=正片原声静音；mix=原声降到约 0.3 与配音混合。默认 replace */
  voiceoverMode?: 'replace' | 'mix'
  /** 配音音量 0-2，默认 1 */
  voiceoverVolume?: number
  width?: number
  height?: number
  fps?: number
  fit?: FitMode
  output: string
}

const n3 = (x: number) => Number(x.toFixed(3))
const even = (x: number) => Math.max(2, Math.round(x / 2) * 2)

/** Windows 路径 → FFmpeg 认可的正斜杠路径（C:\a\b.srt → C:/a/b.srt） */
export const toFfmpegPath = (p: string) => p.replace(/\\/g, '/')

/**
 * 滤镜参数值转义（两级）：
 * 1) 选项值级：\ ' : 前加反斜杠
 * 2) filtergraph 级：\ ' [ ] , ; 前再加反斜杠
 * 见 https://ffmpeg.org/ffmpeg-filters.html#Notes-on-filtergraph-escaping
 */
export function escapeFilterValue(v: string) {
  const l1 = v.replace(/[\\':]/g, (c) => `\\${c}`)
  return l1.replace(/[\\'[\],;]/g, (c) => `\\${c}`)
}

export const totalDuration = (s: Pick<BuildSpec, 'clips' | 'intro' | 'outro'>) =>
  n3([s.intro, ...s.clips, s.outro].reduce((t, c) => t + (c?.duration ?? 0), 0))

function videoChain(label: string, W: number, H: number, fps: number, dur: number, fit: FitMode, out: string) {
  const tail = `setsar=1,fps=${fps},format=yuv420p,tpad=stop_mode=clone:stop_duration=${dur},trim=duration=${dur},setpts=PTS-STARTPTS`
  if (fit === 'crop') return [`${label}scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${tail}${out}`]
  if (fit === 'pad')
    return [`${label}scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,${tail}${out}`]
  // blur：背景缩小后模糊再放大（省算力），前景等比完整显示
  const bw = even(W / 4),
    bh = even(H / 4)
  const k = out.slice(1, -1)
  return [
    `${label}split=2[${k}b][${k}f]`,
    `[${k}b]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},boxblur=12:2,scale=${W}:${H},setsar=1[${k}bb]`,
    `[${k}f]scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[${k}ff]`,
    `[${k}bb][${k}ff]overlay=(W-w)/2:(H-h)/2,${tail}${out}`,
  ]
}

const AFMT = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'

/**
 * 生成 FFmpeg 参数：每段统一分辨率/帧率/音频格式（无音轨片段补静音）→ 正片拼接 → 叠字幕
 * → 拼片头片尾 → 混入 BGM。所有片段时长需事先用 ffprobe 解析好（见 resolveClip）。
 */
export function buildMixCommand(s: BuildSpec): string[] {
  const W = even(s.width ?? 1080)
  const H = even(s.height ?? 1920)
  const fps = s.fps ?? 30
  const fit = s.fit ?? 'blur'
  const keep = s.keepOriginalAudio ?? true
  if (!s.clips.length) throw new Error('至少需要一个片段')

  const args: string[] = ['-y', '-hide_banner']
  const segs = [s.intro, ...s.clips, s.outro].filter(Boolean) as ResolvedClip[]
  for (const c of segs) {
    if (c.isImage) args.push('-loop', '1', '-framerate', String(fps), '-t', String(n3(c.duration)), '-i', c.path)
    else {
      if (c.start > 0) args.push('-ss', String(n3(c.start)))
      args.push('-t', String(n3(c.duration)), '-i', c.path)
    }
  }
  const bgmIdx = segs.length
  if (s.bgm) args.push('-stream_loop', '-1', '-i', s.bgm)
  const voIdx = bgmIdx + (s.bgm ? 1 : 0)
  if (s.voiceover) args.push('-i', s.voiceover)
  const voMode = s.voiceoverMode ?? 'replace'
  const off = s.intro ? 1 : 0
  const isMain = (i: number) => i >= off && i < off + s.clips.length

  const f: string[] = []
  segs.forEach((c, i) => {
    const d = n3(c.duration)
    f.push(...videoChain(`[${i}:v]`, W, H, fps, d, fit, `[v${i}]`))
    const muted = s.voiceover && voMode === 'replace' && isMain(i)
    const duck = s.voiceover && voMode === 'mix' && isMain(i) ? ',volume=0.3' : ''
    if (keep && c.hasAudio && !c.isImage && !muted) f.push(`[${i}:a]${AFMT}${duck},apad,atrim=0:${d},asetpts=PTS-STARTPTS[a${i}]`)
    else f.push(`anullsrc=r=48000:cl=stereo,atrim=0:${d},${AFMT},asetpts=PTS-STARTPTS[a${i}]`)
  })

  const main = s.clips.map((_, i) => `[v${i + off}][a${i + off}]`).join('')
  f.push(`${main}concat=n=${s.clips.length}:v=1:a=1[mv][ma]`)
  let mv = '[mv]'
  if (s.subtitles) {
    const file = escapeFilterValue(toFfmpegPath(s.subtitles))
    f.push(`[mv]subtitles=filename=${file}[mvs]`)
    mv = '[mvs]'
  }
  let vout = mv,
    aout = '[ma]'
  if (s.intro || s.outro) {
    const parts = [s.intro ? '[v0][a0]' : '', `${mv}[ma]`, s.outro ? `[v${segs.length - 1}][a${segs.length - 1}]` : ''].join('')
    f.push(`${parts}concat=n=${segs.length - s.clips.length + 1}:v=1:a=1[vc][ac]`)
    vout = '[vc]'
    aout = '[ac]'
  }
  const total = totalDuration(s)
  if (s.voiceover) {
    const delay = Math.round((s.intro?.duration ?? 0) * 1000)
    const vv = s.voiceoverVolume ?? 1
    f.push(`[${voIdx}:a]${AFMT},volume=${vv}${delay > 0 ? `,adelay=delays=${delay}:all=1` : ''},apad,atrim=0:${total},asetpts=PTS-STARTPTS[vo]`)
    f.push(`${aout}[vo]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[avo]`)
    aout = '[avo]'
  }
  if (s.bgm) {
    const vol = s.bgmVolume ?? (s.voiceover ? 0.2 : keep ? 0.35 : 1)
    const fade = Math.min(1.5, total / 3)
    f.push(`[${bgmIdx}:a]${AFMT},volume=${vol},atrim=0:${total},afade=t=out:st=${n3(total - fade)}:d=${n3(fade)},asetpts=PTS-STARTPTS[bg]`)
    f.push(`${aout}[bg]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[am]`)
    aout = '[am]'
  }

  args.push('-filter_complex', f.join(';'), '-map', vout, '-map', aout)
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(fps))
  args.push('-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', String(total), '-movflags', '+faststart', s.output)
  return args
}

export interface RunOptions {
  ffmpegPath?: string
  /** 预计成片时长（秒），用于把 out_time 换算成进度 */
  duration?: number
  onProgress?: (p: number) => void
  signal?: AbortSignal
}

export function runFfmpeg(args: string[], opts: RunOptions | string = {}) {
  const o: RunOptions = typeof opts === 'string' ? { ffmpegPath: opts } : opts
  return new Promise<void>((resolve, reject) => {
    const full = o.onProgress ? ['-progress', 'pipe:1', '-nostats', ...args] : args
    const p = spawn(o.ffmpegPath ?? 'ffmpeg', full, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal: o.signal })
    let err = ''
    let buf = ''
    p.stdout.on('data', (d) => {
      buf += d
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const l of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(l)
        if (m && o.duration) o.onProgress?.(Math.min(0.999, Number(m[1]) / 1e6 / o.duration))
      }
    })
    p.stderr.on('data', (d) => (err = (err + d).slice(-4000)))
    p.on('error', (e: any) => reject(e.code === 'ENOENT' ? new Error(`找不到 FFmpeg：${o.ffmpegPath ?? 'ffmpeg'}`) : e))
    p.on('close', (code) => {
      if (code === 0) {
        o.onProgress?.(1)
        resolve()
      } else reject(new Error(`ffmpeg 退出码 ${code}\n${err}`))
    })
  })
}

/** 由 ffmpeg 路径推出 ffprobe 路径（同目录同后缀） */
export const ffprobeFrom = (ffmpegPath = 'ffmpeg') => ffmpegPath.replace(/ffmpeg(\.exe)?$/i, (_m, e) => `ffprobe${e ?? ''}`)

export function probeMedia(path: string, ffprobePath = 'ffprobe'): Promise<MediaInfo> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { windowsHide: true })
    let out = '',
      err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', (e: any) => reject(e.code === 'ENOENT' ? new Error(`找不到 ffprobe：${ffprobePath}`) : e))
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`无法读取媒体信息：${path}\n${err.trim()}`))
      const j = JSON.parse(out || '{}')
      const streams: any[] = j.streams ?? []
      const v = streams.find((x) => x.codec_type === 'video')
      const isImage = IMAGE_EXT.includes(extname(path).toLowerCase()) || /_pipe$|^image2$/.test(j.format?.format_name ?? '')
      const dur = Number(j.format?.duration ?? v?.duration ?? 0)
      let w = Number(v?.width ?? 0),
        h = Number(v?.height ?? 0)
      const rot = Number(v?.side_data_list?.find((x: any) => x.rotation != null)?.rotation ?? v?.tags?.rotate ?? 0)
      if (Math.abs(rot) % 180 === 90) [w, h] = [h, w]
      resolve({
        path,
        duration: isImage ? 0 : Number.isFinite(dur) ? dur : 0,
        hasVideo: !!v,
        hasAudio: streams.some((x) => x.codec_type === 'audio'),
        width: w,
        height: h,
        isImage,
      })
    })
  })
}

/** 把用户输入的片段（含裁剪参数）结合 probe 结果解析为最终时长 */
export function resolveClip(input: string | ClipInput, info: MediaInfo, imageSeconds = 3): ResolvedClip {
  const c = typeof input === 'string' ? { path: input } : input
  if (!info.hasVideo) throw new Error(`不是视频或图片：${c.path}`)
  if (info.isImage)
    return { path: c.path, start: 0, duration: c.duration && c.duration > 0 ? c.duration : imageSeconds, hasAudio: false, isImage: true }
  const start = Math.max(0, Math.min(c.start ?? 0, Math.max(0, info.duration - 0.1)))
  const left = info.duration - start
  const duration = c.duration && c.duration > 0 ? Math.min(c.duration, left) : left
  if (!(duration > 0.05)) throw new Error(`片段时长无效：${c.path}`)
  return { path: c.path, start, duration, hasAudio: info.hasAudio, isImage: false }
}

/** 截取封面帧（JPG） */
export async function extractCover(video: string, at: number, output: string, ffmpegPath = 'ffmpeg') {
  await runFfmpeg(
    ['-y', '-hide_banner', '-ss', String(n3(Math.max(0, at))), '-i', video, '-frames:v', '1', '-q:v', '2', '-update', '1', output],
    { ffmpegPath },
  )
  return output
}
