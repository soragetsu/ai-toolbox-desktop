/** 两个场景共用的文案和头顶气泡内容（只是数据，怎么画由场景决定） */
import type { Employee, LogKind, OfficeState, Route, Spend, StepStatus, Task, TaskStatus } from '@toolbox/office'
import type { Actor } from './actors'

export const ROUTE_TXT: Record<Route, string> = { cloud: '云端', own: '自用 API', local: '本机' }
export const KIND_TXT: Record<LogKind, string> = { think: '思考', tool: '工具调用', result: '结果', output: '产出', log: '日志', error: '出错', approval: '审批', handoff: '交接', spend: '花费', retry: '重试' }
export const STEP_TXT: Record<StepStatus, string> = { pending: '待开始', running: '进行中', waiting_approval: '等审批', done: '完成', failed: '失败', skipped: '已跳过', canceled: '已取消' }
export const TASK_TXT: Record<TaskStatus, string> = { draft: '拆解中', quoted: '待确认报价', running: '进行中', waiting_approval: '等审批', done: '已完成', failed: '失败', canceled: '已取消' }
/** 状态色只用在气泡 / 浮层：工作中蓝、等审批琥珀、失败红、完成绿 */
export const TONE = { work: '#3B82F6', wait: '#E5A000', fail: '#D9473B', done: '#22A06B', idle: '#C9CBD0' } as const
export type Tone = keyof typeof TONE

/** 积分 P1 一律 0：有积分写积分，否则写调用次数 */
export function spendTxt(s: Spend | undefined) {
  if (!s) return ''
  if (s.credits > 0) return `${s.credits} 积分`
  const parts = []
  if (s.cloudCalls) parts.push(`云端 ${s.cloudCalls} 次`)
  if (s.ownCalls) parts.push(`自用 ${s.ownCalls} 次`)
  return parts.join(' · ')
}

export interface BubbleInfo {
  tone: Tone
  /** 名牌 */
  name: string
  color: string
  text: string
  /** 收起时的短状态（「工作中」「去工位」），不给就总是展开 */
  short?: string
  /** 0..1，展开时画 2px 进度条 */
  progress?: number
  /** 等审批：大号「!」，点了直接打开审批卡 */
  bang?: { approvalId: string; label: string }
}

export const currentStep = (s: OfficeState, id: string) => {
  const es = s.employees[id]
  if (!es?.taskId || !es.stepId) return null
  return s.tasks[es.taskId]?.steps.find((x) => x.id === es.stepId) ?? null
}

export function bubbleFor(a: Actor, e: Employee, s: OfficeState): BubbleInfo | null {
  const es = s.employees[a.id]
  if (!es || !a.visible) return null
  const base = { name: e.name, color: e.color }
  const pend = s.inbox.filter((i) => i.type === 'approval' && i.state === 'pending' && i.employeeId === a.id)
  if (pend.length) {
    const first = pend[0] as Extract<OfficeState['inbox'][number], { type: 'approval' }>
    const what = first.kind === 'external' ? '对外发送' : first.kind === 'quote' ? '确认报价' : first.credits > 0 ? `扣 ${first.credits} 积分` : `${ROUTE_TXT[first.route ?? 'cloud']} · 积分暂不计`
    return { ...base, tone: 'wait', text: pend.length > 1 ? `${pend.length} 项待批` : `待批：${first.title} · ${what}`, bang: { approvalId: first.id, label: pend.length > 1 ? String(pend.length) : '!' } }
  }
  const step = currentStep(s, a.id)
  if (a.hint) return { ...base, tone: a.state === 'celebrate' ? 'done' : 'idle', text: a.hint.text }
  if (step && (step.status === 'failed' || (step.retries > 0 && step.status === 'running'))) {
    return { ...base, tone: 'fail', text: `${step.title} · ${step.note || `重试 ${step.retries}/2`}` }
  }
  if (es.status === 'working' || es.status === 'handoff') {
    if (a.state === 'toDesk') return { ...base, tone: 'work', short: '去工位', text: `去工位 · ${step?.title ?? es.activity}` }
    const prog = step ? (step.note || `${Math.round(step.progress)}%`) : ''
    const parts = [step?.title ?? es.activity, prog, spendTxt(step?.spent)].filter(Boolean)
    if (step && es.activity && es.activity !== step.title && !parts.includes(es.activity)) parts[0] = es.activity
    return { ...base, tone: 'work', short: step && !step.note ? `工作中 · ${Math.round(step.progress)}%` : '工作中', progress: step ? Math.max(0, Math.min(1, step.progress / 100)) : undefined, text: parts.join(' · ') }
  }
  if (es.status === 'celebrate' || a.state === 'celebrate') return { ...base, tone: 'done', text: '交付！' }
  return null
}

export const taskSpend = (t: Task | null) => (t ? spendTxt(t.spent) || '还没有花费' : '')
export const fmtTime = (at: number) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}` }
