import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { EASE } from '../../lib/motion'
import { AlertTriangle, ArrowRight, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { useNav } from '../../lib/nav'
import { TASK_TXT } from '../office/shared/format'
import { useOffice } from '../office/shared/useOffice'
import { ApprovalBatchCard, QuoteActions } from './ApprovalBatchCard'
import { OutputThumb } from './OutputStrip'
import { ReportButton } from '../OutputViewer'
import { StepList } from './StepList'
import { ShellPromptCard } from './ShellPromptCard'
import type { ChatExecution } from './execution'

/**
 * 对话右侧执行栏（312px，可收起）：只渲染当前对话关联的办公室任务。
 * 步骤区自己滚动，审批与产出固定在下方，900 高不用滚动也能看到审批。
 */
export function ExecutionRail({ execution, onOpenImage }: { execution: ChatExecution | null; onOpenImage?(paths: string[], index: number): void }) {
  const [collapsed, setCollapsed] = useState(false)
  const [resuming, setResuming] = useState(false)
  const [resumeError, setResumeError] = useState('')
  const { store } = useOffice()
  const { go } = useNav()
  if (!execution) return null
  const { task, approvals, outputs, estimatedCredits, shellPrompt } = execution
  const quote = approvals.find((approval) => approval.kind === 'quote')
  const others = approvals.filter((approval) => approval.kind !== 'quote')
  const credits = others.filter((approval) => approval.kind === 'credits')
  const external = others.filter((approval) => approval.kind === 'external')
  const total = task.steps.length
  const ratio = estimatedCredits ? task.spent.credits / estimatedCredits : total ? execution.completedSteps / total : 0
  const calls = [task.spent.cloudCalls > 0 && `云端 ${task.spent.cloudCalls} 次`, task.spent.ownCalls > 0 && `自用 ${task.spent.ownCalls} 次`].filter(Boolean).join(' · ')
  const images = outputs.filter((output) => output.kind === 'image' && output.ref).map((output) => output.ref!)
  // 312 ↔ 40 宽度平滑收起，内容交叉淡入（UI-REVAMP-PLAN §6 动效：150–200ms）
  return (
    <motion.aside initial={false} animate={{ width: collapsed ? 40 : 312 }} transition={{ duration: 0.2, ease: EASE }}
      className="flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-[var(--bg-sidebar)]"
      data-testid={collapsed ? 'execution-rail-collapsed' : 'execution-rail'} data-task-id={task.id}>
      <AnimatePresence mode="wait" initial={false}>
        {collapsed ? <motion.div key="collapsed" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.1 }}
          className="flex h-full w-10 flex-col items-center py-3">
        <button onClick={() => setCollapsed(false)} aria-label="展开执行栏" title="展开执行栏" className="relative grid h-8 w-8 place-items-center rounded-[10px] text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink">
          <PanelRightOpen size={16} strokeWidth={1.6} />
          {approvals.length + (shellPrompt ? 1 : 0) > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-[var(--ink)] px-1 text-[10px] tabular-nums text-[var(--bg-app)]">{approvals.length + (shellPrompt ? 1 : 0)}</span>}
        </button>
        <span className="mt-4 text-[12px] text-[var(--ink-3)] [writing-mode:vertical-rl]">执行 {execution.completedSteps}/{total}</span>
        </motion.div> : <motion.div key="expanded" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.1 }}
          className="flex h-full min-h-0 w-[312px] flex-col px-5 pb-4 pt-4">
      <div className="flex items-center gap-2">
        <h2 className="text-[16px] font-semibold tracking-[var(--tracking-title)] text-ink">执行</h2>
        <span className="truncate text-[12px] text-[var(--ink-3)]">{TASK_TXT[task.status]}</span>
        <span className="ml-auto text-[12px] font-medium tabular-nums text-[var(--ink-2)]" data-testid="rail-progress">{execution.completedSteps} / {total}</span>
        <button onClick={() => setCollapsed(true)} aria-label="收起执行栏" title="收起执行栏" className="-mr-2 grid h-8 w-8 shrink-0 place-items-center rounded-[10px] text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink">
          <PanelRightClose size={16} strokeWidth={1.6} />
        </button>
      </div>

      <section className="mt-3 shrink-0 rounded-[var(--r-xl)] bg-[var(--bg-card)] px-5 py-4 shadow-[var(--shadow-card)]" aria-label="积分" data-testid="rail-credits">
        <div className="flex items-baseline gap-2">
          <b className="text-[length:var(--fs-num)] font-semibold leading-none tracking-[-.03em] tabular-nums text-ink">{task.spent.credits}</b>
          <span className="text-[13px] tabular-nums text-[var(--ink-3)]">{estimatedCredits ? `/ 约 ${estimatedCredits} 积分` : '积分 · 暂不计'}</span>
        </div>
        <div className="relative mt-4 h-1.5 overflow-hidden rounded-full bg-[var(--bg-hover)]" aria-label={estimatedCredits ? '积分进度' : '步骤进度'}>
          <i className="execution-progress absolute inset-y-0 left-0 rounded-full bg-[var(--ink)]" style={{ width: `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%` }} />
        </div>
        {(calls || !estimatedCredits) && <p className="mt-2 truncate text-[12px] text-[var(--ink-3)]">{calls || '还没有调用'}{!estimatedCredits && ' · 按步骤计进度'}</p>}
      </section>

      <div className="-mx-1 mt-4 min-h-[88px] flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-1 pt-1" data-testid="rail-steps">
        <StepList steps={task.steps} />
        {task.steps.length === 0 && <p className="px-1 text-[12px] text-[var(--ink-3)]">办公室正在拆解步骤…</p>}
      </div>

      {task.status === 'failed' && (
        <div className="mt-3 shrink-0 rounded-[var(--r-xl)] bg-[var(--bg-card)] p-4 shadow-[0_0_0_1.5px_var(--dot-wait),var(--shadow-card)]" data-testid="rail-failure">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-ink"><AlertTriangle size={14} className="shrink-0 text-[var(--dot-wait)]" />任务失败</div>
          <p className="mt-1.5 break-words text-[12px] leading-relaxed text-[var(--ink-2)]" data-testid="rail-failure-reason">{task.reason || '有步骤没做成，可以从失败的那一步继续。'}</p>
          <button onClick={async () => {
            setResuming(true); setResumeError('')
            try { await store.src.resumeTask(task.id) } catch (e: any) { setResumeError(String(e?.message ?? e)) } finally { setResuming(false) }
          }} disabled={resuming} data-testid="rail-resume"
            className="mt-3 h-8 rounded-[9px] bg-[var(--bg-hover)] px-3 text-[12px] font-medium text-ink transition hover:bg-[var(--bg-sunken)] disabled:opacity-50">
            {resuming ? '继续中…' : '从失败步骤继续'}
          </button>
          {resumeError && <p role="alert" className="mt-2 text-[12px] text-[var(--dot-wait)]">继续失败：{resumeError}</p>}
        </div>
      )}

      {shellPrompt && <div className="mt-3 shrink-0"><ShellPromptCard prompt={shellPrompt} employeeName={store.employees.find((e) => e.id === shellPrompt.employeeId)?.name} /></div>}

      <AnimatePresence initial={false}>{(quote || others.length > 0) && <motion.div key="approvals" exit={{ opacity: 0, y: -2 }} transition={{ duration: 0.15, ease: EASE }} className="mt-3 grid shrink-0 gap-3" aria-label="需要你确认">
        {quote && <div className="rounded-[var(--r-xl)] bg-[var(--bg-card)] p-4 shadow-[0_0_0_1.5px_var(--ink),var(--shadow-raise)]" data-testid="execution-approval" data-approval-id={quote.id}>
          <div className="flex items-center gap-2 text-[13px] font-semibold text-ink"><i className="h-[7px] w-[7px] rounded-full bg-[var(--dot-wait)]" />{quote.title || '确认报价，开工'}</div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--ink-3)]">{total} 步 · {aboutQuote(estimatedCredits)}；扣费或对外发送时会再单独问你。</p>
          <div className="mt-3"><QuoteActions approval={quote} /></div>
        </div>}
        {credits.length > 0 && <ApprovalBatchCard approvals={credits} />}
        {external.length > 0 && <ApprovalBatchCard approvals={external} />}
      </motion.div>}</AnimatePresence>

      {outputs.length > 0 && <section className="mt-4 shrink-0" aria-label="任务产出">
        <div className="flex items-center text-[13px] font-semibold text-ink">产出<span className="ml-1.5 font-medium tabular-nums text-[var(--ink-3)]">{outputs.length}</span>
          <ReportButton outputs={outputs} className="ml-2" />
          <button onClick={() => go('image', 'view=library')} className="ml-auto flex items-center gap-0.5 text-[12px] font-normal text-[var(--ink-2)] hover:text-ink">素材库<ArrowRight size={13} /></button>
        </div>
        <div className="mt-2.5 grid grid-cols-2 gap-2.5">
          {outputs.slice(-2).map((output) => <OutputThumb key={output.id} output={output} size="fill"
            onClick={output.kind === 'image' && output.ref && onOpenImage ? () => onOpenImage(images, images.indexOf(output.ref!)) : undefined} />)}
        </div>
      </section>}
        </motion.div>}
      </AnimatePresence>
    </motion.aside>
  )
}

const aboutQuote = (credits: number | null) => (credits ? `约 ${credits} 积分` : '积分暂不计')
