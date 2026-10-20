import clsx from 'clsx'
import type { ButtonHTMLAttributes, ReactNode } from 'react'

export function Button({ className, variant = 'primary', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' }) {
  return (
    <button {...p} className={clsx('inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition disabled:opacity-50',
      variant === 'primary' ? 'bg-gradient-to-r from-brand to-brand-2 text-white shadow-glow hover:brightness-110' : 'border border-line text-zinc-300 hover:bg-white/5', className)} />
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={clsx('rounded-xl2 border border-line bg-white/[0.03] p-5', className)}>{children}</div>
}

export function PageHeader({ title, desc }: { title: string; desc: string }) {
  return (
    <header className="mb-6">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-1 text-sm text-zinc-400">{desc}</p>
    </header>
  )
}

export const inputCls = 'w-full rounded-xl border border-line bg-black/20 px-3 py-2.5 text-sm outline-none transition placeholder:text-zinc-500 focus:border-brand/60 focus:ring-2 focus:ring-brand/20'

export function Label({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between text-xs text-zinc-400">
      <span>{children}</span>
      {hint && <span className="text-zinc-500">{hint}</span>}
    </div>
  )
}

/** 分段选择器（比例、模式等） */
export function Segmented<T extends string>({ value, options, onChange, className }: {
  value: T
  options: { value: T; label: ReactNode }[]
  onChange: (v: T) => void
  className?: string
}) {
  return (
    <div className={clsx('grid gap-1 rounded-xl border border-line bg-black/20 p-1', className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}
          className={clsx('rounded-lg px-2 py-1.5 text-xs transition', value === o.value ? 'bg-gradient-to-r from-brand/40 to-brand-2/20 text-white shadow-glow' : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** 品牌渐变进度条，value 为 0-1 */
export function ProgressBar({ value, className }: { value: number; className?: string }) {
  return (
    <div className={clsx('h-1.5 overflow-hidden rounded-full bg-white/[0.06]', className)}>
      <div className="h-full rounded-full bg-gradient-to-r from-brand to-brand-2 transition-[width] duration-300 ease-out" style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
    </div>
  )
}

export function StatusDot({ tone }: { tone: 'ok' | 'error' | 'idle' | 'busy' }) {
  return (
    <span className={clsx('inline-block h-2 w-2 rounded-full',
      tone === 'ok' && 'bg-emerald-400 shadow-[0_0_8px] shadow-emerald-400/60',
      tone === 'error' && 'bg-red-400',
      tone === 'idle' && 'bg-zinc-600',
      tone === 'busy' && 'animate-pulse bg-brand-2')} />
  )
}
