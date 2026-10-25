import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Cangcang, type CangcangState } from './Cangcang'

/**
 * 统一空状态（UI-REVAMP-PLAN §4.7）：仓仓 + 一句话 + 可选主按钮。
 * 尺寸：page 96px（整页）/ card 56px（卡片、结果区）/ inline 24px（行内，横排）。
 * 仓仓状态：待命 idle（没东西）/ 思考 think（缺配置、出错）/ 工作中 work（加载中）。
 * `icon` 仅为兼容旧调用保留，传了也不再显示（统一用仓仓）。
 */
export type EmptySize = 'page' | 'card' | 'inline'
const PX: Record<EmptySize, number> = { page: 96, card: 56, inline: 24 }

export function EmptyState({ mascot = 'idle', size = 'card', title, desc, action, className, testId }: {
  mascot?: CangcangState
  size?: EmptySize
  title: ReactNode
  desc?: ReactNode
  action?: ReactNode
  className?: string
  testId?: string
  /** @deprecated 旧图标参数，已改用仓仓 */
  icon?: ReactNode
}) {
  // ≤40px 不画跑轮（UI-CALM §5.0）：小尺寸的「工作中」改用思考姿态
  const state = size !== 'page' && mascot === 'work' && PX[size] <= 40 ? 'think' : mascot
  if (size === 'inline') return (
    <div className={clsx('flex min-w-0 items-center gap-2 text-[13px] text-[var(--ink-3)]', className)} data-testid={testId ?? 'empty-state'}>
      <Cangcang state={state} size={24} className="h-6 w-6 object-contain" />
      <span className="min-w-0 truncate">{title}</span>
      {action && <span className="ml-auto shrink-0">{action}</span>}
    </div>
  )
  const page = size === 'page'
  return (
    <div className={clsx('flex flex-col items-center justify-center text-center', page ? 'gap-1 px-8 py-12' : 'gap-0.5 px-6 py-8', className)}
      data-testid={testId ?? 'empty-state'} role="status">
      <Cangcang state={state} size={PX[size]} className={clsx('object-contain', page ? 'mb-3 h-24 w-24' : 'mb-2 h-14 w-14')} />
      <div className={clsx('font-semibold leading-[1.25] text-ink', page ? 'text-[16px]' : 'text-[14px]')}>{title}</div>
      {desc && <div className="mt-1 max-w-[340px] text-[13px] leading-[1.6] text-[var(--ink-3)]">{desc}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
