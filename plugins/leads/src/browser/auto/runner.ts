import type { PluginContext } from '@toolbox/plugin-sdk'
import { scoreIntent } from '../../intent'
import type { ActionResult, BrowserHost, DraftInput, DraftText, MerchantProfile, NavigateTo, PageSnapshot, ScoreVideo } from '../types'
import { BUCKET_LABEL, bucketOf, remainingOf, usedOf, type DailyCounter } from './limits'
import { AutoQueue, DM_SEND_READY, MAX_TEXT, type QueueItem } from './queue'
import { findContact } from './risk'
import type { AutoSettings, AutoStore } from './store'

/** 依赖由 B 的底座注入（host / relevance / draft / daily），测试里用假实现 */
export interface AutoDeps {
  host: BrowserHost
  scoreVideo: ScoreVideo
  draftText: DraftText
  daily: DailyCounter
  profile: () => MerchantProfile | Promise<MerchantProfile>
}

export interface RunnerOptions {
  store: AutoStore
  deps: AutoDeps | (() => AutoDeps)
  ctx: PluginContext | (() => PluginContext)
  sleep?: (ms: number) => Promise<unknown>
  now?: () => number
  /** 评论意向打分，默认用 A 档的 scoreIntent */
  scoreIntent?: (text: string, industry: string, ctx?: PluginContext) => Promise<{ score: number; reason: string }>
  /** 私信能否发送，默认 DM_SEND_READY（测试可注入） */
  dmSendReady?: boolean | (() => boolean)
}

export type RunnerPhase = 'idle' | 'inbox' | 'browsing' | 'sending'

const FAIL_TEXT: Record<string, string> = { 'not-found': '页面上没找到目标', 'not-logged-in': '抖音未登录', captcha: '出现验证码', blocked: '被平台拦截', error: '操作失败' }
export const PAUSE = {
  manual: '已手动暂停',
  captcha: '出现验证码，请在内置浏览器里手动完成验证后点「继续」',
  login: '抖音未登录，请在内置浏览器里扫码登录后点「继续」',
  closed: '内置浏览器窗口已关闭，请重新打开后点「继续」',
  failures: '连续 3 次操作失败，已暂停托管，请检查内置浏览器',
}
const MAX_FAIL_STREAK = 3
const MAX_REPLIES_PER_VIDEO = 3

const defaultSleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class AutoRunner {
  phase: RunnerPhase = 'idle'
  browsing = false
  paused = false
  pauseReason?: string
  pausedAt?: number
  activity = '未开始'
  browsed = 0
  failStreak = 0
  lastError?: string
  private worker?: Promise<void>
  private navigated = false
  private inboxDone = false
  private lastSentAt?: number
  private seen = new Set<string>()
  private sleep: (ms: number) => Promise<unknown>
  private now: () => number

  constructor(private o: RunnerOptions) {
    this.sleep = o.sleep ?? defaultSleep
    this.now = o.now ?? Date.now
  }

  private get deps() { return typeof this.o.deps === 'function' ? this.o.deps() : this.o.deps }
  private get ctx() { return typeof this.o.ctx === 'function' ? this.o.ctx() : this.o.ctx }
  private get store() { return this.o.store }
  get dmSendReady() { const v = this.o.dmSendReady ?? DM_SEND_READY; return typeof v === 'function' ? v() : v }
  get queue() { return new AutoQueue(this.store.queue, () => this.store.sentToday(this.now()), this.now, this.dmSendReady) }
  get running() { return !!this.worker }

  /** 开始自动浏览（只起草进队列，不发送）；已确认的条目会先发 */
  start(settings: Partial<AutoSettings> = {}) {
    if (!this.deps.host.isOpen()) throw new Error('请先打开内置浏览器')
    const s = { ...this.store.settings, ...settings }
    if (s.source === 'search' && !s.keyword?.trim()) throw new Error('关键词搜索模式需要填写关键词')
    this.store.settings = s
    Object.assign(this, { browsing: true, browsed: 0, navigated: false, inboxDone: false, paused: false, pauseReason: undefined, pausedAt: undefined, failStreak: 0 })
    this.kick()
  }

  pause(reason = PAUSE.manual) {
    this.paused = true
    this.pauseReason = reason
    this.pausedAt = this.now()
    this.activity = reason
  }

  resume() {
    if (!this.paused) return
    Object.assign(this, { paused: false, pauseReason: undefined, pausedAt: undefined, failStreak: 0, activity: '继续运行' })
    this.kick()
  }

  /** 有工作就启动后台循环（同一时间只有一个） */
  kick() {
    if (this.worker || this.paused) return
    this.worker = this.work()
      .catch((e) => { this.lastError = String(e?.message ?? e); this.pause(`出错已暂停：${this.lastError}`) })
      .finally(() => { this.worker = undefined; this.phase = 'idle' })
  }

  /** 等后台循环跑完（测试 / 退出用） */
  async settle() { while (this.worker) await this.worker }

  private async work() {
    while (!this.paused) {
      // 私信未就绪时，之前已确认的私信留在队列里不发
      const item = this.queue.confirmed().find((i) => this.canSend(i))
      if (item) { await this.sendOne(item); continue }
      if (this.browsing) {
        if (!(await this.browseStep())) this.browsing = false
        continue
      }
      if (!this.paused) this.activity = this.browsed ? `本轮已浏览 ${this.browsed} 个视频，请审核待发队列` : '空闲'
      break
    }
  }

  private async act(fn: () => Promise<ActionResult>): Promise<ActionResult> {
    try { return await fn() } catch (e: any) { return { ok: false, reason: 'error', detail: String(e?.message ?? e) } }
  }

  private async snapshot(): Promise<PageSnapshot | ActionResult> {
    try {
      const snap = await this.deps.host.extract()
      if (snap.captcha) return { ok: false, reason: 'captcha' }
      if (!snap.loggedIn) return { ok: false, reason: 'not-logged-in' }
      return snap
    } catch (e: any) { return { ok: false, reason: 'error', detail: String(e?.message ?? e) } }
  }

  /** 失败计数；验证码 / 未登录 / 连续失败时暂停整个托管 */
  private onFailure(r: ActionResult) {
    if (r.ok) return
    this.failStreak++
    this.lastError = `${FAIL_TEXT[r.reason] ?? r.reason}${r.detail ? `：${r.detail}` : ''}`
    if (r.reason === 'captcha') this.pause(PAUSE.captcha)
    else if (r.reason === 'not-logged-in') this.pause(PAUSE.login)
    else if (this.failStreak >= MAX_FAIL_STREAK) this.pause(PAUSE.failures)
  }

  private canSend(item: QueueItem) { return item.target.kind !== 'dm' || this.dmSendReady }

  private async sendOne(item: QueueItem) {
    if (!this.canSend(item)) return
    const { host, daily } = this.deps
    const { limits, settings } = this.store
    if (!host.isOpen()) return this.pause(PAUSE.closed)
    const bucket = bucketOf(item.target.kind)
    if (usedOf(await daily.today())[bucket] >= limits[bucket]) return this.pause(`今日${BUCKET_LABEL[bucket]}已达上限（${limits[bucket]} 条），托管已暂停`)
    const contact = findContact(item.text)
    if (contact) {
      Object.assign(item, { status: 'pending', contact, confirmedAt: undefined })
      return this.store.save()
    }
    if (this.lastSentAt !== undefined) {
      const wait = settings.gapMs - (this.now() - this.lastSentAt)
      if (wait > 0) {
        this.activity = `等待 ${Math.ceil(wait / 1000)} 秒后发送下一条`
        await this.sleep(wait)
      }
    }
    // 等待期间可能被暂停、编辑或删除
    if (this.paused || item.status !== 'confirmed' || !this.store.queue.includes(item)) return

    this.phase = 'sending'
    this.activity = `正在发送：${item.text.slice(0, 20)}`
    item.status = 'sending'
    await this.store.save()
    const to: NavigateTo = item.target.kind === 'dm' ? { kind: 'message' } : { kind: 'video', awemeId: item.target.awemeId! }
    // 发送会离开推荐流 / 搜索结果（B 的 navigate 会清空搜索队列），之后浏览要重新进入
    this.navigated = false
    let r = await this.act(() => host.navigate(to))
    if (r.ok) { const s = await this.snapshot(); if ('ok' in s) r = s }
    if (r.ok) r = await this.act(() => host.fill(item.target, item.text))
    const beforeSubmit = !r.ok
    if (r.ok) r = await this.act(() => host.submit(item.target))
    this.lastSentAt = this.now()

    if (r.ok) {
      Object.assign(item, { status: 'sent', sentAt: this.now(), error: undefined })
      this.store.sent.push({ kind: item.target.kind, text: item.text, at: this.now() })
      this.failStreak = 0
      await daily.recordSent(item.target.kind)
    } else {
      // 没走到发送这一步的验证码 / 未登录：保留确认，处理完点继续即可重发
      const keep = beforeSubmit && (r.reason === 'captcha' || r.reason === 'not-logged-in')
      Object.assign(item, { status: keep ? 'confirmed' : 'failed', error: `${FAIL_TEXT[r.reason] ?? r.reason}${r.detail ? `：${r.detail}` : ''}` })
      await daily.recordFailure()
      this.onFailure(r)
    }
    this.queue.refresh()
    await this.store.save()
  }

  /** 浏览一步；返回 false 表示本轮浏览结束 */
  private async browseStep(): Promise<boolean> {
    const { host, daily } = this.deps
    const s = this.store.settings
    if (!host.isOpen()) { this.pause(PAUSE.closed); return true }
    const rem = remainingOf(await daily.today(), this.store.limits)
    if (s.includeInbox && !this.inboxDone) {
      this.inboxDone = true
      if (rem.dm > 0) await this.inboxStep(rem.dm)
      return true
    }
    if (this.browsed >= s.maxVideos) { this.activity = `本轮已浏览 ${this.browsed} 个视频`; return false }
    if (this.pendingOf('comment') >= rem.comment) { this.activity = '待发队列已够今日评论额度，停止浏览'; return false }

    this.phase = 'browsing'
    const search = s.source === 'search'
    const r = this.navigated ? await this.act(() => host.next())
      : await this.act(() => host.navigate(search ? { kind: 'search', keyword: s.keyword!.trim() } : { kind: 'feed' }))
    // 搜索结果为空 / 已看完：本轮结束，不算失败
    if (!r.ok && search && r.reason === 'not-found') { this.activity = `关键词「${s.keyword!.trim()}」的搜索结果已看完`; return false }
    if (!r.ok) { this.onFailure(r); return true }
    this.navigated = true
    this.activity = `正在浏览第 ${this.browsed + 1} 个视频`
    await this.sleep(s.dwellMs)
    if (this.paused) return true
    const snap = await this.snapshot()
    if ('ok' in snap) { this.onFailure(snap); return true }
    this.failStreak = 0
    // 搜索模式发送后会从第一条结果重新进入，已看过的视频不重复计数
    if (search && snap.video && this.seen.has(snap.video.awemeId)) return true
    this.browsed++
    await this.handleVideo(snap, rem.comment - this.pendingOf('comment'))
    return true
  }

  private pendingOf(bucket: 'comment' | 'dm') {
    return this.queue.active().filter((i) => bucketOf(i.target.kind) === bucket).length
  }

  private async draft(input: DraftInput): Promise<string> {
    try {
      return (await this.deps.draftText(input, this.ctx)).trim().slice(0, MAX_TEXT[input.target.kind])
    } catch (e: any) {
      this.lastError = `起草失败：${e?.message ?? e}`
      return ''
    }
  }

  private async handleVideo(snap: PageSnapshot, budget: number) {
    const v = snap.video
    if (!v || this.seen.has(v.awemeId) || budget <= 0) return
    this.seen.add(v.awemeId)
    const s = this.store.settings
    const profile = await this.deps.profile()
    const score = await this.deps.scoreVideo(v, profile, this.ctx)
    if (score.score < s.minScore || (s.sameCityOnly && !score.sameCity)) {
      this.activity = `跳过：${v.title.slice(0, 20)}（${s.sameCityOnly && !score.sameCity ? '非同城' : `相关度 ${score.score}`}）`
      return
    }
    const video = { awemeId: v.awemeId, title: v.title, author: v.author, ipLocation: v.ipLocation, url: v.url }
    const items = this.store.queue
    let added = 0
    if (!items.some((i) => i.target.kind === 'comment' && i.target.awemeId === v.awemeId)) {
      const target = { kind: 'comment' as const, awemeId: v.awemeId }
      const text = await this.draft({ target, profile, video: v })
      if (text) { this.queue.add({ target, text, video, score: score.score, sameCity: score.sameCity, reason: score.reason }); added++ }
    }
    const intent = this.o.scoreIntent ?? scoreIntent
    let replies = 0
    for (const c of snap.comments) {
      if (added >= budget || replies >= MAX_REPLIES_PER_VIDEO || this.paused) break
      if (c.isMine || items.some((i) => i.target.cid === c.cid)) continue
      const it = await intent(c.text, profile.industry, this.ctx)
      if (it.score < s.replyMinScore) continue
      const target = { kind: 'reply' as const, awemeId: v.awemeId, cid: c.cid, userId: c.userId, hint: { user: c.user, text: c.text } }
      const text = await this.draft({ target, profile, video: v, comment: c })
      if (!text) continue
      this.queue.add({ target, text, video, comment: { cid: c.cid, user: c.user, userId: c.userId, text: c.text, ipLocation: c.ipLocation }, score: it.score, reason: it.reason })
      added++; replies++
    }
    if (added) this.activity = `已起草 ${added} 条：${v.title.slice(0, 20)}`
    await this.store.save()
  }

  /** 互动收件箱：只给和自己互动过的人起草私信 */
  private async inboxStep(budget: number) {
    const { host } = this.deps
    this.phase = 'inbox'
    this.activity = '正在查看互动收件箱'
    const r = await this.act(() => host.navigate({ kind: 'notice' }))
    if (!r.ok) return this.onFailure(r)
    await this.sleep(this.store.settings.dwellMs)
    if (this.paused) return
    const snap = await this.snapshot()
    if ('ok' in snap) return this.onFailure(snap)
    this.failStreak = 0
    const profile = await this.deps.profile()
    let left = budget - this.pendingOf('dm')
    for (const ib of snap.inbox) {
      if (left <= 0 || this.paused) break
      if (!ib.userId || this.store.queue.some((i) => i.target.kind === 'dm' && i.target.userId === ib.userId)) continue
      const target = { kind: 'dm' as const, userId: ib.userId }
      const text = await this.draft({ target, profile, inbox: ib })
      if (!text) continue
      this.queue.add({ target, text, inbox: ib, reason: INBOX_LABEL[ib.type] })
      left--
    }
    await this.store.save()
  }
}

const INBOX_LABEL: Record<string, string> = { like: '赞了你的内容', reply: '回复了你', message: '私信了你', follow: '关注了你' }

export const createAutoRunner = (o: RunnerOptions) => new AutoRunner(o)
