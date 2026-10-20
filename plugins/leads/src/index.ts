import { definePlugin, defineTool } from '@toolbox/plugin-sdk'
import { LeadStore, type Lead } from './store'
import { scoreIntent } from './intent'

export { LeadStore, scoreIntent }

/**
 * 抖音获客插件（官方接口）：
 * 用户在“抖音开放平台”授权自己的企业号 → server 接收评论 / 私信 Webhook →
 * 桌面端拉取新互动 → 意向打分（规则 + AI）→ 线索看板 → AI 起草回复，人工确认后经官方接口发送。
 */
let store: LeadStore

export default definePlugin({
  id: 'leads',
  name: '抖音获客',
  version: '0.1.0',
  async setup(ctx) {
    store = new LeadStore(`${ctx.dataDir}/leads.json`)
    await store.load()
  },
  tools: [
    defineTool<{ minScore?: number }, { added: number; leads: Lead[] }>({
      name: 'leads.sync',
      description: '同步已授权抖音账号的新评论和私信，并打分生成客户线索',
      parameters: { type: 'object', properties: { minScore: { type: 'number', default: 60 } } },
      async run(i, ctx) {
        const { events } = await ctx.cloud('/v1/douyin/events', { since: store.cursor })
        let added = 0
        for (const e of events as any[]) {
          const { score, reason } = await scoreIntent(e.text, ctx.settings.industry ?? '', ctx)
          if (score >= (i.minScore ?? 60)) {
            store.upsert({ id: e.id, kind: e.kind, user: e.user, openId: e.open_id, text: e.text, itemId: e.item_id, score, reason, status: 'new', time: e.time })
            added++
          }
          store.cursor = Math.max(store.cursor, e.time)
        }
        await store.save()
        return { added, leads: store.list() }
      },
    }),
    defineTool<{ leadId: string }, { draft: string }>({
      name: 'leads.draftReply',
      description: '为某条线索用 AI 起草一条回复（结合客服知识库人设）',
      parameters: { type: 'object', properties: { leadId: { type: 'string' } }, required: ['leadId'] },
      async run(i, ctx) {
        const lead = store.get(i.leadId)
        if (!lead) throw new Error('线索不存在')
        const res = await ctx.cloud('/v1/llm/chat', {
          model: 'deepseek-chat',
          messages: [
            { role: 'system', content: '你是品牌官方账号运营，语气真诚自然，不夸大，30字以内，引导对方私信咨询。' },
            { role: 'user', content: `客户${lead.kind === 'comment' ? '评论' : '私信'}：${lead.text}` },
          ],
        })
        return { draft: res.choices[0].message.content }
      },
    }),
    defineTool<{ leadId: string; text: string }, { ok: boolean }>({
      name: 'leads.sendReply',
      description: '通过抖音官方接口发送回复（需用户确认）',
      parameters: { type: 'object', properties: { leadId: { type: 'string' }, text: { type: 'string' } }, required: ['leadId', 'text'] },
      async run(i, ctx) {
        const lead = store.get(i.leadId)
        if (!lead) throw new Error('线索不存在')
        await ctx.cloud(`/v1/douyin/${lead.kind === 'comment' ? 'comment-reply' : 'message-send'}`, { lead, text: i.text })
        lead.status = 'replied'
        await store.save()
        return { ok: true }
      },
    }),
  ],
})
