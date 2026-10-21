import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type LeadStatus = 'new' | 'replied' | 'won' | 'lost'
export const LEAD_STATUSES: LeadStatus[] = ['new', 'replied', 'won', 'lost']

export interface Lead {
  /** 云端事件 ID（回复时由服务端据此取出官方接口所需参数） */
  id: string
  /** comment / message：自己账号收到的互动；search：关键词评论；browser：浏览器识别的互动 */
  kind: 'comment' | 'message' | 'search' | 'browser'
  user: string
  avatar?: string | null
  openId: string
  /** 收到互动的已授权抖音账号 */
  accountOpenId?: string | null
  text: string
  itemId?: string | null
  score: number
  reason: string
  status: LeadStatus
  time: number
  draft?: string
  replyText?: string
  repliedAt?: number
  updatedAt?: number
  /** 关键词获客：服务端评论 ID、来源关键词与视频 */
  searchId?: string
  keyword?: string
  videoTitle?: string
  videoUrl?: string | null
  /** 自动回复跳过的原因（如已回复过该用户） */
  skipReason?: string
  /** 浏览器互动线索（只追加，供 B / C 档复用） */
  userId?: string
  awemeId?: string
  interaction?: 'like' | 'reply' | 'message' | 'follow'
}

/** 关键词获客任务 */
export interface KeywordTask {
  id: string
  keyword: string
  /** 用哪个已授权企业号搜索 / 回复，空则用第一个可用账号 */
  openId?: string
  /** 意向分达到 minScore 的评论自动回复（AI 起草，服务端限频、同一用户只回一次） */
  autoReply: boolean
  minScore: number
  /** 定时巡检：应用打开期间每隔一段时间自动搜索一次 */
  patrol: boolean
  createdAt: number
  lastRunAt?: number
  lastResult?: ScanResult
  lastError?: string
}

export interface ScanResult { videos: number; comments: number; added: number; replied: number; replyError?: string }

/** 本地线索库（JSON 文件；线索量大时可换 SQLite） */
export class LeadStore {
  private leads = new Map<string, Lead>()
  /** 云端事件自增 ID 游标 */
  cursor = 0
  keywords: KeywordTask[] = []
  constructor(private file: string) {}

  async load() {
    try {
      const j = JSON.parse(await readFile(this.file, 'utf8'))
      // 旧版本用时间戳作游标，迁移为事件 ID（已存在的线索按 ID 去重，不会重复）
      this.cursor = j.version === 2 ? j.cursor ?? 0 : 0
      for (const l of j.leads ?? []) this.leads.set(l.id, l)
      this.keywords = j.keywords ?? []
    } catch {}
  }

  async save() {
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(this.file, JSON.stringify({ version: 2, cursor: this.cursor, leads: [...this.leads.values()], keywords: this.keywords }))
  }

  /** 新线索才插入；已存在的保留人工设置的状态 / 草稿 */
  insert(l: Lead): boolean {
    if (this.leads.has(l.id)) return false
    this.leads.set(l.id, l)
    return true
  }

  patch(id: string, p: Partial<Lead>) {
    const l = this.leads.get(id)
    if (!l) throw new Error('线索不存在')
    Object.assign(l, p, { updatedAt: Date.now() })
    return l
  }

  get(id: string) { return this.leads.get(id) }

  list(f: { minScore?: number; status?: LeadStatus } = {}) {
    return [...this.leads.values()]
      .filter((l) => (f.minScore === undefined || l.score >= f.minScore) && (!f.status || l.status === f.status))
      .sort((a, b) => b.time - a.time)
  }
}

const KIND_LABEL: Record<Lead['kind'], string> = { comment: '评论', message: '私信', search: '关键词评论', browser: '浏览器互动' }
const STATUS_LABEL: Record<LeadStatus, string> = { new: '新线索', replied: '已回复', won: '成交', lost: '无效' }

/** 导出 CSV（带 BOM，Excel 直接打开不乱码） */
export function leadsToCsv(leads: Lead[]): string {
  const cell = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v)
    // 防 CSV 公式注入
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  const head = ['时间', '来源', '昵称', '内容', '意向分', '判断依据', '状态', '回复内容', '回复时间', '抖音 open_id', '视频 ID', '关键词', '视频标题']
  const rows = leads.map((l) => [
    new Date(l.time).toLocaleString('zh-CN'), KIND_LABEL[l.kind], l.user, l.text, l.score, l.reason, STATUS_LABEL[l.status],
    l.replyText ?? '', l.repliedAt ? new Date(l.repliedAt).toLocaleString('zh-CN') : '', l.openId, l.itemId ?? '', l.keyword ?? '', l.videoTitle ?? '',
  ])
  return '\uFEFF' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')
}
