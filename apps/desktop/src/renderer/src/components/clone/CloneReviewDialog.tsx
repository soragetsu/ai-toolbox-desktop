import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronRight, History, MessageSquarePlus, RefreshCw, X } from 'lucide-react'
import clsx from 'clsx'
import type { BuildRecord, ResolvedEvent, ResolvedTimeline, ResolvedUnit, ReviewComment, ReviewRevision } from '@toolbox/plugin-clone'
import { assetUrl } from '../AssetPreview'
import { EASE } from '../../lib/motion'

export const CLONE_REVIEW_EVENT = 'hela:clone-review'
export const isCloneBuildVideo = (path: string) => /clone[\\/][^\\/]+[\\/]builds[\\/][^\\/]+[\\/]composite\.mp4$/i.test(path)
export const cloneRecordForVideo = (path: string) => isCloneBuildVideo(path) ? path.replace(/composite\.mp4$/i, 'build.json') : ''
export function openCloneReview(recordPath: string) {
  window.dispatchEvent(new CustomEvent(CLONE_REVIEW_EVENT, { detail: { build: recordPath } }))
}

interface ReviewData {
  record: BuildRecord
  timeline: ResolvedTimeline
  comments: ReviewComment[]
  revisions: ReviewRevision[]
}

type Selection = { atMs: number; eventId?: string; slot?: string; unit?: number }

export function CloneReviewDialog({ build, onClose }: { build: string; onClose(): void }) {
  const [data, setData] = useState<ReviewData | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Selection>({ atMs: 0 })
  const [comment, setComment] = useState('')
  const [value, setValue] = useState('')
  const [notice, setNotice] = useState('')
  const video = useRef<HTMLVideoElement>(null)

  const load = useCallback(async (path = build) => {
    setError('')
    try {
      const next = await window.toolbox.tools.invoke('clone.review', { build: path }) as ReviewData
      setData(next)
      if (next.record.artifacts.composite && video.current) video.current.src = assetUrl(next.record.artifacts.composite)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [build])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  const seek = (ms: number, selection: Omit<Selection, 'atMs'> = {}) => {
    if (video.current) video.current.currentTime = ms / 1000
    setSelected({ atMs: Math.round(ms), ...selection })
  }
  const seekUnit = (unit: ResolvedUnit) => seek(unit.startFrame * 1000 / data!.timeline.fps, { slot: unit.slot, unit: unit.index })
  const seekEvent = (event: ResolvedEvent) => seek(event.startMs, { eventId: event.id })
  const nearest = () => {
    if (!data) return selected
    if (selected.eventId || selected.slot) return selected
    const ms = video.current ? video.current.currentTime * 1000 : selected.atMs
    const frame = ms * data.timeline.fps / 1000
    const unit = data.timeline.units.find((u) => u.startFrame <= frame && frame < u.endFrame) ?? data.timeline.units[0]
    return unit ? { atMs: Math.round(ms), slot: unit.slot, unit: unit.index } : { atMs: Math.round(ms) }
  }
  const submitComment = async () => {
    if (!comment.trim() || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const target = nearest()
      if (!target.eventId && target.slot === undefined) throw new Error('请先点击一个词或事件')
      await window.toolbox.tools.invoke('clone.comment', { build: data!.record.artifacts.log.replace(/build\.log$/i, 'build.json'), ...target, text: comment, value: value || comment })
      setComment(''); setValue('')
      await load()
      setNotice('评论已保存，可以生成修订')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const revise = async (commentId: string) => {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const currentBuild = data!.record.artifacts.log.replace(/build\.log$/i, 'build.json')
      const result = await window.toolbox.tools.invoke('clone.revise', { build: currentBuild, commentId }) as { recordPath: string }
      await load(result.recordPath)
      setNotice('修订已生成：只重渲受影响时间段，父构建保留不变')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }

  return createPortal(
    <AnimatePresence>
      <motion.div className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-4 backdrop-blur-md" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} data-testid="clone-review">
        <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} transition={{ duration: 0.18, ease: EASE }}
          className="flex h-[min(820px,92vh)] w-[min(1180px,96vw)] min-h-0 flex-col overflow-hidden rounded-[20px] bg-[var(--bg-app)] text-ink shadow-[var(--shadow-raise)]" onClick={(e) => e.stopPropagation()}>
          <header className="flex min-h-14 shrink-0 items-center gap-3 border-b border-[var(--divider)] px-5">
            <div className="min-w-0"><h2 className="truncate text-[16px] font-semibold">复刻审阅</h2><p className="mt-0.5 truncate text-[12px] text-[var(--ink-3)]">{data ? `${data.record.project} / ${data.record.id}` : build}</p></div>
            {data?.record.reuse && <span className="rounded-full bg-[var(--bg-sunken)] px-2.5 py-1 text-[11px] text-[var(--ink-2)]">复用 {data.record.reuse.steps.length} 步</span>}
            <button onClick={onClose} aria-label="关闭审阅" className="ml-auto grid h-8 w-8 place-items-center rounded-[10px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-ink"><X size={18} /></button>
          </header>
          {error && <div role="alert" className="shrink-0 border-b border-[var(--divider)] bg-[var(--bg-sunken)] px-5 py-2 text-[12px] text-[var(--dot-wait)]">{error}</div>}
          {!data ? <div className="grid flex-1 place-items-center text-[13px] text-[var(--ink-3)]">正在读取构建与时间线…</div> : (
            <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px]">
              <div className="flex min-h-0 flex-col overflow-y-auto p-4">
                <video ref={video} src={data.record.artifacts.composite ? assetUrl(data.record.artifacts.composite) : undefined} controls className="mx-auto max-h-[46vh] min-h-[220px] max-w-full rounded-[14px] bg-black" onTimeUpdate={(e) => setSelected((current) => current.eventId || current.slot ? current : { atMs: Math.round(e.currentTarget.currentTime * 1000) })} />
                <div className="mt-4 flex items-center gap-3 text-[12px] text-[var(--ink-3)]"><span>逐词定位</span><span className="ml-auto tabular-nums">{data.timeline.durationMs / 1000}s · {data.timeline.fps}fps</span></div>
                <div className="mt-2 flex gap-1 overflow-x-auto rounded-[12px] bg-[var(--bg-sunken)] p-2" data-testid="clone-review-words">
                  {data.timeline.units.map((unit, k) => <button key={`${unit.slot}-${unit.index}-${k}`} onClick={() => seekUnit(unit)} title={`${(unit.startFrame / data.timeline.fps).toFixed(2)}s · ${unit.slot}`}
                    className={clsx('h-8 shrink-0 rounded-[7px] px-1.5 text-[13px] transition hover:bg-[var(--bg-card)]', selected.slot === unit.slot && selected.unit === unit.index ? 'bg-[var(--ink)] text-[var(--bg-app)]' : 'text-[var(--ink-2)]')}>{unit.show}</button>)}
                </div>
                <div className="mt-3 space-y-1.5" data-testid="clone-review-events">
                  {data.timeline.events.map((event) => <button key={event.id} onClick={() => seekEvent(event)} className={clsx('flex w-full items-center gap-2 rounded-[10px] px-3 py-2 text-left transition', selected.eventId === event.id ? 'bg-[var(--ink)] text-[var(--bg-app)]' : 'bg-[var(--bg-sunken)] hover:bg-[var(--bg-hover)]')}>
                    <span className="w-16 shrink-0 text-[11px] tabular-nums opacity-70">{(event.startMs / 1000).toFixed(2)}s</span><span className="min-w-0 flex-1 truncate text-[12px]">{event.text || event.serves || event.id}</span><span className="shrink-0 text-[11px] opacity-60">{event.component}</span>
                  </button>)}
                </div>
              </div>
              <aside className="flex min-h-0 flex-col border-t border-[var(--divider)] bg-[var(--bg-sidebar)] lg:border-l lg:border-t-0">
                <div className="shrink-0 p-4">
                  <h3 className="text-[14px] font-semibold">在此时刻留评论</h3>
                  <p className="mt-1 text-[11px] text-[var(--ink-3)]">{selected.eventId ? `事件 ${selected.eventId}` : selected.slot ? `${selected.slot} · 第 ${selected.unit! + 1} 个词` : '先点词或事件，评论会转成明确修订指令'}</p>
                  <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} placeholder="例如：这里的卖点再具体一点" className="mt-3 w-full resize-none rounded-[10px] bg-[var(--bg-card)] p-2.5 text-[12px] outline-none shadow-[0_0_0_1px_var(--line-input)]" />
                  <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="修订后的文字（默认同评论）" className="mt-2 h-9 w-full rounded-[10px] bg-[var(--bg-card)] px-2.5 text-[12px] outline-none shadow-[0_0_0_1px_var(--line-input)]" />
                  <button onClick={() => void submitComment()} disabled={!comment.trim() || busy} className="mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-[10px] bg-[var(--ink)] text-[12px] font-medium text-[var(--bg-app)] disabled:opacity-40"><MessageSquarePlus size={14} />保存评论</button>
                  {notice && <p className="mt-2 flex gap-1.5 text-[11px] leading-relaxed text-[var(--ink-2)]"><Check size={13} className="mt-0.5 shrink-0" />{notice}</p>}
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--divider)] p-4">
                  <h3 className="text-[13px] font-semibold">评论与修订</h3>
                  {!data.comments.length && <p className="mt-2 text-[12px] text-[var(--ink-3)]">还没有评论。点词或事件后写下第一条。</p>}
                  <div className="mt-3 space-y-2.5">
                    {data.comments.map((item) => <div key={item.id} className="rounded-[12px] bg-[var(--bg-card)] p-3 shadow-[var(--shadow-card)]">
                      <div className="flex items-center text-[11px] text-[var(--ink-3)]"><span className="tabular-nums">{(item.atMs / 1000).toFixed(2)}s</span><span className="ml-auto">{item.status === 'applied' ? '已修订' : '待处理'}</span></div>
                      <p className="mt-1.5 text-[12px] leading-relaxed">{item.text}</p>
                      <p className="mt-1 text-[11px] text-[var(--ink-3)]">改为：{item.instruction.value}</p>
                      {item.status === 'open' && <button onClick={() => void revise(item.id)} disabled={busy} className="mt-2 flex h-8 w-full items-center justify-center gap-1 rounded-[9px] bg-[var(--bg-sunken)] text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"><RefreshCw size={12} />生成修订并增量重渲</button>}
                    </div>)}
                  </div>
                  {!!data.revisions.length && <div className="mt-4 border-t border-[var(--divider)] pt-3">
                    <h4 className="flex items-center gap-1.5 text-[12px] font-medium"><History size={13} />修订历史</h4>
                    {data.revisions.map((revision) => <button key={revision.id} onClick={() => void load(revision.recordPath)} className="mt-2 flex w-full items-center rounded-[9px] bg-[var(--bg-sunken)] px-2.5 py-2 text-left text-[11px] hover:bg-[var(--bg-hover)]"><span className="min-w-0 flex-1 truncate">{revision.parentBuildId} → {revision.buildId}</span><ChevronRight size={12} /></button>)}
                  </div>}
                </div>
              </aside>
            </div>
          )}
        </motion.section>
      </motion.div>
    </AnimatePresence>, document.body,
  )
}
