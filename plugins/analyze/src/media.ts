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
