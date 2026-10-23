import { join } from 'node:path'
import { defineTool, type PluginContext, type ToolDefinition } from '@toolbox/plugin-sdk'
import type { DailyStats } from './types'
import { assertConsent, consentText, CONSENT_VERSION, hasConsent } from './auto/consent'
import { applyLimits, DEFAULT_LIMITS, emptyStats, HARD_LIMITS, localDate, usedOf, type AutoLimits } from './auto/limits'
import { DM_SEND_READY, type QueueItem, type QueueStatus } from './auto/queue'
import { averageSimilarity, riskIndex, type RiskIndex } from './auto/risk'
import { AutoRunner, type AutoDeps, type RunnerPhase } from './auto/runner'
import { AutoStore, type AutoSettings, type AutoSource } from './auto/store'

/**
 * C 档浏览器托管工具 leads.auto.*。
 * 接线：browser/host.ts 的 setBrowserHost 里调用 setAutoDeps（host 置空时传 undefined）。
 */
type Deps = Omit<AutoDeps, 'profile'> & Partial<Pick<AutoDeps, 'profile'>>
let deps: Deps | undefined
let state: { dir: string; store: AutoStore; runner: AutoRunner } | undefined
let lastCtx: PluginContext | undefined
let dmSendReady: boolean | undefined

/** 测试用：覆盖私信发送开关，undefined 恢复默认 */
export function setDmSendReady(v: boolean | undefined) { dmSendReady = v }

export function setAutoDeps(d: Deps | undefined) {
  deps = d
  if (!d) state?.runner.pause('内置浏览器已关闭')
}

function getDeps(): AutoDeps {
  if (!deps) throw new Error('请先打开内置浏览器')
  const ctx = lastCtx
  const d = deps
  const industry = () => String(ctx?.settings.industry ?? '')
  // B 的画像（leads-browser.json）行业留空时，按分工文档回落到设置里的 industry
  const profile = d.profile
    ? async () => { const p = await d.profile!(); return p.industry ? p : { ...p, industry: industry() } }
    : () => ({ industry: industry(), keywords: state?.store.settings.keyword ? [state.store.settings.keyword] : [] })
  return { ...d, profile }
}

async function ensure(ctx: PluginContext) {
  lastCtx = ctx
  if (state?.dir !== ctx.dataDir) {
    const store = new AutoStore(join(ctx.dataDir, 'leads-auto.json'))
    await store.load()
    store.prune()
    state?.runner.pause('数据目录已切换')
    state = { dir: ctx.dataDir, store, runner: new AutoRunner({ store, deps: getDeps, ctx: () => lastCtx!, dmSendReady: () => dmSendReady ?? DM_SEND_READY }) }
  }
  return state
}

/** 风险确认之后才能用的工具 */
async function guarded(ctx: PluginContext) {
  const s = await ensure(ctx)
  assertConsent(s.store.consent)
  return s
}

export interface AutoStatus {
  consent: ReturnType<typeof consentText> & { accepted: boolean; at?: number }
  browserReady: boolean
  /** 私信能否发送；false 时私信只起草不能确认 */
  dmSendReady: boolean
  running: boolean
  browsing: boolean
  phase: RunnerPhase
  paused: boolean
  pauseReason?: string
  pausedAt?: number
  activity: string
  browsed: number
  failStreak: number
  lastError?: string
  settings: AutoSettings
  limits: AutoLimits
  defaults: AutoLimits
  hard: AutoLimits
  today: DailyStats
  used: AutoLimits
  risk: RiskIndex
  counts: Record<QueueStatus, number>
}

async function status(ctx: PluginContext): Promise<AutoStatus> {
  const { store, runner } = await ensure(ctx)
  let today = emptyStats(localDate(Date.now()))
  let browserReady = false
  if (deps) {
    try { today = await deps.daily.today() } catch {}
    try { browserReady = deps.host.isOpen() } catch {}
  }
  const q = runner.queue
  q.refresh()
  const counts = { pending: 0, confirmed: 0, sending: 0, sent: 0, failed: 0 }
  for (const i of store.queue) counts[i.status]++
  const texts = [...store.sentToday().map((s) => s.text), ...q.active().map((i) => i.text)]
  return {
    consent: { ...consentText(), accepted: hasConsent(store.consent), at: store.consent?.at },
    browserReady,
    dmSendReady: runner.dmSendReady,
    running: runner.running, browsing: runner.browsing, phase: runner.phase, paused: runner.paused, pauseReason: runner.pauseReason, pausedAt: runner.pausedAt,
    activity: runner.activity, browsed: runner.browsed, failStreak: runner.failStreak, lastError: runner.lastError,
    settings: store.settings, limits: store.limits, defaults: DEFAULT_LIMITS, hard: HARD_LIMITS,
    today, used: usedOf(today), risk: riskIndex(today, averageSimilarity(texts)), counts,
  }
}

const num = (v: unknown, min: number, max: number, label: string) => {
  const n = Number(v)
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label}应在 ${min}-${max} 之间`)
  return n
}

type StartInput = { source?: AutoSource; keyword?: string; minScore?: number; sameCityOnly?: boolean; dwellSeconds?: number; gapSeconds?: number; maxVideos?: number; includeInbox?: boolean }

export const autoTools: ToolDefinition[] = [
  defineTool<{ accept: boolean }, AutoStatus>({
    name: 'leads.auto.consent',
    description: '记录或撤销用户对浏览器托管风险说明的确认。只能在用户本人在界面上勾选「我已了解」后调用，不能代替用户确认。',
    parameters: { type: 'object', properties: { accept: { type: 'boolean' } }, required: ['accept'] },
    async run(i, ctx) {
      const { store, runner } = await ensure(ctx)
      if (i.accept) store.consent = { version: CONSENT_VERSION, at: Date.now() }
      else { store.consent = undefined; runner.pause('已撤销风险确认') }
      await store.save()
      return status(ctx)
    },
  }),
  defineTool<Record<string, never>, AutoStatus>({
    name: 'leads.auto.status',
    description: '浏览器托管的运行状态、暂停原因、今日计数 / 上限、风险指数、队列数量和风险说明',
    parameters: { type: 'object', properties: {} },
    run: (_i, ctx) => status(ctx),
  }),
  defineTool<StartInput, AutoStatus>({
    name: 'leads.auto.start',
    description: '开始托管：在内置浏览器里按固定节奏浏览推荐流或关键词搜索结果，识别相关视频并起草评论 / 回复 / 私信放进待发队列（不会发送）',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['feed', 'search'], description: 'feed=推荐流 search=关键词搜索' },
        keyword: { type: 'string' },
        minScore: { type: 'number', description: '视频相关度门槛 0-100' },
        sameCityOnly: { type: 'boolean', description: '只处理同城视频' },
        dwellSeconds: { type: 'number', description: '每个视频停留秒数，3-120' },
        gapSeconds: { type: 'number', description: '两条发送之间的固定间隔秒数，30-600' },
        maxVideos: { type: 'number', description: '本轮最多浏览视频数，1-100' },
        includeInbox: { type: 'boolean', description: '先查看互动收件箱，为互动过的人起草私信' },
      },
    },
    async run(i, ctx) {
      const { store, runner } = await guarded(ctx)
      getDeps()
      const s: Partial<AutoSettings> = {}
      if (i.source !== undefined) { if (i.source !== 'feed' && i.source !== 'search') throw new Error('来源无效'); s.source = i.source }
      if (i.keyword !== undefined) s.keyword = String(i.keyword).trim().slice(0, 50) || undefined
      if (i.minScore !== undefined) s.minScore = num(i.minScore, 0, 100, '相关度门槛')
      if (i.sameCityOnly !== undefined) s.sameCityOnly = !!i.sameCityOnly
      if (i.dwellSeconds !== undefined) s.dwellMs = num(i.dwellSeconds, 3, 120, '停留秒数') * 1000
      if (i.gapSeconds !== undefined) s.gapMs = num(i.gapSeconds, 30, 600, '发送间隔') * 1000
      if (i.maxVideos !== undefined) s.maxVideos = Math.round(num(i.maxVideos, 1, 100, '浏览视频数'))
      if (i.includeInbox !== undefined) s.includeInbox = !!i.includeInbox
      runner.start(s)
      await store.save()
      return status(ctx)
    },
  }),
  defineTool<Record<string, never>, AutoStatus>({
    name: 'leads.auto.pause',
    description: '暂停浏览器托管（浏览和发送都停）',
    parameters: { type: 'object', properties: {} },
    async run(_i, ctx) {
      (await guarded(ctx)).runner.pause()
      return status(ctx)
    },
  }),
  defineTool<Record<string, never>, AutoStatus>({
    name: 'leads.auto.resume',
    description: '继续浏览器托管（验证码、登录等问题需用户先在内置浏览器里处理好）',
    parameters: { type: 'object', properties: {} },
    async run(_i, ctx) {
      const { runner } = await guarded(ctx)
      getDeps()
      runner.resume()
      return status(ctx)
    },
  }),
  defineTool<{ status?: QueueStatus }, { items: QueueItem[] }>({
    name: 'leads.auto.queue',
    description: '列出待发队列（含联系方式 / 相似度标记）',
    parameters: { type: 'object', properties: { status: { type: 'string', enum: ['pending', 'confirmed', 'sending', 'sent', 'failed'] } } },
    async run(i, ctx) {
      const { store, runner } = await guarded(ctx)
      runner.queue.refresh()
      return { items: store.queue.filter((q) => !i.status || q.status === i.status).sort((a, b) => b.createdAt - a.createdAt) }
    },
  }),
  defineTool<{ id: string; text: string }, { item: QueueItem }>({
    name: 'leads.auto.updateItem',
    description: '修改待发队列里一条的内容（改后需重新确认）',
    parameters: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] },
    async run(i, ctx) {
      const { store, runner } = await guarded(ctx)
      const item = runner.queue.update(i.id, i.text)
      await store.save()
      return { item }
    },
  }),
  defineTool<{ id: string }, { ok: boolean }>({
    name: 'leads.auto.removeItem',
    description: '从待发队列删除一条',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    async run(i, ctx) {
      const { store, runner } = await guarded(ctx)
      runner.queue.remove(i.id)
      await store.save()
      return { ok: true }
    },
  }),
  defineTool<{ ids?: string[]; all?: boolean }, { confirmed: string[]; skipped: { id: string; reason: string }[] }>({
    name: 'leads.auto.confirm',
    // 对外发送：办公室里先等老板审批
    requiresApproval: true,
    description: '确认发送待发队列中的条目（单条或全选），确认后按固定间隔逐条在内置浏览器里填入并发送。必须先把这些内容逐条展示给用户并得到用户明确确认后才能调用。',
    parameters: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, all: { type: 'boolean' } } },
    async run(i, ctx) {
      const { store, runner } = await guarded(ctx)
      if (!i.all && !i.ids?.length) throw new Error('请选择要确认的条目')
      const r = runner.queue.confirm(i.all ? 'all' : i.ids!)
      await store.save()
      if (r.confirmed.length && deps) runner.kick()
      return r
    },
  }),
  defineTool<Partial<AutoLimits>, { limits: AutoLimits; defaults: AutoLimits; hard: AutoLimits }>({
    name: 'leads.auto.limits',
    description: '查看或修改每日上限（评论含回复 / 私信），不能超过硬上限',
    parameters: { type: 'object', properties: { comment: { type: 'number' }, dm: { type: 'number' } } },
    async run(i, ctx) {
      const { store } = await guarded(ctx)
      store.limits = applyLimits(store.limits, i)
      await store.save()
      return { limits: store.limits, defaults: DEFAULT_LIMITS, hard: HARD_LIMITS }
    },
  }),
]
