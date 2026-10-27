/**
 * 由 OfficeEvent 归约出 OfficeState（纯函数，不改入参），界面和测试共用。
 * 约定：approval.* 事件本身就带出员工 waiting、步骤 / 任务 waiting_approval 的变化，宿主不另发 employee.status。
 */
import { addSpend } from './cost-router'
import type {
  ApprovalRequest, Brief, Cue, Employee, EmployeeState, InboxItem, LogEntry, OfficeEvent, OfficeState, OutputRef, Step, Task,
} from './types'

/** 每位员工操作窗口最多保留的日志条数 */
export const LOG_LIMIT = 500

export function initialState(employees: Employee[]): OfficeState {
  const map: Record<string, EmployeeState> = {}
  for (const e of employees) {
    map[e.id] = { id: e.id, status: 'idle', activity: '', taskId: null, stepId: null, place: null, sessionId: e.sessionId, pending: 0, logs: [] }
  }
  return { employees: map, tasks: {}, activeTaskId: null, inbox: [], chat: [], outputs: [], today: { credits: 0, ownCalls: 0, cloudCalls: 0, outputs: 0 }, briefs: {}, lastActive: null, ver: 0 }
}

export const activeTask = (s: OfficeState): Task | null => (s.activeTaskId ? s.tasks[s.activeTaskId] ?? null : null)
export const pendingApprovals = (s: OfficeState) => s.inbox.filter((i): i is Extract<InboxItem, { type: 'approval' }> => i.type === 'approval' && i.state === 'pending')

// ── 不可变更新的小工具 ──

function withoutShellPrompt(s: OfficeState, taskId: string): OfficeState {
  const { [taskId]: _gone, ...rest } = s.shellPrompts ?? {}
  return { ...s, shellPrompts: rest }
}

function withEmployee(s: OfficeState, id: string, fn: (e: EmployeeState) => EmployeeState): OfficeState {
  const e = s.employees[id]
  if (!e) return s
  return { ...s, employees: { ...s.employees, [id]: fn(e) } }
}

function withTask(s: OfficeState, id: string, fn: (t: Task) => Task): OfficeState {
  const t = s.tasks[id]
  if (!t) return s
  return { ...s, tasks: { ...s.tasks, [id]: fn(t) } }
}

function withStep(s: OfficeState, taskId: string, stepId: string | undefined, fn: (st: Step) => Step, at?: number): OfficeState {
  if (!stepId) return s
  return withTask(s, taskId, (t) => ({ ...t, updatedAt: at ?? t.updatedAt, steps: t.steps.map((x) => (x.id === stepId ? fn(x) : x)) }))
}

function pushLog(s: OfficeState, employeeId: string, entry: LogEntry): OfficeState {
  const next = withEmployee(s, employeeId, (e) => {
    const logs = e.logs.length >= LOG_LIMIT ? e.logs.slice(e.logs.length - LOG_LIMIT + 1) : e.logs.slice()
    logs.push(entry)
    return { ...e, logs }
  })
  return next === s ? s : { ...next, lastActive: employeeId }
}

function stepNo(t: Task | undefined, stepId?: string) {
  return t && stepId ? t.steps.findIndex((x) => x.id === stepId) + 1 : 0
}

function nameOf(s: OfficeState, id: string, employees?: Employee[]) {
  return employees?.find((e) => e.id === id)?.name ?? id
}

/** 归约一条事件；employees 只用来在日志里写员工中文名（可省） */
export function reduce(state: OfficeState, ev: OfficeEvent, employees?: Employee[]): OfficeState {
  let s = state
  switch (ev.type) {
    case 'task.created': {
      const t = ev.task
      s = { ...s, tasks: { ...s.tasks, [t.id]: t }, activeTaskId: t.id, chat: [...s.chat, { at: ev.at, who: 'boss', text: t.goal, taskId: t.id }] }
      s = withEmployee(s, t.owner, (e) => ({ ...e, taskId: t.id }))
      s = pushLog(s, t.owner, { at: ev.at, kind: 'log', text: '收到老板的任务：' + t.goal, taskId: t.id })
      break
    }
    case 'task.snapshot': {
      const seen = new Set(s.outputs.map((o) => o.id))
      const restored = (Array.isArray(ev.task.outputRecords) ? ev.task.outputRecords : []).filter((o) => {
        if (!o || typeof o.id !== 'string' || seen.has(o.id)) return false
        seen.add(o.id)
        return true
      })
      s = { ...s, tasks: { ...s.tasks, [ev.task.id]: ev.task }, activeTaskId: s.activeTaskId ?? ev.task.id, outputs: [...s.outputs, ...restored] }
      break
    }
    case 'task.planned': {
      s = withTask(s, ev.taskId, (t) => ({ ...t, steps: ev.steps, updatedAt: ev.at }))
      s = { ...s, chat: [...s.chat, { at: ev.at, who: 'sys', text: `${nameOf(s, s.tasks[ev.taskId]?.owner ?? '', employees)}把任务拆成 ${ev.steps.length} 步`, taskId: ev.taskId }] }
      break
    }
    case 'task.continued': {
      s = withTask(s, ev.taskId, (t) => ({ ...t, steps: ev.steps, updatedAt: ev.at }))
      const owner = nameOf(s, s.tasks[ev.taskId]?.owner ?? '', employees)
      s = { ...s, chat: [...s.chat, { at: ev.at, who: 'sys', text: ev.reason ?? `${owner}接着拆了 ${Math.max(1, ev.steps.length)} 步（第 ${ev.round} 轮）`, taskId: ev.taskId }] }
      if (owner && !ev.reason) s = pushLog(s, owner, { at: ev.at, kind: 'result', text: `续拆第 ${ev.round} 轮：共 ${ev.steps.length} 步`, taskId: ev.taskId })
      break
    }
    case 'task.quoted': {
      s = withTask(s, ev.taskId, (t) => ({
        ...t, quote: ev.quote, status: 'quoted', updatedAt: ev.at,
        steps: t.steps.map((st) => ({ ...st, estimate: ev.quote.items.find((i) => i.stepId === st.id) ?? st.estimate })),
      }))
      const owner = s.tasks[ev.taskId]?.owner
      if (owner) s = pushLog(s, owner, { at: ev.at, kind: 'result', text: `报价：云端约 ${ev.quote.cloudCalls} 次 + 自用 API 约 ${ev.quote.ownCalls} 次（积分暂不计）`, taskId: ev.taskId })
      break
    }
    case 'task.status': {
      s = withTask(s, ev.taskId, (t) => ({ ...t, status: ev.status, reason: ev.reason ?? t.reason, updatedAt: ev.at }))
      if ((ev.status === 'done' || ev.status === 'failed' || ev.status === 'canceled') && s.shellPrompts?.[ev.taskId]) s = withoutShellPrompt(s, ev.taskId)
      break
    }
    case 'shell.request': {
      const { type: _t, at: _a, ...p } = ev
      s = { ...s, shellPrompts: { ...s.shellPrompts, [ev.taskId]: { ...p, at: ev.at } } }
      break
    }
    case 'shell.resolved': {
      if (s.shellPrompts?.[ev.taskId]) s = withoutShellPrompt(s, ev.taskId)
      break
    }
    case 'step.started': {
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, status: 'running', startedAt: st.startedAt ?? ev.at, error: null }), ev.at)
      s = withEmployee(s, ev.employeeId, (e) => ({ ...e, taskId: ev.taskId, stepId: ev.stepId }))
      break
    }
    case 'step.progress': {
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, progress: ev.progress, note: ev.note ?? st.note }), ev.at)
      break
    }
    case 'step.output': {
      const o = ev.output
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, outputs: [...st.outputs, o.id] }), ev.at)
      s = withTask(s, ev.taskId, (t) => ({ ...t, outputs: [...t.outputs, o.id] }))
      s = { ...s, outputs: [...s.outputs, o], today: { ...s.today, outputs: s.today.outputs + 1 } }
      s = pushLog(s, o.employeeId, { at: ev.at, kind: 'output', text: '产出：' + o.name + '（已存入素材库）', taskId: ev.taskId, stepId: ev.stepId })
      break
    }
    case 'step.done': {
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, status: 'done', progress: 100, note: ev.note ?? st.note, summary: ev.summary ?? st.summary, error: null, endedAt: ev.at }), ev.at)
      break
    }
    case 'step.failed': {
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, status: 'failed', error: ev.error, retries: ev.retries, note: ev.willRetry ? st.note : '失败' }), ev.at)
      const t = s.tasks[ev.taskId]
      s = { ...s, chat: [...s.chat, { at: ev.at, who: 'sys', text: `第 ${stepNo(t, ev.stepId)} 步失败：${ev.error}${ev.willRetry ? '，自动重试' : '，等老板处理'}`, taskId: ev.taskId }] }
      const emp = t?.steps.find((x) => x.id === ev.stepId)?.expert
      if (emp) s = pushLog(s, emp, { at: ev.at, kind: 'error', text: ev.error, taskId: ev.taskId, stepId: ev.stepId })
      break
    }
    case 'step.retry': {
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, status: 'running', error: null, retries: ev.attempt, note: `重试 ${ev.attempt}/${ev.maxRetries}` }), ev.at)
      const emp = s.tasks[ev.taskId]?.steps.find((x) => x.id === ev.stepId)?.expert
      if (emp) s = pushLog(s, emp, { at: ev.at, kind: 'retry', text: ev.note ?? `重试 ${ev.attempt}/${ev.maxRetries}`, taskId: ev.taskId, stepId: ev.stepId })
      break
    }
    case 'step.skipped': {
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, status: 'skipped', note: ev.reason, endedAt: ev.at }), ev.at)
      break
    }
    case 'step.assigned': {
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, expert: ev.to }), ev.at)
      s = { ...s, chat: [...s.chat, { at: ev.at, who: 'sys', text: `老板把第 ${stepNo(s.tasks[ev.taskId], ev.stepId)} 步改派给 ${nameOf(s, ev.to, employees)}`, taskId: ev.taskId }] }
      break
    }
    case 'approval.requested': {
      const a = ev.approval
      if (ev.auto) {
        s = { ...s, inbox: [...s.inbox, { ...a, type: 'approval', state: 'approved', decision: 'approve', auto: true, resolvedAt: ev.at }] }
        s = pushLog(s, a.employeeId, { at: ev.at, kind: 'approval', text: `${a.title}：已按「本任务内同类都批准」自动通过`, taskId: a.taskId, stepId: a.stepId })
        break
      }
      s = { ...s, inbox: [...s.inbox, { ...a, type: 'approval', state: 'pending' }], chat: [...s.chat, { at: ev.at, who: 'approval', approvalId: a.id, taskId: a.taskId }] }
      s = withEmployee(s, a.employeeId, (e) => ({
        ...e, status: 'waiting', pending: e.pending + 1,
        prevActivity: e.status === 'waiting' ? e.prevActivity : e.activity,
        activity: e.pending ? `${e.pending + 1} 项待批` : '等老板审批：' + a.title,
      }))
      if (a.kind !== 'quote') {
        s = withStep(s, a.taskId, a.stepId, (st) => (st.status === 'running' ? { ...st, status: 'waiting_approval' } : st), ev.at)
        s = withTask(s, a.taskId, (t) => (t.status === 'running' ? { ...t, status: 'waiting_approval', updatedAt: ev.at } : t))
      }
      s = pushLog(s, a.employeeId, { at: ev.at, kind: 'approval', text: '停下等老板审批：' + a.title, detail: a.desc, taskId: a.taskId, stepId: a.stepId })
      break
    }
    case 'approval.resolved': {
      const it = s.inbox.find((x) => x.id === ev.approvalId)
      if (!it || it.type !== 'approval' || it.state !== 'pending') break
      const state = ev.decision === 'reject' ? 'rejected' : 'approved'
      s = { ...s, inbox: s.inbox.map((x) => (x === it ? { ...it, state, decision: ev.decision, resolvedAt: ev.at } : x)) }
      const txt = { approve: '老板批准', approve_same_kind: '老板批准（本任务内同类操作都批准）', reject: '老板拒绝' }[ev.decision]
      s = { ...s, chat: [...s.chat, { at: ev.at, who: 'sys', text: `${txt}：${it.title}`, taskId: it.taskId }] }
      s = pushLog(s, it.employeeId, { at: ev.at, kind: 'approval', text: `${txt}：${it.title}`, taskId: it.taskId, stepId: it.stepId })
      s = withEmployee(s, it.employeeId, (e) => {
        const pending = Math.max(0, e.pending - 1)
        if (pending) return { ...e, pending, activity: pending > 1 ? `${pending} 项待批` : e.activity }
        return { ...e, pending, status: e.status === 'waiting' ? (e.stepId ? 'working' : 'idle') : e.status, activity: e.prevActivity ?? '', prevActivity: undefined }
      })
      if (it.kind !== 'quote') {
        s = withStep(s, it.taskId, it.stepId, (st) => (st.status === 'waiting_approval' ? { ...st, status: 'running' } : st), ev.at)
        const stillPending = s.inbox.some((x) => x.type === 'approval' && x.state === 'pending' && x.taskId === it.taskId && x.kind !== 'quote')
        if (!stillPending) s = withTask(s, it.taskId, (t) => (t.status === 'waiting_approval' ? { ...t, status: 'running', updatedAt: ev.at } : t))
      }
      break
    }
    case 'employee.status': {
      s = withEmployee(s, ev.employeeId, (e) => ({
        ...e,
        status: e.pending && ev.status === 'working' ? 'waiting' : ev.status,
        activity: ev.activity ?? (ev.status === 'idle' ? '' : e.activity),
        taskId: ev.taskId !== undefined ? ev.taskId : ev.status === 'idle' ? e.taskId : e.taskId,
        stepId: ev.stepId !== undefined ? ev.stepId : ev.status === 'idle' ? null : e.stepId,
        place: ev.place !== undefined ? ev.place : e.place,
      }))
      if (ev.status === 'working') s = { ...s, lastActive: ev.employeeId }
      break
    }
    case 'handoff': {
      const from = nameOf(s, ev.from, employees), to = nameOf(s, ev.to, employees)
      s = withEmployee(s, ev.from, (e) => (e.status === 'idle' ? { ...e, status: 'handoff', activity: '交给' + to } : e))
      s = pushLog(s, ev.from, { at: ev.at, kind: 'handoff', text: `交给 ${to}：${ev.what}`, taskId: ev.taskId })
      s = pushLog(s, ev.to, { at: ev.at, kind: 'handoff', text: `收到 ${from} 交来的：${ev.what}`, taskId: ev.taskId })
      s = { ...s, chat: [...s.chat, { at: ev.at, who: 'sys', text: `${from} → ${to}：${ev.what}`, taskId: ev.taskId }] }
      break
    }
    case 'log': {
      s = pushLog(s, ev.employeeId, ev.entry)
      break
    }
    case 'spend': {
      s = { ...s, today: { ...s.today, credits: s.today.credits + ev.credits, ownCalls: s.today.ownCalls + (ev.route === 'own' ? ev.calls : 0), cloudCalls: s.today.cloudCalls + (ev.route === 'cloud' ? ev.calls : 0) } }
      s = withTask(s, ev.taskId, (t) => ({ ...t, spent: addSpend(t.spent, ev.route, ev.calls, ev.credits) }))
      s = withStep(s, ev.taskId, ev.stepId, (st) => ({ ...st, spent: addSpend(st.spent, ev.route, ev.calls, ev.credits) }))
      const text = ev.route === 'cloud'
        ? `云端 +${ev.calls} 次 · ${ev.tool}${ev.note ? ' · ' + ev.note : ''}（积分暂不计）`
        : ev.route === 'own' ? `自用 API +${ev.calls} 次 · ${ev.tool}${ev.note ? ' · ' + ev.note : ''} · 不扣积分` : `本机 · ${ev.tool}${ev.note ? ' · ' + ev.note : ''}`
      s = pushLog(s, ev.employeeId, { at: ev.at, kind: 'spend', text, route: ev.route, taskId: ev.taskId, stepId: ev.stepId })
      break
    }
    case 'say': {
      s = { ...s, chat: [...s.chat, { at: ev.at, who: ev.from, text: ev.text, taskId: ev.taskId }] }
      if (s.employees[ev.from]) s = pushLog(s, ev.from, { at: ev.at, kind: 'log', text: '对老板说：' + ev.text, taskId: ev.taskId })
      break
    }
    case 'brief.ready': {
      const t = s.tasks[ev.taskId]
      s = {
        ...s, briefs: { ...s.briefs, [ev.taskId]: ev.brief },
        inbox: [...s.inbox, { type: 'report', id: 'report_' + ev.taskId, taskId: ev.taskId, title: t?.status === 'canceled' ? '任务已取消' : t?.status === 'failed' ? '任务失败，简报已送达' : '任务完成，简报已送达', state: 'info', createdAt: ev.at }],
      }
      break
    }
  }
  return s === state ? state : { ...s, ver: state.ver + 1 }
}

export const reduceAll = (s: OfficeState, evs: OfficeEvent[], employees?: Employee[]) => evs.reduce((acc, e) => reduce(acc, e, employees), s)

/** 场景用：由一次归约前后的差异生成一次性动作（OFFICE-PLAN §4 的 Cue） */
export function cuesFor(prev: OfficeState, ev: OfficeEvent, next: OfficeState, employees?: Employee[]): Cue[] {
  switch (ev.type) {
    case 'employee.status': {
      const before = prev.employees[ev.employeeId]?.status
      if (ev.status === 'working' && before !== 'working') {
        const icon = employees?.find((e) => e.id === ev.employeeId)?.icon ?? 'tool'
        return [{ actor: ev.employeeId, do: 'work', prop: icon }]
      }
      if (ev.status === 'idle' && before !== 'idle') return [{ actor: ev.employeeId, do: 'idle' }]
      return []
    }
    case 'handoff': return [{ actor: ev.from, do: 'handoff', to: ev.to }]
    case 'approval.requested': return ev.auto ? [] : [{ actor: ev.approval.employeeId, do: 'needApproval', inboxId: ev.approval.id }]
    case 'step.output': return [{ actor: ev.output.employeeId, do: 'deliver', outputId: ev.output.id }]
    default: return next === prev ? [] : []
  }
}

/** 简报（原型 makeBrief）：TaskService 在任务结束时生成并发 brief.ready；mock 也可直接用 */
export function makeBrief(task: Task, outputs: OutputRef[], approvals: (ApprovalRequest & { state?: string; auto?: boolean })[], now: number): Brief {
  const decisions = approvals.filter((a) => a.taskId === task.id && a.kind !== 'quote')
  const done = task.steps.filter((x) => x.status === 'done').length
  const retries = task.steps.reduce((n, x) => n + x.retries, 0)
  const skipped = task.steps.filter((x) => x.status === 'skipped')
  const todo: string[] = []
  if (task.status === 'canceled') todo.push('任务已取消，可以改需求后重新下达')
  else if (task.status === 'failed') todo.push(`任务卡在失败步骤（${task.reason ?? '见操作窗口'}），可以点「继续」从失败步骤重跑`)
  for (const x of skipped) todo.push(`「${x.title}」被跳过：${x.note || '老板拒绝'}`)
  if (task.status === 'done' && !skipped.length) todo.push('检查成果，按需发布')
  const auto = decisions.filter((d) => d.auto).length
  const mine = outputs.filter((o) => o.taskId === task.id)
  return {
    taskId: task.id,
    title: task.status === 'canceled' ? '任务已取消' : task.status === 'failed' ? '任务失败 · 简报' : '任务完成 · 简报',
    lines: [
      `${done}/${task.steps.length} 步完成，失败重试 ${retries} 次`,
      `审批 ${decisions.length} 次：批准 ${decisions.filter((d) => d.state === 'approved').length}，拒绝 ${decisions.filter((d) => d.state === 'rejected').length}${auto ? `，其中按「同类都批准」自动通过 ${auto}` : ''}`,
      `云端调用 ${task.spent.cloudCalls} 次，自用 API ${task.spent.ownCalls} 次（积分暂不计）`,
    ],
    todo,
    credits: task.spent.credits,
    quoteCredits: task.quote?.totalCredits ?? 0,
    ownCalls: task.spent.ownCalls,
    cloudCalls: task.spent.cloudCalls,
    outputs: mine,
    elapsedMs: Math.max(0, now - task.createdAt),
  }
}
