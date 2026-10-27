import type { ShellApprovalDetail as Detail } from '@toolbox/office'

/** 按行拆开（CRLF 归一），行数 = 实际会执行的行数 */
const linesOf = (text: string) => text.replace(/\r\n/g, '\n').split('\n')

/**
 * 带行号的全文：不设固定高度、不放进内部滚动框，所有行都直接铺开（宿主侧已限制行数 / 空行 / 空白，超限的命令根本不会送审），
 * 每行前有行号，空行也占一行号，用换行把内容挤到下面藏不住。
 */
function FullText({ text, testId }: { text: string; testId: string }) {
  const lines = linesOf(text)
  const width = String(lines.length).length
  return (
    <div className="rounded-[8px] bg-[var(--bg-sunken,#F5F6F8)] px-2.5 py-2 font-mono text-[11.5px] leading-[1.5] text-[var(--ink,#0B0B0C)]" data-testid={testId} data-lines={lines.length}>
      {lines.map((line, i) => (
        <div key={i} className="flex gap-2">
          <span className="shrink-0 select-none text-right text-[var(--ink-4,#A3A6AD)]" style={{ minWidth: `${width}ch` }}>{i + 1}</span>
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">{line || ' '}</span>
        </div>
      ))}
    </div>
  )
}

const stat = (text: string) => `共 ${linesOf(text).length} 行 · ${text.length} 字符`

/**
 * 命令审批的完整内容：命令原文、执行目录、本任务写过且可能被执行的脚本全文。
 * 全部原样展开（不截断、不放进固定高度的滚动框、不放进悬停提示），并标出行数 / 字符数——老板批的就是这里看到的内容。
 */
export function ShellApprovalDetail({ shell }: { shell: Detail }) {
  return (
    <div className="space-y-1.5" data-testid="shell-approval">
      <div className="text-[11px] text-[var(--ink-3,#6E7178)]">将在 <span className="break-all font-mono">{shell.cwd}</span> 执行这条命令（能读你电脑上的文件、能联网，请逐字看完再批）：</div>
      <div className="text-[11px] font-medium text-[var(--ink-2,#3A3D44)]" data-testid="shell-command-stat">命令全文（{stat(shell.command)}）</div>
      <FullText text={shell.command} testId="shell-command" />
      {shell.files?.map((f) => (
        <div key={f.path} className="space-y-1">
          <div className="text-[11px] text-[var(--ink-3,#6E7178)]">命令可能执行的脚本：<span className="font-mono">{f.path}</span>（{stat(f.content)}，全文）</div>
          <FullText text={f.content} testId="shell-file" />
        </div>
      ))}
    </div>
  )
}
