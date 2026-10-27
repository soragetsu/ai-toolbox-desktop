import { pendingApprovals, type InboxItem, type OfficeState, type OutputRef, type ShellPrompt, type Task } from '@toolbox/office'
import type { Item } from './types'

export type ExecutionApproval = Extract<InboxItem, { type: 'approval' }>

export interface ChatExecution {
  task: Task
  approvals: ExecutionApproval[]
  outputs: OutputRef[]
  completedSteps: number
  /** 报价 / 步骤预估合计；没有真实预估（P1 积分恒为 0）时为 null，界面写「暂不计」 */
  estimatedCredits: number | null
  /** 「需要开启命令行能力」提示卡（每个任务最多一张） */
  shellPrompt?: ShellPrompt
}

/**
 * 只投影当前对话关联的办公室任务（conversation.taskId）；没关联就没有执行栏。
 * 不从聊天文本、工具调用或模板价格推导任务。
 */
export function selectChatExecution(state: OfficeState, taskId?: string | null): ChatExecution | null {
  const task = taskId ? state.tasks[taskId] : undefined
  if (!task) return null
  const outputs = state.outputs.filter((output) => output.taskId === task.id)
  const estimate = task.quote?.totalCredits || task.steps.reduce((sum, step) => sum + (step.estimate?.credits ?? 0), 0)
  return {
    task,
    approvals: pendingApprovals(state).filter((approval) => approval.taskId === task.id),
    outputs,
    completedSteps: task.steps.filter((step) => step.status === 'done' || step.status === 'skipped').length,
    estimatedCredits: estimate > 0 ? estimate : null,
    ...(state.shellPrompts?.[task.id] ? { shellPrompt: state.shellPrompts[task.id] } : {}),
  }
}

/** 积分文案：有真实数字写「约 N」，否则「暂不计」，不显示「预估 0 积分」 */
export const aboutCredits = (n: number | null | undefined, unit = true) => (n && n > 0 ? `约 ${n}${unit ? ' 积分' : ''}` : unit ? '积分暂不计' : '暂不计')

/** 交给办公室的任务内容：本段对话里用户说过的话，原样交给 office:createTask 去拆解 */
export function handoffGoal(items: Item[]): string {
  const said = items.filter((item): item is Extract<Item, { kind: 'user' }> => item.kind === 'user' && item.text.trim().length > 0).map((item) => item.text.trim())
  if (said.length <= 1) return said[0] ?? ''
  return `${said[0]}\n${said.slice(1).map((text) => `补充：${text}`).join('\n')}`
}

export function hashQuery(key: string): string | null {
  const query = location.hash.includes('?') ? location.hash.slice(location.hash.indexOf('?') + 1) : ''
  return new URLSearchParams(query).get(key)
}
