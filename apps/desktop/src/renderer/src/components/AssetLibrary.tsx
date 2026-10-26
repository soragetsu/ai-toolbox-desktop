import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import clsx from 'clsx'
import { Clapperboard, Maximize2, Play, X } from 'lucide-react'
import { EmptyState, Segmented } from './ui'
import { assetUrl } from './AssetPreview'
import { popIn, rowIn, stagger } from '../lib/motion'
import type { Asset } from '../../../preload'

/** 生图 / 生视频共用的素材库：生成素材、剪辑成片与复刻成片 */
export type AssetFilter = 'all' | 'image' | 'video' | 'exports' | 'render'

const FILTER_KEY = 'toolbox:assetFilter:'
const UNIT: Record<AssetFilter, string> = { all: '项', image: '张', video: '个', exports: '个', render: '个' }

export function useAssetLibrary() {
  const [assets, setAssets] = useState<Asset[]>([])
  const refresh = useCallback(async () => {
    try { setAssets(await window.toolbox.assets.list()) } catch {}
  }, [])
  useEffect(() => {
    void refresh()
    // 生图 / 生视频（含 AI 助手在后台发起的）完成后同步刷新
    return window.toolbox.onProgress((p) => { if (p.value >= 1 && /image|video/.test(p.taskId)) setTimeout(refresh, 300) })
  }, [refresh])
  return { assets, refresh }
}

/** 素材库筛选，按页面记住上次的选择 */
export function useAssetFilter(page: string, initial: AssetFilter) {
  const [filter, setRaw] = useState<AssetFilter>(() => {
    try { const v = localStorage.getItem(FILTER_KEY + page); if (v === 'all' || v === 'image' || v === 'video' || v === 'exports' || v === 'render') return v } catch {}
    return initial
  })
  const setFilter = (v: AssetFilter) => { setRaw(v); try { localStorage.setItem(FILTER_KEY + page, v) } catch {} }
  return [filter, setFilter] as const
}

export const filterAssets = (assets: Asset[], f: AssetFilter) => (f === 'all' ? assets : assets.filter((a) => f === 'video' ? a.source === 'assets' && a.kind === 'video' : f === 'exports' || f === 'render' ? a.source === f : a.kind === f))
export const countLabel = (n: number, f: AssetFilter) => `${n} ${UNIT[f]}`

export function AssetFilterTabs({ value, onChange }: { value: AssetFilter; onChange: (v: AssetFilter) => void }) {
  return <Segmented inline size="sm" value={value} onChange={onChange} options={[{ value: 'all', label: '全部' }, { value: 'image', label: '图片' }, { value: 'video', label: '生成视频' }, { value: 'exports', label: '剪辑视频' }, { value: 'render', label: '复刻视频' }]} />
}

const fmtTime = (t: number) => new Date(t).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
const assetName = (a: Asset) => a.meta?.prompt ?? a.name.replace(/\.[^.]+$/, '')

/** 素材网格（方格 + 下方名称 / 时间）；图片可带「生成视频 / 用作首帧」快捷操作 */
export function AssetGrid({ items, fresh, selected, onSelect, onOpen, onToVideo, toVideoLabel, empty }: {
  items: Asset[]
  fresh?: Set<string>
  selected?: string | null
  onSelect?: (a: Asset) => void
  onOpen: (index: number) => void
  onToVideo?: (a: Asset) => void
  toVideoLabel?: string
  empty?: ReactNode
}) {
  if (items.length === 0) return <>{empty ?? <EmptyState className="h-full" title="还没有作品，给仓仓一个任务试试" desc="生成的图片和视频会自动保存到这里" />}</>
  return (
    <motion.div variants={stagger(0, 0.03)} initial="hidden" animate="show" className="grid grid-cols-3 gap-3 2xl:grid-cols-4">
      {items.map((a, i) => (
        <AssetCell key={a.path} square n={i + 1} path={a.path} kind={a.kind} title={a.meta?.prompt ?? a.name} name={assetName(a)} fresh={fresh?.has(a.path)}
          selected={selected === a.path} caption={fmtTime(a.mtime)} seconds={typeof a.meta?.seconds === 'number' ? a.meta.seconds : undefined}
          onSelect={() => onSelect?.(a)} onOpen={() => onOpen(i)} onToVideo={onToVideo && a.kind === 'image' ? () => onToVideo(a) : undefined} toVideoLabel={toVideoLabel} />
      ))}
    </motion.div>
  )
}

/** 结果格：选中 3px 蓝环；右上圆形放大按钮；左上 #n 毛玻璃标签；双击放大。
 *  视频用 <video preload="metadata"> 显示首帧，悬停播放；caption 显示在画面下方 */
export function AssetCell({ n, path, kind = 'image', title, name, caption, seconds, selected, fresh, square, onSelect, onOpen, onToVideo, toVideoLabel = '生成视频' }: {
  n: number; path: string; kind?: 'image' | 'video'; title?: string; name?: string; caption?: string; seconds?: number; selected?: boolean; fresh?: boolean; square?: boolean
  onSelect: () => void; onOpen: () => void; onToVideo?: () => void; toVideoLabel?: string
}) {
  const src = assetUrl(path)
  return (
    <motion.div variants={rowIn} role="button" tabIndex={0} title={title} onClick={onSelect} onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()} className="group flex min-h-0 min-w-0 cursor-pointer flex-col gap-2 outline-none">
      <div className={clsx('relative min-h-0 overflow-hidden rounded-[18px] bg-fill transition-shadow duration-200', square ? 'aspect-square' : 'flex-1',
        selected ? 'shadow-[0_0_0_3px_#0A84FF]' : 'group-hover:shadow-[0_0_0_3px_rgb(10_132_255/0.35)]')}>
        {kind === 'video' ? (
          <>
            <span className="absolute inset-0 grid place-items-center bg-black/80 text-[#fff]/40"><Clapperboard size={22} /></span>
            <video src={src} muted loop playsInline disableRemotePlayback preload="metadata" onMouseEnter={(e) => e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()}
              className="absolute inset-0 h-full w-full object-cover" />
            <span className="pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-1 rounded-full bg-black/35 px-2 py-0.5 text-[11px] font-medium text-[#fff] backdrop-blur-md">
              <Play size={10} className="fill-current" />视频{seconds ? ` · ${seconds}s` : ''}
            </span>
          </>
        ) : (
          <img src={src} loading="lazy" className="absolute inset-0 h-full w-full object-cover transition duration-500 ease-out group-hover:scale-[1.04]" />
        )}
        <button title="放大预览" onClick={(e) => { e.stopPropagation(); onOpen() }}
          className="absolute right-2.5 top-2.5 grid h-8 w-8 place-items-center rounded-full bg-black/35 text-[#fff] opacity-0 backdrop-blur-md transition hover:bg-black/55 group-hover:opacity-100">
          <Maximize2 size={14} />
        </button>
        {onToVideo && (
          <button onClick={(e) => { e.stopPropagation(); onToVideo() }}
            className="absolute bottom-2.5 right-2.5 flex h-7 items-center gap-1 rounded-full bg-black/45 px-2.5 text-[11px] font-medium text-[#fff] opacity-0 backdrop-blur-md transition hover:bg-accent group-hover:opacity-100">
            <Clapperboard size={12} />{toVideoLabel}
          </button>
        )}
        <span className="absolute left-2.5 top-2.5 flex items-center gap-1 rounded-full bg-black/35 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[#fff] backdrop-blur-md">
          #{n}{fresh && <span className="rounded-full bg-accent px-1.5 text-[10px]">新</span>}
        </span>
      </div>
      {(name || caption) && (
        <div className="flex min-w-0 items-baseline gap-2 px-1 text-[12px] leading-tight">
          <span className="min-w-0 flex-1 truncate font-medium text-ink-2">{name}</span>
          {caption && <span className="shrink-0 text-[11px] tabular-nums text-sub">{caption}</span>}
        </div>
      )}
    </motion.div>
  )
}

/** 从素材库选素材（新的在前），默认选图片用于生视频首帧，也可选全部作为任务附件 */
export function AssetPicker({ open, assets, kind = 'image', title = '从素材库选择图片', onClose, onPick }: {
  open: boolean; assets: Asset[]; kind?: 'image' | 'video' | 'all'; title?: string; onClose: () => void; onPick: (a: Asset) => void
}) {
  const items = assets.filter((a) => kind === 'all' || a.kind === kind)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // 挂到 body：.glass 的 backdrop-filter 会让 fixed 定位相对于父容器
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-8 backdrop-blur-md" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div {...popIn} className="glass-pop flex max-h-full w-[min(920px,100%)] flex-col rounded-[22px] p-5" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center gap-2">
              <span className="text-[15px] font-semibold tracking-tight">{title}</span>
              <span className="text-xs text-sub">{items.length} {kind === 'image' ? '张' : '项'} · {kind === 'image' ? '点击即用作首帧' : '点击即可添加'}</span>
              <button onClick={onClose} className="ml-auto grid h-8 w-8 place-items-center rounded-full text-sub hover:bg-fill hover:text-ink"><X size={16} /></button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pr-1">
              {items.length === 0 ? (
                <EmptyState className="h-64" title={kind === 'all' ? '素材库里还没有素材' : `素材库里还没有${kind === 'video' ? '视频' : '图片'}`} desc="先生成或导入素材，也可以直接选择本机文件" />
              ) : (
                <div className="grid grid-cols-3 gap-3 md:grid-cols-4">
                  {items.map((a) => (
                    <button key={a.path} onClick={() => onPick(a)} title={a.meta?.prompt ?? a.name} className="group flex min-w-0 flex-col gap-1.5 text-left outline-none">
                      <span className="relative block aspect-square overflow-hidden rounded-[16px] bg-fill transition-shadow group-hover:shadow-[0_0_0_3px_rgb(10_132_255/0.5)] group-focus-visible:shadow-[0_0_0_3px_#0A84FF]">
                        {a.kind === 'image' ? <img src={assetUrl(a.path)} loading="lazy" className="absolute inset-0 h-full w-full object-cover transition duration-500 ease-out group-hover:scale-[1.04]" />
                          : <video src={assetUrl(a.path)} muted preload="metadata" className="absolute inset-0 h-full w-full object-cover" />}
                      </span>
                      <span className="line-clamp-2 px-1 text-[11px] leading-4 text-ink-2">{assetName(a)}</span>
                      <span className="px-1 text-[10px] tabular-nums text-sub">{fmtTime(a.mtime)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}
