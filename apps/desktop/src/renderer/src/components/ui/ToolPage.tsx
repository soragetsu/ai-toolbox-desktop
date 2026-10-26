import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Check, Sparkles } from 'lucide-react'
import { useNav } from '../../lib/nav'
import { Card } from '../ui'

/**
 * 工具页统一骨架（UI-REVAMP-PLAN §4.4）：页头（标题 16/600 + 一句话 13 灰 + 右侧状态 / 交给仓仓）
 * + 左参数栏（默认 360，可滚动 + 吸底主按钮）+ 右结果区（文字页签 + 工具按钮）。各页只填内容。
 */
export function ToolPage({ title, desc, badge, actions, handoff, left, right, leftWidth = 360, testId }: {
  title: ReactNode
  desc?: ReactNode
  /** 页头右侧的状态（通道 / 模式） */
  badge?: ReactNode
  actions?: ReactNode
  /** 「交给仓仓」要带进新对话的草稿；不传则不显示按钮 */
  handoff?: string
  left?: ReactNode
  right: ReactNode
  leftWidth?: number
  testId?: string
}) {
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid={testId ?? 'tool-page'}>
      <header className="mb-3 flex min-h-[40px] shrink-0 items-center gap-3 px-1">
        <div className="min-w-0">
          <h1 className="truncate text-[16px] font-semibold leading-tight text-ink">{title}</h1>
          {desc && <p className="mt-0.5 truncate text-[13px] text-[var(--ink-3)]">{desc}</p>}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-3 text-[12px] text-[var(--ink-3)]">
          {badge}
          {actions}
          {handoff !== undefined && <HandoffButton text={handoff} />}
        </div>
      </header>
      <div className="grid min-h-0 flex-1 gap-4" style={{ gridTemplateColumns: left ? `${leftWidth}px minmax(0,1fr)` : 'minmax(0,1fr)' }}>
        {left}
        {right}
      </div>
    </div>
  )
}

/** 「交给仓仓」：把当前参数带进新对话 */
export function HandoffButton({ text }: { text: string }) {
  const { handoff } = useNav()
  return (
    <button type="button" onClick={() => handoff(text)} data-testid="handoff"
      className="flex h-8 items-center gap-1.5 rounded-[var(--r-sm)] px-2.5 text-[13px] text-[var(--ink-2)] transition hover:bg-fg/[0.06] hover:text-ink">
      <Sparkles size={14} strokeWidth={1.6} />交给仓仓
    </button>
  )
}

/** 左参数栏：可滚动的参数区 + 吸底的主按钮区（按钮上写积分预估） */
export function ParamPanel({ children, footer, className }: { children: ReactNode; footer?: ReactNode; className?: string }) {
  return (
    <Card hover={false} pad={false} className={clsx('flex min-h-0 flex-col', className)}>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">{children}</div>
      {footer && <div className="shrink-0 space-y-2 border-t border-[var(--line)] p-4">{footer}</div>}
    </Card>
  )
}

/** 文字页签（不用胶囊）：当前项深色 + 下划线 */
export function TextTabs<T extends string>({ value, options, onChange, className }: {
  value: T
  options: { value: T; label: ReactNode }[]
  onChange: (v: T) => void
  className?: string
}) {
  return (
    <div role="tablist" className={clsx('flex items-center gap-4', className)}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button key={o.value} type="button" role="tab" aria-selected={on} onClick={() => onChange(o.value)}
            className={clsx('relative h-8 text-[14px] transition-colors', on ? 'font-semibold text-ink' : 'text-[var(--ink-3)] hover:text-ink')}>
            {o.label}
            {on && <span className="absolute inset-x-0 -bottom-px h-[2px] rounded-full bg-[var(--ink)]" />}
          </button>
        )
      })}
    </div>
  )
}

/** 右结果区：文字页签 + 工具按钮 + 内容（空状态由各页放 EmptyState） */
export function ResultPane<T extends string>({ tabs, tab, onTab, title, actions, children, className, bodyClassName }: {
  tabs?: { value: T; label: ReactNode }[]
  tab?: T
  onTab?: (v: T) => void
  /** 没有页签时的标题 */
  title?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
}) {
  return (
    <Card hover={false} pad={false} className={clsx('flex min-h-0 min-w-0 flex-col', className)}>
      <div className="flex shrink-0 items-center gap-3 border-b border-[var(--line)] px-5 pt-1">
        {tabs && tab !== undefined && onTab ? <TextTabs value={tab} options={tabs} onChange={onTab} className="pt-1.5" /> : <div className="py-2 text-[14px] font-semibold text-ink">{title}</div>}
        {actions && <div className="ml-auto flex items-center gap-2 pb-1 pt-1">{actions}</div>}
      </div>
      <div className={clsx('min-h-0 flex-1 overflow-y-auto p-4', bodyClassName)}>{children}</div>
    </Card>
  )
}

export interface StepItem { id: string; label: string; hint?: string; done?: boolean }

/** 可点的竖向步骤（剪辑页）：当前步高亮，完成步打勾 */
export function StepList({ steps, current, onSelect }: { steps: StepItem[]; current: string; onSelect: (id: string) => void }) {
  return (
    <ol className="space-y-0.5" data-testid="step-list">
      {steps.map((s, i) => {
        const on = s.id === current
        return (
          <li key={s.id}>
            <button type="button" onClick={() => onSelect(s.id)} aria-current={on ? 'step' : undefined}
              className={clsx('flex w-full items-center gap-3 rounded-[var(--r-sm)] px-2.5 py-2 text-left transition', on ? 'bg-fg/[0.06]' : 'hover:bg-fg/[0.04]')}>
              <span className={clsx('grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] tabular-nums',
                on ? 'bg-[var(--ink)] text-[var(--bg-app)]' : s.done ? 'bg-fg/[0.1] text-ink' : 'text-[var(--ink-3)] shadow-[inset_0_0_0_1px_var(--line)]')}>
                {s.done && !on ? <Check size={11} strokeWidth={2} /> : i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className={clsx('block text-[14px]', on ? 'font-semibold text-ink' : 'text-[var(--ink-2)]')}>{s.label}</span>
                {s.hint && <span className="block truncate text-[12px] text-[var(--ink-3)]">{s.hint}</span>}
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}
