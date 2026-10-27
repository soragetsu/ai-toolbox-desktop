import type { ShellApprovalDetail as Detail } from '@toolbox/office'

/**
 * 命令审批的完整内容：命令原文、执行目录、本任务写过且可能被执行的脚本全文。
 * 全部原样展示（不截断、不放进悬停提示）——老板批的就是这里看到的内容。
 */
export function ShellApprovalDetail({ shell }: { shell: Detail }) {
  const pre = 'max-h-[240px] overflow-auto whitespace-pre-wrap break-all rounded-[8px] bg-[var(--bg-sunken,#F5F6F8)] px-2.5 py-2 font-mono text-[11.5px] leading-[1.5] text-[var(--ink,#0B0B0C)]'
  return (
    <div className="space-y-1.5" data-testid="shell-approval">
      <div className="text-[11px] text-[var(--ink-3,#6E7178)]">将在 <span className="break-all font-mono">{shell.cwd}</span> 执行这条命令（能读你电脑上的文件、能联网，请逐字看完再批）：</div>
      <pre className={pre} data-testid="shell-command">{shell.command}</pre>
      {shell.files?.map((f) => (
        <details key={f.path} open className="text-[11px] text-[var(--ink-3,#6E7178)]">
          <summary className="cursor-pointer">命令可能执行的脚本：<span className="font-mono">{f.path}</span>（{f.content.length} 字符，全文）</summary>
          <pre className={`${pre} mt-1`} data-testid="shell-file">{f.content}</pre>
        </details>
      ))}
    </div>
  )
}
