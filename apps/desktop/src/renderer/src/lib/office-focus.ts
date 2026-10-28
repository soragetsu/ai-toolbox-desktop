/** 办公室任务聚焦 / 回到对话的纯逻辑（OfficePage 与 App 共用，可在 node 下单测） */

export type FocusIntent = { id: string } | null

/**
 * 把路由里的 task= / 旧 open=<taskId> 解析成要聚焦的任务 id。
 * 任务尚未同步进 state（刚启动）时返回 null，调用方应在 state 变化后再试；
 * 同一个 query 对象成功消费后由调用方记下，query 换了新对象（含连点同一任务）就重新消费。
 */
export function resolveTaskFocus(taskParam: string | null, activeTaskId: string | null | undefined, tasks: Record<string, unknown>): FocusIntent {
  if (!taskParam) return null
  const id = taskParam === 'active' ? activeTaskId : taskParam
  return id && Object.prototype.hasOwnProperty.call(tasks, id) ? { id } : null
}

/** 创建该任务的会话（chat.taskId === task.id）；没有 = 任务是从办公室直接下达的 */
export function chatForTask<C extends { id: string; taskId?: string }>(chats: readonly C[] | undefined, taskId: string): C | undefined {
  return chats?.find((c) => c.taskId === taskId)
}

export const NO_CHAT_HINT = '这条任务是从办公室直接下达的'
