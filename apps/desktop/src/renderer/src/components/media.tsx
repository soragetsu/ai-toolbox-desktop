import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { Upload } from 'lucide-react'
import { ProgressBar as UiProgress, Segmented as UiSegmented, Switch } from './ui'

/** 剪辑 / 生视频 / 客服页共用的小组件与工具函数 */
export const mediaUrl = (p: string) => window.toolbox.files.mediaUrl(p)
export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p
export const extOf = (p: string) => (/\.([^.\\/]+)$/.exec(p)?.[1] ?? '').toLowerCase()
export const fmtDur = (s?: number) => {
  if (s == null || !Number.isFinite(s)) return '--:--'
  const m = Math.floor(s / 60)
  return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`
}
export const errMsg = (e: unknown) => String((e as any)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type Kind = 'video' | 'audio' | 'subtitle' | 'image' | 'doc'

export function DropZone({ kind, multiple = true, onFiles, children, className, title }: {
  kind?: Kind; multiple?: boolean; onFiles: (paths: string[]) => void; children?: ReactNode; className?: string; title?: string
}) {
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    depth.current = 0
    setOver(false)
    const paths = [...e.dataTransfer.files].map((f) => window.toolbox.files.pathOf(f)).filter(Boolean)
    if (paths.length) onFiles(multiple ? paths : paths.slice(0, 1))
  }
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={async () => { const p = await window.toolbox.files.open({ kind, multiple, title }); if (p.length) onFiles(p) }}
      onDragEnter={(e) => { e.preventDefault(); depth.current++; setOver(true) }}
      onDragLeave={() => { if (--depth.current <= 0) setOver(false) }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      className={clsx('relative cursor-pointer rounded-[18px] border border-dashed transition',
        over ? 'scale-[1.01] border-accent bg-accent/[0.08]' : 'border-fg/[0.16] bg-fg/[0.025] hover:border-accent/50 hover:bg-accent/[0.04]', className)}
    >
      {children ?? (
        <div className="grid place-items-center py-8 text-center">
          <span className="grid h-11 w-11 place-items-center rounded-full bg-fill text-sub-2"><Upload size={18} /></span>
          <p className="mt-2.5 text-[13px] text-sub">点击选择或拖入文件</p>
        </div>
      )}
    </div>
  )
}

export function useTaskProgress(taskId: string) {
  const [p, setP] = useState<{ value: number; note?: string } | null>(null)
  useEffect(() => {
    const off = window.toolbox.onProgress((x) => { if (x.taskId === taskId) setP({ value: x.value, note: x.note }) })
    return () => { off() }
  }, [taskId])
  return [p, setP] as const
}

export function ProgressBar({ value, note, className }: { value: number; note?: string; className?: string }) {
  return (
    <div className={className}>
      <div className="mb-1.5 flex justify-between text-xs text-sub"><span className="truncate">{note ?? '处理中…'}</span><span className="font-semibold tabular-nums text-ink-2">{Math.round(value * 100)}%</span></div>
      <UiProgress value={Math.max(0.02, value)} className="!h-2" />
    </div>
  )
}

/** 兼容旧调用：转用 ui 的苹果式分段控件（等分铺满） */
export function Segmented<T extends string>({ options, value, onChange, className }: {
  options: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; className?: string
}) {
  return <UiSegmented options={options} value={value} onChange={onChange} className={className} />
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <div className="flex w-full items-center justify-between gap-3 text-[13px] text-ink-2">
      <span className="cursor-pointer" onClick={() => onChange(!checked)}>{label}</span>
      <Switch checked={checked} onChange={onChange} label={typeof label === 'string' ? label : undefined} />
    </div>
  )
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2 text-xs"><span className="text-sub-2">{label}</span>{hint && <span className="truncate text-sub">{hint}</span>}</div>
      {children}
    </div>
  )
}

export function SectionTitle({ icon, children, extra }: { icon: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center gap-2.5 text-[14px] font-semibold tracking-tight">
      <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-fill text-ink-2">{icon}</span>
      {children}
      {extra && <span className="ml-auto">{extra}</span>}
    </div>
  )
}

/** 全屏视频预览 */
export function VideoModal({ src, onClose }: { src: string | null; onClose: () => void }) {
  if (!src) return null
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} onClick={onClose} className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-10 backdrop-blur-xl">
      <motion.video initial={{ scale: 0.94, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }} onClick={(e) => e.stopPropagation()} src={mediaUrl(src)} controls autoPlay className="max-h-full max-w-full rounded-[22px] shadow-[0_30px_80px_rgba(0,0,0,.45)]" />
    </motion.div>
  )
}
