import { definePlugin, defineTool } from '@toolbox/plugin-sdk'
import { KnowledgeBase } from './kb'

export { KnowledgeBase }

/**
 * AI 自动客服：知识库检索（RAG）+ 大模型回答 + 转人工规则。
 * 渠道消息（抖音企业号私信、企业微信）由 server 收 Webhook 后推送给桌面端。
 */
let kb: KnowledgeBase
const HANDOFF = /人工|投诉|退款|律师/

export default definePlugin({
  id: 'service',
  name: 'AI 自动客服',
  version: '0.1.0',
  async setup(ctx) {
    kb = new KnowledgeBase(`${ctx.dataDir}/kb.json`)
    await kb.load()
  },
  tools: [
    defineTool<{ title: string; text: string }, { chunks: number }>({
      name: 'service.addKnowledge',
      description: '向客服知识库添加资料（产品介绍、价格、FAQ 等）',
      parameters: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } }, required: ['title', 'text'] },
      async run(i) {
        return { chunks: await kb.add(i.title, i.text) }
      },
    }),
    defineTool<{ question: string; persona?: string }, { answer: string; handoff: boolean; sources: string[] }>({
      name: 'service.reply',
      description: '根据知识库回答客户问题，必要时建议转人工',
      parameters: { type: 'object', properties: { question: { type: 'string' }, persona: { type: 'string' } }, required: ['question'] },
      async run(i, ctx) {
        if (HANDOFF.test(i.question)) return { answer: '已为您转接人工客服，请稍候～', handoff: true, sources: [] }
        const hits = kb.search(i.question, 4)
        const context = hits.map((h, n) => `[${n + 1}] ${h.title}\n${h.text}`).join('\n\n')
        const res = await ctx.cloud('/v1/llm/chat', {
          model: 'deepseek-chat',
          messages: [
            { role: 'system', content: `${i.persona ?? '你是热情专业的客服'}。只根据资料回答，资料没有的就说会让同事确认，回答不超过80字。\n\n资料：\n${context}` },
            { role: 'user', content: i.question },
          ],
        })
        return { answer: res.choices[0].message.content, handoff: hits.length === 0, sources: hits.map((h) => h.title) }
      },
    }),
  ],
})
