import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { X, FolderOpen, Copy, Check, ChevronLeft, ChevronRight, RotateCcw, Clapperboard } from 'lucide-react'
import { Button } from './ui'
import { popIn } from '../lib/motion'

export interface PreviewItem {
  path: string
  name?: string
  kind?: 'image' | 'video'
  mtime?: number
  meta?: { prompt?: string; negative?: string; seed?: number; width?: number; height?: number; [k: string]: unknown }
}

export const assetUrl = (p: string) => window.toolbox.assets.url(p)

/** 素材放大预览（图片 / 视频）：左右键切换、Esc 关闭；支持复制、在文件夹中显示、复用参数、图片转视频 */
export function AssetPreview({ items, index, onClose, onIndex, onReuse, onToVideo, toVideoLabel = '生成视频', srcOf }: {
  items: PreviewItem[]
  index: number | null
  onClose: () => void
  onIndex: (i: number) => void
  onReuse?: (item: PreviewItem) => void
  onToVideo?: (item: PreviewItem) => void
  toVideoLabel?: string
  /** 自定义取址（办公室产出可能在项目文件夹，不在素材库时用 files.mediaUrl） */
  srcOf?: (path: string) => string
}) {
  const item = index == null ? null : items[index]
  const src = (p: string) => (srcOf ?? assetUrl)(p)
  const video = item?.kind === 'video'
  const [copied, setCopied] = useState(false)
  useEffect(() => setCopied(false), [index])
  useEffect(() => {
    if (index == null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1)
      if (e.key === 'ArrowRight' && index < items.length - 1) onIndex(index + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, items.length, onClose, onIndex])

  async function copy() {
    if (!item) return
    await window.toolbox.assets.copy(item.path)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  // 必须挂到 body：.glass 的 backdrop-filter 会让 fixed 定位相对于父容器
  return createPortal(
    <AnimatePresence>
      {item && (
        <motion.div className="fixed inset-0 z-50 flex bg-black/60 backdrop-blur-xl" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <div className="relative flex min-w-0 flex-1 items-center justify-center p-10">
            {video ? (
              <motion.video key={item.path} src={src(item.path)} controls autoPlay loop initial={{ scale: 0.94, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                className="max-h-full max-w-full rounded-[22px] bg-black shadow-[0_30px_80px_rgba(0,0,0,.45)]" onClick={(e) => e.stopPropagation()} />
            ) : (
              <motion.img key={item.path} src={src(item.path)} initial={{ scale: 0.94, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                className="max-h-full max-w-full rounded-[22px] object-contain shadow-[0_30px_80px_rgba(0,0,0,.45)]" onClick={(e) => e.stopPropagation()} />
            )}
            {index! > 0 && <NavBtn side="left" onClick={() => onIndex(index! - 1)} />}
            {index! < items.length - 1 && <NavBtn side="right" onClick={() => onIndex(index! + 1)} />}
          </div>
          <motion.aside {...popIn} className="glass-pop m-3 flex w-80 shrink-0 flex-col gap-4 rounded-[22px] p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">{video ? '视频详情' : '图片详情'}</span>
              <button onClick={onClose} className="grid h-8 w-8 place-items-center rounded-full text-sub hover:bg-fill hover:text-ink"><X size={16} /></button>
            </div>
            {item.meta?.prompt && <Info label="提示词">{item.meta.prompt}</Info>}
            {item.meta?.negative && <Info label="负面提示词">{item.meta.negative}</Info>}
            <div className="grid grid-cols-2 gap-3">
              {typeof item.meta?.model === 'string' && <Info label="模型">{item.meta.model}</Info>}
              {item.meta?.seed != null && item.meta?.provider !== 'grsai' && <Info label="种子"><span className="font-mono">{item.meta.seed}</span></Info>}
              {item.meta?.width && <Info label="尺寸">{item.meta.width}×{item.meta.height}</Info>}
              {video && typeof item.meta?.ratio === 'string' && <Info label="比例">{item.meta.ratio}</Info>}
              {video && typeof item.meta?.seconds === 'number' && <Info label="时长">{item.meta.seconds} 秒</Info>}
              {item.mtime && <Info label="时间">{new Date(item.mtime).toLocaleString('zh-CN', { hour12: false })}</Info>}
              <Info label="序号">{index! + 1} / {items.length}</Info>
            </div>
            <div className="mt-auto space-y-2">
              <Button className="w-full" onClick={copy}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? '已复制' : video ? '复制路径' : '复制图片'}</Button>
              <Button variant="ghost" className="w-full" onClick={() => window.toolbox.assets.reveal(item.path)}><FolderOpen size={15} />在文件夹中显示</Button>
              {onToVideo && !video && <Button variant="ghost" className="w-full" onClick={() => (onToVideo(item), onClose())}><Clapperboard size={15} />{toVideoLabel}</Button>}
              {onReuse && !video && item.meta?.prompt && <Button variant="ghost" className="w-full" onClick={() => (onReuse(item), onClose())}><RotateCcw size={15} />复用参数</Button>}
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[11px] text-zinc-500">{label}</div>
      <div className="select-text break-words text-xs leading-relaxed text-zinc-200">{children}</div>
    </div>
  )
}

function NavBtn({ side, onClick }: { side: 'left' | 'right'; onClick: () => void }) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight
  return (
    <button onClick={(e) => (e.stopPropagation(), onClick())}
      className={`absolute top-1/2 -translate-y-1/2 ${side === 'left' ? 'left-4' : 'right-4'} grid h-11 w-11 place-items-center rounded-full bg-white/15 text-[#fff] backdrop-blur-xl transition hover:bg-white/25 active:scale-95`}>
      <Icon size={18} />
    </button>
  )
}
