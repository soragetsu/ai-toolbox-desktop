import type { PluginContext } from '@toolbox/plugin-sdk'
import type { MerchantProfile, PageVideo, ScoreVideo, VideoScore } from './types'

const normalize = (value: string) => value.trim().toLocaleLowerCase()
const cityParts = (city?: string) => normalize(city ?? '').split(/[省市区县\s]+/).filter((x) => x.length >= 2)

export const scoreVideo: ScoreVideo = async (video, profile, ctx) => {
  const text = normalize([video.title, video.author, ...video.hashtags].join(' '))
  const terms = [...profile.keywords, profile.industry].map(normalize).filter(Boolean)
  const matched = [...new Set(terms.filter((term) => text.includes(term)))]
  const sameCity = cityParts(profile.city).some((part) => normalize(video.ipLocation ?? '').includes(part))
  let score = Math.min(85, 15 + matched.length * 25 + (matched.some((x) => x === normalize(profile.industry)) ? 15 : 0))
  if (sameCity) score += 15
  let reason = matched.length ? `命中${matched.slice(0, 3).join('、')}${sameCity ? '，同城' : ''}` : sameCity ? '内容弱相关，但属于同城' : '未命中行业或关键词'

  if (ctx && score >= 35 && score <= 75) {
    const reviewed = await reviewByAi(video, profile, ctx)
    if (reviewed) {
      score = Math.round((score + reviewed.score) / 2)
      reason = reviewed.reason
    }
  }
  return { score: Math.max(0, Math.min(100, score)), sameCity, reason }
}

async function reviewByAi(video: PageVideo, profile: MerchantProfile, ctx: PluginContext): Promise<VideoScore | undefined> {
  try {
    const messages = [
      { role: 'system' as const, content: '判断抖音视频与商户业务的相关度。只输出 JSON：{"score":0-100,"reason":"不超过20字"}。不要输出其他文字。' },
      { role: 'user' as const, content: `行业：${profile.industry}\n关键词：${profile.keywords.join('、')}\n城市：${profile.city ?? '未设置'}\n视频：${video.title}\n话题：${video.hashtags.join('、')}` },
    ]
    const content = ctx.llm
      ? (await ctx.llm('leads', { messages, temperature: 0.1, maxTokens: 512 })).content
      : (await ctx.cloud('/v1/llm/chat', { model: 'deepseek-chat', response_format: { type: 'json_object' }, messages })).choices[0].message.content
    const parsed = JSON.parse(/\{[\s\S]*\}/.exec(content)?.[0] ?? content)
    if (!Number.isFinite(parsed.score)) return
    return { score: Math.max(0, Math.min(100, Number(parsed.score))), sameCity: false, reason: String(parsed.reason || 'AI 复核') }
  } catch {
    return
  }
}