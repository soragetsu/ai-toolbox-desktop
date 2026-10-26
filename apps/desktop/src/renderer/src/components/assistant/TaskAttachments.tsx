import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { File, FileVideo, FolderOpen, Image as ImageIcon, Images, Paperclip, X } from 'lucide-react'
import type { TaskFile } from '@toolbox/office'
import type { Asset } from '../../../../preload'
import { EASE } from '../../lib/motion'
import { AssetPicker } from '../AssetLibrary'

export function TaskAttachmentButton({ onAdd, disabled }: { onAdd(files: TaskFile[]): void; disabled?: boolean }) {
  const [menu, setMenu] = useState(false)
  const [library, setLibrary] = useState(false)
  const [assets, setAssets] = useState<Asset[]>([])
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menu) return
    const close = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setMenu(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menu])

  const pickLocal = async () => {
    setMenu(false)
    try { onAdd(await window.toolbox.files.pickFile()) } catch {}
  }
  const openLibrary = async () => {
    setMenu(false)
    setLibrary(true)
    try { setAssets(await window.toolbox.assets.list()) } catch { setAssets([]) }
  }

  return (
    <div ref={root} className="relative shrink-0">
      <AnimatePresence>
        {menu && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 4 }} transition={{ duration: 0.16, ease: EASE }}
            className="glass-pop absolute bottom-[calc(100%+8px)] left-0 z-30 w-44 rounded-[14px] p-1.5" data-testid="attachment-menu">
            <button onClick={() => void pickLocal()} className="flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-ink transition hover:bg-[var(--bg-hover)]">
              <FolderOpen size={15} className="text-[var(--ink-3)]" />本机文件
            </button>
            <button onClick={() => void openLibrary()} className="flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-ink transition hover:bg-[var(--bg-hover)]">
              <Images size={15} className="text-[var(--ink-3)]" />从素材库选
            </button>
          </motion.div>
        )}
      </AnimatePresence>
      <motion.button whileTap={{ scale: 0.96 }} transition={{ duration: 0.12 }} onClick={() => setMenu((value) => !value)} disabled={disabled}
        aria-label="添加附件" title="添加本机文件或素材库附件" data-testid="attachment-button"
        className="grid h-9 w-9 place-items-center rounded-full text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink disabled:opacity-40">
        <Paperclip size={17} strokeWidth={1.8} />
      </motion.button>
      <AssetPicker open={library} assets={assets} kind="all" title="从素材库选择附件" onClose={() => setLibrary(false)}
        onPick={(asset) => { onAdd([{ path: asset.path, name: asset.name, kind: asset.kind }]); setLibrary(false) }} />
    </div>
  )
}

export function TaskAttachmentChips({ files, onRemove }: { files: TaskFile[]; onRemove?(path: string): void }) {
  if (!files.length) return null
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="attachment-chips">
      <AnimatePresence initial={false}>
        {files.map((file) => {
          const Icon = file.kind === 'video' ? FileVideo : file.kind === 'image' ? ImageIcon : File
          return (
            <motion.span key={file.path} initial={{ opacity: 0, y: 2 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 2 }} transition={{ duration: 0.15, ease: EASE }}
              title={file.path} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-[9px] bg-[var(--bg-sunken)] pl-2 pr-1.5 text-[12px] text-[var(--ink-2)]">
              <Icon size={13} className="shrink-0 text-[var(--ink-3)]" />
              <span className="max-w-52 truncate">{file.name}</span>
              {onRemove && <button onClick={() => onRemove(file.path)} aria-label={`移除 ${file.name}`} className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink"><X size={12} /></button>}
            </motion.span>
          )
        })}
      </AnimatePresence>
    </div>
  )
}
