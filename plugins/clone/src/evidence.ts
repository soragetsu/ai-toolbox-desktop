import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, normalize, isAbsolute } from 'node:path'
import type { Structure } from '@toolbox/plugin-analyze'

/**
 * 证据 id 解析（C1-C2-BRIEF §2.3 规则）：
 * - 拼图页 p-<名>（可带 #格号）：structure.evidence.pages 或任务目录 evidence/*.json 里登记过；
 * - 文件：相对任务目录的路径（frames/f001.jpg、evidence/t012.340.jpg），必须存在；
 * - 词 w<n> / 段 u<n> / 镜头 s<n>：structure 里存在。
 */
export interface PageInfo { id: string; path: string; startMs: number; endMs: number; cells: { n: number; atMs: number; wordIds?: string[] }[] }

export class EvidenceIndex {
  readonly pages = new Map<string, PageInfo>()
  private words: Map<string, Structure['speech']['words'][number]>
  private segs: Set<string>
  private shots: Set<string>

  constructor(readonly dir: string, readonly structure: Structure) {
    this.words = new Map(structure.speech.words.map((w) => [w.id, w]))
    this.segs = new Set(structure.speech.segments.map((s) => s.id).filter((x): x is string => !!x))
    this.shots = new Set(structure.shots.map((s) => s.id))
    for (const p of structure.evidence.pages ?? []) this.addPage({ id: p.id, path: p.path, startMs: p.startMs, endMs: p.endMs, cells: p.samples.map((c, k) => ({ n: k + 1, atMs: c.atMs, wordIds: c.wordIds })) })
    this.scan()
  }

  /** 读任务目录 evidence/*.json（analyze.tiles 生成的页都有同名 .json） */
  scan() {
    const ev = join(this.dir, 'evidence')
    if (!existsSync(ev)) return
    for (const f of readdirSync(ev)) {
      if (!f.endsWith('.json')) continue
      try {
        const j = JSON.parse(readFileSync(join(ev, f), 'utf8'))
        if (typeof j?.id === 'string' && Array.isArray(j.cells) && !this.pages.has(j.id)) this.addPage({ id: j.id, path: `evidence/${f.replace(/\.json$/, '.jpg')}`, startMs: j.startMs, endMs: j.endMs, cells: j.cells })
      } catch { /* 坏文件跳过 */ }
    }
  }

  addPage(p: PageInfo) {
    this.pages.set(p.id, p)
  }

  word(id: string) {
    return this.words.get(id)
  }

  hasWord(id: unknown): id is string {
    return typeof id === 'string' && this.words.has(id)
  }

  hasShot(id: unknown) {
    return typeof id === 'string' && this.shots.has(id)
  }

  private safeFile(ref: string) {
    if (isAbsolute(ref) || normalize(ref).startsWith('..')) return false
    return /\.(jpe?g|png|mp4|json|srt)$/i.test(ref) && existsSync(join(this.dir, ref))
  }

  valid(ref: unknown): boolean {
    if (typeof ref !== 'string' || !ref.trim()) return false
    const r = ref.trim()
    const m = /^(p-[\w.-]+?)(?:#(\d+))?$/.exec(r)
    if (m && this.pages.has(m[1])) {
      if (m[2] === undefined) return true
      const n = Number(m[2])
      return this.pages.get(m[1])!.cells.some((c) => c.n === n)
    }
    if (/^w\d+$/.test(r)) return this.words.has(r)
    if (/^u\d+$/.test(r)) return this.segs.has(r)
    if (/^s\d+$/.test(r)) return this.shots.has(r)
    return this.safeFile(r)
  }

  /** 只保留有效证据（去重、去空白） */
  filter(refs: unknown): string[] {
    if (!Array.isArray(refs)) return []
    return [...new Set(refs.map((x) => (typeof x === 'string' ? x.trim() : '')).filter((x) => this.valid(x)))]
  }

  /** 证据对应的源时间（拼图格、文件名 tNNN.mmm、词起点） */
  timeOf(ref: string): number | undefined {
    const m = /^(p-[\w.-]+?)(?:#(\d+))?$/.exec(ref)
    if (m && this.pages.has(m[1])) {
      const p = this.pages.get(m[1])!
      return m[2] ? p.cells.find((c) => c.n === Number(m[2]))?.atMs : p.startMs
    }
    const t = /t(\d{3,})\.(\d{3})\.jpg$/.exec(ref)
    if (t) return Number(t[1]) * 1000 + Number(t[2])
    return this.words.get(ref)?.startMs
  }

  /** 证据对应的图片（相对任务目录）：拼图页 → 页图；jpg / png 文件 → 本身 */
  imageOf(ref: string): string | undefined {
    const m = /^(p-[\w.-]+?)(?:#\d+)?$/.exec(ref)
    if (m && this.pages.has(m[1])) return this.pages.get(m[1])!.path
    return /\.(jpe?g|png)$/i.test(ref) && this.valid(ref) ? ref : undefined
  }

  /** 页 id（不带格号） */
  pageOf(ref: string) {
    const m = /^(p-[\w.-]+?)(?:#\d+)?$/.exec(ref)
    return m && this.pages.has(m[1]) ? m[1] : undefined
  }
}
