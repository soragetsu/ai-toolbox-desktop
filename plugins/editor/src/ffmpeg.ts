import { spawn } from 'node:child_process'

export interface MixSpec {
  clips: string[]
  bgm?: string
  subtitles?: string
  outDir: string
  output?: string
  width?: number
  height?: number
}

/** 生成 FFmpeg 参数：统一缩放裁切为竖屏 → 拼接 → 叠加字幕 → 混入 BGM */
export function buildMixCommand(s: MixSpec & { output: string }): string[] {
  const W = s.width ?? 1080
  const H = s.height ?? 1920
  const args: string[] = ['-y']
  s.clips.forEach((c) => args.push('-i', c))
  if (s.bgm) args.push('-stream_loop', '-1', '-i', s.bgm)

  const parts = s.clips.map(
    (_, i) => `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30[v${i}]`,
  )
  parts.push(`${s.clips.map((_, i) => `[v${i}]`).join('')}concat=n=${s.clips.length}:v=1:a=0[vc]`)
  let vout = '[vc]'
  if (s.subtitles) {
    const sub = s.subtitles.replace(/\\/g, '/').replace(/:/g, '\\:')
    parts.push(`[vc]subtitles='${sub}':force_style='FontName=Microsoft YaHei,FontSize=14,Outline=2'[vs]`)
    vout = '[vs]'
  }
  args.push('-filter_complex', parts.join(';'), '-map', vout)
  if (s.bgm) args.push('-map', `${s.clips.length}:a`, '-shortest')
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', s.output)
  return args
}

export function runFfmpeg(args: string[], ffmpegPath = 'ffmpeg') {
  return new Promise<void>((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => (err = (err + d).slice(-4000)))
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg 退出码 ${code}\n${err}`))))
  })
}
