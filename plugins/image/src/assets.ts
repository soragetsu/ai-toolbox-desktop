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
  source: 'assets' | 'exports' | 'render'
  /** 生成参数（来自同目录 meta.json） */
  meta?: { prompt?: string; negative?: string; seed?: number; width?: number; height?: number; [k: string]: unknown }
}

const OUTPUT_SCAN_LIMIT = 500
const OUTPUT_DIRECTORY_LIMIT = 200
const EXPORT_SCAN_DEPTH = 4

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
      if (s) items.push({ path: p, name: f, kind, size: s.size, mtime: s.mtimeMs, source: 'assets', meta })
    }
  }
  if (opts.kind !== 'image') {
    items.push(...await listExportedVideos(dataDir), ...await listRenderedVideos(dataDir))
  }
  items.sort((a, b) => b.mtime - a.mtime)
  return opts.limit ? items.slice(0, opts.limit) : items
}

async function listExportedVideos(dataDir: string): Promise<AssetItem[]> {
  const items: AssetItem[] = []
  const queue = [{ path: join(dataDir, 'exports'), depth: 0 }]
  let directories = 0
  while (queue.length && directories < OUTPUT_DIRECTORY_LIMIT && items.length < OUTPUT_SCAN_LIMIT) {
    const current = queue.shift()!
    directories++
    const entries = await readdir(current.path, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const path = join(current.path, entry.name)
      if (entry.isDirectory()) {
        if (current.depth < EXPORT_SCAN_DEPTH && directories + queue.length < OUTPUT_DIRECTORY_LIMIT) queue.push({ path, depth: current.depth + 1 })
      } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.mp4') {
        const s = await stat(path).catch(() => null)
        if (s) items.push({ path, name: entry.name, kind: 'video', size: s.size, mtime: s.mtimeMs, source: 'exports' })
        if (items.length >= OUTPUT_SCAN_LIMIT) break
      }
    }
  }
  return items
}

async function listRenderedVideos(dataDir: string): Promise<AssetItem[]> {
  const root = join(dataDir, 'render')
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => [])
  const items: AssetItem[] = []
  for (const dir of dirs.slice(0, OUTPUT_DIRECTORY_LIMIT)) {
    if (!dir.isDirectory()) continue
    const path = join(root, dir.name, 'composite.mp4')
    const s = await stat(path).catch(() => null)
    if (s?.isFile()) items.push({ path, name: 'composite.mp4', kind: 'video', size: s.size, mtime: s.mtimeMs, source: 'render' })
    if (items.length >= OUTPUT_SCAN_LIMIT) break
  }
  return items
}
