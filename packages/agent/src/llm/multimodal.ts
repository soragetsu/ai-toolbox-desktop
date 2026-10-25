import { llmContentText, type LlmCallRequest } from '@toolbox/plugin-sdk'
import type { ChatMessage } from '../core'

/**
 * 插件请求（content 可为内容块数组）→ ChatMessage：数组 content 压成纯文本放 content，原块放 parts，
 * 各协议适配器只对 user 消息使用 parts（DeepSeek 等服务商不接受 system / assistant 里的图片）。
 */
export function toChatMessages(messages: LlmCallRequest['messages']): ChatMessage[] {
  return messages.map((m) => {
    if (typeof m.content === 'string') return { role: m.role, content: m.content }
    const onlyText = m.content.every((p) => p.type === 'text')
    if (m.role !== 'user' || onlyText) return { role: m.role, content: llmContentText(m.content) }
    return { role: m.role, content: llmContentText(m.content), parts: m.content }
  })
}

export const hasImages = (messages: LlmCallRequest['messages']) => messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image'))
