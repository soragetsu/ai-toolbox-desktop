import { forwardRef } from 'react'
import clsx from 'clsx'
import { Avatar } from './Avatar'
import type { Expert } from './types'

/**
 * 侧栏里的专家团入口：头像叠放（悬停扇开）+ 实时状态 + 未读徽章。
 * 展开的大厅从这张卡片的位置长出来，所以它始终可见，不随大厅淡出。
 */
export const ExpertEntry = forwardRef<HTMLButtonElement, { experts: Expert[]; working: Set<string>; busy: boolean; unread: number; onClick(): void }>(
  function ExpertEntry({ experts, working, busy, unread, onClick }, ref) {
    const first = experts.find((e) => working.has(e.id))
    const status = first ? `${first.name} 正在工作…` : busy ? '专家工作中…' : `${experts.length} 位在线`
    return (
      <button ref={ref} onClick={onClick} data-testid="experts-entry" aria-label="打开专家团（Ctrl 或 ⌘ + K）"
        className={clsx('xp-entry group relative mb-2.5 grid w-full gap-2.5 rounded-[18px] p-3 text-left transition-transform duration-300 ease-spring hover:-translate-y-px', busy && 'xp-busy')}>
        <span className="xp-fan flex">
          {experts.slice(0, 5).map((e, i) => <Avatar key={e.id} expert={e} size={30} working={working.has(e.id)} className={clsx('xp-stack', i > 0 && 'xp-stack-next')} />)}
        </span>
        <span className="grid min-w-0 gap-px">
          <b className="text-[13px] text-ink">专家团</b>
          <span className="truncate text-[11.5px] text-sub" data-testid="experts-status">{status}</span>
        </span>
        {unread > 0 && (
          <span className="badge-g absolute right-2.5 top-2.5 grid h-5 min-w-[20px] place-items-center rounded-md px-1 text-[11px] font-semibold tabular-nums" data-testid="experts-unread">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
    )
  },
)
