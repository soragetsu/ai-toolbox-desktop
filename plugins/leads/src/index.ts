import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { definePlugin, defineTool } from '@toolbox/plugin-sdk'
import { LEAD_STATUSES, LeadStore, leadsToCsv, type Lead, type LeadStatus } from './store'
import { scoreIntent } from './intent'

export { LeadStore, scoreIntent, leadsToCsv }
export type { Lead, LeadStatus }

export interface DouyinAccount { openId: string; nickname: string | null; avatar: string | null; status: 'active' | 'expired' | 'revoked'; scope: string | null; expiresAt: number; createdAt: number }

/**
 * 抖音获客插件（仅官方接口）：
 * 用户在“抖音开放平台”授权自己的企业号 → server 接收评论 / 私信 Webhook →
 * 桌面端拉取新互动 → 意向打分（规则 + AI）→ 线索看板 → AI 起草回复，人工确认后经官方接口发送。
 */
let store: LeadStore

const statusSchema = { type: 'string', enum: LEAD_STATUSES, description: 'new=新线索 replied=已回复 won=成交 lost=无效' }

export default definePlugin({
  id: 'leads',
  name: '抖音获客',
  version: '0.2.0',
  async setup(ctx) {
    store = new LeadStore(`${ctx.dataDir}/leads.json`)
    await store.load()
  },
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
        const rule = lead.kind === 'comment'
          ? '这是公开评论区回复：40 字以内，不留电话微信等联系方式，引导对方私信咨询。'
          : '这是私信回复：60 字以内，直接回应问题，可询问需求细节，不承诺无法确认的价格和效果。'
        const res = await ctx.cloud('/v1/llm/chat', {
          model: 'deepseek-chat',
          max_tokens: 200,
          messages: [
            { role: 'system', content: `你是品牌官方抖音账号的运营，语气真诚自然、不夸大、不违反广告法。${rule}只输出回复正文。` },
            { role: 'user', content: `${ctx.settings.industry ? `行业：${ctx.settings.industry}\n` : ''}客户${lead.kind === 'comment' ? '评论' : '私信'}：${lead.text}` },
          ],
        })
        const draft = String(res.choices?.[0]?.message?.content ?? '').trim()
        store.patch(lead.id, { draft })
        await store.save()
        return { draft }
      },
    }),
    defineTool<{ leadId: string; text: string }, { ok: boolean; lead: Lead }>({
      name: 'leads.sendReply',
      description: '通过抖音官方接口发送回复。必须先把回复内容展示给用户并得到明确确认后才能调用。',
      parameters: { type: 'object', properties: { leadId: { type: 'string' }, text: { type: 'string' } }, required: ['leadId', 'text'] },
      async run(i, ctx) {
        const lead = store.get(i.leadId)
        if (!lead) throw new Error('线索不存在')
        const text = i.text.trim()
        if (!text) throw new Error('回复内容不能为空')
        const r = await ctx.cloud('/v1/douyin/reply', { eventId: Number(lead.id), text })
        const updated = store.patch(lead.id, { status: lead.status === 'new' ? 'replied' : lead.status, replyText: text, repliedAt: r.repliedAt ?? Date.now(), draft: undefined })
        await store.save()
        return { ok: true, lead: updated }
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
  ],
})
