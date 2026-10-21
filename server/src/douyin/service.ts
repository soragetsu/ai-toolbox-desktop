import { createHash } from 'node:crypto'
import type { FastifyBaseLogger } from 'fastify'
import type { DouyinConfig } from '../config'
import type { DB } from '../db'
import { httpError } from '../http'
import { DouyinApiError, DouyinClient, RateLimiter, REFRESH_EXPIRED_CODES, withRetry, type SearchVideo, type TokenData } from './client'

export interface AccountRow {
  id: number; user_id: number; open_id: string; nickname: string | null; avatar: string | null; scope: string | null
  access_token: string; refresh_token: string; expires_at: number; refresh_expires_at: number; status: string; created_at: number; updated_at: number
}
export interface EventRow {
  id: number; msg_id: string; user_id: number | null; account_open_id: string | null; event: string; kind: string; direction: string
  from_open_id: string | null; nickname: string | null; avatar: string | null; text: string | null; item_id: string | null
  comment_id: string | null; conversation_id: string | null; server_msg_id: string | null; event_time: number; reply_text: string | null; replied_at: number | null
}

export interface SearchCommentRow {
  id: number; user_id: number; account_open_id: string; keyword: string | null; sec_item_id: string; item_title: string | null; item_url: string | null
  comment_id: string; commenter_id: string | null; text: string; comment_time: number; reply_text: string | null; replied_at: number | null
}

const ACCESS_SKEW_MS = 5 * 60 * 1000
const RENEW_REFRESH_BEFORE_MS = 3 * 24 * 3600 * 1000
const MSG_LABEL: Record<string, string> = { image: '[图片]', user_local_image: '[图片]', emoji: '[表情]', video: '[视频分享]', user_local_video: '[视频]', retain_consult_card: '[留资卡片]' }

const ms = (t: unknown, fallback: number) => {
  const n = Number(t)
  if (!n) return fallback
  return n < 1e12 ? n * 1000 : n
}

export class DouyinService {
  readonly client: DouyinClient
  private limiter: RateLimiter

  constructor(private db: DB, private cfg: DouyinConfig, fetchImpl: typeof fetch, private log: FastifyBaseLogger) {
    this.client = new DouyinClient(cfg, fetchImpl)
    this.limiter = new RateLimiter(cfg.sendPerMinute, 60_000)
  }

  // ---------------- 账号 / token ----------------

  saveAuthorization(userId: number, t: TokenData, profile: { nickname?: string; avatar?: string }) {
    const now = Date.now()
    const exist = this.db.prepare('SELECT user_id FROM douyin_accounts WHERE open_id = ?').get(t.open_id) as { user_id: number } | undefined
    if (exist && exist.user_id !== userId) throw httpError(409, '该抖音号已被其他工具箱账号绑定，请先在原账号解绑')
    this.db.prepare(`INSERT INTO douyin_accounts (user_id, open_id, nickname, avatar, scope, access_token, refresh_token, expires_at, refresh_expires_at, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      ON CONFLICT(open_id) DO UPDATE SET nickname = excluded.nickname, avatar = excluded.avatar, scope = excluded.scope, access_token = excluded.access_token,
        refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, refresh_expires_at = excluded.refresh_expires_at, status = 'active', updated_at = excluded.updated_at`)
      .run(userId, t.open_id, profile.nickname ?? null, profile.avatar ?? null, t.scope ?? null, t.access_token, t.refresh_token,
        now + t.expires_in * 1000, now + t.refresh_expires_in * 1000, now, now)
  }

  listAccounts(userId: number) {
    const rows = this.db.prepare('SELECT * FROM douyin_accounts WHERE user_id = ? ORDER BY id').all(userId) as unknown as AccountRow[]
    return rows.map((a) => ({ openId: a.open_id, nickname: a.nickname, avatar: a.avatar, scope: a.scope, status: a.status, expiresAt: a.expires_at, refreshExpiresAt: a.refresh_expires_at, createdAt: a.created_at }))
  }

  removeAccount(userId: number, openId: string) {
    return this.db.prepare('DELETE FROM douyin_accounts WHERE user_id = ? AND open_id = ?').run(userId, openId).changes > 0
  }

  private markExpired(a: AccountRow, status = 'expired') {
    this.db.prepare('UPDATE douyin_accounts SET status = ?, updated_at = ? WHERE id = ?').run(status, Date.now(), a.id)
    a.status = status
  }

  /** 获取可用 access_token：临近过期自动刷新；refresh_token 临近过期自动续期 */
  async validToken(a: AccountRow, force = false): Promise<string> {
    if (a.status !== 'active') throw httpError(409, '抖音授权已失效，请重新授权该账号')
    const now = Date.now()
    if (!force && a.expires_at - now > ACCESS_SKEW_MS) return a.access_token
    try {
      if (a.refresh_expires_at - now < RENEW_REFRESH_BEFORE_MS) {
        const r = await this.client.renewRefreshToken(a.refresh_token)
        a.refresh_token = r.refresh_token
        a.refresh_expires_at = now + r.expires_in * 1000
      }
      const t = await this.client.refreshAccessToken(a.refresh_token)
      a.access_token = t.access_token
      a.expires_at = now + t.expires_in * 1000
      if (t.refresh_token) a.refresh_token = t.refresh_token
      if (t.refresh_expires_in) a.refresh_expires_at = now + t.refresh_expires_in * 1000
      this.db.prepare('UPDATE douyin_accounts SET access_token = ?, refresh_token = ?, expires_at = ?, refresh_expires_at = ?, updated_at = ? WHERE id = ?')
        .run(a.access_token, a.refresh_token, a.expires_at, a.refresh_expires_at, now, a.id)
      return a.access_token
    } catch (e) {
      if (e instanceof DouyinApiError && (REFRESH_EXPIRED_CODES.has(e.code) || a.refresh_expires_at < now)) {
        this.markExpired(a)
        throw httpError(409, '抖音授权已过期，请重新授权该账号')
      }
      throw e
    }
  }

  /** 后台任务：刷新 1 天内过期的 access_token */
  async refreshDue() {
    const soon = Date.now() + 24 * 3600 * 1000
    const rows = this.db.prepare("SELECT * FROM douyin_accounts WHERE status = 'active' AND (expires_at < ? OR refresh_expires_at < ?)")
      .all(soon, Date.now() + RENEW_REFRESH_BEFORE_MS) as unknown as AccountRow[]
    for (const a of rows) {
      try { await this.validToken(a, true) } catch (e: any) { this.log.warn({ openId: a.open_id, err: e?.message }, '抖音 token 刷新失败') }
    }
    return rows.length
  }

  /** 带自动刷新的官方接口调用：token 过期则强制刷新后重试；可重试错误按退避重试 */
  private async call<T>(a: AccountRow, fn: (token: string) => Promise<T>): Promise<T> {
    let refreshed = false
    return withRetry(async () => {
      const token = await this.validToken(a)
      try {
        return await fn(token)
      } catch (e) {
        if (e instanceof DouyinApiError && e.tokenExpired && !refreshed) {
          refreshed = true
          return fn(await this.validToken(a, true))
        }
        throw e
      }
    }, this.cfg.retryDelaysMs)
  }

  // ---------------- Webhook ----------------

  /** 解析并入库一条 Webhook 事件；返回 null 表示重复事件 */
  ingest(raw: string, body: any, headerMsgId?: string): { id: number; kind: string } | null {
    let content: any = body?.content ?? {}
    if (typeof content === 'string') { try { content = JSON.parse(content) } catch { content = { text: content } } }
    const event = String(body?.event ?? 'unknown')
    const from = body?.from_user_id ? String(body.from_user_id) : null
    const to = body?.to_user_id ? String(body.to_user_id) : null
    const msgId = headerMsgId || body?.msg_id || (body?.log_id ? `${body.log_id}:${event}` : '') || createHash('sha1').update(raw).digest('hex')
    const now = Date.now()

    const accountOf = (...ids: (string | null)[]) => {
      for (const id of ids) {
        if (!id) continue
        const a = this.db.prepare('SELECT user_id, open_id FROM douyin_accounts WHERE open_id = ?').get(id) as { user_id: number; open_id: string } | undefined
        if (a) return a
      }
      return undefined
    }

    let kind = 'other', direction = 'in', customer = from, text: string | null = null
    let itemId: string | null = null, commentId: string | null = null, conversationId: string | null = null, serverMsgId: string | null = null
    let acc: { user_id: number; open_id: string } | undefined
    const findInfo = (oid: string | null) => (Array.isArray(content.user_infos) ? content.user_infos.find((u: any) => u?.open_id === oid) : undefined)
    let nickname: string | null = null, avatar: string | null = null

    if (event === 'im_receive_msg' || event === 'im_send_msg') {
      kind = 'message'
      direction = event === 'im_receive_msg' ? 'in' : 'out'
      acc = direction === 'in' ? accountOf(to, from) : accountOf(from, to)
      customer = direction === 'in' ? from : to
      conversationId = content.conversation_short_id ?? null
      serverMsgId = content.server_message_id ?? null
      text = content.message_type === 'text' || content.text ? String(content.text ?? '') : MSG_LABEL[content.message_type] ?? '[其他消息]'
      const info = findInfo(customer)
      nickname = info?.nick_name ?? null
      avatar = info?.avatar ?? null
    } else if (event === 'item_comment_reply' || event === 'comment_reply' || event.includes('comment')) {
      kind = 'comment'
      customer = content.comment_user_id ?? from
      acc = accountOf(to, from, content.reply_to_user_id ?? null)
      if (acc && acc.open_id === customer) direction = 'out' // 自己账号发的回复
      text = String(content.content ?? content.text ?? '')
      itemId = content.reply_to_item_id ?? content.item_id ?? null
      commentId = content.comment_id ?? null
      nickname = content.nick_name ?? content.nickname ?? null
      avatar = content.avatar ?? null
    } else if (event === 'im_enter_direct_msg') {
      kind = 'enter'
      acc = accountOf(to, from)
      conversationId = content.conversation_short_id ?? null
      text = '[进入私信会话]'
    } else if (event === 'unauthorize' || event === 'contract_unauthorize') {
      kind = 'system'
      acc = accountOf(from)
      if (acc) this.db.prepare("UPDATE douyin_accounts SET status = 'revoked', updated_at = ? WHERE open_id = ?").run(now, acc.open_id)
    } else if (event === 'authorize' || event === 'contract_authorize') {
      kind = 'system'
      acc = accountOf(from)
    }

    const r = this.db.prepare(`INSERT OR IGNORE INTO douyin_events (msg_id, user_id, account_open_id, event, kind, direction, from_open_id, nickname, avatar, text, item_id, comment_id, conversation_id, server_msg_id, raw, event_time, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(String(msgId), acc?.user_id ?? null, acc?.open_id ?? null, event, kind, direction, customer, nickname, avatar, text, itemId, commentId, conversationId, serverMsgId, raw,
        ms(content.create_time, now), now)
    if (r.changes === 0) return null
    return { id: Number(r.lastInsertRowid), kind }
  }

  /** 按用户隔离拉取客户发来的评论 / 私信 */
  events(userId: number, cursor: number, limit: number) {
    const rows = this.db.prepare(`SELECT * FROM douyin_events WHERE user_id = ? AND id > ? AND direction = 'in' AND kind IN ('comment', 'message') ORDER BY id LIMIT ?`)
      .all(userId, cursor, limit) as unknown as EventRow[]
    return {
      cursor: rows.length ? rows[rows.length - 1].id : cursor,
      events: rows.map((e) => ({
        id: String(e.id), kind: e.kind, user: e.nickname ?? '', open_id: e.from_open_id, avatar: e.avatar, text: e.text ?? '', item_id: e.item_id,
        account_open_id: e.account_open_id, time: e.event_time, replied: !!e.replied_at, reply_text: e.reply_text,
      })),
    }
  }

  // ---------------- 发送 ----------------

  async reply(userId: number, eventId: number, text: string) {
    const e = this.db.prepare('SELECT * FROM douyin_events WHERE id = ? AND user_id = ?').get(eventId, userId) as unknown as EventRow | undefined
    if (!e || e.direction !== 'in' || !['comment', 'message'].includes(e.kind)) throw httpError(404, '互动不存在')
    const a = this.db.prepare('SELECT * FROM douyin_accounts WHERE open_id = ? AND user_id = ?').get(e.account_open_id, userId) as unknown as AccountRow | undefined
    if (!a) throw httpError(409, '该互动所属的抖音账号已解绑')
    if (!this.limiter.take(a.open_id)) throw httpError(429, '发送过于频繁，请稍后再试')

    let result: { commentId?: string; msgId?: string }
    if (e.kind === 'comment') {
      if (!e.item_id) throw httpError(422, '评论缺少视频 ID，无法回复')
      result = await this.call(a, (tk) => this.client.replyComment(tk, a.open_id, { itemId: e.item_id!, commentId: e.comment_id ?? undefined, content: text }))
    } else {
      if (!e.server_msg_id || !e.conversation_id || !e.from_open_id) throw httpError(422, '私信缺少会话信息，无法回复')
      result = await this.call(a, (tk) => this.client.sendMessage(tk, a.open_id, { toUserId: e.from_open_id!, msgId: e.server_msg_id!, conversationId: e.conversation_id!, text }))
    }
    const now = Date.now()
    this.db.prepare('UPDATE douyin_events SET reply_text = ?, replied_at = ? WHERE id = ?').run(text, now, e.id)
    return { ok: true, kind: e.kind, repliedAt: now, ...result }
  }

  // ---------------- 关键词获客（官方关键词视频搜索） ----------------

  /** 选一个可用的已授权账号：指定 openId 时必须属于本人 */
  private activeAccount(userId: number, openId?: string) {
    const rows = this.db.prepare('SELECT * FROM douyin_accounts WHERE user_id = ? ORDER BY id').all(userId) as unknown as AccountRow[]
    const a = openId ? rows.find((r) => r.open_id === openId) : rows.find((r) => r.status === 'active') ?? rows[0]
    if (!a) throw httpError(409, openId ? '该抖音账号未授权或已解绑' : '请先授权抖音企业号')
    return a
  }

  async searchVideos(userId: number, p: { openId?: string; keyword: string; cursor: number; count: number }) {
    const a = this.activeAccount(userId, p.openId)
    const r = await this.call(a, (tk) => this.client.searchVideos(tk, a.open_id, p))
    return {
      openId: a.open_id, cursor: r.cursor, hasMore: r.hasMore,
      videos: r.list.filter((v: SearchVideo) => v.sec_item_id).map((v: SearchVideo) => ({
        secItemId: v.sec_item_id, title: v.title ?? '', cover: v.cover ?? null, url: v.share_url ?? null, author: v.nickname ?? null,
        comments: v.statistics?.comment_count ?? 0, likes: v.statistics?.digg_count ?? 0, time: ms(v.create_time, 0),
      })),
    }
  }

  /** 拉取某个关键词视频的评论并入库（同一评论只存一次），返回带服务端 ID 的评论，回复时只传 ID */
  async searchComments(userId: number, p: { openId?: string; secItemId: string; keyword?: string; itemTitle?: string; itemUrl?: string; cursor: number; count: number }) {
    const a = this.activeAccount(userId, p.openId)
    const r = await this.call(a, (tk) => this.client.searchComments(tk, a.open_id, p))
    const now = Date.now()
    const ins = this.db.prepare(`INSERT OR IGNORE INTO douyin_search_comments (user_id, account_open_id, keyword, sec_item_id, item_title, item_url, comment_id, commenter_id, text, comment_time, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const get = this.db.prepare('SELECT * FROM douyin_search_comments WHERE account_open_id = ? AND comment_id = ?')
    const comments = []
    for (const c of r.list) {
      if (!c.comment_id || !c.content || c.comment_user_id === a.open_id) continue
      ins.run(userId, a.open_id, p.keyword ?? null, p.secItemId, p.itemTitle ?? null, p.itemUrl ?? null, c.comment_id, c.comment_user_id ?? null, c.content, ms(c.create_time, now), now)
      const row = get.get(a.open_id, c.comment_id) as unknown as SearchCommentRow
      comments.push({ id: String(row.id), commenterId: row.commenter_id, text: row.text, time: row.comment_time, likes: c.digg_count ?? 0, replied: !!row.replied_at, replyText: row.reply_text })
    }
    return { openId: a.open_id, cursor: r.cursor, hasMore: r.hasMore, comments }
  }

  /** 以企业号身份公开回复他人视频下的评论：同一评论 / 同一用户只回复一次，按分钟和天双重限频 */
  async searchReply(userId: number, id: number, text: string) {
    const c = this.db.prepare('SELECT * FROM douyin_search_comments WHERE id = ? AND user_id = ?').get(id, userId) as unknown as SearchCommentRow | undefined
    if (!c) throw httpError(404, '评论不存在')
    if (c.replied_at) throw httpError(409, '该评论已回复过')
    if (c.commenter_id && this.db.prepare('SELECT 1 FROM douyin_search_comments WHERE account_open_id = ? AND commenter_id = ? AND replied_at IS NOT NULL LIMIT 1').get(c.account_open_id, c.commenter_id)) {
      throw httpError(409, '已回复过该用户的其他评论，不重复打扰')
    }
    const a = this.db.prepare('SELECT * FROM douyin_accounts WHERE open_id = ? AND user_id = ?').get(c.account_open_id, userId) as unknown as AccountRow | undefined
    if (!a) throw httpError(409, '该评论所属的抖音账号已解绑')
    const today = (this.db.prepare('SELECT COUNT(*) AS n FROM douyin_search_comments WHERE account_open_id = ? AND replied_at > ?').get(a.open_id, Date.now() - 86_400_000) as { n: number }).n
    if (today >= this.cfg.searchReplyPerDay) throw httpError(429, `今日关键词评论回复已达上限 ${this.cfg.searchReplyPerDay} 条`)
    if (!this.limiter.take(a.open_id)) throw httpError(429, '发送过于频繁，请稍后再试')

    const result = await this.call(a, (tk) => this.client.replySearchComment(tk, a.open_id, { secItemId: c.sec_item_id, commentId: c.comment_id, content: text }))
    const now = Date.now()
    this.db.prepare('UPDATE douyin_search_comments SET reply_text = ?, replied_at = ? WHERE id = ?').run(text, now, c.id)
    return { ok: true, repliedAt: now, ...result }
  }
}
