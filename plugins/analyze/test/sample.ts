import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/** 三个镜头（红 2s / 蓝 1.5s / 测试图 2.5s），竖屏 360×640，带 6 秒正弦音 */
export function makeSample(dir: string, ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg') {
  const out = join(dir, '扫地机 参考片.mp4')
  execFileSync(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red:s=360x640:d=2:r=30',
    '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:d=1.5:r=30',
    '-f', 'lavfi', '-i', 'testsrc=s=360x640:d=2.5:r=30',
    '-f', 'lavfi', '-i', 'sine=f=440:d=6',
    '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3', '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out,
  ])
  return out
}
