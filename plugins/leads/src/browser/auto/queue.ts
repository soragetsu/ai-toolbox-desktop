import type { DraftTarget, InboxItem, PageComment, PageVideo } from '../types'
import { findContact, maxSimilarity, SIMILAR_THRESHOLD } from './risk'

/** pending 待确认 → confirmed 已确认待发 → sending → sent / failed；failed 可编辑后重新确认 */
export type QueueStatus = 'pending' | 'confirmed' | 'sending' | 'sent' | 'failed'

export interface QueueItem {
  id: string
  target: DraftTarget
  text: string
  status: QueueStatus
  createdAt: number
  video?: Pick<PageVideo, 'awemeId' | 'title' | 'author' | 'ipLocation' | 'url'>
  comment?: Pick<PageComment, 'cid' | 'user' | 'userId' | 'text' | 'ipLocation'>
  /** 私信的互动依据（必填） */
  inbox?: InboxItem
  /** 视频相关度 / 评论意向分 */
  score?: number
  sameCity?: boolean
  reason?: string
  /** 命中联系方式的原因：有值时不允许确认 */
  contact?: string
  /** 与今日已发 / 队列内其它文本的最大相似度 */
  similarity: number
  /** similarity 达到阈值，界面标红 */
  similar: boolean
  error?: string
  confirmedAt?: number
  sentAt?: number
}

export interface SentRecord { kind: DraftTarget['kind']; text: string; at: number }

export interface NewItem {
  target: DraftTarget
  text: string
  video?: QueueItem['video']
  comment?: QueueItem['comment']
  inbox?: InboxItem
  score?: number
  sameCity?: boolean
  reason?: string
}

const ACTIVE: QueueStatus[] = ['pending', 'confirmed', 'failed']
export const MAX_TEXT = { comment: 100, reply: 100, dm: 300 }

/** 私信能否发送：B 的 fill / submit 已按 userId 定位并校验当前会话，找不到返回 not-found */
export const DM_SEND_READY = true
export const DM_NOT_READY = '私信定位待完善，暂不能发送'

/** 待发队列（数据由 AutoStore 持久化，这里只做规则） */
export class AutoQueue {
  constructor(public items: QueueItem[], private sentToday: () => SentRecord[], private now: () => number = Date.now, private dmSendReady = DM_SEND_READY) {}

  get(id: string) { return this.items.find((i) => i.id === id) }
  active() { return this.items.filter((i) => ACTIVE.includes(i.status)) }
  confirmed() { return this.items.filter((i) => i.status === 'confirmed') }

  add(n: NewItem): QueueItem {
    const text = clean(n.text, n.target.kind)
    const { kind } = n.target
    if (kind === 'comment' && !n.target.awemeId) throw new Error('评论缺少视频')
    if (kind === 'reply' && !(n.target.awemeId && n.target.cid)) throw new Error('回复缺少视频或评论')
    if (kind === 'dm') {
      // 只给互动收件箱里和自己有过互动的人发私信，不给陌生人发
      const uid = n.target.userId
      if (!uid || !n.inbox || n.inbox.userId !== uid) throw new Error('私信只能发给在互动收件箱里与你互动过的人')
    }
    const item: QueueItem = {
      id: `q${this.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      target: { ...n.target }, text, status: 'pending', createdAt: this.now(),
      video: n.video, comment: n.comment, inbox: n.inbox, score: n.score, sameCity: n.sameCity, reason: n.reason,
      similarity: 0, similar: false,
    }
    this.items.push(item)
    this.refresh()
    return item
  }

  update(id: string, text: string): QueueItem {
    const item = this.mustGet(id)
    if (!['pending', 'confirmed', 'failed'].includes(item.status)) throw new Error('该条已发送或正在发送，不能修改')
    item.text = clean(text, item.target.kind)
    // 改过的内容要重新确认
    item.status = 'pending'
    item.confirmedAt = undefined
    item.error = undefined
    this.refresh()
    return item
  }

  remove(id: string) {
    const item = this.mustGet(id)
    if (item.status === 'sending') throw new Error('该条正在发送，请先暂停')
    this.items.splice(this.items.indexOf(item), 1)
    this.refresh()
  }

  /** 用户确认（单条或全选）。含联系方式的拒绝；已发 / 发送中的跳过；私信未就绪时私信一律跳过 */
  confirm(ids: string[] | 'all') {
    this.refresh()
    const picked = ids === 'all' ? this.items.filter((i) => i.status === 'pending' || i.status === 'failed') : ids.map((id) => this.mustGet(id))
    const confirmed: string[] = []
    const skipped: { id: string; reason: string }[] = []
    for (const item of picked) {
      if (item.status !== 'pending' && item.status !== 'failed') { skipped.push({ id: item.id, reason: item.status === 'confirmed' ? '已确认' : '已发送或正在发送' }); continue }
      if (item.target.kind === 'dm' && !this.dmSendReady) { skipped.push({ id: item.id, reason: DM_NOT_READY }); continue }
      if (item.contact) { skipped.push({ id: item.id, reason: `${item.contact}，请修改后再确认` }); continue }
      item.status = 'confirmed'
      item.confirmedAt = this.now()
      item.error = undefined
      confirmed.push(item.id)
    }
    return { confirmed, skipped }
  }

  /** 重新计算联系方式与相似度标记 */
  refresh() {
    const active = this.active()
    const sent = this.sentToday().map((s) => s.text)
    for (const item of active) {
      item.contact = findContact(item.text)
      item.similarity = Math.round(maxSimilarity(item.text, [...sent, ...active.filter((o) => o !== item).map((o) => o.text)]) * 100) / 100
      item.similar = item.similarity >= SIMILAR_THRESHOLD
    }
  }

  private mustGet(id: string) {
    const item = this.get(id)
    if (!item) throw new Error('队列里没有这一条')
    return item
  }
}

function clean(text: string, kind: DraftTarget['kind']) {
  const t = String(text ?? '').trim()
  if (!t) throw new Error('内容不能为空')
  if (t.length > MAX_TEXT[kind]) throw new Error(`内容不能超过 ${MAX_TEXT[kind]} 字`)
  return t
}
