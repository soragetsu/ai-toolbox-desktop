import type { PluginContext } from '@toolbox/plugin-sdk'
import type { DraftInput, DraftText } from './types'

const CONTACT = /(?:微信|微\s*信|V\s*信|vx|v信|电话|手机|手机号|联系我|加我|私加|扣扣|QQ|二维码|扫码|http(?:s)?:\/\/|www\.|[\w.-]+@[\w.-]+|\b1[3-9]\d{9}\b)/giu
const REPLACEMENT = '可私信进一步了解'

export function filterContactDetails(text: string) {
  return text.replace(CONTACT, REPLACEMENT).replace(new RegExp(`(?:${REPLACEMENT}[，、。；;\\s]*){2,}`, 'g'), `${REPLACEMENT}。`).trim()
}

export const draftText: DraftText = async (input, ctx) => {
  const kind = input.target.kind
  const task = kind === 'comment'
    ? '针对视频具体内容写一条有用、有观点的公开评论'
    : kind === 'reply'
      ? '针对对方评论里的问题给出简短有用的公开回复，可自然邀请私信'
      : '只针对已经互动过的用户，写一条礼貌、具体的私信回复'
  const source = input.comment?.text ?? input.inbox?.text ?? input.video?.title ?? ''
  const messages = [
    { role: 'system' as const, content: `你是本地商户的抖音内容助手。${task}。不要硬广，不要承诺效果，不要包含微信、电话、链接、二维码等联系方式，不要声称已经发送。只输出正文。` },
    { role: 'user' as const, content: `行业：${input.profile.industry}\n关键词：${input.profile.keywords.join('、')}\n城市：${input.profile.city ?? '未设置'}\n视频：${input.video?.title ?? '无'}\n对方内容：${source || '无'}` },
  ]
  let text: string
  if (ctx.llm) text = (await ctx.llm('leads', { messages, temperature: 0.7, maxTokens: 1024 })).content
  else {
    const response = await ctx.cloud('/v1/llm/chat', { model: 'deepseek-chat', messages })
    text = response.choices[0].message.content
  }
  text = filterContactDetails(String(text).replace(/^["“]|["”]$/g, ''))
  const limit = kind === 'dm' ? 500 : 100
  if (!text) throw new Error('AI 未生成可用内容')
  return text.slice(0, limit)
}