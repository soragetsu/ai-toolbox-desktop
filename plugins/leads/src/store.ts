import { readFile, writeFile } from 'node:fs/promises'

export interface Lead {
  id: string
  kind: 'comment' | 'message'
  user: string
  openId: string
  text: string
  itemId?: string
  score: number
  reason: string
  status: 'new' | 'replied' | 'won' | 'lost'
  time: number
}

/** 本地线索库（MVP 用 JSON，后续可换 SQLite） */
export class LeadStore {
  private leads = new Map<string, Lead>()
  cursor = 0
  constructor(private file: string) {}
  async load() {
    try {
      const j = JSON.parse(await readFile(this.file, 'utf8'))
      this.cursor = j.cursor ?? 0
      for (const l of j.leads ?? []) this.leads.set(l.id, l)
    } catch {}
  }
  save() { return writeFile(this.file, JSON.stringify({ cursor: this.cursor, leads: [...this.leads.values()] })) }
  upsert(l: Lead) { this.leads.set(l.id, { ...this.leads.get(l.id), ...l }) }
  get(id: string) { return this.leads.get(id) }
  list() { return [...this.leads.values()].sort((a, b) => b.score - a.score) }
}
