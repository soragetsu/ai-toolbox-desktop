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
