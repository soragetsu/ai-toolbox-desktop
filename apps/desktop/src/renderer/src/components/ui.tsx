import { forwardRef, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { AnimatePresence, animate, motion, type HTMLMotionProps } from 'framer-motion'
import clsx from 'clsx'
import { AlertTriangle, Check, CheckCircle2, ChevronDown, Info, XCircle } from 'lucide-react'
import { BOUNCE, EASE, SPRING, rise, stagger } from '../lib/motion'

/**
 * 基础组件（苹果风 + 毛玻璃）：
 * - 主操作：黑色胶囊（深色主题为白色）；次操作：白色胶囊
 * - 卡片：圆角 22、padding 22、玻璃背景 + 内描边 + 很淡的投影，hover 上浮 3px
 * - 分段控件：白色滑块弹簧滑动（layoutId）
 */

type BtnVariant = 'primary' | 'ghost' | 'quiet' | 'danger'
export function Button({ className, variant = 'primary', size = 'md', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <button {...p} className={clsx('pill',
      size === 'sm' && 'h-8 px-3 text-xs', size === 'md' && 'h-9 px-4 text-[13px]', size === 'lg' && 'h-12 rounded-[14px] px-5 text-sm',
      variant === 'primary' && 'pill-dark', variant === 'quiet' && 'pill-quiet', variant === 'danger' && 'pill-danger', className)} />
  )
}

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; size?: number }>(function IconButton({ className, active, size = 32, style, ...p }, ref) {
  return (
    <button ref={ref} {...p} style={{ width: size, height: size, ...style }}
      className={clsx('grid shrink-0 place-items-center rounded-full transition active:scale-[.92] disabled:opacity-40',
        active ? 'bg-primary text-on-primary' : 'text-sub-2 hover:bg-fg/[0.07] hover:text-ink', className)} />
  )
})

/** 卡片：放在 <Stagger> 内时自动依次浮入 */
export function Card({ className, children, hover = true, pad = true, ...p }: HTMLMotionProps<'div'> & { hover?: boolean; pad?: boolean; children?: ReactNode }) {
  return (
    <motion.div variants={rise} {...p} className={clsx('glass-card relative rounded-card', pad && 'p-[22px]', hover && 'card-hover', className)}>
      {children}
    </motion.div>
  )
}

/** 入场容器：子元素（Card / Rise）以 70ms 间隔依次浮入 */
export const Stagger = forwardRef<HTMLDivElement, HTMLMotionProps<'div'> & { delay?: number; gap?: number; children?: ReactNode }>(function Stagger({ className, children, delay, gap, ...p }, ref) {
  return <motion.div ref={ref} variants={stagger(delay, gap)} initial="hidden" animate="show" {...p} className={className}>{children}</motion.div>
})
export function Rise({ className, children, ...p }: HTMLMotionProps<'div'> & { children?: ReactNode }) {
  return <motion.div variants={rise} {...p} className={className}>{children}</motion.div>
}

export function PageHeader({ title, desc, actions, className }: { title: ReactNode; desc?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header className={clsx('mb-5 flex min-h-[44px] items-center gap-3 px-1', className)}>
      <div className="min-w-0">
        <h1 className="truncate text-[22px] font-bold leading-tight tracking-[-0.02em] text-ink">{title}</h1>
        {desc && <p className="mt-0.5 truncate text-xs text-sub">{desc}</p>}
      </div>
      {actions && <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  )
}

export const inputCls = 'field'

export function Label({ children, hint, className }: { children: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <div className={clsx('mb-2 flex items-center justify-between gap-2 text-xs text-sub', className)}>
      <span className="text-sub-2">{children}</span>
      {hint && <span className="truncate text-sub">{hint}</span>}
    </div>
  )
}

/** 卡片小标题（.lbl）：13px、中等字重 */
export function CardTitle({ children, extra, className }: { children: ReactNode; extra?: ReactNode; className?: string }) {
  return (
    <div className={clsx('flex items-center justify-between gap-3', className)}>
      <span className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-ink-2">{children}</span>
      {extra && <span className="flex shrink-0 items-center gap-2 text-xs text-sub">{extra}</span>}
    </div>
  )
}

/** 苹果式分段控件：白色滑块，切换时弹簧滑动 */
export function Segmented<T extends string>({ value, options, onChange, className, inline, size = 'md' }: {
  value: T
  options: { value: T; label: ReactNode; title?: string }[]
  onChange: (v: T) => void
  className?: string
  /** inline：按内容宽度排列（卡片头部用）；默认等分铺满 */
  inline?: boolean
  size?: 'sm' | 'md'
}) {
  const id = useId()
  return (
    <div role="tablist" className={clsx('relative gap-0.5 rounded-[10px] p-[3px]', inline ? 'inline-flex' : 'grid', className)}
      style={{ background: 'var(--seg-bg)', ...(inline ? {} : { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }) }}>
      {options.map((o) => {
        const on = value === o.value
        return (
          <button key={o.value} type="button" role="tab" aria-selected={on} title={o.title} onClick={() => onChange(o.value)}
            className={clsx('relative whitespace-nowrap rounded-lg transition-colors duration-200', size === 'sm' ? 'px-3 py-1 text-[11px]' : 'px-3.5 py-[5px] text-xs',
              on ? 'font-semibold text-ink' : 'text-sub hover:text-ink-2')}>
            {on && <motion.span layoutId={`seg-${id}`} transition={SPRING} className="absolute inset-0 rounded-lg" style={{ background: 'var(--knob)', boxShadow: 'var(--knob-shadow)' }} />}
            <span className="relative inline-flex items-center justify-center gap-1.5">{o.label}</span>
          </button>
        )
      })}
    </div>
  )
}

/** 开关（苹果式） */
export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={clsx('relative h-[26px] w-[44px] shrink-0 rounded-full transition-colors duration-300 disabled:opacity-40', checked ? 'bg-success' : 'bg-fg/[0.14]')}>
      <motion.span layout transition={SPRING} className={clsx('absolute top-[3px] h-5 w-5 rounded-full bg-[#fff] shadow-[0_2px_6px_rgba(0,0,0,.18)]', checked ? 'right-[3px]' : 'left-[3px]')} />
    </button>
  )
}

/** 进度条，value 为 0-1；首次出现时从左长出 */
export function ProgressBar({ value, className, tone = 'ink' }: { value: number; className?: string; tone?: 'ink' | 'accent' }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <div className={clsx('h-1.5 overflow-hidden rounded-full bg-fg/[0.08]', className)}>
      <motion.div className={clsx('h-full rounded-full', tone === 'ink' ? 'bg-ink' : 'bg-accent')} initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.4, ease: EASE }} />
    </div>
  )
}

/** 环形进度（生图卡片里的 62%） */
export function ProgressRing({ value, size = 56, label }: { value: number; size?: number; label?: ReactNode }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  const r = (size - 6) / 2
  const c = 2 * Math.PI * r
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={5} className="stroke-fg/[0.1]" />
        <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={5} strokeLinecap="round" className="stroke-ink"
          strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - pct / 100) }} transition={{ duration: 0.5, ease: EASE }} />
      </svg>
      <span className="absolute text-xs font-bold tabular-nums text-ink">{label ?? `${pct}%`}</span>
    </div>
  )
}

export function StatusDot({ tone }: { tone: 'ok' | 'error' | 'idle' | 'busy' | 'warn' }) {
  return (
    <span className={clsx('inline-block h-2 w-2 shrink-0 rounded-full',
      tone === 'ok' && 'bg-success', tone === 'error' && 'bg-danger', tone === 'warn' && 'bg-warning',
      tone === 'idle' && 'bg-faint/60', tone === 'busy' && 'animate-pulse bg-accent')} />
  )
}

/** 状态标签：高意向绿 / 跟进中灰 / 低意向红 / 警告橙 / 强调蓝 */
export function Chip({ tone = 'mid', children, className, round }: { tone?: 'ok' | 'mid' | 'bad' | 'warn' | 'accent'; children: ReactNode; className?: string; round?: boolean }) {
  return <span className={clsx('chip', `chip-${tone}`, round && 'rounded-full px-[9px] py-[3px]', className)}>{children}</span>
}

/** 提示条：info / warn / error / ok */
export function Notice({ tone = 'info', children, className, icon = true }: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode; className?: string; icon?: boolean }) {
  const Icon = tone === 'warn' ? AlertTriangle : tone === 'error' ? XCircle : tone === 'ok' ? CheckCircle2 : Info
  return (
    <div className={clsx('flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-5',
      tone === 'info' && 'bg-info/10 text-info', tone === 'warn' && 'chip-warn', tone === 'error' && 'chip-bad', tone === 'ok' && 'chip-ok', className)}>
      {icon && <Icon size={14} strokeWidth={1.9} className="mt-[3px] shrink-0" />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** 空状态 */
export function EmptyState({ icon, title, desc, action, className }: { icon?: ReactNode; title: ReactNode; desc?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={clsx('flex flex-col items-center justify-center gap-2 rounded-[18px] px-6 py-10 text-center', className)} style={{ background: 'var(--fill)' }}>
      {icon && <div className="mb-1 grid h-11 w-11 place-items-center rounded-full bg-fg/[0.06] text-sub">{icon}</div>}
      <div className="text-[13px] font-semibold text-ink-2">{title}</div>
      {desc && <div className="max-w-[320px] text-xs leading-5 text-sub">{desc}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

/** 数字滚动：从 0 计数到目标值，约 1.1s easeOut；小数部分用浅灰 */
export function CountUp({ value, decimals = 0, suffix, className, duration = 1.1 }: { value: number; decimals?: number; suffix?: ReactNode; className?: string; duration?: number }) {
  const [v, setV] = useState(0)
  const from = useRef(0)
  useEffect(() => {
    const ctl = animate(from.current, value, { duration, ease: [0.33, 1, 0.68, 1], onUpdate: (x) => setV(x) })
    from.current = value
    return () => ctl.stop()
  }, [value, duration])
  const int = Math.floor(v).toLocaleString('en-US')
  const dec = decimals > 0 ? (v - Math.floor(v)).toFixed(decimals).slice(1) : ''
  return <span className={clsx('big', className)}>{int}{(dec || suffix) && <em>{dec}{suffix}</em>}</span>
}

/** 单选卡片（生图引擎、语音接入方式等）：选中为强调色描边 + 右上角勾 */
export function ChoiceCard({ on, icon, title, badge, desc, onClick, className }: {
  on: boolean; icon?: ReactNode; title: ReactNode; badge?: ReactNode; desc?: ReactNode; onClick: () => void; className?: string
}) {
  return (
    <motion.button type="button" whileTap={{ scale: 0.98 }} onClick={onClick} aria-pressed={on}
      className={clsx('relative w-full rounded-[18px] p-4 pr-10 text-left transition-shadow duration-200', on ? 'bg-accent/[0.08] shadow-[0_0_0_2px_rgb(var(--c-accent))]' : 'bg-fill hover:shadow-[0_0_0_1px_var(--line)]', className)}>
      <div className={clsx('flex items-center gap-2 text-[13px] font-semibold text-ink', on ? '[&>svg]:text-accent' : '[&>svg]:text-sub')}>{icon}{title}{badge}</div>
      {desc && <p className="mt-2 text-xs leading-relaxed text-sub">{desc}</p>}
      {on && <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={SPRING} className="absolute right-3 top-3 grid h-5 w-5 place-items-center rounded-full bg-accent text-[#fff]"><Check size={12} /></motion.span>}
    </motion.button>
  )
}

/** 折叠区（「高级」选项等）：浅灰圆角底，展开时高度动画 */
export function Disclosure({ open, onToggle, title, extra, children, className, bodyClassName }: {
  open: boolean; onToggle: () => void; title: ReactNode; extra?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string
}) {
  return (
    <div className={clsx('rounded-[18px] bg-fill', className)}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-xs text-sub-2 transition hover:text-ink">
        <span className="flex min-w-0 items-center gap-2">{title}</span>
        <span className="flex shrink-0 items-center gap-2">{extra}<ChevronDown size={14} className={clsx('transition duration-300', open && 'rotate-180')} /></span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.3, ease: EASE }} className="overflow-hidden">
            <div className={clsx('px-4 pb-4', bodyClassName)}>{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** 测试结果行（连接成功 / 失败） */
export function TestLine({ ok, children, className }: { ok: boolean; children: ReactNode; className?: string }) {
  return (
    <div className={clsx('flex items-start gap-2 text-xs', ok ? 'text-success' : 'text-danger', className)}>
      <span className="mt-[5px] flex"><StatusDot tone={ok ? 'ok' : 'error'} /></span>
      <span className="min-w-0 select-text break-all">{children}</span>
    </div>
  )
}

/** 竖条组（本周产出）：弹性升起 */
export function Stripes({ count, tone = 'a', height = 34 }: { count: number; tone?: 'a' | 'b'; height?: number }) {
  return (
    <div className="flex gap-1">
      {Array.from({ length: count }, (_, i) => (
        <motion.i key={i} className="block w-[9px] rounded-[4px]" style={{ height, transformOrigin: 'bottom', background: tone === 'b' ? 'var(--bar-b)' : (i + 1) % 3 === 0 ? 'var(--bar-a2)' : 'var(--bar-a)' }}
          initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 0.6, delay: 0.6 + i * 0.06, ease: BOUNCE }} />
      ))}
    </div>
  )
}
