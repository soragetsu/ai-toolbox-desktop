import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { Upload } from 'lucide-react'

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
      className={clsx('relative cursor-pointer rounded-xl2 border border-dashed transition',
        over ? 'border-brand-2/70 bg-brand-2/10 shadow-glow' : 'border-line hover:border-brand/50 hover:bg-white/[0.03]', className)}
    >
      {children ?? (
        <div className="grid place-items-center py-8 text-center">
          <Upload className="text-zinc-500" />
          <p className="mt-2 text-sm text-zinc-400">点击选择或拖入文件</p>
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
      <div className="mb-1.5 flex justify-between text-xs text-zinc-400"><span className="truncate">{note ?? '处理中…'}</span><span className="tabular-nums">{Math.round(value * 100)}%</span></div>
      <div className="h-2 overflow-hidden rounded-full bg-white/5">
        <motion.div className="h-full rounded-full bg-gradient-to-r from-brand to-brand-2" animate={{ width: `${Math.max(2, value * 100)}%` }} transition={{ ease: 'easeOut', duration: 0.3 }} />
      </div>
    </div>
  )
}

export function Segmented<T extends string>({ options, value, onChange, className }: {
  options: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; className?: string
}) {
  return (
    <div className={clsx('grid gap-1 rounded-xl border border-line bg-black/20 p-1', className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}
          className={clsx('relative rounded-lg px-2 py-1.5 text-xs transition', value === o.value ? 'text-white' : 'text-zinc-400 hover:text-zinc-200')}>
          {value === o.value && <motion.span layoutId={`seg-${options.map((x) => x.value).join()}`} className="absolute inset-0 rounded-lg bg-gradient-to-r from-brand/40 to-brand-2/30 ring-1 ring-brand/50" />}
          <span className="relative inline-flex items-center justify-center gap-1.5">{o.label}</span>
        </button>
      ))}
    </div>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="flex w-full items-center justify-between text-sm text-zinc-300">
      <span>{label}</span>
      <span className={clsx('relative h-5 w-9 rounded-full transition', checked ? 'bg-gradient-to-r from-brand to-brand-2' : 'bg-white/10')}>
        <motion.span layout className={clsx('absolute top-0.5 h-4 w-4 rounded-full bg-white shadow', checked ? 'right-0.5' : 'left-0.5')} />
      </span>
    </button>
  )
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-xs text-zinc-400"><span>{label}</span>{hint && <span className="text-zinc-500">{hint}</span>}</div>
      {children}
    </div>
  )
}

export function SectionTitle({ icon, children, extra }: { icon: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center gap-2 text-sm font-medium">
      <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-brand/30 to-brand-2/20 text-brand-2">{icon}</span>
      {children}
      {extra && <span className="ml-auto">{extra}</span>}
    </div>
  )
}

/** 全屏视频预览 */
export function VideoModal({ src, onClose }: { src: string | null; onClose: () => void }) {
  if (!src) return null
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} onClick={onClose} className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-10 backdrop-blur-sm">
      <motion.video initial={{ scale: 0.96 }} animate={{ scale: 1 }} onClick={(e) => e.stopPropagation()} src={mediaUrl(src)} controls autoPlay className="max-h-full max-w-full rounded-xl2 shadow-glow" />
    </motion.div>
  )
}
