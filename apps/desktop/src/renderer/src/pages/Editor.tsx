import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion, Reorder, useDragControls } from 'framer-motion'
import clsx from 'clsx'
import {
  AlertCircle, Clapperboard, Film, FolderOpen, GripVertical, ImageIcon, Music, Play, Plus, Scissors, Subtitles, Trash2, X,
} from 'lucide-react'
import { Button, Card, PageHeader, inputCls } from '../components/ui'
import {
  baseName, DropZone, errMsg, extOf, Field, fmtDur, mediaUrl, ProgressBar, SectionTitle, Segmented, Toggle, useTaskProgress, VideoModal,
} from '../components/media'

interface MediaInfo { path: string; duration: number; hasVideo: boolean; hasAudio: boolean; width: number; height: number; isImage: boolean }
interface Clip { id: string; path: string; info?: MediaInfo; start: number; duration?: number; error?: string }
interface Style { id: string; name: string; desc: string; preview: { color: string; stroke?: string; bg?: string; position: 'bottom' | 'top'; bold?: boolean } }
interface MixResult { path: string; cover?: string; duration: number; order: number[]; style?: string; bgm?: string }
type Ratio = '9:16' | '16:9' | '1:1'
type Fit = 'blur' | 'crop' | 'pad'

const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'flv', 'png', 'jpg', 'jpeg', 'webp', 'bmp']
const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg']
const SUB_EXT = ['srt', 'ass']
const TASK = 'editor-page'
const uid = () => Math.random().toString(36).slice(2, 10)
const STEPS = ['导入素材', '裁剪排序', '字幕 / BGM', '选择模板', '批量导出']

interface Params { ratio: Ratio; fit: Fit; styles: string[]; variants: number; bgmVolume: number; keepOriginalAudio: boolean; coverAt: number; imageSeconds: number; outDir: string | null }
const DEFAULTS: Params = { ratio: '9:16', fit: 'blur', styles: ['yellow'], variants: 3, bgmVolume: 0.35, keepOriginalAudio: true, coverAt: 1, imageSeconds: 3, outDir: null }
const loadParams = (): Params => { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('editor.params') ?? '{}') } } catch { return DEFAULTS } }

const RatioIcon = ({ r }: { r: Ratio }) => {
  const [w, h] = r === '9:16' ? [8, 14] : r === '16:9' ? [14, 8] : [11, 11]
  return <span className="inline-block rounded-[3px] border border-current" style={{ width: w, height: h }} />
}

export function EditorPage() {
  const [clips, setClips] = useState<Clip[]>([])
  const [intro, setIntro] = useState<Clip>()
  const [outro, setOutro] = useState<Clip>()
  const [bgms, setBgms] = useState<string[]>([])
  const [subtitles, setSubtitles] = useState<string>()
  const [styles, setStyles] = useState<Style[]>([])
  const [params, setParamsRaw] = useState<Params>(loadParams)
  const [results, setResults] = useState<MixResult[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const [progress, setProgress] = useTaskProgress(TASK)
  const set = <K extends keyof Params>(k: K, v: Params[K]) => setParamsRaw((p) => { const n = { ...p, [k]: v }; localStorage.setItem('editor.params', JSON.stringify(n)); return n })

  useEffect(() => { window.toolbox.tools.invoke('editor.styles', {}).then((r) => setStyles(r.styles)).catch(() => {}) }, [])

  async function probeClip(path: string): Promise<Clip> {
    const c: Clip = { id: uid(), path, start: 0 }
    try { c.info = (await window.toolbox.tools.invoke('editor.probe', { paths: [path] })).items[0] } catch (e) { c.error = errMsg(e) }
    if (c.info && !c.info.hasVideo) c.error = '没有画面轨'
    return c
  }

  async function importFiles(paths: string[]) {
    const vids = paths.filter((p) => VIDEO_EXT.includes(extOf(p)))
    const auds = paths.filter((p) => AUDIO_EXT.includes(extOf(p)))
    const subs = paths.filter((p) => SUB_EXT.includes(extOf(p)))
    if (auds.length) setBgms((b) => [...b, ...auds.filter((a) => !b.includes(a))])
    if (subs.length) setSubtitles(subs[0])
    const added = await Promise.all(vids.map(probeClip))
    setClips((c) => [...c, ...added])
    const skipped = paths.length - vids.length - auds.length - subs.length
    setErr(skipped > 0 ? `已忽略 ${skipped} 个不支持的文件` : '')
  }

  const used = (c?: Clip) => (!c?.info ? 0 : c.info.isImage ? c.duration || params.imageSeconds : Math.max(0, Math.min(c.duration || Infinity, c.info.duration - c.start)))
  const valid = clips.filter((c) => c.info && !c.error)
  const total = useMemo(() => [intro, ...valid, outro].reduce((t, c) => t + used(c), 0), [clips, intro, outro, params.imageSeconds])
  const toInput = (c: Clip) => ({ path: c.path, start: c.start || undefined, duration: c.duration || undefined })

  async function run() {
    setBusy(true); setErr(''); setProgress({ value: 0, note: '准备中…' })
    try {
      const r = await window.toolbox.tools.invoke('editor.batchMix', {
        clips: valid.map(toInput), intro: intro && toInput(intro), outro: outro && toInput(outro),
        bgms, bgmVolume: params.bgmVolume, keepOriginalAudio: params.keepOriginalAudio, subtitles,
        subtitleStyles: params.styles, ratio: params.ratio, fit: params.fit, variants: params.variants,
        coverAt: params.coverAt, imageSeconds: params.imageSeconds, outDir: params.outDir ?? undefined, taskId: TASK,
      })
      setResults((x) => [...r.items, ...x])
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false); setTimeout(() => setProgress(null), 1200) }
  }

  const toggleStyle = (id: string) => set('styles', params.styles.includes(id) ? (params.styles.length > 1 ? params.styles.filter((s) => s !== id) : params.styles) : [...params.styles, id])

  return (
    <div>
      <PageHeader title="信息流剪辑" desc="一组素材，批量混剪出多个版本，适配抖音 / 快手 / 视频号投放" />
      <div className="mb-6 flex gap-2">
        {STEPS.map((s, i) => (
          <div key={s} className="flex flex-1 items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs text-zinc-300">
            <span className="grid h-5 w-5 place-items-center rounded-full bg-gradient-to-br from-brand/60 to-brand-2/40 text-[10px]">{i + 1}</span>{s}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_340px] gap-6">
        <div className="min-w-0 space-y-6">
          <Card>
            <SectionTitle icon={<Film size={15} />} extra={clips.length > 0 && <button className="text-xs text-zinc-500 hover:text-red-400" onClick={() => setClips([])}>清空</button>}>
              视频片段 <span className="text-xs font-normal text-zinc-500">{valid.length} 段 · 预计成片 {fmtDur(total)}</span>
            </SectionTitle>
            {clips.length > 0 && (
              <Reorder.Group axis="y" values={clips} onReorder={setClips} className="mb-3 space-y-2">
                {clips.map((c, i) => (
                  <ClipRow key={c.id} clip={c} index={i} imageSeconds={params.imageSeconds}
                    onChange={(n) => setClips((x) => x.map((y) => (y.id === c.id ? n : y)))}
                    onRemove={() => setClips((x) => x.filter((y) => y.id !== c.id))} onPreview={() => setPreview(c.path)} />
                ))}
              </Reorder.Group>
            )}
            <DropZone kind="video" onFiles={importFiles} title="选择视频片段 / 图片">
              <div className={clsx('grid place-items-center text-center', clips.length ? 'py-5' : 'py-14')}>
                <div className="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-brand/30 to-brand-2/20"><Plus className="text-brand-2" /></div>
                <p className="mt-3 text-sm text-zinc-300">点击选择，或把视频片段 / 图片 / BGM / 字幕一起拖进来</p>
                <p className="mt-1 text-xs text-zinc-500">自动识别：音频 → BGM，.srt/.ass → 字幕；横竖屏素材会自动适配输出比例</p>
              </div>
            </DropZone>
          </Card>

          <div className="grid grid-cols-2 gap-6">
            <Card>
              <SectionTitle icon={<Clapperboard size={15} />}>片头 / 片尾</SectionTitle>
              <div className="grid grid-cols-2 gap-3">
                <Slot label="片头" clip={intro} onPick={async (p) => setIntro(await probeClip(p))} onClear={() => setIntro(undefined)} onChange={setIntro} imageSeconds={params.imageSeconds} />
                <Slot label="片尾" clip={outro} onPick={async (p) => setOutro(await probeClip(p))} onClear={() => setOutro(undefined)} onChange={setOutro} imageSeconds={params.imageSeconds} />
              </div>
            </Card>
            <Card className="space-y-4">
              <div>
                <SectionTitle icon={<Music size={15} />}>BGM <span className="text-xs font-normal text-zinc-500">多首按版本轮换</span></SectionTitle>
                <div className="space-y-1.5">
                  {bgms.map((b) => (
                    <div key={b} className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-3 py-1.5 text-xs">
                      <Music size={12} className="shrink-0 text-brand" /><span className="truncate">{baseName(b)}</span>
                      <button className="ml-auto text-zinc-500 hover:text-red-400" onClick={() => setBgms((x) => x.filter((y) => y !== b))}><X size={13} /></button>
                    </div>
                  ))}
                  <DropZone kind="audio" onFiles={(p) => setBgms((b) => [...b, ...p.filter((x) => !b.includes(x))])} className="py-2 text-center text-xs text-zinc-400">+ 添加音乐</DropZone>
                </div>
              </div>
              <div>
                <SectionTitle icon={<Subtitles size={15} />}>字幕</SectionTitle>
                {subtitles ? (
                  <div className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-3 py-1.5 text-xs">
                    <Subtitles size={12} className="shrink-0 text-brand-2" /><span className="truncate">{baseName(subtitles)}</span>
                    <button className="ml-auto text-zinc-500 hover:text-red-400" onClick={() => setSubtitles(undefined)}><X size={13} /></button>
                  </div>
                ) : (
                  <DropZone kind="subtitle" multiple={false} onFiles={(p) => setSubtitles(p[0])} className="py-2 text-center text-xs text-zinc-400">+ 导入 SRT / ASS</DropZone>
                )}
              </div>
            </Card>
          </div>

          <AnimatePresence>
            {results.length > 0 && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
                <Card>
                  <SectionTitle icon={<Play size={15} />} extra={<button className="text-xs text-zinc-500 hover:text-zinc-300" onClick={() => setResults([])}>清空列表</button>}>导出结果</SectionTitle>
                  <div className={clsx('grid gap-4', params.ratio === '16:9' ? 'grid-cols-2' : 'grid-cols-4')}>
                    {results.map((r) => (
                      <motion.div layout key={r.path} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="group overflow-hidden rounded-xl border border-line bg-black/30">
                        <button className="relative block w-full" onClick={() => setPreview(r.path)}>
                          {r.cover ? <img src={mediaUrl(r.cover)} className="aspect-[9/12] w-full object-cover" /> : <div className="grid aspect-[9/12] place-items-center text-zinc-600"><Film /></div>}
                          <span className="absolute inset-0 grid place-items-center bg-black/40 opacity-0 transition group-hover:opacity-100"><Play className="text-white" /></span>
                          <span className="absolute bottom-2 right-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] tabular-nums">{fmtDur(r.duration)}</span>
                        </button>
                        <div className="space-y-1.5 p-2.5">
                          <p className="truncate text-xs" title={r.path}>{baseName(r.path)}</p>
                          <div className="flex flex-wrap gap-1 text-[10px] text-zinc-400">
                            <span className="rounded bg-white/5 px-1.5 py-0.5">顺序 {r.order.map((n) => n + 1).join('-')}</span>
                            {r.style && <span className="rounded bg-brand/15 px-1.5 py-0.5 text-violet-300">{styles.find((s) => s.id === r.style)?.name ?? r.style}</span>}
                            {r.bgm && <span className="max-w-[100px] truncate rounded bg-brand-2/10 px-1.5 py-0.5 text-cyan-300">♪ {baseName(r.bgm)}</span>}
                          </div>
                          <button className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white" onClick={() => window.toolbox.files.showInFolder(r.path)}><FolderOpen size={12} />在文件夹中显示</button>
                        </div>
                      </motion.div>
                    ))}
                  </div>
                </Card>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div>
          <Card className="sticky top-0 space-y-5">
            <Field label="输出比例">
              <Segmented value={params.ratio} onChange={(v) => set('ratio', v)} options={(['9:16', '16:9', '1:1'] as Ratio[]).map((r) => ({ value: r, label: <><RatioIcon r={r} />{r}</> }))} />
            </Field>
            <Field label="画面适配" hint={{ blur: '完整画面 + 模糊背景', crop: '裁切铺满', pad: '黑边' }[params.fit]}>
              <Segmented value={params.fit} onChange={(v) => set('fit', v)} options={[{ value: 'blur', label: '模糊背景' }, { value: 'crop', label: '裁切' }, { value: 'pad', label: '留黑边' }]} />
            </Field>
            <Field label="字幕样式" hint={params.styles.length > 1 ? '多选：按版本轮换' : '可多选'}>
              <div className={clsx('grid grid-cols-3 gap-2', !subtitles && 'opacity-60')}>
                {styles.map((s) => {
                  const on = params.styles.includes(s.id)
                  return (
                    <button key={s.id} onClick={() => toggleStyle(s.id)} title={s.desc}
                      className={clsx('relative flex h-16 flex-col overflow-hidden rounded-lg border bg-gradient-to-br from-zinc-700/60 to-zinc-900 p-1.5 text-[10px] transition', on ? 'border-brand ring-2 ring-brand/30' : 'border-line hover:border-white/20')}>
                      <span className={clsx('flex flex-1 justify-center', s.preview.position === 'top' ? 'items-start' : 'items-end')}>
                        <span className="rounded px-1 text-[11px] leading-tight" style={{ color: s.preview.color, fontWeight: s.preview.bold ? 800 : 500, background: s.preview.bg, WebkitTextStroke: s.preview.stroke ? `0.6px ${s.preview.stroke}` : undefined, textShadow: s.preview.stroke ? `0 0 3px ${s.preview.stroke}` : undefined }}>字幕样式</span>
                      </span>
                      <span className="mt-1 text-zinc-300">{s.name}</span>
                    </button>
                  )
                })}
              </div>
              {!subtitles && <p className="mt-1.5 text-[11px] text-zinc-500">导入字幕文件后生效</p>}
            </Field>
            <Field label="混剪版本数" hint={`${params.variants} 个`}>
              <input type="range" min={1} max={20} value={params.variants} onChange={(e) => set('variants', +e.target.value)} className="w-full accent-violet-500" />
            </Field>
            <div className="space-y-3 rounded-xl border border-line bg-black/10 p-3">
              <Toggle checked={params.keepOriginalAudio} onChange={(v) => set('keepOriginalAudio', v)} label="保留片段原声" />
              <Field label="BGM 音量" hint={`${Math.round(params.bgmVolume * 100)}%`}>
                <input type="range" min={0} max={1} step={0.05} value={params.bgmVolume} disabled={!bgms.length} onChange={(e) => set('bgmVolume', +e.target.value)} className="w-full accent-cyan-400 disabled:opacity-40" />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="封面截取(秒)"><input type="number" min={0} step={0.5} className={inputCls} value={params.coverAt} onChange={(e) => set('coverAt', Math.max(0, +e.target.value))} /></Field>
                <Field label="图片停留(秒)"><input type="number" min={0.5} step={0.5} className={inputCls} value={params.imageSeconds} onChange={(e) => set('imageSeconds', Math.max(0.5, +e.target.value))} /></Field>
              </div>
            </div>
            <Field label="导出目录">
              <button onClick={async () => { const d = await window.toolbox.files.pickDir(); if (d) set('outDir', d) }} className={clsx(inputCls, 'flex items-center gap-2 text-left')}>
                <FolderOpen size={14} className="shrink-0 text-zinc-500" /><span className="truncate">{params.outDir ?? '默认（数据目录 / exports）'}</span>
              </button>
            </Field>
            <AnimatePresence>{busy && progress && <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}><ProgressBar value={progress.value} note={progress.note} /></motion.div>}</AnimatePresence>
            <Button className="w-full" disabled={!valid.length || busy} onClick={run}><Scissors size={16} />{busy ? '导出中…' : `开始批量混剪 · ${params.variants} 个版本`}</Button>
            {err && <p className="flex items-start gap-1.5 whitespace-pre-wrap break-all text-xs text-red-400"><AlertCircle size={13} className="mt-0.5 shrink-0" />{err.slice(0, 600)}</p>}
          </Card>
        </div>
      </div>
      <AnimatePresence>{preview && <VideoModal src={preview} onClose={() => setPreview(null)} />}</AnimatePresence>
    </div>
  )
}

function Thumb({ clip, className }: { clip: Clip; className?: string }) {
  if (clip.info?.isImage) return <img src={mediaUrl(clip.path)} className={clsx('object-cover', className)} />
  return <video src={`${mediaUrl(clip.path)}#t=${(clip.start || 0) + 0.3}`} preload="metadata" muted className={clsx('object-cover', className)} />
}

function TrimInputs({ clip, onChange, imageSeconds }: { clip: Clip; onChange: (c: Clip) => void; imageSeconds: number }) {
  const max = clip.info?.duration ?? 0
  const num = 'w-16 rounded-lg border border-line bg-black/30 px-2 py-1 text-xs tabular-nums outline-none focus:border-brand/60'
  if (clip.info?.isImage)
    return <label className="flex items-center gap-1.5 text-[11px] text-zinc-500">停留<input type="number" min={0.5} step={0.5} placeholder={String(imageSeconds)} value={clip.duration ?? ''} onChange={(e) => onChange({ ...clip, duration: +e.target.value || undefined })} className={num} />秒</label>
  return (
    <div className="flex items-center gap-2 text-[11px] text-zinc-500">
      <label className="flex items-center gap-1">从<input type="number" min={0} max={max} step={0.1} value={clip.start} onChange={(e) => onChange({ ...clip, start: Math.min(Math.max(0, +e.target.value), Math.max(0, max - 0.1)) })} className={num} />秒</label>
      <label className="flex items-center gap-1">取<input type="number" min={0.1} step={0.1} placeholder="全部" value={clip.duration ?? ''} onChange={(e) => onChange({ ...clip, duration: +e.target.value > 0 ? +e.target.value : undefined })} className={num} />秒</label>
    </div>
  )
}

function ClipRow({ clip, index, onChange, onRemove, onPreview, imageSeconds }: { clip: Clip; index: number; onChange: (c: Clip) => void; onRemove: () => void; onPreview: () => void; imageSeconds: number }) {
  const ctl = useDragControls()
  const i = clip.info
  return (
    <Reorder.Item value={clip} dragListener={false} dragControls={ctl} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
      className="flex items-center gap-3 rounded-xl border border-line bg-white/[0.03] p-2 pr-3" whileDrag={{ scale: 1.01, boxShadow: '0 8px 30px -8px rgba(139,92,246,.5)' }}>
      <button onPointerDown={(e) => ctl.start(e)} className="cursor-grab touch-none text-zinc-600 hover:text-zinc-300 active:cursor-grabbing"><GripVertical size={16} /></button>
      <span className="w-5 text-center text-xs tabular-nums text-zinc-500">{index + 1}</span>
      <button onClick={onPreview} className="relative h-14 w-20 shrink-0 overflow-hidden rounded-lg bg-black">
        {!clip.error && <Thumb clip={clip} className="h-full w-full" />}
        {i?.isImage && <ImageIcon size={12} className="absolute left-1 top-1 text-white/80" />}
      </button>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm" title={clip.path}>{baseName(clip.path)}</p>
        {clip.error ? <p className="text-xs text-red-400">{clip.error}</p> : (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-[11px] tabular-nums text-zinc-500">{i?.isImage ? '图片' : fmtDur(i?.duration)} · {i?.width}×{i?.height}{i && !i.isImage && !i.hasAudio && <span className="ml-1 text-amber-400/80">无音轨</span>}</span>
            <TrimInputs clip={clip} onChange={onChange} imageSeconds={imageSeconds} />
          </div>
        )}
      </div>
      <button onClick={onRemove} className="text-zinc-500 transition hover:text-red-400"><Trash2 size={15} /></button>
    </Reorder.Item>
  )
}

function Slot({ label, clip, onPick, onClear, onChange, imageSeconds }: { label: string; clip?: Clip; onPick: (p: string) => void; onClear: () => void; onChange: (c: Clip) => void; imageSeconds: number }) {
  if (!clip) return <DropZone kind="video" multiple={false} onFiles={(p) => onPick(p[0])} className="grid h-28 place-items-center text-xs text-zinc-400">+ {label}（视频/图片）</DropZone>
  return (
    <div className="relative overflow-hidden rounded-xl border border-line">
      {!clip.error && <Thumb clip={clip} className="h-28 w-full" />}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-2">
        <p className="truncate text-[11px]">{label} · {baseName(clip.path)}</p>
        {clip.error ? <p className="text-[10px] text-red-400">{clip.error}</p> : <TrimInputs clip={clip} onChange={onChange} imageSeconds={imageSeconds} />}
      </div>
      <button onClick={onClear} className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1 text-zinc-300 hover:text-red-400"><X size={12} /></button>
    </div>
  )
}
