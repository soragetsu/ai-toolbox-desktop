import { File, FileText, Film, Image as ImageIcon, Music } from 'lucide-react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { EASE } from '../../lib/motion'
import type { OutputRef, Step } from '@toolbox/office'
import { assetUrl } from '../AssetPreview'
import { Windmill } from '../ui/Windmill'
import { cloneRecordForVideo, isCloneBuildVideo, openCloneReview } from '../clone/CloneReviewDialog'

const ICONS = { text: FileText, image: ImageIcon, video: Film, audio: Music, card: FileText, file: File }

/** 产出条：真实 office 产出（有图显示图，没有就显示类型和名字）；正在生成的步骤给一格进度 */
export function OutputStrip({ outputs, running, size = 124, max = 6, onOpenImage, className }: {
  outputs: OutputRef[]; running?: Step | null; size?: number; max?: number
  onOpenImage?(paths: string[], index: number): void; className?: string
}) {
  const images = outputs.filter((output) => output.kind === 'image' && output.ref).map((output) => output.ref!)
  const shown = outputs.slice(-max)
  const more = outputs.length - shown.length
  return (
    <div className={clsx('flex flex-wrap gap-2.5', className)} data-testid="output-strip">
      {shown.map((output) => <OutputThumb key={output.id} output={output} size={size}
        onClick={output.kind === 'image' && output.ref && onOpenImage ? () => onOpenImage(images, images.indexOf(output.ref!)) : undefined} />)}
      {running && <div style={{ width: size, height: size }} className="flex flex-col items-center justify-center gap-2.5 rounded-[var(--r-md)] bg-[var(--bg-sunken)] text-[12px] tabular-nums text-[var(--ink-2)]" data-testid="output-generating">
        <Windmill size={24} spinning className="text-[var(--ink-3)]" label="生成中" />
        <span>生成中 {Math.round(running.progress)}%</span>
        <span className="h-[3px] w-[60%] overflow-hidden rounded-full bg-[var(--bg-hover)]"><i className="execution-progress block h-full rounded-full bg-[var(--ink)]" style={{ width: `${Math.max(4, Math.min(100, running.progress))}%` }} /></span>
      </div>}
      {more > 0 && <div style={{ width: size / 2, height: size }} className="grid place-items-center rounded-[var(--r-md)] bg-[var(--bg-sunken)] text-[12px] tabular-nums text-[var(--ink-3)]">+{more}</div>}
    </div>
  )
}

export function OutputThumb({ output, size, onClick }: { output: OutputRef; size: number | 'fill'; onClick?(): void }) {
  const Icon = ICONS[output.kind]
  const style = size === 'fill' ? undefined : { width: size, height: size }
  const cloneReview = output.kind === 'video' && output.ref && isCloneBuildVideo(output.ref) ? () => openCloneReview(cloneRecordForVideo(output.ref!)) : undefined
  const revealVideo = output.kind === 'video' && output.ref && !cloneReview ? () => { void window.toolbox.files.showInFolder(output.ref!) } : undefined
  const open = onClick ?? cloneReview ?? revealVideo
  return (
    <motion.button initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18, ease: EASE }} type="button" onClick={open} disabled={!open} title={`${output.name}${cloneReview ? ' · 点击审阅与修订' : revealVideo ? ' · 点击在文件夹中显示' : ''}`} style={style} data-testid="execution-output"
      className={clsx('group relative grid min-w-0 shrink-0 overflow-hidden rounded-[var(--r-md)] bg-[var(--bg-card)] text-left shadow-[var(--shadow-card)] disabled:cursor-default', size === 'fill' && 'aspect-[4/3] w-full')}>
      {output.kind === 'image' && output.ref
        ? <img src={assetUrl(output.ref)} alt={output.name} className="h-full w-full object-cover" />
        : <span className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[var(--bg-sunken)] px-2 text-[var(--ink-3)]">
            <Icon size={20} strokeWidth={1.4} />
            <span className="line-clamp-2 w-full text-center text-[11px] leading-[1.35] text-[var(--ink-2)]">{output.name}</span>
          </span>}
    </motion.button>
  )
}
