import { readdir, readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'

export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
export const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov'])

export interface AssetItem {
  path: string
  name: string
  kind: 'image' | 'video'
  size: number
  mtime: number
  /** 生成参数（来自同目录 meta.json） */
  meta?: { prompt?: string; negative?: string; seed?: number; width?: number; height?: number; [k: string]: unknown }
}

/** 扫描 dataDir/assets/<任务ID>/ 下的素材，按时间倒序 */
export async function listAssets(dataDir: string, opts: { kind?: 'image' | 'video'; limit?: number } = {}): Promise<AssetItem[]> {
  const root = join(dataDir, 'assets')
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => [])
  const items: AssetItem[] = []
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    const dir = join(root, d.name)
    const meta = await readFile(join(dir, 'meta.json'), 'utf8').then(JSON.parse).catch(() => undefined)
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const ext = extname(f).toLowerCase()
      const kind = IMAGE_EXT.has(ext) ? 'image' : VIDEO_EXT.has(ext) ? 'video' : null
      if (!kind || (opts.kind && kind !== opts.kind)) continue
      const p = join(dir, f)
      const s = await stat(p).catch(() => null)
      if (s) items.push({ path: p, name: f, kind, size: s.size, mtime: s.mtimeMs, meta })
    }
  }
  items.sort((a, b) => b.mtime - a.mtime)
  return opts.limit ? items.slice(0, opts.limit) : items
}
