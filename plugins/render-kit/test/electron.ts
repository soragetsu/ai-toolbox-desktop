/**
 * 端到端测试 / 基准共用：找 Electron 二进制与 FFmpeg（找不到就跳过），起一个 Electron 进程跑 electron-job.ts。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { resolveFont } from '@toolbox/plugin-analyze'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const EXE = process.platform === 'win32' ? '.exe' : ''

export function findElectron(): string | undefined {
  try {
    const p = createRequire(join(ROOT, 'apps', 'desktop', 'package.json'))('electron') as unknown
    return typeof p === 'string' && existsSync(p) ? p : undefined
  } catch {
    return undefined // ELECTRON_SKIP_BINARY_DOWNLOAD 装的：没有二进制
  }
}

const works = (bin: string) => spawnSync(bin, ['-version'], { windowsHide: true }).status === 0

/** FFMPEG_PATH → 仓库里 fetch-ffmpeg 下载的 resources/bin → PATH */
export function findFfmpeg(): { ffmpeg: string; ffprobe: string } | undefined {
  const local = join(ROOT, 'apps', 'desktop', 'resources', 'bin')
  const cands = [
    process.env.FFMPEG_PATH ? { ffmpeg: process.env.FFMPEG_PATH, ffprobe: process.env.FFPROBE_PATH ?? process.env.FFMPEG_PATH.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')) } : undefined,
    { ffmpeg: join(local, `ffmpeg${EXE}`), ffprobe: join(local, `ffprobe${EXE}`) },
    { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
  ]
  return cands.find((c): c is { ffmpeg: string; ffprobe: string } => !!c && works(c.ffmpeg) && works(c.ffprobe))
}

export const fontPath = () => resolveFont({ fontsDir: join(ROOT, 'apps', 'desktop', 'resources', 'fonts') })

export function runElectronJob(electron: string, job: Record<string, unknown>, timeoutMs = 600_000): Promise<any> {
  return new Promise((resolve, reject) => {
    mkdirSync(String(job.outDir), { recursive: true })
    const env = { ...process.env, RK_JOB: JSON.stringify(job) }
    delete env.ELECTRON_RUN_AS_NODE
    const p = spawn(electron, [join(import.meta.dirname, 'electron-main.mjs')], { env, windowsHide: true })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { err = (err + d).slice(-6000) })
    const timer = setTimeout(() => p.kill(), timeoutMs)
    p.on('error', reject)
    p.on('close', (code) => {
      clearTimeout(timer)
      const dir = String(job.outDir)
      const result = join(dir, 'result.json')
      const error = join(dir, 'error.txt')
      if (code === 0 && existsSync(result)) resolve(JSON.parse(readFileSync(result, 'utf8')))
      else reject(new Error(`Electron 任务失败（退出码 ${code}）：${existsSync(error) ? readFileSync(error, 'utf8') : ''}\n${(err + out).trim().split('\n').slice(-12).join('\n')}`))
    })
  })
}
