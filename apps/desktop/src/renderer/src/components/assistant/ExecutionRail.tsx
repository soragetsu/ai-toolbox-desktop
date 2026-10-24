import { useState } from 'react'
import { AlertTriangle, Check, Circle, File, FileText, Film, Image as ImageIcon, Music, PanelRightClose, PanelRightOpen } from 'lucide-react'
import type { ApprovalDecision, OutputRef, Step } from '@toolbox/office'
import { assetUrl } from '../AssetPreview'
import { Windmill } from '../ui/Windmill'
import { TASK_TXT, spendTxt } from '../office/shared/format'
import { useOffice } from '../office/shared/useOffice'
import type { ChatExecution, ExecutionApproval } from './execution'

/** 对话右侧执行栏：只渲染 selectChatExecution 返回的真实 office 数据。 */
export function ExecutionRail({ execution }: { execution: ChatExecution | null }) {
  const [collapsed, setCollapsed] = useState(false)
  if (!execution) return null
  const { task, approvals } = execution
  if (collapsed) {
    return (
      <aside className="flex w-10 shrink-0 flex-col items-center border-l border-[var(--divider)] bg-[var(--bg-card)] py-3" data-testid="execution-rail-collapsed">
        <button onClick={() => setCollapsed(false)} aria-label="展开执行栏" title="展开执行栏" className="relative grid h-8 w-8 place-items-center rounded-[10px] text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink">
          <PanelRightOpen size={16} strokeWidth={1.6} />
          {approvals.length > 0 && <span className="absolute -right-0.5 -top-0.5 grid min-w-4 h-4 place-items-center rounded-full bg-[var(--ink)] px-1 text-[10px] tabular-nums text-[var(--bg-app)]">{approvals.length}</span>}
        </button>
        <span className="mt-4 text-[12px] [writing-mode:vertical-rl] text-[var(--ink-3)]">执行 {execution.completedSteps}/{task.steps.length}</span>
      </aside>
    )
  }
  return (
    <aside className="flex w-[var(--rail-w)] shrink-0 flex-col border-l border-[var(--divider)] bg-[var(--bg-card)]" data-testid="execution-rail" data-task-id={task.id}>
      <div className="flex items-center gap-2 border-b border-[var(--divider)] px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-[16px] font-semibold text-ink">执行</h2>
            <span className="text-[12px] text-[var(--ink-3)]">{TASK_TXT[task.status]}</span>
          </div>
          <p className="mt-0.5 truncate text-[12px] text-[var(--ink-3)]" title={task.title}>{task.title}</p>
        </div>
        <button onClick={() => setCollapsed(true)} aria-label="收起执行栏" title="收起执行栏" className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink">
          <PanelRightClose size={16} strokeWidth={1.6} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-5">
        <section className="border-b border-[var(--divider)] py-4">
          <div className="flex items-baseline justify-between gap-3 text-[13px]">
            <span className="shrink-0 font-medium tabular-nums text-ink">{execution.completedSteps}/{task.steps.length} 步完成</span>
            <span className="text-right text-[12px] tabular-nums text-[var(--ink-2)]">已用 {task.spent.credits} / 预估 {execution.estimatedCredits} 积分</span>
          </div>
          {(task.spent.cloudCalls > 0 || task.spent.ownCalls > 0) && <p className="mt-1 text-right text-[12px] text-[var(--ink-3)]">云端 {task.spent.cloudCalls} 次 · 自用 {task.spent.ownCalls} 次</p>}
          <p className="mt-2 text-[12px] leading-relaxed text-[var(--ink-3)]">来自办公室{execution.source === 'office-active' ? '当前' : '指定'}任务，尚未与这段对话自动关联。</p>
        </section>

        <section aria-label="执行步骤" className="py-4">
          <h3 className="mb-3 text-[13px] font-medium text-[var(--ink-2)]">步骤</h3>
          <ol className="grid gap-1">
            {task.steps.map((step, index) => <StepRow key={step.id} step={step} index={index} />)}
          </ol>
        </section>

        {approvals.length > 0 && <section aria-label="待确认审批" className="border-t border-[var(--divider)] py-4">
          <h3 className="mb-3 text-[13px] font-medium text-[var(--ink-2)]">需要你确认（{approvals.length}）</h3>
          <div className="grid gap-3">{approvals.map((approval) => <ApprovalCard key={approval.id} approval={approval} />)}</div>
        </section>}

        {execution.outputs.length > 0 && <section aria-label="任务产出" className="border-t border-[var(--divider)] py-4">
          <h3 className="mb-3 text-[13px] font-medium text-[var(--ink-2)]">产出（{execution.outputs.length}）</h3>
          <div className="grid grid-cols-2 gap-2">{execution.outputs.map((output) => <OutputCard key={output.id} output={output} />)}</div>
        </section>}
      </div>
    </aside>
  )
}

function StepRow({ step, index }: { step: Step; index: number }) {
  const spent = spendTxt(step.spent)
  const estimate = step.estimate ? `约 ${step.estimate.credits} 积分` : '—'
  return (
    <li className="grid grid-cols-[16px_minmax(0,1fr)] gap-2 rounded-[10px] px-1 py-2" data-step-id={step.id} data-step-status={step.status}>
      <StepIcon step={step} />
      <div className="min-w-0">
        <div className="flex items-start gap-2 text-[13px] leading-5">
          <span className="min-w-0 flex-1 break-words text-ink"><span className="mr-1 tabular-nums text-[var(--ink-3)]">{index + 1}</span>{step.title}</span>
          <span className="shrink-0 text-right text-[12px] tabular-nums text-[var(--ink-3)]">{spent || estimate}</span>
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-[12px] text-[var(--ink-3)]">
          <EmployeeName id={step.expert} />
          <span className="ml-auto shrink-0">{step.note || (step.status === 'running' ? `${Math.round(step.progress)}%` : '')}</span>
        </div>
        {(step.status === 'running' || step.status === 'waiting_approval') && <div className="mt-2 h-1 overflow-hidden rounded-full bg-[var(--bg-hover)]" aria-label={`进度 ${Math.round(step.progress)}%`}>
          <div className="h-full rounded-full bg-[var(--ink-3)]" style={{ width: `${Math.max(0, Math.min(100, step.progress))}%` }} />
        </div>}
        {step.error && <p className="mt-1 break-words text-[12px] text-[var(--dot-wait)]">{step.error}</p>}
      </div>
    </li>
  )
}

function StepIcon({ step }: { step: Step }) {
  if (step.status === 'done') return <Check size={15} className="mt-0.5 text-[var(--dot-ok)]" aria-label="完成" />
  if (step.status === 'running') return <Windmill size={14} spinning className="mt-0.5 text-[var(--ink-2)]" label="进行中" />
  if (step.status === 'failed') return <AlertTriangle size={15} className="mt-0.5 text-[var(--dot-wait)]" aria-label="失败" />
  if (step.status === 'waiting_approval') return <Circle size={14} className="mt-0.5 fill-[var(--dot-wait)] text-[var(--dot-wait)]" aria-label="等待审批" />
  return <Circle size={14} className="mt-0.5 text-[var(--ink-4)]" aria-label={step.status === 'pending' ? '待开始' : '未执行'} />
}

function EmployeeName({ id }: { id: string }) {
  const { store } = useOffice()
  return <span className="truncate">{store.employees.find((employee) => employee.id === id)?.name ?? id}</span>
}

function ApprovalCard({ approval }: { approval: ExecutionApproval }) {
  const { store } = useOffice()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const decide = async (decision: ApprovalDecision) => {
    setPending(true); setError('')
    try {
      if (approval.kind === 'quote') await store.src.confirmQuote(approval.taskId, decision !== 'reject')
      else await store.src.resolveApproval(approval.id, decision)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setPending(false) }
  }
  return (
    <div className="rounded-[14px] bg-[var(--bg-sunken)] p-3" data-testid="execution-approval" data-approval-id={approval.id}>
      <div className="text-[13px] font-medium leading-5 text-ink">{approval.kind === 'quote' ? '确认任务报价' : approval.title}</div>
      {approval.desc && <p className="mt-1 break-words text-[12px] leading-relaxed text-[var(--ink-3)]">{approval.desc}</p>}
      <div className="mt-2 text-[12px] tabular-nums text-[var(--ink-2)]">{approval.kind === 'quote' ? `预估 ${approval.credits} 积分` : approval.credits > 0 ? `${approval.credits} 积分` : '积分暂不计'}</div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button disabled={pending} onClick={() => void decide('approve')} className="h-8 rounded-[9px] bg-[var(--ink)] px-3 text-[12px] font-medium text-[var(--bg-app)] transition disabled:opacity-40">{approval.kind === 'quote' ? '确认报价' : '批准'}</button>
        {approval.batch && approval.kind !== 'quote' && <button disabled={pending} onClick={() => void decide('approve_same_kind')} className="h-8 rounded-[9px] bg-[var(--bg-hover)] px-3 text-[12px] font-medium text-ink transition disabled:opacity-40">本任务同类都批准</button>}
        <button disabled={pending} onClick={() => void decide('reject')} className="h-8 rounded-[9px] px-2 text-[12px] text-[var(--ink-3)] transition hover:text-ink disabled:opacity-40">{approval.kind === 'quote' ? '取消任务' : '拒绝'}</button>
      </div>
      {error && <p role="alert" className="mt-2 break-words text-[12px] text-[var(--dot-wait)]">{error}</p>}
    </div>
  )
}

const OUTPUT_ICONS = { text: FileText, image: ImageIcon, video: Film, audio: Music, card: FileText, file: File }
function OutputCard({ output }: { output: OutputRef }) {
  const Icon = OUTPUT_ICONS[output.kind]
  return (
    <div className="min-w-0 overflow-hidden rounded-[12px] bg-[var(--bg-sunken)]" data-testid="execution-output">
      <div className="grid aspect-[16/9] place-items-center overflow-hidden bg-[var(--bg-hover)] text-[var(--ink-3)]">
        {output.kind === 'image' && output.ref ? <img src={assetUrl(output.ref)} alt={output.name} className="h-full w-full object-cover" /> : <Icon size={22} strokeWidth={1.4} />}
      </div>
      <p className="truncate px-2 py-2 text-[12px] text-[var(--ink-2)]" title={output.name}>{output.name}</p>
    </div>
  )
}
