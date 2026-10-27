import { useState } from 'react'
import clsx from 'clsx'
import type { ApprovalDecision } from '@toolbox/office'
import { useOffice } from '../office/shared/useOffice'
import { aboutCredits, type ExecutionApproval } from './execution'
import { ShellApprovalDetail } from '../ShellApprovalDetail'

/** 审批只走现有 office:confirmQuote / office:resolveApproval */
export function useDecide() {
  const { store } = useOffice()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const run = async (list: { approval: ExecutionApproval; decision: ApprovalDecision }[]) => {
    setPending(true); setError('')
    try {
      for (const { approval, decision } of list) {
        if (approval.kind === 'quote') await store.src.confirmQuote(approval.taskId, decision !== 'reject')
        else await store.src.resolveApproval(approval.id, decision)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setPending(false) }
  }
  return { pending, error, run }
}

const btn = 'h-8 rounded-[9px] px-3 text-[12px] font-medium transition disabled:opacity-40'
const primary = `${btn} bg-[var(--ink)] text-[var(--bg-app)]`
const soft = `${btn} bg-[var(--bg-sunken)] text-ink hover:bg-[var(--bg-hover)]`
const quiet = `${btn} !px-2 font-normal text-[var(--ink-3)] hover:text-ink`

/** 报价确认（任务卡和执行栏共用） */
export function QuoteActions({ approval, compact }: { approval: ExecutionApproval; compact?: boolean }) {
  const { pending, error, run } = useDecide()
  return (
    <div className={clsx('flex flex-wrap items-center gap-2', compact && 'justify-end')}>
      <button disabled={pending} onClick={() => void run([{ approval, decision: 'approve' }])} className={primary} data-testid="quote-confirm">确认开工</button>
      <button disabled={pending} onClick={() => void run([{ approval, decision: 'reject' }])} className={quiet} data-testid="quote-reject">取消任务</button>
      {error && <span role="alert" className="w-full text-[12px] text-[var(--dot-wait)]">{error}</span>}
    </div>
  )
}

/**
 * 合并审批卡（UI-REVAMP-PLAN §5.2）：同一任务里待确认的扣积分 / 对外发送合在一张卡。
 * 「本任务都批准」= 可批量的选「本任务同类都批准」，其余单次批准；「逐项看」展开逐条批准 / 拒绝。
 * 含命令审批（dsh.shell）时：每条命令全文展示，只能逐条批准，不出现「同类都批准 / 本任务都批准」。
 */
export function ApprovalBatchCard({ approvals }: { approvals: ExecutionApproval[] }) {
  const { pending, error, run } = useDecide()
  const [expanded, setExpanded] = useState(false)
  if (!approvals.length) return null
  const external = approvals.every((approval) => approval.kind === 'external')
  const single = approvals.length === 1 ? approvals[0] : null
  const credits = approvals.reduce((sum, approval) => sum + (approval.credits || 0), 0)
  const head = external ? `还有 ${approvals.length} 项要对外发送，等你确认` : `还需 ${approvals.length} 次扣积分，合并确认`
  const all = (decision: ApprovalDecision) => approvals.map((approval) => ({ approval, decision: decision === 'approve' && approval.batch ? 'approve_same_kind' as const : decision }))
  const hasShell = approvals.some((approval) => !!approval.shell || approval.tool === 'dsh.shell')
  const perItem = expanded || (external && !single) || hasShell
  return (
    <div className="rounded-[var(--r-xl)] bg-[var(--bg-card)] p-4 shadow-[0_0_0_1.5px_var(--ink),var(--shadow-raise)]" data-testid="approval-batch" data-count={approvals.length}>
      <div className="flex items-center gap-2 text-[13px] font-semibold leading-5 text-ink">
        <i className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--dot-wait)]" />{head}
      </div>
      <ul className="mt-2">
        {approvals.map((approval) => (
          <li key={approval.id} className="py-1.5" data-testid="execution-approval" data-approval-id={approval.id}>
            <div className="flex min-h-[22px] items-center gap-3 text-[13px] text-[var(--ink-2)]">
              <span className="min-w-0 flex-1 truncate" title={approval.desc || approval.title}>{approval.title}</span>
              <span className="shrink-0 tabular-nums font-medium text-ink">{approval.kind === 'external' ? '对外发送' : aboutCredits(approval.credits, false)}</span>
            </div>
            {approval.shell && <div className="mt-1.5"><ShellApprovalDetail shell={approval.shell} /></div>}
            {perItem && !single && <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button disabled={pending} onClick={() => void run([{ approval, decision: 'approve' }])} className={`${soft} !h-7`} data-testid="approval-once">批准这次</button>
              {approval.batch && !approval.shell && <button disabled={pending} onClick={() => void run([{ approval, decision: 'approve_same_kind' }])} className={`${soft} !h-7`} data-testid="approval-same-kind">同类都批准</button>}
              <button disabled={pending} onClick={() => void run([{ approval, decision: 'reject' }])} className={`${quiet} !h-7`} data-testid="approval-reject-one">拒绝</button>
            </div>}
          </li>
        ))}
      </ul>
      {!external && credits === 0 && <p className="mt-1 text-[12px] text-[var(--ink-3)]">当前积分暂不计，确认后不会额外扣费</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {single ? (
          <>
            {single.batch && !single.shell && <button disabled={pending} onClick={() => void run([{ approval: single, decision: 'approve_same_kind' }])} className={primary} data-testid="approval-all">本任务都批准</button>}
            <button disabled={pending} onClick={() => void run([{ approval: single, decision: 'approve' }])} className={single.batch ? soft : primary} data-testid="approval-once">{single.batch ? '仅这次' : '批准'}</button>
            <button disabled={pending} onClick={() => void run([{ approval: single, decision: 'reject' }])} className={quiet} data-testid="approval-reject">拒绝</button>
          </>
        ) : !external && !hasShell && (
          <>
            <button disabled={pending} onClick={() => void run(all('approve'))} className={primary} data-testid="approval-all">本任务都批准</button>
            <button disabled={pending} onClick={() => setExpanded((value) => !value)} className={soft} aria-expanded={expanded} data-testid="approval-expand">{expanded ? '收起' : '逐项看'}</button>
            <button disabled={pending} onClick={() => void run(all('reject'))} className={quiet} data-testid="approval-reject">拒绝</button>
          </>
        )}
      </div>
      {error && <p role="alert" className="mt-2 break-words text-[12px] text-[var(--dot-wait)]">{error}</p>}
    </div>
  )
}
