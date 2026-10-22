import { readdir, stat } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { AUDIO_EXT, SUB_EXT, VIDEO_EXT } from './ext'

export { AUDIO_EXT, SUB_EXT, VIDEO_EXT } from './ext'

export interface ScanFolderInput {
  dir: string
  /** 默认 true；只认第一层子目录的约定名，更深的子目录按普通片段递归 */
  recursive?: boolean
  /** 默认 500，超出截断并在 truncated 里标出 */
  maxFiles?: number
  /** 额外跳过的目录（如页面上设置的导出目录）；数据目录 exports 总是跳过 */
  exclude?: string[]
}

export interface ScanFolderResult {
  dir: string
  clips: string[]
  intros: string[]
  outros: string[]
  bgms: string[]
  subtitles: string[]
  skipped: number
  truncated: boolean
}

type Kind = 'clips' | 'intros' | 'outros' | 'bgms' | 'subtitles'

/** 第一层子目录的约定名（小写） */
const CONVENTION: Record<string, Kind> = {
  片头: 'intros', intro: 'intros',
  片尾: 'outros', outro: 'outros',
  bgm: 'bgms', 音乐: 'bgms', music: 'bgms',
  字幕: 'subtitles', subtitles: 'subtitles',
}
const SKIP_FILES = new Set(['thumbs.db', 'desktop.ini'])
const MAX_DEPTH = 16
const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })

/** 自然排序（数字按数值比较：2 在 10 前面） */
export const naturalSort = (a: string[]) => [...a].sort(collator.compare)

/** 按扩展名分类；片头 / 片尾目录里的视频 / 图片归到对应类别 */
function classify(file: string, dirKind: Kind | null): Kind | null {
  const ext = extname(file).slice(1).toLowerCase()
  if (VIDEO_EXT.includes(ext)) return dirKind === 'intros' || dirKind === 'outros' ? dirKind : 'clips'
  if (AUDIO_EXT.includes(ext)) return 'bgms'
  if (SUB_EXT.includes(ext)) return 'subtitles'
  return null
}

const norm = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p))

/** 扫描素材文件夹：按扩展名与子目录约定分类，跳过隐藏文件 / 系统文件 / 导出目录，自然排序，超过上限截断 */
export async function scanFolder(input: ScanFolderInput): Promise<ScanFolderResult> {
  const dir = String(input.dir ?? '').trim()
  if (!dir) throw new Error('请选择素材文件夹')
  const s = await stat(dir).catch(() => null)
  if (!s?.isDirectory()) throw new Error(`文件夹不存在：${dir}`)
  const recursive = input.recursive ?? true
  const max = Math.max(1, Math.floor(input.maxFiles ?? 500))
  const exclude = new Set((input.exclude ?? []).filter(Boolean).map(norm))
  const out: Record<Kind, string[]> = { clips: [], intros: [], outros: [], bgms: [], subtitles: [] }
  let count = 0
  let skipped = 0
  let truncated = false

  async function walk(cur: string, dirKind: Kind | null, depth: number) {
    let entries
    try {
      entries = await readdir(cur, { withFileTypes: true })
    } catch {
      return // 无权限等：跳过该目录
    }
    entries.sort((a, b) => collator.compare(a.name, b.name))
    const subdirs: [string, Kind | null][] = []
    for (const e of entries) {
      if (truncated) return
      if (e.name.startsWith('.') || SKIP_FILES.has(e.name.toLowerCase())) continue
      const full = join(cur, e.name)
      let isFile = e.isFile()
      // 符号链接只跟随文件，不跟随目录（避免循环）
      if (e.isSymbolicLink()) isFile = !!(await stat(full).catch(() => null))?.isFile()
      if (e.isDirectory()) {
        if (exclude.has(norm(full))) continue
        const conv = depth === 0 ? CONVENTION[e.name.toLowerCase()] : undefined
        if (conv) subdirs.unshift([full, conv])
        else if (recursive && depth < MAX_DEPTH) subdirs.push([full, dirKind])
        continue
      }
      if (!isFile) continue
      const kind = classify(e.name, dirKind)
      if (!kind) { skipped++; continue }
      if (count >= max) { truncated = true; return }
      out[kind].push(full)
      count++
    }
    // 约定目录不受 recursive 影响，但其中更深的子目录要 recursive 才进
    for (const [d, k] of subdirs) {
      if (truncated) return
      await walk(d, k, depth + 1)
    }
  }

  await walk(dir, null, 0)
  return {
    dir,
    clips: naturalSort(out.clips),
    intros: naturalSort(out.intros),
    outros: naturalSort(out.outros),
    bgms: naturalSort(out.bgms),
    subtitles: naturalSort(out.subtitles),
    skipped,
    truncated,
  }
}

/** 并发上限的 map：保持结果顺序 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const res = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      res[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return res
}
