import { activeTask, pendingApprovals, type InboxItem, type OfficeState, type OutputRef, type Task } from '@toolbox/office'

export type ExecutionApproval = Extract<InboxItem, { type: 'approval' }>

export interface ChatExecution {
  task: Task
  approvals: ExecutionApproval[]
  outputs: OutputRef[]
  completedSteps: number
  estimatedCredits: number
  /** 第一期没有跨引擎会话关联，只能明确标识办公室任务来源。 */
  source: 'office-active' | 'office-selected'
}

/** 只投影真实 office 状态；不从聊天文本、工具调用或模板价格推导任务。 */
export function selectChatExecution(state: OfficeState, taskId?: string | null): ChatExecution | null {
  const task = taskId ? state.tasks[taskId] : activeTask(state)
  if (!task || task.steps.length === 0) return null
  const outputs = state.outputs.filter((output) => output.taskId === task.id)
  return {
    task,
    approvals: pendingApprovals(state).filter((approval) => approval.taskId === task.id),
    outputs,
    completedSteps: task.steps.filter((step) => step.status === 'done').length,
    estimatedCredits: task.quote?.totalCredits ?? task.steps.reduce((sum, step) => sum + (step.estimate?.credits ?? 0), 0),
    source: taskId ? 'office-selected' : 'office-active',
  }
}

export function hashQuery(key: string): string | null {
  const query = location.hash.includes('?') ? location.hash.slice(location.hash.indexOf('?') + 1) : ''
  return new URLSearchParams(query).get(key)
}
