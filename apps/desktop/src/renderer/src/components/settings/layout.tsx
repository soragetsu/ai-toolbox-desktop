import type { ReactNode } from 'react'
import clsx from 'clsx'

/**
 * 设置页的行式布局（UI-REVAMP-PLAN §4.5）：分组之间 32 留白，不再卡套卡；
 * 每项一行：左标题 14 + 说明 13 灰，右侧控件。
 */
export function SettingsSection({ title, desc, extra, children, testId }: { title: ReactNode; desc?: ReactNode; extra?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} className="settings-section">
      <header className="mb-6 flex items-start gap-4">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold leading-[1.25] text-ink">{title}</h2>
          {desc && <p className="mt-1.5 text-[13px] leading-[1.6] text-[var(--ink-3)]">{desc}</p>}
        </div>
        {extra && <div className="ml-auto flex shrink-0 items-center gap-2 pt-1 text-[13px] text-[var(--ink-3)]">{extra}</div>}
      </header>
      <div className="space-y-8">{children}</div>
    </section>
  )
}

export function SettingsGroup({ title, desc, children, className }: { title?: ReactNode; desc?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      {title && <h3 className="text-[14px] font-semibold text-ink">{title}</h3>}
      {desc && <p className="mt-1 text-[13px] leading-[1.6] text-[var(--ink-3)]">{desc}</p>}
      <div className={clsx('divide-y divide-[var(--divider)]', title || desc ? 'mt-2' : '')}>{children}</div>
    </div>
  )
}

export function SettingRow({ title, desc, control, children, className }: { title: ReactNode; desc?: ReactNode; control?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={clsx('py-4', className)}>
      <div className="flex items-center gap-6">
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-ink">{title}</div>
          {desc && <div className="mt-0.5 text-[13px] leading-[1.6] text-[var(--ink-3)]">{desc}</div>}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  )
}
