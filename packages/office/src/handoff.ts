/**
 * handoff_to：员工在某一步觉得「下一步该谁做」时，直接把剩下的活交给同事。
 * 它不是业务插件工具（不扣费、不报价），由宿主管家（main/office.ts）单独注册：
 * - 工具入参只有 to / reason，发起人是哪个员工会话由宿主在 run 之前用同一个 input 对象记下（见 bindHandoffCaller）；
 * - 真正的校验与追加步骤在 TaskService.handoff / 收尾接力里做，员工明确交接时以员工为准。
 */
import type { ToolDefinition } from '@toolbox/plugin-sdk'
import type { Employee } from './types'

export const HANDOFF_TOOL = 'handoff_to'

const callerByInput = new WeakMap<object, string>()

/** 宿主在 tool.run 之前调用（gate.check 与 run 拿到的是同一个 input 对象），记下发起交接的员工会话 */
export function bindHandoffCaller(input: unknown, sessionId?: string) {
  if (!sessionId || !input || typeof input !== 'object') return
  callerByInput.set(input as object, sessionId)
}

export function handoffCallerOf(input: unknown): string | undefined {
  return input && typeof input === 'object' ? callerByInput.get(input as object) : undefined
}

export type HandoffResult = { ok: true; message: string } | { ok: false; error: string }

export interface HandoffToolOptions {
  /** 当前员工注册表（描述里枚举同事；运行时的校验以 TaskService 为准） */
  employees?: () => Employee[]
  /** sessionId = 发起交接的员工会话 */
  handoff: (sessionId: string, to: string, reason: string) => Promise<HandoffResult>
}

export function createHandoffTool(o: HandoffToolOptions): ToolDefinition {
  const team = () => o.employees?.() ?? []
  const roster = () => team().map((e) => `${e.id}=${e.name}（${e.role}）`).join('，')
  const parameters = {
    type: 'object' as const,
    properties: {
      to: {
        type: 'string',
        enum: team().map((e) => e.id),
        description: '接手同事的 id',
      },
      reason: {
        type: 'string',
        description: '一句话说明交给 TA 做什么（会写进后续步骤的说明里）',
      },
    },
    required: ['to', 'reason'],
  }
  return {
    name: HANDOFF_TOOL,
    description: `把剩下的活交给一位同事接着做：你这一步收尾后，宿主会按你的交办给他追加后续步骤。可选：${roster() || '（还没有同事）'}。只能交给别人，不能交给自己；任务已经做完时不要调用。`,
    parameters,
    run: async (input: { to?: string; reason?: string }) => {
      const sessionId = handoffCallerOf(input)
      if (!sessionId) return { ok: false, error: '交接只在办公室任务里可用' }
      const to = String(input?.to ?? '').trim()
      const reason = String(input?.reason ?? '').trim()
      if (!to) return { ok: false, error: '请指定接手的同事' }
      if (!reason) return { ok: false, error: '请用一句话说明交给 TA 做什么' }
      return o.handoff(sessionId, to, reason)
    },
  }
}
