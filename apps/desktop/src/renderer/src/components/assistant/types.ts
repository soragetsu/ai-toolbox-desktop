import type { ToolPart } from '../ToolCard'

/**
 * 专家团契约（与 packages/agent 的 feat/assistant-experts-core 保持一致，字段名不要改）。
 * 内核合入前 preload 还没有这些类型，渲染进程先用本地定义。
 */
export interface Expert {
  id: string
  name: string
  role: string
  color: string
  color2: string
  /** SVG 片段，viewBox 0 0 24 24 */
  glyph: string
  /** 偏好提示词 */
  prompt: string
  tools: string[]
  greeting: string
  suggestions: string[]
  keywords: string[]
  builtin: boolean
}

export type ExpertEvent =
  | { type: 'speaker'; expert: string }
  | { type: 'handoff'; from: string; to: string; reason: string }
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id?: string; name: string; input: unknown }
  | { type: 'tool_result'; id?: string; name: string; output: unknown; error?: boolean }
  | { type: 'fallback'; message: string }
  | { type: 'error'; message: string }
  | { type: 'done' }

export interface ChatOpts {
  /** 私聊：固定由这位专家回答 */
  expert?: string
  /** 群聊里 @ 的专家 */
  mentions?: string[]
}

export interface ExpertAgentApi {
  chat(messages: unknown[], onEvent: (e: any) => void, opts?: ChatOpts): Promise<unknown>
  experts?: () => Promise<Expert[]>
}

export type Part = { kind: 'text'; text: string } | ToolPart | { kind: 'error'; text: string } | { kind: 'notice'; text: string }

export type Item =
  | { kind: 'user'; id: string; text: string; mentions: string[] }
  | { kind: 'expert'; id: string; expert: string; parts: Part[]; done?: boolean }
  | { kind: 'join'; id: string; expert: string }
  | { kind: 'relay'; id: string; from: string; to: string; reason: string }
  | { kind: 'forward'; id: string; expert: string }

/** 会话 id：'group' 为群聊，'dm:<expertId>' 为私聊 */
export type ThreadId = 'group' | `dm:${string}`
