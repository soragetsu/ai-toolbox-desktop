import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { probeMedia, runFfmpeg, type MediaInfo } from '@toolbox/plugin-editor'

/** L0 取证的 ffmpeg 部分：probe（复用剪辑插件）+ 帧率、镜头切分候选点、关键帧、拼图 */

export interface VideoInfo extends MediaInfo {
  fps: number
}

const ratio = (s: unknown) => {
  const [a, b] = String(s ?? '').split('/').map(Number)
  return a > 0 && b > 0 ? a / b : 0
}

/** 剪辑插件的 probeMedia + 帧率（avg_frame_rate 优先，r_frame_rate 兜底） */
export async function probeVideo(path: string, ffprobe: string): Promise<VideoInfo> {
  const info = await probeMedia(path, ffprobe)
  const out = await capture(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate,r_frame_rate', '-of', 'json', path]).catch(() => ({ stdout: '{}' }))
  let fps = 0
  try {
    const s = JSON.parse(out.stdout || '{}').streams?.[0]
    fps = ratio(s?.avg_frame_rate) || ratio(s?.r_frame_rate)
  } catch { /* 读不到帧率不影响后续 */ }
  return { ...info, fps: Math.round(fps * 100) / 100 }
}

function capture(cmd: string, args: string[], onStderr?: (chunk: string) => void, signal?: AbortSignal) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal })
    let stdout = ''
    let stderr = ''
    p.stdout.on('data', (d) => (stdout += d))
    p.stderr.on('data', (d) => {
      const s = String(d)
      stderr = (stderr + s).slice(-4000)
      onStderr?.(s)
    })
    p.on('error', (e: any) => reject(e.code === 'ENOENT' ? new Error(`找不到 ${cmd}`) : e))
    p.on('close', (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} 退出码 ${code}\n${stderr}`))))
  })
}

export interface Cut {
  atMs: number
  score: number
}

/** 解析 metadata=print 的输出：frame:N pts:… pts_time:2.14 / lavfi.scene_score=0.62 */
export function parseSceneOutput(text: string): Cut[] {
  const cuts: Cut[] = []
  let at: number | undefined
  for (const line of text.split(/\r?\n/)) {
    const t = /pts_time:([\d.]+)/.exec(line)
    if (t) at = Number(t[1])
    const s = /lavfi\.scene_score=([\d.]+)/.exec(line)
    if (s && at !== undefined) {
      cuts.push({ atMs: Math.round(at * 1000), score: Math.round(Number(s[1]) * 1000) / 1000 })
      at = undefined
    }
  }
  return cuts
}

/**
 * 镜头切分候选点：ffmpeg scene 分数 > 阈值（缩到 160 宽再算，够用且快）。
 * 分数会被快速运动 / 闪白骗到，只当「这里值得看一眼」，不当真镜头（CLONE-PIPELINE §5.4）。
 */
export async function detectCuts(path: string, ffmpeg: string, o: { threshold: number; durationSec: number; onProgress?: (doneSec: number) => void; signal?: AbortSignal }): Promise<Cut[]> {
  const vf = `scale=160:-2,select='gt(scene,${o.threshold})',metadata=print:file=-`
  const { stdout } = await capture(ffmpeg, ['-hide_banner', '-nostdin', '-i', path, '-an', '-sn', '-dn', '-vf', vf, '-f', 'null', '-'], (s) => {
    const m = /time=(\d+):(\d+):([\d.]+)/.exec(s)
    if (m && o.onProgress) o.onProgress(Math.min(o.durationSec, Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])))
  }, o.signal)
  return parseSceneOutput(stdout)
}

const sec = (ms: number) => String(Math.max(0, ms) / 1000)

/** 截一帧（-ss 放在 -i 前：按关键帧快速定位），缩到 width 宽 */
export async function grabFrame(path: string, atMs: number, out: string, ffmpeg: string, width = 360) {
  await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-ss', sec(atMs), '-i', path, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', '-update', '1', out], { ffmpegPath: ffmpeg })
  return out
}

/** 把 dir 下 f001.jpg、f002.jpg… 拼成 4×3 的拼图页（grid_01.jpg…），返回文件名 */
export async function makeGrids(dir: string, count: number, ffmpeg: string): Promise<string[]> {
  if (!count || dir.includes('%')) return []
  await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-framerate', '1', '-i', join(dir, 'f%03d.jpg'), '-vf', 'scale=240:-2,tile=4x3:padding=4:color=white', '-q:v', '4', join(dir, 'grid_%02d.jpg')], { ffmpegPath: ffmpeg })
  return Array.from({ length: Math.ceil(count / 12) }, (_, i) => `grid_${String(i + 1).padStart(2, '0')}.jpg`)
}

// ---------- C1：机械证据（帧差分、音频节奏）与滤镜探测 ----------

const filterCache = new Map<string, Promise<Set<string>>>()

/** 这个 ffmpeg 编译了哪些滤镜（拼图标签要 drawtext = libfreetype；没有时降级为不印字） */
export function ffmpegFilters(ffmpeg: string): Promise<Set<string>> {
  let p = filterCache.get(ffmpeg)
  if (!p) {
    p = capture(ffmpeg, ['-hide_banner', '-filters'])
      .then(({ stdout }) => new Set(stdout.split(/\r?\n/).map((l) => /^\s*[A-Z.|]{2,4}\s+(\w+)\s/.exec(l)?.[1]).filter((x): x is string => Boolean(x))))
      .catch(() => new Set<string>())
    filterCache.set(ffmpeg, p)
  }
  return p
}

export interface DiffScores {
  fps: number
  /** 每个采样点与上一个的平均绝对差 / 255（第一个为 0），3 位小数，全量不截断 */
  scores: number[]
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * 帧差分分数（SPEC 附 A）：按 fps 抽帧、缩到 32×32 RGB，逐字节平均绝对差 / 255。
 * 只是机械证据，不判断是不是镜头；输出全部采样点（不只超阈值的）。
 */
export function diffScores(path: string, ffmpeg: string, o: { fps?: number; signal?: AbortSignal; onProgress?: (doneSec: number) => void } = {}): Promise<DiffScores> {
  const fps = o.fps ?? 10
  const FRAME = 32 * 32 * 3
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', path, '-an', '-sn', '-dn', '-vf', `fps=${fps},scale=32:32:flags=area,format=rgb24`, '-f', 'rawvideo', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal: o.signal })
    const scores: number[] = []
    let prev: Buffer | undefined
    let pending: Buffer = Buffer.alloc(0)
    let err = ''
    p.stdout.on('data', (d: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, d]) : d
      while (pending.length >= FRAME) {
        const cur = Buffer.from(pending.subarray(0, FRAME))
        pending = pending.subarray(FRAME)
        if (!prev) scores.push(0)
        else {
          let sum = 0
          for (let k = 0; k < FRAME; k++) sum += Math.abs(cur[k] - prev[k])
          scores.push(round3(sum / FRAME / 255))
        }
        prev = cur
        if (scores.length % (fps * 5) === 0) o.onProgress?.(scores.length / fps)
      }
    })
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)))
    p.on('error', (e: any) => reject(e.code === 'ENOENT' ? new Error(`找不到 ${ffmpeg}`) : e))
    p.on('close', (code) => (code === 0 ? resolve({ fps, scores }) : reject(new Error(`${ffmpeg} 退出码 ${code}\n${err}`))))
  })
}

/** 差分峰值：≥ minScore 且为局部极大（宁多勿漏，判断留给读片） */
export function diffPeaks(d: DiffScores, minScore = 0.08): { atMs: number; score: number }[] {
  const s = d.scores
  const out: { atMs: number; score: number }[] = []
  for (let i = 1; i < s.length; i++) {
    if (s[i] < minScore) continue
    if (s[i] > (s[i - 1] ?? 0) && s[i] >= (s[i + 1] ?? -1)) out.push({ atMs: Math.round((i * 1000) / d.fps), score: s[i] })
  }
  return out
}

export interface AudioRhythm {
  /** 瞬时响度（ebur128 的 M，400ms 窗），每 100ms 一个值，下限 -70 */
  loudness: { stepMs: number; window: 'momentary'; lufs: number[] }
  silences: { startMs: number; endMs: number }[]
  /** 起音点近似：响度一阶差分的峰值 */
  onsets: number[]
}

/** 解析 ebur128（info 级日志）+ silencedetect 的 stderr */
export function parseAudioLog(text: string, durationMs: number): AudioRhythm {
  const lufs: number[] = []
  const silences: { startMs: number; endMs: number }[] = []
  let open: number | undefined
  for (const line of text.split(/\r?\n/)) {
    const m = /\bt:\s*([\d.]+)\s+TARGET:.*?\bM:\s*(-?[\d.]+)/.exec(line)
    if (m) lufs.push(Math.max(-70, Math.round(Number(m[2]) * 10) / 10))
    const s = /silence_start:\s*(-?[\d.]+)/.exec(line)
    if (s) open = Math.max(0, Math.round(Number(s[1]) * 1000))
    const e = /silence_end:\s*([\d.]+)/.exec(line)
    if (e && open !== undefined) {
      silences.push({ startMs: open, endMs: Math.round(Number(e[1]) * 1000) })
      open = undefined
    }
  }
  if (open !== undefined && durationMs > open) silences.push({ startMs: open, endMs: durationMs })
  return { loudness: { stepMs: 100, window: 'momentary', lufs }, silences, onsets: onsetsOf(lufs, 100) }
}

/** 起音点：响度比上一步涨 ≥ 6 LU、是局部极大、且绝对响度 > -45，相邻至少隔 150ms；时间取这一步的开头 */
export function onsetsOf(lufs: number[], stepMs: number): number[] {
  const out: number[] = []
  const d = lufs.map((v, i) => (i ? v - lufs[i - 1] : 0))
  for (let i = 1; i < d.length; i++) {
    if (d[i] < 6 || lufs[i] <= -45 || d[i] < d[i - 1] || d[i] < (d[i + 1] ?? -Infinity)) continue
    const at = i * stepMs
    if (out.length && at - out[out.length - 1] < 150) continue
    out.push(at)
  }
  return out
}

export async function audioRhythm(path: string, ffmpeg: string, durationMs: number, signal?: AbortSignal): Promise<AudioRhythm> {
  const { stderr } = await captureAll(ffmpeg, ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', '-i', path, '-vn', '-sn', '-dn', '-af', 'ebur128=peak=none,silencedetect=n=-35dB:d=0.25', '-f', 'null', '-'], signal)
  return parseAudioLog(stderr, durationMs)
}

/** 有无背景音乐（粗判）：口播区间外的平均响度（能量平均）> -40 LUFS；没有口播区间时用全片 */
export function musicPresent(r: AudioRhythm, speech: { startMs: number; endMs: number }[]): { present: boolean; approx: true; lufs: number | null } {
  const step = r.loudness.stepMs
  const vals = r.loudness.lufs.filter((_, i) => {
    const t = i * step + step / 2
    return !speech.some((g) => t >= g.startMs - 200 && t < g.endMs + 400)
  })
  if (!vals.length) return { present: false, approx: true, lufs: null }
  const energy = vals.reduce((s, v) => s + 10 ** (v / 10), 0) / vals.length
  const lufs = Math.round(10 * Math.log10(energy) * 10) / 10
  return { present: lufs > -40, approx: true, lufs }
}

/** 需要完整 stderr 的调用（ebur128 每 100ms 一行，capture 只留尾部 4000 字） */
function captureAll(cmd: string, args: string[], signal?: AbortSignal) {
  return new Promise<{ stderr: string }>((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, signal })
    const chunks: Buffer[] = []
    p.stderr.on('data', (d: Buffer) => chunks.push(d))
    p.on('error', (e: any) => reject(e.code === 'ENOENT' ? new Error(`找不到 ${cmd}`) : e))
    p.on('close', (code) => {
      const stderr = Buffer.concat(chunks).toString('utf8')
      code === 0 ? resolve({ stderr }) : reject(new Error(`${cmd} 退出码 ${code}\n${stderr.slice(-2000)}`))
    })
  })
}

export { capture as runCapture }
