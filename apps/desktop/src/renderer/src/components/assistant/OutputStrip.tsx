import { useState } from 'react'
import { File, FileText, Film, FolderOpen, Image as ImageIcon, Music } from 'lucide-react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { EASE } from '../../lib/motion'
import type { OutputRef, Step } from '@toolbox/office'
import { OutputViewer, openInFolder, outputPreviewKind, outputSrc } from '../OutputViewer'
import { Windmill } from '../ui/Windmill'

const ICONS = { text: FileText, image: ImageIcon, video: Film, audio: Music, card: FileText, file: File }
const KIND_TXT = { json: 'JSON', markdown: 'MD', text: '文本', image: '图片', video: '视频', other: '文件' }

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

/**
 * 一张产出卡：点开预览（图片 / 视频 = AssetPreview，JSON / Markdown / 文本 = 内置只读预览，其它文件 = 在文件夹中显示）；
 * 悬停高亮描边并在右上角露出「在文件夹中显示」。onClick 给图片留了父级相册入口。
 */
export function OutputThumb({ output, size, onClick }: { output: OutputRef; size: number | 'fill'; onClick?(): void }) {
  const Icon = ICONS[output.kind]
  const style = size === 'fill' ? undefined : { width: size, height: size }
  const kind = outputPreviewKind(output)
  const [viewer, setViewer] = useState(false)
  const open = () => {
    if (kind === 'image' && onClick) { onClick(); return }
    if (kind === 'other') { openInFolder(output); return }
    setViewer(true)
  }
  return (
    <>
      <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18, ease: EASE }}
        style={style} data-testid="execution-output" data-output-kind={kind}
        className={clsx('group relative min-w-0 shrink-0 overflow-hidden rounded-[var(--r-md)] bg-[var(--bg-card)] text-left shadow-[var(--shadow-card)] transition-shadow duration-150 hover:shadow-[0_0_0_1.5px_var(--ink-3),var(--shadow-raise)]', size === 'fill' && 'aspect-[4/3] w-full')}>
        <button type="button" onClick={open} title={`${output.name}（点击预览）`} aria-label={`预览 ${output.name}`}
          className="block h-full w-full cursor-pointer overflow-hidden text-left">
          {output.kind === 'image' && output.ref
            ? <img src={outputSrc(output.ref)} alt={output.name} className="h-full w-full object-cover" />
            : <span className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[var(--bg-sunken)] px-2 text-[var(--ink-3)]">
                <Icon size={20} strokeWidth={1.4} />
                <span className="line-clamp-2 w-full text-center text-[11px] leading-[1.35] text-[var(--ink-2)]">{output.name}</span>
                {(kind === 'json' || kind === 'markdown') && <span className="rounded-full bg-[var(--bg-card)] px-1.5 py-px text-[10px] text-[var(--ink-4)]">{KIND_TXT[kind]}</span>}
              </span>}
        </button>
        {output.ref && (
          <button type="button" onClick={(e) => { e.stopPropagation(); openInFolder(output) }} title="在文件夹中显示" aria-label={`在文件夹中显示 ${output.name}`}
            className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-[8px] bg-[var(--bg-card)] text-[var(--ink-3)] opacity-0 shadow-[var(--shadow-item)] transition-opacity duration-150 hover:text-ink group-hover:opacity-100 focus-visible:opacity-100"
            data-testid="output-reveal">
            <FolderOpen size={13} strokeWidth={1.7} />
          </button>
        )}
      </motion.div>
      <OutputViewer output={viewer ? output : null} onClose={() => setViewer(false)} />
    </>
  )
}
