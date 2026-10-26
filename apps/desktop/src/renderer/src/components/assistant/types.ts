import type { ToolPart } from '../ToolCard'

import type { Expert, ExpertChatOptions } from '../../../../preload'
import type { AgentEvent } from '@toolbox/agent/src/core'
import type { TaskFile } from '@toolbox/office'

/** 专家团契约来自内核（packages/agent/src/experts.ts、experts-runner.ts），经 preload 导出 */
export type { Expert, ExpertChatOptions }
export type ExpertEvent = AgentEvent

export type Part = { kind: 'text'; text: string } | ToolPart | { kind: 'error'; text: string } | { kind: 'notice'; text: string }

export type Item =
  | { kind: 'user'; id: string; text: string; mentions: string[]; files?: TaskFile[]; workDir?: string }
  | { kind: 'expert'; id: string; expert: string; parts: Part[]; done?: boolean }
  | { kind: 'join'; id: string; expert: string }
  | { kind: 'relay'; id: string; from: string; to: string; reason: string }
  | { kind: 'forward'; id: string; expert: string }
  /** 明确「交给办公室」后的任务卡：只存任务 id，内容实时读 office 状态 */
  | { kind: 'office'; id: string; taskId: string }

/** 会话 id：'group' 为群聊，'dm:<expertId>' 为私聊 */
export type ThreadId = 'group' | `dm:${string}`
