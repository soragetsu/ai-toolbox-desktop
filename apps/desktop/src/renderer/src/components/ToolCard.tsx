import { useEffect, useState } from 'react'
import { ChevronDown, Wrench, Loader2, CheckCircle2, XCircle, Image as ImageIcon, Clapperboard, Scissors, Headset, Magnet } from 'lucide-react'
import clsx from 'clsx'
import { ProgressBar } from './ui'
import { assetUrl } from './AssetPreview'

export interface ToolPart {
  kind: 'tool'
  id: string
  name: string
  input: unknown
  output?: unknown
  status: 'running' | 'done' | 'error'
}

/** 工具名 → 友好名称 / 图标 / 进度任务 ID */
const TOOL_META: Record<string, { label: string; icon: any; task?: string }> = {
  'image.generate': { label: 'AI 生图', icon: ImageIcon, task: 'image' },
  'image.history': { label: '查询素材库', icon: ImageIcon },
  'image.templates': { label: '生图模板库', icon: ImageIcon },
  'image.applyTemplate': { label: '套用生图模板', icon: ImageIcon },
  'video.generate': { label: 'AI 生视频', icon: Clapperboard, task: 'video' },
}
const PREFIX_ICON: Record<string, any> = { image: ImageIcon, video: Clapperboard, editor: Scissors, service: Headset, leads: Magnet }

export function toolMeta(name: string) {
  return TOOL_META[name] ?? { label: name, icon: PREFIX_ICON[name.split('.')[0]] ?? Wrench }
}

/** 从工具结果里找出图片路径（images: string[] 或 { path }[]） */
export function outputImages(output: unknown): string[] {
  const imgs = (output as any)?.images
  if (!Array.isArray(imgs)) return []
  return imgs.map((x: any) => (typeof x === 'string' ? x : x?.path)).filter((x: unknown): x is string => typeof x === 'string')
}

function summarize(part: ToolPart): string {
  if (part.status === 'running') return '执行中…'
  const o: any = part.output
  if (part.status === 'error' || o?.error) return String(o?.error ?? '执行失败')
  const imgs = outputImages(o)
  if (imgs.length) return `生成 ${imgs.length} 张图片`
  if (Array.isArray(o?.videos)) return `生成 ${o.videos.length} 个视频`
  const s = typeof o === 'string' ? o : JSON.stringify(o)
  return s && s.length > 80 ? s.slice(0, 80) + '…' : s || '完成'
}

export function ToolCard({ part, onOpenImage }: { part: ToolPart; onOpenImage?: (paths: string[], index: number) => void }) {
  const meta = toolMeta(part.name)
  const Icon = meta.icon
  const [open, setOpen] = useState(false)
  const [progress, setProgress] = useState<{ value: number; note?: string } | null>(null)
  const failed = part.status === 'error' || Boolean((part.output as any)?.error)
  const images = outputImages(part.output)

  useEffect(() => {
    if (part.status !== 'running' || !meta.task) return
    return window.toolbox.onProgress((p) => p.taskId === meta.task && setProgress({ value: p.value, note: p.note }))
  }, [part.status, meta.task])

  const inputEntries = Object.entries((part.input ?? {}) as Record<string, unknown>)

  return (
    <div className={clsx('overflow-hidden rounded-2xl border bg-canvas/60 text-xs', failed ? 'border-red-500/30' : 'border-line')}>
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-white/[0.03]">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent/15 text-accent"><Icon size={13} /></span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-zinc-200">{meta.label}</span>
          <span className={clsx('block truncate', failed ? 'text-red-400' : 'text-zinc-500')}>{summarize(part)}</span>
        </span>
        {part.status === 'running' ? <Loader2 size={14} className="animate-spin text-brand-2" /> : failed ? <XCircle size={14} className="text-red-400" /> : <CheckCircle2 size={14} className="text-emerald-400" />}
        <ChevronDown size={14} className={clsx('text-zinc-500 transition', open && 'rotate-180')} />
      </button>
      {part.status === 'running' && progress && (
        <div className="px-3 pb-2">
          <ProgressBar value={progress.value} />
          <div className="mt-1 flex justify-between text-[10px] text-zinc-500"><span>{progress.note}</span><span>{Math.round(progress.value * 100)}%</span></div>
        </div>
      )}
      {images.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5 px-3 pb-3">
          {images.map((p, i) => (
            <button key={p} onClick={() => onOpenImage?.(images, i)} className="group relative aspect-square overflow-hidden rounded-lg border border-line">
              <img src={assetUrl(p)} className="h-full w-full object-cover transition group-hover:scale-105" />
            </button>
          ))}
        </div>
      )}
      {open && (
        <div className="space-y-2 border-t border-line px-3 py-2">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">{part.name}</div>
          {inputEntries.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {inputEntries.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-zinc-500">{k}</dt>
                  <dd className="select-text break-all text-zinc-300">{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
                </div>
              ))}
            </dl>
          )}
          {part.output !== undefined && (
            <pre className="max-h-40 select-text overflow-auto rounded-lg bg-fill p-2 font-mono text-[10px] text-zinc-400">{JSON.stringify(part.output, null, 2)}</pre>
          )}
        </div>
      )}
    </div>
  )
}
