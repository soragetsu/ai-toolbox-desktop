import type { PluginContext } from '@toolbox/plugin-sdk'
import type { Lead, LeadStore } from '../store'
import { scoreIntent } from '../intent'
import type { InboxItem, PageSnapshot } from './types'

const interactionText: Record<InboxItem['type'], string> = {
  like: '点赞了你的内容',
  reply: '回复了你的评论',
  message: '给你发来私信',
  follow: '关注了你',
}

export async function ingestInbox(store: LeadStore, snapshot: PageSnapshot, ctx: PluginContext) {
  let added = 0
  const leads: Lead[] = []
  for (const item of snapshot.inbox) {
    const key = `${item.type}:${item.userId ?? item.user}:${item.awemeId ?? ''}:${item.time ?? 0}`
    const id = `browser:${Buffer.from(key).toString('base64url').slice(0, 48)}`
    const text = item.text?.trim() || interactionText[item.type]
    const { score, reason } = await scoreIntent(text, ctx.settings.industry ?? '', ctx)
    const lead: Lead = {
      id, kind: 'browser', user: item.user || '抖音用户', openId: item.userId ?? '', userId: item.userId,
      awemeId: item.awemeId, interaction: item.type, text, score, reason, status: 'new', time: item.time ?? snapshot.at,
      itemId: item.awemeId,
    }
    if (store.insert(lead)) added++
    leads.push(store.get(id)!)
  }
  if (added) await store.save()
  return { added, leads }
}