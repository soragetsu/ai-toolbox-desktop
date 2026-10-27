import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SfxEvent } from '../components/ranking'
import { recipeOf, sfxEventKey } from '../ffmpeg'
import { synthesize } from './recipes'
import { encodeWav } from './wav'

/**
 * 为每个有配方的事件合成 WAV 写进 dir（文件名按事件序号，内容只取决于配方 + 事件 id）。
 * 单个事件失败不影响其余：失败的事件不进返回表，sfxTrackArgs 会对它回退到 aevalsrc。
 */
export async function writeEventWavs(events: SfxEvent[], dir: string): Promise<{ wavs: Record<string, string>; failed: string[] }> {
  const wavs: Record<string, string> = {}
  const failed: string[] = []
  await mkdir(dir, { recursive: true })
  let i = 0
  for (const e of events) {
    const r = recipeOf(e.kind)
    if (!r) continue
    const key = sfxEventKey(e)
    if (wavs[key]) continue
    try {
      const path = join(dir, `sfx-${i++}.wav`)
      await writeFile(path, encodeWav(synthesize(r, `${e.source}@${e.frame}`)))
      wavs[key] = path
    } catch {
      failed.push(key)
    }
  }
  return { wavs, failed }
}
