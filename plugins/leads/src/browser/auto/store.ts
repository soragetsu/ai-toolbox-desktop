import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ConsentRecord } from './consent'
import { clampLimits, DEFAULT_LIMITS, localDate, type AutoLimits } from './limits'
import type { QueueItem, SentRecord } from './queue'

export type AutoSource = 'feed' | 'search'

export interface AutoSettings {
  source: AutoSource
  keyword?: string
  /** 每个视频停留的固定时长 */
  dwellMs: number
  /** 两条发送之间的固定间隔 */
  gapMs: number
  /** 视频相关度达到才起草 */
  minScore: number
  /** 回复的评论意向分门槛 */
  replyMinScore: number
  sameCityOnly: boolean
  /** 每次开始最多浏览几个视频 */
  maxVideos: number
  /** 开始时先看一遍互动收件箱，给互动过的人起草私信 */
  includeInbox: boolean
}

export const DEFAULT_SETTINGS: AutoSettings = {
  source: 'feed', dwellMs: 8_000, gapMs: 60_000, minScore: 60, replyMinScore: 70, sameCityOnly: false, maxVideos: 20, includeInbox: true,
}

/** dataDir/leads-auto.json：风险确认、上限、托管设置、待发队列、今日已发文本（相似度用） */
export class AutoStore {
  consent?: ConsentRecord
  limits: AutoLimits = { ...DEFAULT_LIMITS }
  settings: AutoSettings = { ...DEFAULT_SETTINGS }
  queue: QueueItem[] = []
  sent: SentRecord[] = []
  constructor(private file: string) {}

  async load() {
    try {
      const j = JSON.parse(await readFile(this.file, 'utf8'))
      this.consent = j.consent
      this.limits = clampLimits(j.limits)
      this.settings = { ...DEFAULT_SETTINGS, ...j.settings }
      this.queue = j.queue ?? []
      this.sent = j.sent ?? []
      // 上次退出时正在发送的条目：不确定是否已发出，交给用户核对
      for (const i of this.queue) if (i.status === 'sending') Object.assign(i, { status: 'failed', error: '上次退出时未完成，请到抖音核对是否已发出' })
    } catch {}
  }

  async save() {
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(this.file, JSON.stringify({ version: 1, consent: this.consent, limits: this.limits, settings: this.settings, queue: this.queue, sent: this.sent }))
  }

  sentToday(now = Date.now()) {
    const today = localDate(now)
    return this.sent.filter((s) => localDate(s.at) === today)
  }

  /** 只保留今天的已发文本，已发的队列项保留 3 天供核对 */
  prune(now = Date.now()) {
    this.sent = this.sentToday(now)
    this.queue = this.queue.filter((i) => i.status !== 'sent' || now - (i.sentAt ?? 0) < 3 * 86_400_000)
  }
}
