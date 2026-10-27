import { useState } from 'react'
import { Terminal } from 'lucide-react'
import { SHELL_RISK_TEXT, type ShellChoice, type ShellPrompt } from '@toolbox/office'
import { useOffice } from '../office/shared/useOffice'

/**
 * 「需要开启命令行能力」提示卡：员工需要执行命令但命令行能力没开（默认关闭）时由主进程发出，每个任务最多一张。
 * 三个选择走 office:shellAccess（主进程专用 IPC）；开启后每条命令仍要逐条审批。
 */
export function ShellPromptCard({ prompt, employeeName }: { prompt: ShellPrompt; employeeName?: string }) {
  const { store } = useOffice()
  const [busy, setBusy] = useState<ShellChoice | null>(null)
  const [err, setErr] = useState('')
  const choose = async (choice: ShellChoice) => {
    setBusy(choice); setErr('')
    try {
      if (!store.src.shellAccess) throw new Error('当前环境不支持')
      await store.src.shellAccess(prompt.taskId, choice)
    } catch (e: any) { setErr(String(e?.message ?? e)) } finally { setBusy(null) }
  }
  const btn = 'h-8 rounded-[9px] px-3 text-[12px] font-medium transition disabled:opacity-50'
  return (
    <div className="rounded-[var(--r-xl)] bg-[var(--bg-card)] p-4 shadow-[0_0_0_1.5px_var(--dot-wait),var(--shadow-raise)]" data-testid="shell-prompt" data-task-id={prompt.taskId}>
      <div className="flex items-center gap-2 text-[13px] font-semibold text-ink"><Terminal size={14} className="shrink-0 text-[var(--dot-wait)]" />需要开启命令行能力</div>
      <p className="mt-1.5 break-words text-[12px] leading-relaxed text-[var(--ink-2)]" data-testid="shell-prompt-purpose">
        {employeeName ?? '员工'}需要：{prompt.purpose}
      </p>
      {prompt.command && <pre className="mt-1.5 max-h-24 overflow-auto whitespace-pre-wrap break-all rounded-[8px] bg-[var(--bg-sunken)] px-2 py-1.5 font-mono text-[11px] text-[var(--ink-2)]">{prompt.command}</pre>}
      <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--ink-3)]">{SHELL_RISK_TEXT}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button disabled={!!busy} onClick={() => void choose('task')} data-testid="shell-prompt-task" className={`${btn} bg-[var(--ink)] text-[var(--bg-app)] hover:opacity-90`}>仅本任务开启</button>
        <button disabled={!!busy} onClick={() => void choose('always')} data-testid="shell-prompt-always" className={`${btn} bg-[var(--bg-hover)] text-ink hover:bg-[var(--bg-sunken)]`}>一直开启（可在设置关闭）</button>
        <button disabled={!!busy} onClick={() => void choose('deny')} data-testid="shell-prompt-deny" className={`${btn} text-[var(--ink-2)] hover:bg-[var(--bg-hover)]`}>不开启</button>
      </div>
      <p className="mt-2 text-[11px] text-[var(--ink-4)]">开启后，员工下一步才能用上命令；每条命令仍会单独请你审批。</p>
      {err && <p role="alert" className="mt-2 text-[12px] text-[var(--dot-wait)]">操作失败：{err}</p>}
    </div>
  )
}
