import type { PluginContext } from '@toolbox/plugin-sdk'
import { scoreIntent } from './intent'
import type { KeywordTask, Lead, LeadStore, ScanResult } from './store'

const REPLY_RULE: Record<Lead['kind'], string> = {
  comment: '这是公开评论区回复：40 字以内，不留电话微信等联系方式，引导对方私信咨询。',
  message: '这是私信回复：60 字以内，直接回应问题，可询问需求细节，不承诺无法确认的价格和效果。',
  search: '这是在别人视频评论区的公开回复：40 字以内，像真人一样自然回应对方的问题，不贬低视频作者和其他品牌，不留电话微信等联系方式，引导对方私信我们咨询。',
  browser: '这是浏览器识别到的互动：只起草，不通过官方接口发送；不要留电话微信等联系方式。',
}
const SOURCE: Record<Lead['kind'], string> = { comment: '评论', message: '私信', search: '在同类视频下的评论', browser: '浏览器互动' }

/** AI 起草回复（只起草，不发送） */
export async function draftReply(lead: Lead, ctx: PluginContext): Promise<string> {
  const res = await ctx.cloud('/v1/llm/chat', {
    model: 'deepseek-chat',
    max_tokens: 200,
    messages: [
      { role: 'system', content: `你是品牌官方抖音账号的运营，语气真诚自然、不夸大、不违反广告法。${REPLY_RULE[lead.kind]}只输出回复正文。` },
      {
        role: 'user',
        content: `${ctx.settings.industry ? `行业：${ctx.settings.industry}\n` : ''}${lead.keyword ? `我们的产品：${lead.keyword}\n` : ''}${lead.videoTitle ? `视频标题：${lead.videoTitle}\n` : ''}客户${SOURCE[lead.kind]}：${lead.text}`,
      },
    ],
  })
  return String(res.choices?.[0]?.message?.content ?? '').trim().replace(/^["“]|["”]$/g, '')
}

export const BROWSER_LEAD_NO_API = '浏览器互动线索不能经官方接口发送，请在 B 档内置浏览器里填入后手动发送'

/** 经官方接口发送：自己账号的评论 / 私信按事件 ID，关键词评论按服务端评论 ID */
export async function sendReply(lead: Lead, text: string, ctx: PluginContext): Promise<{ repliedAt?: number }> {
  if (lead.kind === 'browser') throw new Error(BROWSER_LEAD_NO_API)
  return lead.kind === 'search'
    ? ctx.cloud('/v1/douyin/search/reply', { id: Number(lead.searchId), text })
    : ctx.cloud('/v1/douyin/reply', { eventId: Number(lead.id), text })
}

const cloudStatus = (e: unknown) => Number(String((e as any)?.message ?? e).match(/云端错误 (\d{3})/)?.[1] ?? 0)
const errText = (e: unknown) => {
  const m = String((e as any)?.message ?? e)
  try { return JSON.parse(m.replace(/^云端错误 \d{3}: /, '')).error ?? m } catch { return m }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface ScanOptions {
  maxVideos?: number
  /** 每个视频最多拉几页评论（每页 50 条） */
  maxPages?: number
  /** 自动回复之间的间隔，避免集中发送 */
  gapMs?: number
}

/**
 * 关键词获客：官方关键词视频搜索 → 拉评论 → 意向打分入库 → （可选）对高意向评论自动回复引导私信。
 * 每个用户只回一次、每日上限、每分钟限频由服务端兜底；触发限频即停止本轮自动回复，剩下的留到下一轮。
 */
export async function runKeywordScan(store: LeadStore, task: KeywordTask, ctx: PluginContext, opt: ScanOptions = {}): Promise<ScanResult> {
  const { maxVideos = 10, maxPages = 2, gapMs = 3000 } = opt
  const v = await ctx.cloud('/v1/douyin/search/videos', { keyword: task.keyword, openId: task.openId, count: maxVideos })
  const industry = [ctx.settings.industry, `产品关键词：${task.keyword}`].filter(Boolean).join('；')
  let comments = 0, added = 0, replied = 0
  let replyError: string | undefined

  for (const video of v.videos as any[]) {
    let cursor = 0
    for (let page = 0; page < maxPages; page++) {
      const r = await ctx.cloud('/v1/douyin/search/comments', {
        openId: v.openId, secItemId: video.secItemId, keyword: task.keyword, itemTitle: video.title || undefined, itemUrl: video.url || undefined, cursor, count: 50,
      })
      comments += r.comments.length
      for (const c of r.comments as any[]) {
        const id = `s${c.id}`
        if (store.get(id)) continue
        const { score, reason } = await scoreIntent(c.text, industry, ctx)
        if (store.insert({
          id, kind: 'search', user: '抖音用户', openId: c.commenterId ?? '', accountOpenId: v.openId, text: c.text, itemId: video.secItemId,
          score, reason, status: c.replied ? 'replied' : 'new', time: c.time, replyText: c.replyText ?? undefined,
          searchId: String(c.id), keyword: task.keyword, videoTitle: video.title, videoUrl: video.url,
        })) added++
      }
      if (!r.hasMore) break
      cursor = r.cursor
    }
    await store.save()
  }

  if (task.autoReply) {
    const due = store.list({ minScore: task.minScore, status: 'new' }).filter((l) => l.kind === 'search' && l.keyword === task.keyword && !l.replyText && !l.skipReason)
    const done = new Set(store.list({}).filter((l) => l.kind === 'search' && l.replyText).map((l) => l.openId))
    for (const lead of due.sort((a, b) => b.score - a.score)) {
      if (lead.openId && done.has(lead.openId)) { store.patch(lead.id, { skipReason: '已回复过该用户' }); continue }
      try {
        const text = (await draftReply(lead, ctx)).slice(0, 100)
        if (!text) continue
        if (replied) await sleep(gapMs)
        const r = await sendReply(lead, text, ctx)
        store.patch(lead.id, { status: 'replied', replyText: text, repliedAt: r.repliedAt ?? Date.now(), draft: undefined })
        if (lead.openId) done.add(lead.openId)
        replied++
      } catch (e) {
        const status = cloudStatus(e)
        // 409：已回复过 / 同一用户，跳过；其余（429 限频、授权失效、网络）停止本轮
        if (status === 409 && /回复过/.test(errText(e))) { store.patch(lead.id, { skipReason: errText(e) }); continue }
        replyError = errText(e)
        break
      } finally {
        await store.save()
      }
    }
  }
  return { videos: (v.videos as any[]).length, comments, added, replied, ...(replyError ? { replyError } : {}) }
}
