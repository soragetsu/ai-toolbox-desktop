import { useEffect, useRef, useState, type DragEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { File, FileVideo, Folder, FolderOpen, Image as ImageIcon, Images, Paperclip, X } from 'lucide-react'
import type { TaskFile } from '@toolbox/office'
import type { Asset } from '../../../../preload'
import { EASE } from '../../lib/motion'
import { AssetPicker } from '../AssetLibrary'
import { taskFileFromPath, workDirName } from './dispatch'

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

export function TaskWorkDirButton({ value, onChange, disabled }: { value?: string; onChange(path?: string): void; disabled?: boolean }) {
  const choose = async () => {
    try {
      const path = await window.toolbox.files.pickDir()
      if (path) onChange(path)
    } catch {}
  }
  return (
    <button onClick={() => void choose()} disabled={disabled} data-testid="workdir-button" title={value ? '更换项目文件夹' : '选择项目文件夹，产出优先保存到这里'}
      className="flex h-9 shrink-0 items-center gap-1.5 rounded-full px-2 text-[12px] text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink disabled:opacity-40">
      <Folder size={15} strokeWidth={1.8} /><span>项目文件夹</span>
    </button>
  )
}

export function TaskWorkDirChip({ path, onRemove }: { path?: string; onRemove?(): void }) {
  if (!path) return null
  return (
    <motion.span initial={{ opacity: 0, y: 2 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 2 }} transition={{ duration: 0.15, ease: EASE }}
      title={path} data-testid="workdir-chip" className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-[9px] bg-[var(--bg-sunken)] pl-2 pr-1.5 text-[12px] text-[var(--ink-2)]">
      <Folder size={13} className="shrink-0 text-[var(--ink-3)]" /><span className="max-w-52 truncate">{workDirName(path)}</span>
      {onRemove && <button onClick={onRemove} aria-label="移除项目文件夹" className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink"><X size={12} /></button>}
    </motion.span>
  )
}

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes('Files')

export function useTaskFileDrop(onAdd: (files: TaskFile[]) => void) {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)
  const dropProps = {
    onDragEnter(event: DragEvent) {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth.current++
      setDragging(true)
    },
    onDragOver(event: DragEvent) {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave(event: DragEvent) {
      if (!hasFiles(event)) return
      depth.current = Math.max(0, depth.current - 1)
      if (!depth.current) setDragging(false)
    },
    onDrop(event: DragEvent) {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth.current = 0
      setDragging(false)
      void (async () => {
        try {
          const files = await Promise.all(Array.from(event.dataTransfer.files).map(async (file) => {
            const path = window.toolbox.files.pathOf(file)
            if (!path || await window.toolbox.files.isDir(path)) return null
            return taskFileFromPath(path, file.name)
          }))
          const valid = files.filter((file): file is TaskFile => Boolean(file))
          if (valid.length) onAdd(valid)
        } catch {}
      })()
    },
  }
  return { dragging, dropProps }
}

export function TaskDropHint({ active }: { active: boolean }) {
  return (
    <AnimatePresence>
      {active && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16, ease: EASE }}
        data-testid="file-drop-hint" className="pointer-events-none absolute inset-0 z-40 grid place-items-center rounded-[inherit] border border-[var(--dot-run)] bg-[var(--bg-card)]/95 text-[13px] font-medium text-ink">
        松开以添加附件
      </motion.div>}
    </AnimatePresence>
  )
}
