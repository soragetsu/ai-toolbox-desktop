import { AlertTriangle, Check, ListChecks } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useAccount } from '../../lib/account'
import { Windmill } from '../ui/Windmill'
import { TASK_TXT } from '../office/shared/format'
import { StepClock } from '../office/shared/StepClock'
import { useOffice } from '../office/shared/useOffice'
import { QuoteActions } from './ApprovalBatchCard'
import { Avatar } from './Avatar'
import { OutputStrip } from './OutputStrip'
import { ReportButton, findReportOutput } from '../OutputViewer'
import { formatTimecode } from '../../lib/review'
import { stepCredits, useEmployeeName } from './StepList'
import { aboutCredits, selectChatExecution } from './execution'
import type { Expert } from './types'

/**
 * 消息流里的办公室任务：负责人的一句话 + 任务卡（步骤 / 负责人 / 单步积分 / 合计）+ 最新进展与产出条。
 * 内容全部实时读 office 状态，不从聊天文本推导。
 */
export function TaskMessages({ taskId, experts, onOpenImage }: { taskId: string; experts: Expert[]; onOpenImage(paths: string[], index: number): void }) {
  const { store, state } = useOffice()
  const execution = useMemo(() => selectChatExecution(state, taskId), [state, taskId])
  const person = (employeeId: string) => {
    const employee = store.employees.find((item) => item.id === employeeId)
    return { name: employee?.name ?? employeeId, role: employee?.role ?? '', expert: experts.find((expert) => expert.id === employee?.expertId) }
  }
  if (!execution) {
    return <div className="self-center rounded-[14px] bg-[var(--bg-sunken)] px-3 py-1.5 text-[12px] text-[var(--ink-3)]" data-testid="task-missing">关联的办公室任务已不在列表里</div>
  }
  const { task } = execution
  const lines = state.chat.filter((line) => line.taskId === task.id && Boolean(line.text) && line.who !== 'boss' && line.who !== 'sys' && line.who !== 'approval')
  const intro = lines.find((line) => line.who === task.owner)
  const latest = [...lines].reverse().find((line) => line !== intro)
  const owner = person(task.owner)
  const running = task.steps.find((step) => step.status === 'running' && step.tools.some((tool) => tool.startsWith('image.')))
  const progressBy = latest ? person(latest.who) : execution.outputs.length ? person(execution.outputs[execution.outputs.length - 1].employeeId) : null
  return (
    <>
      <div className="flex gap-3.5" data-testid="task-message">
        <PersonAvatar person={owner} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 text-[13px] font-semibold leading-[1.4] text-ink">{owner.name}<span className="text-[11.5px] font-normal text-[var(--ink-3)]">{owner.role}</span></div>
          <div className="mt-1 select-text whitespace-pre-wrap leading-[1.7] text-ink">{intro?.text ?? (task.steps.length ? '已交给办公室。' : '收到，交给办公室拆解中…')}</div>
          <TaskCard execution={execution} />
        </div>
      </div>
      {progressBy && (latest || execution.outputs.length > 0 || running) && <div className="flex gap-3.5" data-testid="task-progress">
        <PersonAvatar person={progressBy} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 text-[13px] font-semibold leading-[1.4] text-ink">{progressBy.name}<span className="text-[11.5px] font-normal text-[var(--ink-3)]">{progressBy.role}</span></div>
          {latest && <div className="mt-1 select-text whitespace-pre-wrap leading-[1.7] text-ink">{latest.text}</div>}
          {(execution.outputs.length > 0 || running) && <OutputStrip className="mt-3" outputs={execution.outputs} running={running} onOpenImage={onOpenImage} />}
        </div>
      </div>}
    </>
  )
}

function TaskCard({ execution }: { execution: NonNullable<ReturnType<typeof selectChatExecution>> }) {
  const { task, approvals, estimatedCredits } = execution
  const { user } = useAccount()
  const { store } = useOffice()
  const nameOf = useEmployeeName()
  const [resuming, setResuming] = useState(false)
  const [resumeError, setResumeError] = useState('')
  const quote = approvals.find((approval) => approval.kind === 'quote')
  const confirmed = !quote && task.status !== 'draft' && task.status !== 'quoted' && task.status !== 'canceled'
  const comments = [...(task.comments ?? [])].sort((a, b) => a.atMs - b.atMs)
  const latestComment = comments[comments.length - 1]
  const resume = async () => {
    setResuming(true)
    setResumeError('')
    try { await store.src.resumeTask(task.id) } catch (e: any) { setResumeError(String(e?.message ?? e)) } finally { setResuming(false) }
  }
  return (
    <div className="mt-3 overflow-hidden rounded-[var(--r-xl)] bg-[var(--bg-card)] shadow-[var(--shadow-card)]" data-testid="task-card" data-task-id={task.id} data-task-status={task.status}>
      <div className="flex h-[46px] items-center gap-2.5 px-5 text-[13px] font-semibold text-ink">
        <ListChecks size={16} strokeWidth={1.6} />任务卡
        <span className="ml-auto flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-2)]">
          {task.status === 'draft' ? <Windmill size={13} spinning /> : confirmed && <i className="grid h-[18px] w-[18px] place-items-center rounded-full bg-[var(--ink)] text-[var(--bg-app)]"><Check size={10} strokeWidth={2.8} /></i>}
          {quote ? '待你确认' : confirmed && task.status !== 'done' && task.status !== 'failed' ? '已确认' : TASK_TXT[task.status]}
        </span>
      </div>
      {task.steps.length === 0 && <div className="mx-5 border-t border-[var(--divider)] py-3 text-[13px] text-[var(--ink-3)]">正在拆解步骤…</div>}
      {task.steps.map((step, index) => (
        <div key={step.id} className="mx-5 border-t border-[var(--divider)] py-2 text-[13px] text-ink" data-step-id={step.id}>
          <div className="flex items-center gap-3.5">
            <span className="w-5 shrink-0 text-[12px] font-medium tabular-nums text-[var(--ink-4)]">{String(index + 1).padStart(2, '0')}</span>
            <span className="min-w-0 flex-1 truncate" title={step.title}>{step.title}</span>
            <span className="w-[72px] shrink-0 truncate text-[12px] text-[var(--ink-3)]">{nameOf(step.expert)}</span>
            <span className="w-14 shrink-0 text-right tabular-nums text-[var(--ink-2)]">{stepCredits(step) || '—'}</span>
          </div>
          {step.status === 'running' && (step.startedAt !== undefined || !!step.note) && (
            <p className="mt-0.5 truncate pl-[34px] text-[12px] leading-[1.5] text-[var(--ink-3)]" data-testid="task-step-clock"><StepClock startedAt={step.startedAt} note={step.note} /></p>
          )}
          {step.summary && <p className="mt-0.5 line-clamp-2 pl-[34px] text-[12px] leading-[1.5] text-[var(--ink-3)]" title={step.summary} data-testid="task-step-summary">{step.summary}</p>}
          {step.status === 'failed' && (
            <p className="mt-0.5 flex items-start gap-1 pl-[34px] text-[12px] leading-[1.5] text-[var(--dot-wait)]" data-testid="task-step-error">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" /><span className="line-clamp-2 break-all">{step.error || '这一步失败了'}</span>
            </p>
          )}
        </div>
      ))}
      {(task.status === 'failed' || (task.status === 'canceled' && task.reason)) && (
        <div className="mx-5 flex items-start gap-2 border-t border-[var(--divider)] py-2 text-[12px] leading-[1.6] text-[var(--ink-2)]" data-testid="task-reason">
          <AlertTriangle size={13} className="mt-0.5 shrink-0 text-[var(--dot-wait)]" />
          <span className="min-w-0 flex-1 break-all">{task.reason || '有步骤没做成，可以从失败的那一步继续。'}</span>
          {task.status === 'failed' && (
            <button onClick={resume} disabled={resuming} data-testid="task-resume"
              className="shrink-0 rounded-[8px] bg-[var(--bg-sunken)] px-2 py-0.5 text-[12px] font-medium text-ink transition hover:bg-[var(--bg-hover)] disabled:opacity-50">
              {resuming ? '继续中…' : '继续'}
            </button>
          )}
        </div>
      )}
      {resumeError && <div role="alert" className="mx-5 border-t border-[var(--divider)] py-2 text-[12px] text-[var(--dot-wait)]">继续失败：{resumeError}</div>}
      {execution.outputs.length > 0 && (
        <div className="mx-5 flex min-h-[40px] items-center gap-2 border-t border-[var(--divider)] py-1.5">
          <ReportButton outputs={execution.outputs} />
          <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-3)]">
            {findReportOutput(execution.outputs)?.name ?? '产出可以点开预览（JSON / 报告 / 图片 / 视频）'}
          </span>
          {latestComment && (
            <span className="shrink-0 text-[11.5px] text-[var(--ink-4)]" data-testid="task-comment-count"
              title={`最新评论 ${formatTimecode(latestComment.atMs)} ${latestComment.text}`}>
              评论 {comments.length}
            </span>
          )}
          <span className="shrink-0 text-[11.5px] text-[var(--ink-4)]">产出 {execution.outputs.length}</span>
        </div>
      )}
      <div className="mt-1.5 flex min-h-[48px] flex-wrap items-center gap-2 bg-[var(--bg-sunken)] px-5 py-2 text-[13px] text-[var(--ink-2)]">
        合计<b className="font-semibold tabular-nums text-ink" data-testid="task-total">{aboutCredits(estimatedCredits)}</b>
        {quote ? <div className="ml-auto"><QuoteActions approval={quote} compact /></div>
          : user && <span className="ml-auto text-[12px] tabular-nums text-[var(--ink-3)]">余额 {user.credits.toLocaleString()}</span>}
      </div>
    </div>
  )
}

/** 办公室员工头像：复用专家团成员的仓仓头像；新员工没有对应专家时用名字首字 */
function PersonAvatar({ person }: { person: { name: string; expert?: Expert } }) {
  if (person.expert) return <Avatar expert={person.expert} size={36} />
  return <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--bg-sunken)] text-[13px] font-semibold text-[var(--ink-2)]" aria-hidden="true">{person.name.slice(0, 1)}</span>
}
