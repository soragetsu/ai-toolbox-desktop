import { createHash } from 'node:crypto'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { IMAGE_EXT, probeMedia, runFfmpeg } from './ffmpeg'
import { mapLimit } from './folder'

export interface ThumbsInput {
  paths: string[]
  /** 缩略图宽度（像素），默认 160 */
  width?: number
  /** 视频截取秒数，默认 0.3；超出时长时取中间 */
  at?: number
}
export interface ThumbItem { path: string; thumb?: string; error?: string }
export interface ThumbsResult { items: ThumbItem[] }

export interface ThumbsOptions { dataDir: string; ffmpegPath?: string; ffprobePath?: string }

const CONCURRENCY = 4
/** 同一缩略图同时被请求时只截一次 */
const inflight = new Map<string, Promise<string>>()

/** 缓存键：路径 + 文件大小 + mtime + 宽度 + 截取点 */
export const thumbKey = (path: string, size: number, mtimeMs: number, width: number, at: number) =>
  createHash('sha1').update(JSON.stringify([path, size, Math.floor(mtimeMs), width, at])).digest('hex')

const firstLine = (e: unknown) => {
  const m = String((e as any)?.message ?? e)
  const lines = m.split('\n').map((l) => l.trim()).filter(Boolean)
  return (lines.find((l) => !/^ffmpeg 退出码/.test(l)) ?? lines[0] ?? '生成缩略图失败').slice(0, 200)
}

/** 生成素材缩略图（JPG，缓存在 dataDir/thumbs）：视频截一帧、图片缩小；单个失败只影响自己那一项 */
export async function makeThumbs(input: ThumbsInput, o: ThumbsOptions): Promise<ThumbsResult> {
  const width = Math.max(16, Math.min(1080, Math.round(input.width ?? 160)))
  const at = Math.max(0, input.at ?? 0.3)
  const dir = join(o.dataDir, 'thumbs')
  await mkdir(dir, { recursive: true })
  const items = await mapLimit(input.paths ?? [], CONCURRENCY, async (path): Promise<ThumbItem> => {
    try {
      const s = await stat(path).catch(() => null)
      if (!s?.isFile()) throw new Error('文件不存在')
      const out = join(dir, `${thumbKey(path, s.size, s.mtimeMs, width, at)}.jpg`)
      if ((await stat(out).catch(() => null))?.size) return { path, thumb: out }
      let job = inflight.get(out)
      if (!job) {
        job = render(path, out, width, at, o).finally(() => inflight.delete(out))
        inflight.set(out, job)
      }
      return { path, thumb: await job }
    } catch (e) {
      return { path, error: firstLine(e) }
    }
  })
  return { items }
}

async function render(path: string, out: string, width: number, at: number, o: ThumbsOptions) {
  const lower = path.toLowerCase()
  const isImage = IMAGE_EXT.some((e) => lower.endsWith(e))
  let seek = 0
  if (!isImage) {
    const info = await probeMedia(path, o.ffprobePath ?? 'ffprobe')
    if (!info.hasVideo) throw new Error('没有画面轨')
    seek = info.isImage ? 0 : at < info.duration ? at : info.duration / 2
  }
  // 先写临时文件再改名，避免中途失败留下半张图被当成缓存
  const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.jpg`
  try {
    await runFfmpeg(
      [
        '-y', '-hide_banner', '-loglevel', 'error',
        ...(seek > 0 ? ['-ss', String(Math.round(seek * 1000) / 1000)] : []),
        '-i', path, '-frames:v', '1', '-an',
        '-vf', `scale='min(${width},iw)':-2:flags=bilinear`,
        '-q:v', '5', '-update', '1', tmp,
      ],
      { ffmpegPath: o.ffmpegPath },
    )
    if (!(await stat(tmp).catch(() => null))?.size) throw new Error('没有截到画面')
    await rename(tmp, out)
    return out
  } finally {
    await rm(tmp, { force: true }).catch(() => {})
  }
}
