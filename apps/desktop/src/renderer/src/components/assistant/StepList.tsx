import { AlertTriangle, Check } from 'lucide-react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { EASE } from '../../lib/motion'
import type { Step } from '@toolbox/office'
import { Windmill } from '../ui/Windmill'
import { useOffice } from '../office/shared/useOffice'

/** 办公室员工名（步骤负责人） */
export function useEmployeeName() {
  const { store } = useOffice()
  return (id: string) => store.employees.find((employee) => employee.id === id)?.name ?? id
}

/** 单步积分：真实花费 > 预估「约 N」> 不显示数字 */
export const stepCredits = (step: Step) => (step.spent.credits > 0 ? String(step.spent.credits) : step.estimate?.credits ? `约 ${step.estimate.credits}` : '')

/** 执行栏步骤清单：状态点 + 负责人 + 单步积分 + 细进度条 */
export function StepList({ steps }: { steps: Step[] }) {
  const nameOf = useEmployeeName()
  return (
    <ol aria-label="执行步骤" className="px-1">
      {steps.map((step) => {
        const dim = step.status === 'pending' || step.status === 'skipped' || step.status === 'canceled'
        const sub = step.status === 'waiting_approval' ? '等你确认'
          : step.status === 'running' ? `${nameOf(step.expert)}${step.note ? ` · ${step.note}` : ` · ${Math.round(step.progress)}%`}`
            : step.status === 'failed' ? (step.error || '失败')
              : step.status === 'pending' ? '' : step.status === 'skipped' ? '已跳过' : step.status === 'canceled' ? '已取消' : nameOf(step.expert)
        return (
          <li key={step.id} data-step-id={step.id} data-step-status={step.status}
            className="relative flex gap-3.5 pb-4 last:pb-1 before:absolute before:bottom-1 before:left-[10.5px] before:top-[26px] before:w-px before:bg-[var(--divider)] last:before:hidden">
            <motion.span key={step.status} className="relative z-[1] h-[22px] shrink-0" initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.15, ease: EASE }}>
              <StepIcon step={step} />
            </motion.span>
            <div className="min-w-0 flex-1">
              <div className={clsx('truncate text-[13px] leading-[22px]', dim ? 'text-[var(--ink-3)]' : 'font-medium text-ink')} title={step.title}>{step.title}</div>
              {step.status === 'done' && step.summary
                ? <p className="mt-0.5 line-clamp-2 text-[12px] leading-[1.5] text-[var(--ink-2)]" title={step.summary} data-testid="step-summary">
                    <span className="text-[var(--ink-3)]">{nameOf(step.expert)} · </span>{step.summary}
                  </p>
                : sub && <div className={clsx('truncate text-[12px] tabular-nums', step.status === 'failed' ? 'text-[var(--dot-wait)]' : 'text-[var(--ink-3)]')} title={sub}>{sub}</div>}
              {step.status === 'running' && <div className="mt-2 h-[3px] w-[150px] max-w-full overflow-hidden rounded-full bg-[var(--bg-hover)]" aria-label={`进度 ${Math.round(step.progress)}%`}>
                <i className="execution-progress block h-full rounded-full bg-[var(--ink)]" style={{ width: `${Math.max(0, Math.min(100, step.progress))}%` }} />
              </div>}
            </div>
            <span className={clsx('shrink-0 text-[12px] leading-[22px] tabular-nums', dim ? 'text-[var(--ink-3)]' : 'text-[var(--ink-2)]')}>{stepCredits(step)}</span>
          </li>
        )
      })}
    </ol>
  )
}

function StepIcon({ step }: { step: Step }) {
  const base = 'relative z-[1] grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full'
  if (step.status === 'done') return <span className={`${base} bg-[var(--ink)] text-[var(--bg-app)]`} aria-label="完成"><Check size={12} strokeWidth={2.6} /></span>
  if (step.status === 'running') return <span className={`${base} bg-[var(--bg-card)] shadow-[inset_0_0_0_1.5px_var(--ink)]`}><Windmill size={13} spinning className="text-ink" label="进行中" /></span>
  if (step.status === 'waiting_approval') return <span className={`${base} bg-[var(--bg-card)] shadow-[inset_0_0_0_1.5px_var(--ink)]`} aria-label="等你确认"><i className="h-[7px] w-[7px] rounded-full bg-[var(--dot-wait)]" /></span>
  if (step.status === 'failed') return <span className={`${base} bg-[var(--bg-card)] text-[var(--dot-wait)]`} aria-label="失败"><AlertTriangle size={13} /></span>
  return <span className={`${base} bg-[var(--bg-card)] shadow-[inset_0_0_0_1px_var(--line-input)]`} aria-label={step.status === 'pending' ? '待开始' : '未执行'} />
}
