import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export type DocType = 'text' | 'txt' | 'md' | 'docx' | 'pdf'

export interface KbChunk { id: string; text: string }
export interface KbDoc {
  id: string
  title: string
  /** 来源：文件路径，或 'manual' 表示手动粘贴 */
  source: string
  type: DocType
  createdAt: number
  chunks: KbChunk[]
}
export interface KbDocSummary { id: string; title: string; source: string; type: DocType; createdAt: number; chunks: number; chars: number; preview: string }
export interface KbHit { docId: string; chunkId: string; title: string; source: string; text: string; snippet: string; score: number }

/**
 * 轻量本地知识库：文档级存储 + 中文二元组 BM25 检索，零依赖、离线可用。
 * 兼容旧版 kb.json（`[{ title, text }]` 平铺分块），加载时按标题合并为文档。
 * 资料量大时可替换为 sqlite-vec / LanceDB + 向量嵌入，接口不变。
 */
export class KnowledgeBase {
  private docs: KbDoc[] = []
  private index: { doc: KbDoc; chunk: KbChunk; toks: string[] }[] | null = null
  constructor(private file: string) {}

  async load() {
    let raw: unknown
    try { raw = JSON.parse(await readFile(this.file, 'utf8')) } catch { raw = null }
    this.docs = migrate(raw)
    this.index = null
  }

  private async save() {
    this.index = null
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    await writeFile(tmp, JSON.stringify({ version: 2, docs: this.docs }))
    await rename(tmp, this.file)
  }

  async add(title: string, text: string, opts: { source?: string; type?: DocType } = {}): Promise<KbDocSummary> {
    const parts = splitChunks(text)
    if (!parts.length) throw new Error(`「${title}」没有可用的文字内容`)
    const source = opts.source ?? 'manual'
    // 同一文件重复导入：覆盖旧版本，避免重复命中
    if (source !== 'manual') this.docs = this.docs.filter((d) => d.source !== source)
    const doc: KbDoc = {
      id: randomUUID(), title: title.trim() || '未命名资料', source, type: opts.type ?? 'text', createdAt: Date.now(),
      chunks: parts.map((t) => ({ id: randomUUID(), text: t })),
    }
    this.docs.push(doc)
    await this.save()
    return summarize(doc)
  }

  list(): KbDocSummary[] {
    return [...this.docs].sort((a, b) => b.createdAt - a.createdAt).map(summarize)
  }

  get(id: string) { return this.docs.find((d) => d.id === id) }

  async remove(ids: string[]) {
    const before = this.docs.length
    this.docs = this.docs.filter((d) => !ids.includes(d.id))
    if (this.docs.length !== before) await this.save()
    return before - this.docs.length
  }

  async clear() { this.docs = []; await this.save() }

  get size() { return this.docs.length }

  search(q: string, k = 4, minScore = 0.3): KbHit[] {
    if (!this.index) {
      this.index = this.docs.flatMap((doc) => doc.chunks.map((chunk) => ({ doc, chunk, toks: tokens(`${doc.title} ${chunk.text}`) })))
    }
    const idx = this.index
    const qt = [...new Set(tokens(q))]
    if (!qt.length || !idx.length) return []
    const qUni = qt.filter((t) => t[0] === UNI).length
    const N = idx.length
    const avg = idx.reduce((s, d) => s + d.toks.length, 0) / N || 1
    const df = new Map<string, number>()
    idx.forEach((d) => new Set(d.toks).forEach((t) => df.set(t, (df.get(t) ?? 0) + 1)))
    return idx
      .map(({ doc, chunk, toks }) => {
        let score = 0
        let words = 0
        let unis = 0
        for (const t of qt) {
          let tf = 0
          for (const x of toks) if (x === t) tf++
          if (!tf) continue
          if (t[0] === UNI) unis++
          else words++
          const n = df.get(t) ?? 0
          const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)) * (t[0] === UNI ? UNI_WEIGHT : 1)
          score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (toks.length / avg)))
        }
        // 只有零散单字命中（如「地址」只对上「地区」的「地」）不算相关
        if (!words && unis < Math.max(1, Math.ceil(qUni * 0.6))) score = 0
        return { docId: doc.id, chunkId: chunk.id, title: doc.title, source: doc.source, text: chunk.text, snippet: snippet(chunk.text, qt), score: Math.round(score * 1000) / 1000 }
      })
      .filter((h) => h.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
  }
}

function migrate(raw: any): KbDoc[] {
  if (raw && Array.isArray(raw.docs)) return raw.docs
  if (!Array.isArray(raw)) return []
  // 旧格式：[{ title, text }]，同标题的分块合并为一个文档
  const byTitle = new Map<string, KbDoc>()
  for (const c of raw) {
    if (!c || typeof c.text !== 'string') continue
    const title = String(c.title ?? '未命名资料')
    let d = byTitle.get(title)
    if (!d) { d = { id: randomUUID(), title, source: 'manual', type: 'text', createdAt: Date.now(), chunks: [] }; byTitle.set(title, d) }
    d.chunks.push({ id: randomUUID(), text: c.text })
  }
  return [...byTitle.values()]
}

function summarize(d: KbDoc): KbDocSummary {
  const all = d.chunks.map((c) => c.text).join('')
  return { id: d.id, title: d.title, source: d.source, type: d.type, createdAt: d.createdAt, chunks: d.chunks.length, chars: all.length, preview: all.slice(0, 80) }
}

/** 按段落 / 句子切分，合并成 ≤ max 字的块；超长句硬切 */
export function splitChunks(text: string, max = 300): string[] {
  const norm = text.replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  if (!norm) return []
  const pieces = norm.split(/\n{2,}|(?<=[。！？!?；;])|(?<=\n)/).map((s) => s.trim()).filter(Boolean)
  const out: string[] = []
  for (let p of pieces) {
    while (p.length > max) { out.push(p.slice(0, max)); p = p.slice(max) }
    const last = out[out.length - 1]
    if (last !== undefined && last.length + p.length + 1 <= max) out[out.length - 1] = `${last}\n${p}`
    else out.push(p)
  }
  return out.map((s) => s.trim()).filter(Boolean)
}

function snippet(text: string, qt: string[], len = 90) {
  const lower = text.toLowerCase()
  let pos = -1
  for (const t of qt) { const i = lower.indexOf(t[0] === UNI ? t.slice(1) : t); if (i >= 0 && (pos < 0 || i < pos)) pos = i }
  const start = Math.max(0, pos - 20)
  const s = text.slice(start, start + len).replace(/\s+/g, ' ')
  return (start > 0 ? '…' : '') + s + (start + len < text.length ? '…' : '')
}

const UNI = '\u0001'
const STOP = new Set('的了吗呢吧啊呀么是我你您他她它们这那在有和与及或就都也很还要会能可以个吗嘛哦哈呗么怎什么多少请问'.split(''))
const UNI_WEIGHT = 0.3

export function tokens(s: string) {
  const clean = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
  const out: string[] = []
  for (const w of clean.split(' ')) {
    if (!w) continue
    if (/^[a-z0-9]+$/.test(w)) out.push(w)
    else {
      // 中英混排拆开：英文/数字整体，中文二元组（单字也保留，便于短问题命中）
      for (const seg of w.match(/[a-z0-9]+|[^a-z0-9]+/g) ?? []) {
        if (/^[a-z0-9]+$/.test(seg)) out.push(seg)
        else {
          for (let i = 0; i < seg.length - 1; i++) out.push(seg.slice(i, i + 2))
          // 单字以低权重参与打分，弥补「退货 / 退换货」这类二元组对不上的情况
          for (const ch of seg) if (!STOP.has(ch)) out.push(UNI + ch)
        }
      }
    }
  }
  return out
}
