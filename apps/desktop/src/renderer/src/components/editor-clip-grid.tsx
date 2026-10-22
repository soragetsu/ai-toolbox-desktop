import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { AlertCircle, Check, FolderOpen, ImageIcon, LayoutGrid, List, Loader2, Play, RefreshCw, Scissors, Search, VolumeX, X } from 'lucide-react'
import { Button, IconButton, Segmented, Switch, inputCls } from './ui'
import { baseName, extOf, fmtDur, mediaUrl } from './media'
import type { Cue } from './editor-speech'

/** 剪辑页的片段类型（Editor.tsx 与本组件共用） */
export interface MediaInfo { path: string; duration: number; hasVideo: boolean; hasAudio: boolean; width: number; height: number; isImage: boolean }
export interface Clip {
  id: string; path: string; info?: MediaInfo; start: number; duration?: number; error?: string; cues?: Cue[]; asr?: 'busy' | 'error'
  /** 来自哪个素材文件夹（重新扫描时只替换这些） */
  folder?: string
  /** 不参与混剪（文件夹素材里取消勾选，不删除） */
  excluded?: boolean
}

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'bmp']
export const isImageClip = (c: Clip) => c.info?.isImage ?? IMAGE_EXT.includes(extOf(c.path))
/** 片段在成片里的时长（秒）；未读取完时为 0 */
export const clipSeconds = (c: Clip | undefined, imageSeconds: number) =>
  !c?.info ? 0 : c.info.isImage ? c.duration || imageSeconds : Math.max(0, Math.min(c.duration || Infinity, c.info.duration - c.start))
/** 参与混剪的片段 */
export const isUsable = (c: Clip) => !!c.info && !c.error && !c.excluded

// ---------------- 缩略图：可见时才请求，页面侧合并成小批次 ----------------

const THUMB_WIDTH = 160
const THUMB_BATCH = 12
const THUMB_PARALLEL = 2
type Waiter = (thumb: string | null) => void
const thumbMem = new Map<string, string | null>()
const waiters = new Map<string, Set<Waiter>>()
let queue: { key: string; path: string; at: number }[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let running = 0

const thumbKey = (path: string, at: number) => `${at}|${path}`
const thumbAt = (c: Clip) => (isImageClip(c) ? 0 : Math.round((c.start || 0) * 10) / 10 + 0.3)

function settle(key: string, thumb: string | null) {
  thumbMem.set(key, thumb)
  waiters.get(key)?.forEach((w) => w(thumb))
  waiters.delete(key)
}

function pump() {
  timer = undefined
  // 滚出可见区域、已无人等待的请求直接丢弃
  queue = queue.filter((q) => waiters.get(q.key)?.size)
  while (running < THUMB_PARALLEL && queue.length) {
    const at = queue[0].at
    const batch = queue.filter((q) => q.at === at).slice(0, THUMB_BATCH)
    queue = queue.filter((q) => !batch.includes(q))
    running++
    window.toolbox.tools.invoke('editor.thumbs', { paths: batch.map((q) => q.path), width: THUMB_WIDTH, at }).then(
      (r: { items: { thumb?: string }[] }) => batch.forEach((q, i) => settle(q.key, r.items?.[i]?.thumb ?? null)),
      () => batch.forEach((q) => settle(q.key, null)),
    ).finally(() => { running--; if (queue.length && !timer) timer = setTimeout(pump, 0) })
  }
}

function requestThumb(path: string, at: number, cb: Waiter): () => void {
  const key = thumbKey(path, at)
  if (thumbMem.has(key)) { cb(thumbMem.get(key)!); return () => {} }
  let set = waiters.get(key)
  if (!set) {
    set = new Set()
    waiters.set(key, set)
    queue.push({ key, path, at })
    if (!timer) timer = setTimeout(pump, 40)
  }
  set.add(cb)
  const s = set
  return () => { s.delete(cb) }
}

/** 重新扫描时调用：文件可能已更新，丢掉页面侧的缩略图记录（插件侧按 mtime 自动失效） */
export function forgetThumbs(paths: string[]) {
  const ps = new Set(paths)
  for (const k of [...thumbMem.keys()]) if (ps.has(k.slice(k.indexOf('|') + 1))) thumbMem.delete(k)
}

let io: IntersectionObserver | null = null
const ioCallbacks = new WeakMap<Element, () => void>()
function observeOnce(el: Element, cb: () => void) {
  io ??= new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { ioCallbacks.get(e.target)?.(); ioCallbacks.delete(e.target); io!.unobserve(e.target) }
  }, { rootMargin: '160px' })
  ioCallbacks.set(el, cb)
  io.observe(el)
  return () => { ioCallbacks.delete(el); io?.unobserve(el) }
}

/** 素材缩略图：进入可见区域才请求 editor.thumbs，页面上不放 <video> */
export const Thumb = memo(function Thumb({ clip, className }: { clip: Clip; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const at = thumbAt(clip)
  const [thumb, setThumb] = useState<string | null | undefined>(() => thumbMem.get(thumbKey(clip.path, at)))
  useEffect(() => (ref.current && !visible ? observeOnce(ref.current, () => setVisible(true)) : undefined), [visible])
  useEffect(() => {
    if (!visible || clip.error) return
    setThumb(thumbMem.get(thumbKey(clip.path, at)))
    return requestThumb(clip.path, at, setThumb)
  }, [visible, clip.path, at, clip.error])
  return (
    <div ref={ref} className={clsx('grid place-items-center overflow-hidden bg-black/80 text-white/40', className)}>
      {thumb ? <img src={mediaUrl(thumb)} loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" />
        : clip.error || thumb === null ? (isImageClip(clip) ? <ImageIcon size={14} /> : <AlertCircle size={14} />) : null}
    </div>
  )
})

// ---------------- 裁剪输入 ----------------

export function TrimInputs({ clip, onChange, imageSeconds }: { clip: Clip; onChange: (c: Clip) => void; imageSeconds: number }) {
  const max = clip.info?.duration ?? 0
  const num = 'w-16 rounded-lg border border-line bg-fill px-2 py-1 text-xs tabular-nums outline-none focus:border-brand/60'
  if (clip.info?.isImage)
    return <label className="flex items-center gap-1.5 text-[11px] text-zinc-500">停留<input type="number" min={0.5} step={0.5} placeholder={String(imageSeconds)} value={clip.duration ?? ''} onChange={(e) => onChange({ ...clip, duration: +e.target.value || undefined })} className={num} />秒</label>
  return (
    <div className="flex items-center gap-2 text-[11px] text-zinc-500">
      <label className="flex items-center gap-1">从<input type="number" min={0} max={max} step={0.1} value={clip.start} onChange={(e) => onChange({ ...clip, start: Math.min(Math.max(0, +e.target.value), Math.max(0, max - 0.1)) })} className={num} />秒</label>
      <label className="flex items-center gap-1">取<input type="number" min={0.1} step={0.1} placeholder="全部" value={clip.duration ?? ''} onChange={(e) => onChange({ ...clip, duration: +e.target.value > 0 ? +e.target.value : undefined })} className={num} />秒</label>
    </div>
  )
}

// ---------------- 文件夹素材卡片 ----------------

type Filter = 'all' | 'video' | 'image' | 'excluded' | 'failed'
type View = 'grid' | 'list'
const VIEW_KEY = 'editor.folderView'
const HEIGHT = 420
const GAP = 8
const MIN_CELL = 72
const LABEL_H = 18
const LIST_ROW = 52
const OVERSCAN = 2

interface GridProps {
  dir: string
  /** 只含该文件夹的片段，按文件名顺序 */
  clips: Clip[]
  imageSeconds: number
  busy?: boolean
  onRescan: () => void
  onRemoveFolder: () => void
  onChange: (c: Clip) => void
  /** 批量修改：ids 为空表示整个文件夹 */
  onPatchMany: (ids: string[] | null, patch: (c: Clip) => Partial<Clip>) => void
  onPreview: (path: string) => void
}

export function FolderClipGrid({ dir, clips, imageSeconds, busy, onRescan, onRemoveFolder, onChange, onPatchMany, onPreview }: GridProps) {
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [view, setViewRaw] = useState<View>(() => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid' } catch { return 'grid' } })
  const setView = (v: View) => { setViewRaw(v); try { localStorage.setItem(VIEW_KEY, v) } catch {} }
  const [maxSec, setMaxSec] = useState('')
  const [open, setOpen] = useState<{ id: string; rect: DOMRect } | null>(null)

  const stats = useMemo(() => {
    let done = 0, failed = 0, excluded = 0, used = 0, seconds = 0, images = 0
    for (const c of clips) {
      if (c.info || c.error) done++
      if (c.error) failed++
      if (c.excluded) excluded++
      if (isImageClip(c)) images++
      if (isUsable(c)) { used++; seconds += clipSeconds(c, imageSeconds) }
    }
    return { done, failed, excluded, used, seconds, images }
  }, [clips, imageSeconds])

  const shown = useMemo(() => {
    const kw = q.trim().toLowerCase()
    return clips.filter((c) => {
      if (kw && !baseName(c.path).toLowerCase().includes(kw)) return false
      switch (filter) {
        case 'video': return !isImageClip(c)
        case 'image': return isImageClip(c)
        case 'excluded': return !!c.excluded
        case 'failed': return !!c.error
        default: return true
      }
    })
  }, [clips, filter, q])

  const toggle = useCallback((c: Clip) => onChange({ ...c, excluded: !c.excluded }), [onChange])
  const openPanel = useCallback((id: string, el: HTMLElement) => setOpen({ id, rect: el.getBoundingClientRect() }), [])
  const openClip = open ? clips.find((c) => c.id === open.id) : undefined
  const filtered = filter !== 'all' || !!q.trim()
  const applyMax = () => {
    const s = Math.max(0, +maxSec || 0)
    onPatchMany(null, (c) => (isImageClip(c) ? {} : { duration: s > 0 ? s : undefined }))
  }

  return (
    <div className="mb-3 rounded-[18px]" style={{ boxShadow: 'inset 0 0 0 1px var(--line)' }}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-3 text-xs">
        <FolderOpen size={14} className="shrink-0 text-accent" />
        <span className="min-w-0 max-w-[220px] truncate font-semibold text-ink" title={dir}>{baseName(dir.replace(/[\\/]+$/, '')) || dir}</span>
        <span className="text-sub tabular-nums">{clips.length} 个片段 · 参与 {stats.used} 个 · {fmtDur(stats.seconds)}</span>
        {stats.done < clips.length
          ? <span className="flex items-center gap-1 text-sub tabular-nums"><Loader2 size={11} className="animate-spin" />读取 {stats.done}/{clips.length}</span>
          : null}
        {stats.failed > 0 && <span className="text-red-400 tabular-nums">失败 {stats.failed}</span>}
        <span className="ml-auto flex items-center gap-1">
          <Button variant="quiet" size="sm" disabled={busy} onClick={onRescan} title="重新读取文件夹；已排除和裁剪设置按文件保留"><RefreshCw size={13} />重新扫描</Button>
          <Segmented inline size="sm" value={view} onChange={setView} options={[{ value: 'grid', label: <LayoutGrid size={13} />, title: '网格' }, { value: 'list', label: <List size={13} />, title: '列表' }]} />
          <IconButton size={26} title="移除这个文件夹的素材" className="hover:!text-danger" onClick={onRemoveFolder}><X size={13} /></IconButton>
        </span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
        <Segmented inline size="sm" value={filter} onChange={setFilter} options={[
          { value: 'all', label: '全部' }, { value: 'video', label: `视频 ${clips.length - stats.images}` }, { value: 'image', label: `图片 ${stats.images}` },
          { value: 'excluded', label: `已排除 ${stats.excluded}` }, { value: 'failed', label: `失败 ${stats.failed}` },
        ]} />
        <label className="relative min-w-[120px] flex-1">
          <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sub" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="按文件名搜索" className={clsx(inputCls, '!h-7 !py-0 !pl-7 text-xs')} />
        </label>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 px-3 pb-2 text-[11px] text-sub">
        <button className="hover:text-ink" onClick={() => onPatchMany(filtered ? shown.map((c) => c.id) : null, () => ({ excluded: false }))}>{filtered ? '勾选筛选结果' : '全选'}</button>
        <span className="opacity-40">|</span>
        <button className="hover:text-ink" onClick={() => onPatchMany(filtered ? shown.map((c) => c.id) : null, () => ({ excluded: true }))}>{filtered ? '排除筛选结果' : '全不选'}</button>
        <span className="ml-auto flex items-center gap-1.5">
          <Scissors size={12} />每段最多取
          <input type="number" min={0} step={0.5} value={maxSec} placeholder="不限" onChange={(e) => setMaxSec(e.target.value)} className="w-14 rounded-lg border border-line bg-fill px-2 py-0.5 text-xs tabular-nums outline-none focus:border-brand/60" />秒
          <Button variant="quiet" size="sm" className="!h-6" onClick={applyMax} title="应用到整个文件夹的视频片段（留空 = 不限）；图片停留时长不变">应用到全部</Button>
        </span>
      </div>
      {shown.length ? (
        <Windowed resetKey={`${view}|${filter}|${q}`} view={view} clips={shown} imageSeconds={imageSeconds} onToggle={toggle} onOpen={openPanel} onScroll={() => setOpen(null)} />
      ) : (
        <p className="grid h-24 place-items-center text-xs text-sub">{clips.length ? '没有符合条件的片段' : '文件夹里没有视频或图片'}</p>
      )}
      {open && openClip && (
        <ClipPanel clip={openClip} rect={open.rect} imageSeconds={imageSeconds} onChange={onChange} onPreview={onPreview} onClose={() => setOpen(null)} />
      )}
    </div>
  )
}

/** 固定行高窗口化：只渲染可见的几行 */
function Windowed({ resetKey, view, clips, imageSeconds, onToggle, onOpen, onScroll }: {
  resetKey: string; view: View; clips: Clip[]; imageSeconds: number; onToggle: (c: Clip) => void; onOpen: (id: string, el: HTMLElement) => void; onScroll: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [top, setTop] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const inner = Math.max(0, width - GAP * 2)
  const cols = view === 'list' ? 1 : Math.max(1, Math.floor((inner + GAP) / (MIN_CELL + GAP)))
  const cellW = view === 'list' ? inner : (inner - GAP * (cols - 1)) / cols
  const rowH = view === 'list' ? LIST_ROW : Math.round((cellW * 16) / 9) + LABEL_H + GAP
  const rows = Math.ceil(clips.length / cols)
  const first = Math.max(0, Math.floor(top / rowH) - OVERSCAN)
  const last = Math.min(rows - 1, Math.ceil((top + HEIGHT) / rowH) + OVERSCAN)
  const height = Math.min(HEIGHT, rows * rowH + GAP)
  // 切换视图 / 筛选 / 搜索时回到顶部
  useEffect(() => { if (ref.current) ref.current.scrollTop = 0; setTop(0) }, [resetKey])

  const items: ReactNode[] = []
  if (width > 0)
    for (let r = first; r <= last; r++)
      for (let k = 0; k < cols; k++) {
        const c = clips[r * cols + k]
        if (!c) break
        const x = GAP + k * (cellW + GAP), y = GAP + r * rowH
        items.push(view === 'list'
          ? <ListRow key={c.id} clip={c} x={x} y={y} w={cellW} imageSeconds={imageSeconds} onToggle={onToggle} onOpen={onOpen} />
          : <GridCell key={c.id} clip={c} x={x} y={y} w={cellW} imageSeconds={imageSeconds} onToggle={onToggle} onOpen={onOpen} />)
      }
  return (
    <div ref={ref} className="relative overflow-y-auto overflow-x-hidden rounded-b-[18px] border-t border-line" style={{ height }}
      onScroll={(e) => { setTop(e.currentTarget.scrollTop); onScroll() }}>
      <div style={{ height: rows * rowH + GAP }} />
      {items}
    </div>
  )
}

interface CellProps { clip: Clip; x: number; y: number; w: number; imageSeconds: number; onToggle: (c: Clip) => void; onOpen: (id: string, el: HTMLElement) => void }

function CheckBox({ on, onClick, className }: { on: boolean; onClick: () => void; className?: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} title={on ? '参与混剪（点击排除）' : '已排除（点击恢复）'} onClick={(e) => { e.stopPropagation(); onClick() }}
      className={clsx('grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] border transition', on ? 'border-accent bg-accent text-white' : 'border-white/70 bg-black/40 text-transparent', className)}>
      <Check size={12} strokeWidth={3} />
    </button>
  )
}

const trimmed = (c: Clip) => !isImageClip(c) && (c.start > 0 || !!c.duration)

const GridCell = memo(function GridCell({ clip: c, x, y, w, imageSeconds, onToggle, onOpen }: CellProps) {
  const h = Math.round((w * 16) / 9)
  const img = isImageClip(c)
  return (
    <div className="absolute" style={{ left: x, top: y, width: w }}>
      <button type="button" onClick={(e) => onOpen(c.id, e.currentTarget)} title={c.path}
        className={clsx('relative block w-full overflow-hidden rounded-lg transition', c.excluded && 'opacity-40 grayscale', c.error && 'ring-1 ring-red-400/70')} style={{ height: h }}>
        <Thumb clip={c} className="h-full w-full" />
        {!c.error && <span className="absolute left-1 top-1"><CheckBox on={!c.excluded} onClick={() => onToggle(c)} /></span>}
        {img && <ImageIcon size={12} className="absolute right-1 top-1 text-white/85" />}
        <span className="absolute inset-x-1 bottom-1 flex items-center justify-end gap-1 text-[10px] leading-none text-white">
          {c.error ? <span className="rounded bg-red-500/85 px-1 py-0.5">失败</span> : !c.info ? <Loader2 size={11} className="animate-spin text-white/70" /> : (
            <>
              {!img && !c.info.hasAudio && <span className="rounded bg-black/60 p-0.5" title="无音轨"><VolumeX size={10} /></span>}
              <span className="flex items-center gap-0.5 rounded bg-black/60 px-1 py-0.5 tabular-nums">{trimmed(c) && <Scissors size={9} />}{fmtDur(clipSeconds(c, imageSeconds))}</span>
            </>
          )}
        </span>
      </button>
      <p className={clsx('mt-0.5 truncate text-[10px] leading-4', c.excluded ? 'text-sub line-through' : 'text-sub-2')} title={baseName(c.path)}>{baseName(c.path)}</p>
    </div>
  )
})

const ListRow = memo(function ListRow({ clip: c, x, y, w, imageSeconds, onToggle, onOpen }: CellProps) {
  const i = c.info
  return (
    <div className={clsx('absolute flex items-center gap-2.5 rounded-lg px-1.5 hover:bg-fill', c.excluded && 'opacity-50')} style={{ left: x, top: y, width: w, height: LIST_ROW - 6 }}>
      {c.error ? <span className="w-[18px] shrink-0" /> : <CheckBox on={!c.excluded} onClick={() => onToggle(c)} className={c.excluded ? '!border-line !bg-transparent' : undefined} />}
      <button type="button" onClick={(e) => onOpen(c.id, e.currentTarget)} className="h-10 w-[22px] shrink-0 overflow-hidden rounded"><Thumb clip={c} className="h-full w-full" /></button>
      <button type="button" onClick={(e) => onOpen(c.id, e.currentTarget)} className="min-w-0 flex-1 text-left">
        <p className={clsx('truncate text-xs', c.excluded ? 'text-sub line-through' : 'text-ink-2')} title={c.path}>{baseName(c.path)}</p>
        <p className="truncate text-[10px] tabular-nums text-sub">
          {c.error ? <span className="text-red-400">{c.error}</span> : !i ? '读取中…' : <>
            {i.isImage ? '图片' : fmtDur(i.duration)} · {i.width}×{i.height}{!i.isImage && !i.hasAudio && <span className="ml-1 text-amber-400/80">无音轨</span>}
            {trimmed(c) && <span className="ml-1">· 取 {c.start ? `${c.start}s 起 ` : ''}{fmtDur(clipSeconds(c, imageSeconds))}</span>}
          </>}
        </p>
      </button>
    </div>
  )
})

/** 点小图弹出的小面板：预览、裁剪、排除 */
function ClipPanel({ clip, rect, imageSeconds, onChange, onPreview, onClose }: {
  clip: Clip; rect: DOMRect; imageSeconds: number; onChange: (c: Clip) => void; onPreview: (path: string) => void; onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const W = el.offsetWidth, H = el.offsetHeight
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - W - 8)
    const below = rect.bottom + 6
    const top = below + H <= window.innerHeight - 8 ? below : Math.max(8, rect.top - H - 6)
    setPos({ left, top })
  }, [rect])
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    // 下一帧再挂，避免打开面板的那次点击直接把它关掉
    const t = setTimeout(() => document.addEventListener('mousedown', down))
    document.addEventListener('keydown', key)
    return () => { clearTimeout(t); document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key) }
  }, [onClose])
  const i = clip.info
  // 挂到 body：卡片带 transform，fixed 定位和层级都会被它截住
  return createPortal(
    <div ref={ref} className="glass-pop fixed z-40 w-[300px] rounded-2xl p-3"
      style={pos ?? { left: rect.left, top: rect.bottom + 6, visibility: 'hidden' }}>
      <div className="flex gap-3">
        <button type="button" onClick={() => onPreview(clip.path)} className="group relative h-[96px] w-[54px] shrink-0 overflow-hidden rounded-lg" title="预览">
          <Thumb clip={clip} className="h-full w-full" />
          <span className="absolute inset-0 grid place-items-center bg-black/30 opacity-0 transition group-hover:opacity-100"><Play size={16} className="text-white" /></span>
        </button>
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="break-all text-xs font-medium leading-4 text-ink" title={clip.path}>{baseName(clip.path)}</p>
          <p className="text-[11px] tabular-nums text-sub">
            {clip.error ? <span className="text-red-400">{clip.error}</span> : !i ? '读取中…' : <>{i.isImage ? '图片' : fmtDur(i.duration)} · {i.width}×{i.height}{!i.isImage && !i.hasAudio && <span className="ml-1 text-amber-400/80">无音轨</span>}</>}
          </p>
          <div className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
            <span>参与混剪</span>
            <Switch checked={!clip.excluded} onChange={(v) => onChange({ ...clip, excluded: !v })} label="参与混剪" />
          </div>
        </div>
      </div>
      {i && !clip.error && <div className="mt-2.5 border-t border-line pt-2.5"><TrimInputs clip={clip} onChange={onChange} imageSeconds={imageSeconds} /></div>}
      <div className="mt-2.5 flex justify-end gap-1.5">
        <Button variant="quiet" size="sm" onClick={() => onPreview(clip.path)}><Play size={13} />预览</Button>
        <Button variant="quiet" size="sm" onClick={onClose}>关闭</Button>
      </div>
    </div>,
    document.body,
  )
}

