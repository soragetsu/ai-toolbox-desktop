import { definePlugin, defineTool, type PluginContext } from '@toolbox/plugin-sdk'
import { join } from 'node:path'
import { KnowledgeBase, tokens, type KbDocSummary, type KbHit } from './kb'
import { parseFile, SUPPORTED_EXT } from './parse'
import { ConfigStore, matchHandoff, type ServiceConfig } from './config'
import { ChannelManager, DouyinChannel, LocalMockChannel, WecomChannel, type ChannelStatus, type Conversation, type ReplyResult } from './channels'

export { KnowledgeBase, splitChunks, tokens } from './kb'
export { parseFile, decodeText, stripMarkdown, SUPPORTED_EXT } from './parse'
export { DEFAULT_CONFIG, normalizeConfig, matchHandoff } from './config'
export * from './channels'
export type { KbDoc, KbDocSummary, KbHit } from './kb'
export type { ServiceConfig } from './config'

/**
 * AI 自动客服：本地知识库检索（RAG）+ 大模型回答 + 转人工规则 + 渠道会话管理。
 * 渠道消息（抖音企业号私信、企业微信）由 server 收 Webhook 后推送给桌面端，见 channels.ts。
 */
let kb: KnowledgeBase
let cfg: ConfigStore
let manager: ChannelManager
let local: LocalMockChannel
let pluginCtx: PluginContext

type History = { role: 'user' | 'assistant'; content: string }[]
export interface ReplyOutput extends ReplyResult {
  hits: KbHit[]
  /** 回答来源：llm 大模型 / local 本地摘录（大模型不可用时）/ keyword 命中转人工关键词 / nohit 无资料 */
  mode: 'llm' | 'local' | 'keyword' | 'nohit'
  reason?: string
  /** mode 为 llm 时实际使用的提供方与模型 */
  model?: string
}

const HANDOFF_MARK = /[【\[]\s*转人工\s*[】\]]/

/** 云端不可用时的兜底：从命中段落里挑与问题最相关的句子 */
export function localAnswer(question: string, hits: KbHit[], maxChars: number): string {
  const qt = new Set(tokens(question))
  const sentences = hits.slice(0, 2).flatMap((h, hi) =>
    h.text.split(/(?<=[。！？!?；;\n])/).map((s) => s.trim()).filter((s) => s.length > 1)
      .map((s, si) => ({ s, score: tokens(s).filter((t) => qt.has(t)).length - hi * 0.5 - si * 0.01 })),
  )
  const picked: string[] = []
  let len = 0
  for (const { s } of sentences.filter((x) => x.score > 0).sort((a, b) => b.score - a.score)) {
    if (len && len + s.length > maxChars) break
    picked.push(s.length > maxChars ? `${s.slice(0, maxChars)}…` : s)
    len += s.length
  }
  const body = picked.length ? picked.join('') : `${hits[0].text.slice(0, maxChars)}${hits[0].text.length > maxChars ? '…' : ''}`
  return body.replace(/\n+/g, ' ')
}

async function reply(question: string, ctx: PluginContext, opts: { persona?: string; history?: History } = {}): Promise<ReplyOutput> {
  const c = cfg.config
  const q = question.trim()
  if (!q) throw new Error('问题不能为空')
  const kw = matchHandoff(q, c.handoffKeywords)
  if (kw) return { answer: c.handoffReply, handoff: true, sources: [], hits: [], mode: 'keyword', reason: `命中转人工关键词「${kw}」` }

  // 多轮：把上一句客户问题拼进检索词，处理「那它多少钱」这类追问
  const lastUser = [...(opts.history ?? [])].reverse().find((h) => h.role === 'user')?.content
  let hits = kb.search(q, 4)
  if (lastUser && (hits.length === 0 || q.length < 8)) {
    const more = kb.search(`${lastUser} ${q}`, 4)
    const seen = new Set(hits.map((h) => h.chunkId))
    hits = [...hits, ...more.filter((h) => !seen.has(h.chunkId))].slice(0, 4)
  }
  const sources = [...new Set(hits.map((h) => h.title))]
  if (!hits.length) return { answer: c.fallbackReply, handoff: true, sources: [], hits, mode: 'nohit', reason: '知识库中没有相关资料' }

  const context = hits.map((h, n) => `[${n + 1}] 《${h.title}》\n${h.text}`).join('\n\n')
  const system = `${opts.persona?.trim() || c.persona}。
请只根据下面的资料回答客户问题，回答不超过${c.maxChars}字，不要编造资料以外的价格、政策和承诺，不要提及「资料」二字。
如果资料无法回答该问题，回复「${c.fallbackReply}」并在末尾加上【转人工】。

资料：
${context}`
  const messages = [{ role: 'system' as const, content: system }, ...(opts.history ?? []).slice(-8), { role: 'user' as const, content: q }]
  // 宿主提供 ctx.llm 时使用设置页为「智能客服」选择的模型（官方云端或自定义提供方），否则走云端中转
  const label = ctx.llm ? '大模型' : '云端'
  try {
    let answer: string
    let model: string | undefined
    if (ctx.llm) {
      const r = await ctx.llm('service', { messages, temperature: 0.3 })
      answer = r.content
      model = `${r.provider} · ${r.model}`
    } else {
      const res = await ctx.cloud('/v1/llm/chat', { model: 'deepseek-chat', temperature: 0.3, messages })
      answer = String(res?.choices?.[0]?.message?.content ?? '')
    }
    answer = answer.trim()
    if (!answer) throw new Error('模型返回为空')
    const handoff = HANDOFF_MARK.test(answer)
    answer = answer.replace(HANDOFF_MARK, '').trim() || c.fallbackReply
    return { answer, handoff, sources, hits, mode: 'llm', ...(model ? { model } : {}) }
  } catch (e) {
    ctx.log(`[service] ${label}回答失败，使用本地摘录：`, (e as Error)?.message ?? e)
    return { answer: localAnswer(q, hits, c.maxChars), handoff: false, sources, hits, mode: 'local', reason: `${label}不可用（${(e as Error)?.message ?? e}），已用资料原文摘录回答` }
  }
}

const str = { type: 'string' }

export default definePlugin({
  id: 'service',
  name: 'AI 自动客服',
  version: '0.2.0',
  async setup(ctx) {
    pluginCtx = ctx
    kb = new KnowledgeBase(join(ctx.dataDir, 'kb.json'))
    cfg = new ConfigStore(join(ctx.dataDir, 'service-config.json'))
    await Promise.all([kb.load(), cfg.load()])
    manager = new ChannelManager(join(ctx.dataDir, 'service-conversations.json'), (q, history) => reply(q, pluginCtx, { history }), {
      autoReply: () => cfg.config.autoReply,
      welcome: () => cfg.config.welcome,
      log: (...a) => ctx.log('[service]', ...a),
    })
    await manager.load()
    local = new LocalMockChannel()
    const settings = () => pluginCtx.settings ?? {}
    for (const ch of [local, new DouyinChannel(settings), new WecomChannel(settings)]) await manager.add(ch)
  },
  async dispose() {
    await manager?.stop()
  },
  tools: [
    defineTool<{ title: string; text: string }, KbDocSummary & { chunks: number }>({
      name: 'service.addKnowledge',
      description: '向客服知识库添加一段资料（产品介绍、价格、FAQ 等纯文本）',
      parameters: { type: 'object', properties: { title: str, text: str }, required: ['title', 'text'] },
      async run(i) {
        return kb.add(i.title, i.text, { source: 'manual', type: 'text' })
      },
    }),
    defineTool<{ path?: string; paths?: string[] }, { imported: KbDocSummary[]; failed: { path: string; error: string }[] }>({
      name: 'service.importFile',
      description: `从本地文件导入客服资料，支持 ${SUPPORTED_EXT.join(' / ')}；同一文件再次导入会覆盖旧版本`,
      parameters: { type: 'object', properties: { path: str, paths: { type: 'array', items: str } } },
      async run(i) {
        const paths = [...new Set([...(i.paths ?? []), ...(i.path ? [i.path] : [])])]
        if (!paths.length) throw new Error('请提供要导入的文件路径')
        const imported: KbDocSummary[] = []
        const failed: { path: string; error: string }[] = []
        for (const p of paths) {
          try {
            const d = await parseFile(p)
            imported.push(await kb.add(d.title, d.text, { source: d.source, type: d.type }))
          } catch (e) {
            failed.push({ path: p, error: (e as Error)?.message ?? String(e) })
          }
        }
        return { imported, failed }
      },
    }),
    defineTool<Record<string, never>, { docs: KbDocSummary[]; total: number; chunks: number }>({
      name: 'service.listKnowledge',
      description: '列出客服知识库中的资料',
      parameters: { type: 'object', properties: {} },
      async run() {
        const docs = kb.list()
        return { docs, total: docs.length, chunks: docs.reduce((s, d) => s + d.chunks, 0) }
      },
    }),
    defineTool<{ id: string }, { id: string; title: string; source: string; chunks: string[] }>({
      name: 'service.getKnowledge',
      description: '查看某条资料的完整分块内容',
      parameters: { type: 'object', properties: { id: str }, required: ['id'] },
      async run(i) {
        const d = kb.get(i.id)
        if (!d) throw new Error('资料不存在或已删除')
        return { id: d.id, title: d.title, source: d.source, chunks: d.chunks.map((c) => c.text) }
      },
    }),
    defineTool<{ id?: string; ids?: string[]; all?: boolean }, { deleted: number }>({
      name: 'service.deleteKnowledge',
      description: '从知识库删除资料（按 id，或 all=true 清空）',
      parameters: { type: 'object', properties: { id: str, ids: { type: 'array', items: str }, all: { type: 'boolean' } } },
      async run(i) {
        if (i.all) { const n = kb.size; await kb.clear(); return { deleted: n } }
        return { deleted: await kb.remove([...(i.ids ?? []), ...(i.id ? [i.id] : [])]) }
      },
    }),
    defineTool<{ query: string; k?: number }, { hits: KbHit[] }>({
      name: 'service.search',
      description: '在客服知识库中检索与问题相关的资料片段，返回命中来源与得分',
      parameters: { type: 'object', properties: { query: str, k: { type: 'number' } }, required: ['query'] },
      async run(i) {
        return { hits: kb.search(i.query, Math.min(20, Math.max(1, i.k ?? 5))) }
      },
    }),
    defineTool<Record<string, never>, ServiceConfig>({
      name: 'service.getConfig',
      description: '读取客服配置（人设、欢迎语、转人工关键词等）',
      parameters: { type: 'object', properties: {} },
      async run() { return cfg.config },
    }),
    defineTool<Partial<ServiceConfig>, ServiceConfig>({
      name: 'service.saveConfig',
      description: '保存客服配置（只需传要修改的字段）',
      parameters: {
        type: 'object',
        properties: {
          persona: str, welcome: str, handoffReply: str, fallbackReply: str,
          handoffKeywords: { type: 'array', items: str }, autoReply: { type: 'boolean' }, maxChars: { type: 'number' },
        },
      },
      async run(i) { return cfg.save(i) },
    }),
    defineTool<{ question: string; persona?: string; history?: History }, ReplyOutput>({
      name: 'service.reply',
      description: '根据知识库回答客户问题，命中转人工关键词或资料不足时建议转人工',
      parameters: {
        type: 'object',
        properties: { question: str, persona: str, history: { type: 'array', items: { type: 'object', properties: { role: str, content: str } } } },
        required: ['question'],
      },
      async run(i, ctx) { return reply(i.question, ctx, { persona: i.persona, history: i.history }) },
    }),
    defineTool<Record<string, never>, { channels: ChannelStatus[] }>({
      name: 'service.channels',
      description: '查看客服渠道（本地测试、抖音企业号私信、企业微信）的接入状态',
      parameters: { type: 'object', properties: {} },
      async run() { return { channels: manager.status() } },
    }),
    defineTool<{ text: string; conversationId?: string; userName?: string }, { conversation: Conversation }>({
      name: 'service.simulateIncoming',
      description: '在本地测试渠道模拟一条客户消息，走完整的自动回复流程',
      parameters: { type: 'object', properties: { text: str, conversationId: str, userName: str }, required: ['text'] },
      async run(i) {
        if (!i.text?.trim()) throw new Error('消息不能为空')
        const conversationId = i.conversationId || 'test'
        await local.simulate({ conversationId, userId: conversationId, userName: i.userName || (manager.get(`local:${conversationId}`) ? undefined : '测试客户'), text: i.text.trim() })
        return { conversation: manager.markRead(`local:${conversationId}`) }
      },
    }),
    defineTool<{ id?: string; action?: 'read' | 'delete' | 'handoff' | 'resume' | 'reply'; text?: string }, any>({
      name: 'service.conversations',
      description: '查看客服会话列表；传 id 查看单个会话，action 可标记已读 / 删除 / 转人工 / 恢复自动回复 / 人工回复(text)',
      parameters: {
        type: 'object',
        properties: { id: str, action: { type: 'string', enum: ['read', 'delete', 'handoff', 'resume', 'reply'] }, text: str },
      },
      async run(i) {
        if (!i.id) return { conversations: manager.list() }
        switch (i.action) {
          case 'delete': return { deleted: manager.remove(i.id) }
          case 'handoff': return { conversation: manager.setHandoff(i.id, true) }
          case 'resume': return { conversation: manager.setHandoff(i.id, false) }
          case 'reply':
            if (!i.text?.trim()) throw new Error('回复内容不能为空')
            return { conversation: await manager.humanReply(i.id, i.text.trim()) }
          case 'read': return { conversation: manager.markRead(i.id) }
          default: {
            const c = manager.get(i.id)
            if (!c) throw new Error('会话不存在或已删除')
            return { conversation: c }
          }
        }
      },
    }),
  ],
})
