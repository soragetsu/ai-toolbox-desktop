import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { definePlugin, defineTool, type PluginContext } from '@toolbox/plugin-sdk'
import { LEAD_STATUSES, LeadStore, leadsToCsv, type KeywordTask, type Lead, type LeadStatus, type ScanResult } from './store'
import { scoreIntent } from './intent'
import { BROWSER_LEAD_NO_API, draftReply, runKeywordScan, sendReply } from './keyword'
import { assistTools } from './browser/tools-assist'
import { initDaily } from './browser/daily'
import { refreshBrowserRules } from './browser/rules'
import { autoTools } from './browser/tools-auto'

export { LeadStore, scoreIntent, leadsToCsv, runKeywordScan }
export type { Lead, LeadStatus, KeywordTask, ScanResult }
export { setBrowserHost } from './browser/host'
export { getBrowserRules } from './browser/rules'
export type { ActionResult, BrowserHost, CapturedData, DraftTarget, NavigateTo, PageSnapshot } from './browser/types'

export interface DouyinAccount { openId: string; nickname: string | null; avatar: string | null; status: 'active' | 'expired' | 'revoked'; scope: string | null; expiresAt: number; createdAt: number }

/**
 * 抖音获客插件（仅官方接口）：
 * 用户在“抖音开放平台”授权自己的企业号 → server 接收评论 / 私信 Webhook →
 * 桌面端拉取新互动 → 意向打分（规则 + AI）→ 线索看板 → AI 起草回复，人工确认后经官方接口发送。
 * 关键词获客：输入产品关键词 → 官方关键词视频搜索 → 同类视频评论区找购买意向 → 自动回复引导私信（服务端限频）。
 */
let store: LeadStore
let patrolTimer: ReturnType<typeof setInterval> | undefined
const running = new Set<string>()

/** 运行一个关键词任务（同一关键词不并发），结果记在任务上 */
async function scan(task: KeywordTask, ctx: PluginContext) {
  if (running.has(task.id)) throw new Error(`「${task.keyword}」正在搜索中`)
  running.add(task.id)
  try {
    const result = await runKeywordScan(store, task, ctx)
    Object.assign(task, { lastRunAt: Date.now(), lastResult: result, lastError: undefined })
    return result
  } catch (e: any) {
    Object.assign(task, { lastRunAt: Date.now(), lastError: String(e?.message ?? e) })
    throw e
  } finally {
    running.delete(task.id)
    await store.save()
  }
}

type KeywordInput = { keyword: string; autoReply?: boolean; minScore?: number; patrol?: boolean; openId?: string }
const keywordProps = {
  keyword: { type: 'string', description: '自己产品的关键词，如“扫地机器人”' },
  autoReply: { type: 'boolean', description: '是否对高意向评论自动回复，默认 false' },
  minScore: { type: 'number', description: '自动回复的意向分门槛，默认 70' },
  patrol: { type: 'boolean', description: '是否定时自动巡检该关键词' },
  openId: { type: 'string', description: '用哪个已授权抖音账号，默认第一个' },
}

/** 按关键词新增 / 更新任务，只覆盖传入的字段 */
function upsertKeyword(i: KeywordInput): KeywordTask {
  const keyword = String(i.keyword ?? '').trim()
  if (!keyword || keyword.length > 50) throw new Error('关键词应为 1-50 个字')
  let task = store.keywords.find((t) => t.keyword === keyword)
  if (!task) {
    task = { id: `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, keyword, autoReply: false, minScore: 70, patrol: false, createdAt: Date.now() }
    store.keywords.unshift(task)
  }
  if (i.autoReply !== undefined) task.autoReply = !!i.autoReply
  if (i.patrol !== undefined) task.patrol = !!i.patrol
  if (i.minScore !== undefined) task.minScore = Math.max(0, Math.min(100, Number(i.minScore) || 0))
  if (i.openId !== undefined) task.openId = i.openId || undefined
  return task
}

const statusSchema = { type: 'string', enum: LEAD_STATUSES, description: 'new=新线索 replied=已回复 won=成交 lost=无效' }

export default definePlugin({
  id: 'leads',
  name: '抖音获客',
  version: '0.2.0',
  async setup(ctx) {
    store = new LeadStore(`${ctx.dataDir}/leads.json`)
    await store.load()
    await initDaily(ctx.dataDir)
    void refreshBrowserRules(ctx)
    // 定时巡检：应用打开期间，开启巡检的关键词每隔 leads.patrolMinutes（默认 60）分钟自动搜索一次
    patrolTimer = setInterval(() => {
      const every = Math.max(10, Number(ctx.settings['leads.patrolMinutes']) || 60) * 60_000
      for (const t of store.keywords) {
        if (t.patrol && Date.now() - (t.lastRunAt ?? 0) >= every && !running.has(t.id)) scan(t, ctx).catch((e) => ctx.log('关键词巡检失败', t.keyword, e?.message ?? e))
      }
    }, 60_000)
    patrolTimer.unref?.()
  },
  dispose() { clearInterval(patrolTimer) },
  tools: [
    defineTool<Record<string, never>, { accounts: DouyinAccount[] }>({
      name: 'leads.accounts',
      description: '列出已授权的抖音企业号',
      parameters: { type: 'object', properties: {} },
      run: (_i, ctx) => ctx.cloud('/v1/douyin/accounts', {}),
    }),
    defineTool<Record<string, never>, { url: string }>({
      name: 'leads.authorize',
      description: '生成抖音开放平台授权链接（需用户在浏览器中扫码授权自己的企业号）',
      parameters: { type: 'object', properties: {} },
      run: (_i, ctx) => ctx.cloud('/v1/douyin/oauth/url', {}),
    }),
    defineTool<{ openId: string }, { ok: boolean }>({
      name: 'leads.unbindAccount',
      description: '解绑一个已授权的抖音账号',
      parameters: { type: 'object', properties: { openId: { type: 'string' } }, required: ['openId'] },
      run: (i, ctx) => ctx.cloud('/v1/douyin/accounts/remove', { openId: i.openId }),
    }),
    defineTool<{ minScore?: number }, { added: number; leads: Lead[] }>({
      name: 'leads.sync',
      description: '同步已授权抖音账号的新评论和私信，并做意向打分生成客户线索',
      parameters: { type: 'object', properties: { minScore: { type: 'number', default: 0, description: '只返回不低于该意向分的线索' } } },
      async run(i, ctx) {
        let added = 0
        for (let page = 0; page < 20; page++) {
          const r = await ctx.cloud('/v1/douyin/events', { cursor: store.cursor, limit: 200 })
          for (const e of r.events as any[]) {
            if (!store.get(e.id)) {
              const { score, reason } = await scoreIntent(e.text, ctx.settings.industry ?? '', ctx)
              if (store.insert({
                id: e.id, kind: e.kind, user: e.user || '抖音用户', avatar: e.avatar, openId: e.open_id, accountOpenId: e.account_open_id, text: e.text,
                itemId: e.item_id, score, reason, status: e.replied ? 'replied' : 'new', time: e.time, replyText: e.reply_text ?? undefined,
              })) added++
            }
          }
          store.cursor = Math.max(store.cursor, Number(r.cursor) || 0)
          await store.save()
          if ((r.events as any[]).length < 200) break
        }
        return { added, leads: store.list({ minScore: i.minScore }) }
      },
    }),
    defineTool<{ minScore?: number; status?: LeadStatus }, { leads: Lead[] }>({
      name: 'leads.list',
      description: '列出本地线索，可按意向分和状态筛选',
      parameters: { type: 'object', properties: { minScore: { type: 'number' }, status: statusSchema } },
      run: async (i) => ({ leads: store.list(i) }),
    }),
    defineTool<{ leadId: string; status: LeadStatus }, { lead: Lead }>({
      name: 'leads.setStatus',
      description: '修改线索状态（看板拖动）',
      parameters: { type: 'object', properties: { leadId: { type: 'string' }, status: statusSchema }, required: ['leadId', 'status'] },
      async run(i) {
        if (!LEAD_STATUSES.includes(i.status)) throw new Error('状态无效')
        const lead = store.patch(i.leadId, { status: i.status })
        await store.save()
        return { lead }
      },
    }),
    defineTool<{ leadId: string }, { draft: string }>({
      name: 'leads.draftReply',
      description: '为某条线索用 AI 起草一条回复（只起草，不发送）',
      parameters: { type: 'object', properties: { leadId: { type: 'string' } }, required: ['leadId'] },
      async run(i, ctx) {
        const lead = store.get(i.leadId)
        if (!lead) throw new Error('线索不存在')
        const draft = await draftReply(lead, ctx)
        store.patch(lead.id, { draft })
        await store.save()
        return { draft }
      },
    }),
    defineTool<{ leadId: string; text: string }, { ok: boolean; lead: Lead }>({
      name: 'leads.sendReply',
      // 对外发送：办公室里先等老板审批
      requiresApproval: true,
      description: '通过抖音官方接口发送回复。必须先把回复内容展示给用户并得到明确确认后才能调用。',
      parameters: { type: 'object', properties: { leadId: { type: 'string' }, text: { type: 'string' } }, required: ['leadId', 'text'] },
      async run(i, ctx) {
        const lead = store.get(i.leadId)
        if (!lead) throw new Error('线索不存在')
        if (lead.kind === 'browser') throw new Error(BROWSER_LEAD_NO_API)
        const text = i.text.trim()
        if (!text) throw new Error('回复内容不能为空')
        const r = await sendReply(lead, text, ctx)
        const updated = store.patch(lead.id, { status: lead.status === 'new' ? 'replied' : lead.status, replyText: text, repliedAt: r.repliedAt ?? Date.now(), draft: undefined })
        await store.save()
        return { ok: true, lead: updated }
      },
    }),
    defineTool<Record<string, never>, { keywords: KeywordTask[] }>({
      name: 'leads.keywords',
      description: '列出关键词获客任务及上次搜索结果',
      parameters: { type: 'object', properties: {} },
      run: async () => ({ keywords: store.keywords }),
    }),
    defineTool<KeywordInput, { task: KeywordTask }>({
      name: 'leads.saveKeyword',
      description: '新增或修改关键词获客任务（不立即搜索）',
      parameters: { type: 'object', properties: keywordProps, required: ['keyword'] },
      async run(i) {
        const task = upsertKeyword(i)
        await store.save()
        return { task }
      },
    }),
    defineTool<{ id: string }, { ok: boolean }>({
      name: 'leads.removeKeyword',
      description: '删除关键词获客任务（已获取的线索保留）',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      async run(i) {
        const n = store.keywords.length
        store.keywords = store.keywords.filter((t) => t.id !== i.id)
        await store.save()
        return { ok: store.keywords.length < n }
      },
    }),
    defineTool<KeywordInput, { task: KeywordTask; result: ScanResult; leads: Lead[] }>({
      name: 'leads.keywordScan',
      description: '按产品关键词（如“扫地机器人”）用抖音官方关键词视频搜索找同类视频，从评论区识别有购买意向的用户生成线索；开启 autoReply 时对意向分达标的评论自动公开回复、引导对方私信（开启自动回复前须征得用户同意）',
      parameters: { type: 'object', properties: keywordProps, required: ['keyword'] },
      async run(i, ctx) {
        const task = upsertKeyword(i)
        await store.save()
        const result = await scan(task, ctx)
        return { task, result, leads: store.list() }
      },
    }),
    defineTool<{ minScore?: number; status?: LeadStatus }, { path: string; count: number; csv: string }>({
      name: 'leads.exportCsv',
      description: '把线索导出为 CSV 文件',
      parameters: { type: 'object', properties: { minScore: { type: 'number' }, status: statusSchema } },
      async run(i, ctx) {
        const leads = store.list(i)
        const csv = leadsToCsv(leads)
        const dir = join(ctx.dataDir, 'exports')
        await mkdir(dir, { recursive: true })
        const path = join(dir, `leads-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.csv`)
        await writeFile(path, csv, 'utf8')
        return { path, count: leads.length, csv }
      },
    }),
    ...assistTools(() => store),
    ...autoTools,
  ],
})
