import { readFile, writeFile } from 'node:fs/promises'

interface Chunk { title: string; text: string }

/**
 * 轻量本地知识库：中文二元组 + BM25 打分，零依赖、离线可用。
 * 资料量大时替换为 sqlite-vec / LanceDB + 向量嵌入，接口不变。
 */
export class KnowledgeBase {
  private chunks: Chunk[] = []
  constructor(private file: string) {}

  async load() {
    try { this.chunks = JSON.parse(await readFile(this.file, 'utf8')) } catch { this.chunks = [] }
  }
  private save() { return writeFile(this.file, JSON.stringify(this.chunks)) }

  async add(title: string, text: string) {
    const parts = text.split(/\n{2,}|(?<=[。！？])/).reduce<string[]>((acc, s) => {
      const last = acc[acc.length - 1]
      if (last && last.length + s.length < 300) acc[acc.length - 1] = last + s
      else if (s.trim()) acc.push(s)
      return acc
    }, [])
    parts.forEach((p) => this.chunks.push({ title, text: p.trim() }))
    await this.save()
    return parts.length
  }

  search(q: string, k = 4) {
    const qt = tokens(q)
    const N = this.chunks.length || 1
    const docs = this.chunks.map((c) => tokens(c.title + c.text))
    const avg = docs.reduce((s, d) => s + d.length, 0) / N || 1
    const df = new Map<string, number>()
    docs.forEach((d) => new Set(d).forEach((t) => df.set(t, (df.get(t) ?? 0) + 1)))
    return this.chunks
      .map((c, i) => {
        const d = docs[i]
        let score = 0
        for (const t of qt) {
          const tf = d.filter((x) => x === t).length
          if (!tf) continue
          const n = df.get(t) ?? 0
          const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
          score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (d.length / avg)))
        }
        return { ...c, score }
      })
      .filter((c) => c.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
  }
}

function tokens(s: string) {
  const clean = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
  const out: string[] = []
  for (const w of clean.split(' ')) {
    if (!w) continue
    if (/^[a-z0-9]+$/.test(w)) out.push(w)
    else for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2))
  }
  return out
}
