import { useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import clsx from 'clsx'
import { ChevronDown, Cpu, FolderOpen, ImagePlus, Images, Loader2, RefreshCw, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { Button, Card, Chip, EmptyState, IconButton, Notice, PageHeader, Stagger, inputCls } from '../components/ui'
import { DropZone, errMsg, Field, mediaUrl, ProgressBar, Segmented, useTaskProgress, VideoModal } from '../components/media'
import { GrsaiHint, useGrsaiSettings } from '../components/GrsaiSettings'
import { AssetPreview, type PreviewItem } from '../components/AssetPreview'
import { AssetFilterTabs, AssetGrid, AssetPicker, countLabel, filterAssets, useAssetFilter, useAssetLibrary } from '../components/AssetLibrary'
import { Segmented as InlineSegmented } from '../components/ui'
import { takeHashParam, useNav } from '../lib/nav'
import type { GrsaiVideoMode } from '@toolbox/plugin-image/src/grsai-models'

type Ratio = '16:9' | '9:16' | '1:1'
/** grsai：云端模型（默认）；comfy：本地 / 自建 ComfyUI 跑 Wan（高级） */
type Provider = 'grsai' | 'comfy'
interface GrsaiModel { id: string; name: string; desc: string; ratios: Ratio[]; resolutions: string[]; defaultResolution: string; seconds: number[]; maxImages: number; modes?: GrsaiVideoMode[] }
interface Model { id: string; name: string; desc: string; modes: ('t2v' | 'i2v')[]; fps: number; vram: number; sizes: Record<Ratio, [number, number]> }
interface Result { path: string; prompt: string; mode: 't2v' | 'i2v' | 'ref'; ratio: Ratio; seconds: number; provider: string; model: string; time: number }

const TASK = 'video-page'
/** ComfyUI Wan 的时长档位 */
const COMFY_SECONDS = [2, 3, 5, 8]
const ALL_RATIOS: Ratio[] = ['9:16', '16:9', '1:1']
const EXAMPLES = ['镜头缓慢推进，一杯拿铁冒着热气，窗外下着小雨，暖色调', '产品在旋转展台上缓慢转动，柔和棚拍灯光，干净背景', '航拍海边日落，海浪轻拍沙滩，电影感']
const MODE_LABEL: Record<GrsaiVideoMode, string> = { t2v: '文生视频', first: '首帧', reference: '多图参考' }
const MODE_TIP: Record<GrsaiVideoMode, string> = { t2v: '只用文字描述生成', first: '从一张图片开始动起来', reference: '多张图片作为主体 / 风格参考' }
/** ComfyUI Wan 工作流只有文生 / 首帧 */
const COMFY_MODES: GrsaiVideoMode[] = ['t2v', 'first']
const loadResults = (): Result[] => { try { return JSON.parse(localStorage.getItem('video.results') ?? '[]') } catch { return [] } }

export function VideoPage() {
  const { go } = useNav()
  const [prompt, setPrompt] = useState('')
  const [vmode, setVmode] = useState<GrsaiVideoMode>('t2v')
  const [image, setImage] = useState<string>()
  const [refs, setRefs] = useState<string[]>([])
  const [ratio, setRatio] = useState<Ratio>('9:16')
  const [seconds, setSeconds] = useState(5)
  const [models, setModels] = useState<Model[]>([])
  const [model, setModel] = useState('wan2.2-5b')
  const [gModels, setGModels] = useState<GrsaiModel[]>([])
  const [gModel, setGModel] = useState('agnes-video-2.5')
  const [resolution, setResolution] = useState('')
  const [provider, setProvider] = useState<Provider>('grsai')
  const [results, setResultsRaw] = useState<Result[]>(loadResults)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const { assets, refresh } = useAssetLibrary()
  const [filter, setFilter] = useAssetFilter('video', 'all')
  const [view, setView] = useState<'records' | 'library'>(() => (results.length ? 'records' : 'library'))
  const [picking, setPicking] = useState<'first' | 'ref' | null>(null)
  const [libPreview, setLibPreview] = useState<number | null>(null)
  const [progress, setProgress] = useTaskProgress(TASK)
  const grsaiSettings = useGrsaiSettings()
  const own = grsaiSettings.ownActive
  const setResults = (f: (r: Result[]) => Result[]) => setResultsRaw((r) => { const n = f(r).slice(0, 60); localStorage.setItem('video.results', JSON.stringify(n)); return n })

  const mode = (vmode === 'first' && image) || (vmode === 'reference' && refs.length) ? 'i2v' : 't2v'
  const usable = models.filter((m) => m.modes.includes(mode))
  const cur = models.find((m) => m.id === model)
  const gcur = gModels.find((m) => m.id === gModel) ?? gModels[0]
  const grsai = provider === 'grsai'
  const ratios = grsai ? gcur?.ratios ?? ALL_RATIOS : ALL_RATIOS
  const secondsOpts = grsai ? gcur?.seconds ?? [5] : COMFY_SECONDS
  const modeOpts: GrsaiVideoMode[] = grsai ? gcur?.modes ?? COMFY_MODES : COMFY_MODES
  const maxRefs = grsai ? gcur?.maxImages ?? 1 : 1
  const needImage = (vmode === 'first' && !image) || (vmode === 'reference' && !refs.length)
  const useAsFirst = (p: string) => { setImage(p); setVmode('first') }
  const addRefs = (ps: string[]) => setRefs((r) => [...r, ...ps.filter((p) => !r.includes(p))].slice(0, maxRefs))
  // 从生图页「生成视频」跳转过来（#/video?image=…）：只接受素材库里的图片
  useEffect(() => {
    const p = takeHashParam('image')
    if (p) window.toolbox.assets.list({ kind: 'image' }).then((list) => { if (list.some((a) => a.path === p)) useAsFirst(p) }).catch(() => {})
  }, [])
  useEffect(() => {
    window.toolbox.tools.invoke('video.models', {}).then((r) => { setModels(r.models ?? []); setGModels(r.grsai ?? []) }).catch(() => {})
  }, [])
  useEffect(() => { if (cur && !cur.modes.includes(mode) && usable[0]) setModel(usable[0].id) }, [mode, models])
  // 切换模型 / 通道后，把比例、时长、分辨率规整到当前模型支持的选项
  useEffect(() => {
    if (!ratios.includes(ratio)) setRatio(ratios[0])
    if (!secondsOpts.includes(seconds)) setSeconds(secondsOpts.reduce((a, b) => (Math.abs(b - seconds) < Math.abs(a - seconds) ? b : a)))
    if (gcur && !gcur.resolutions.includes(resolution)) setResolution(gcur.defaultResolution)
    // 当前模型 / 通道不支持的模式：多图参考退回首帧（沿用第一张参考图），否则退回文生
    if (!modeOpts.includes(vmode)) {
      if (modeOpts.includes('first')) { if (!image && refs[0]) setImage(refs[0]); setVmode('first') } else setVmode('t2v')
    }
    if (grsai) setRefs((r) => (r.length > maxRefs ? r.slice(0, maxRefs) : r))
  }, [gModel, gModels, provider])

  async function run() {
    setBusy(true); setErr(''); setProgress({ value: 0, note: '准备中…' }); setView('records')
    try {
      const imgs = vmode === 'first' ? { image } : vmode === 'reference' ? { images: refs.slice(0, maxRefs) } : {}
      const input = grsai
        ? { prompt, mode: vmode, ...imgs, seconds, ratio, model: gcur?.id ?? gModel, resolution: resolution || undefined, provider, taskId: TASK }
        : { prompt, mode: vmode, ...imgs, seconds, ratio, model, provider, taskId: TASK }
      const r = await window.toolbox.tools.invoke('video.generate', input)
      const rmode: Result['mode'] = vmode === 'reference' ? 'ref' : mode
      setResults((x) => [...r.videos.map((path: string) => ({ path, prompt, mode: rmode, ratio, seconds: r.seconds ?? seconds, provider: r.provider, model: r.model, time: Date.now() })), ...x])
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false); setTimeout(() => setProgress(null), 1200) }
  }

  const shown = filterAssets(assets, filter)
  // 素材库里的图片：多图参考模式下加入参考图，其它模式用作首帧
  const slotLabel = vmode === 'reference' ? '加入参考' : '用作首帧'
  const toSlot = (p: string) => (vmode === 'reference' ? addRefs([p]) : useAsFirst(p))
  const fromLibrary = image ? assets.find((a) => a.path === image) : undefined
  const size = cur?.sizes[ratio]
  const frames = cur ? Math.min(60, Math.max(1, Math.round((seconds * cur.fps - 1) / 4))) * 4 + 1 : 0

  return (
    <Stagger>
      <PageHeader title="AI 生视频" desc="文生视频 / 图生视频，默认使用 grsai 云端模型（Agnes Video / MiniMax H3），无需显卡，按条扣积分"
        actions={<Chip tone="accent" round>{grsai ? <><Wand2 size={11} />grsai 云端模型</> : <><Cpu size={11} />本地 ComfyUI</>}</Chip>} />
      <div className="grid grid-cols-[380px_minmax(0,1fr)] items-start gap-4">
        <Card hover={false} className="space-y-5">
          <Field label="画面描述" hint={<Chip tone={vmode === 't2v' ? 'mid' : 'accent'}>{MODE_LABEL[vmode]}</Chip>}>
            <textarea rows={5} className={clsx(inputCls, '!h-auto resize-none !rounded-2xl leading-relaxed')} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="描述主体、动作、运镜、光线…" />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXAMPLES.map((x) => <button key={x} title={x} onClick={() => setPrompt(x)} className="tag !h-[26px] max-w-full !px-2.5 !text-[11px]"><span className="truncate">{x.slice(0, 14)}…</span></button>)}
            </div>
          </Field>

          <Field label="生成方式" hint={MODE_TIP[vmode]}>
            <Segmented value={vmode} onChange={setVmode} options={modeOpts.map((m) => ({ value: m, label: MODE_LABEL[m] }))} />
          </Field>

          {vmode === 'first' && (
            <Field label="首帧图片" hint={image ? '视频从这张图开始' : '上传或从素材库选择'}>
              {image ? (
                <div className="group relative overflow-hidden rounded-[18px] bg-fill">
                  <img src={mediaUrl(image)} className="max-h-48 w-full object-contain" />
                  <IconButton size={28} title="移除首帧" onClick={() => setImage(undefined)} className="absolute right-2 top-2 !bg-black/40 !text-[#fff] backdrop-blur-md hover:!bg-black/60"><X size={14} /></IconButton>
                  <button onClick={() => setPicking('first')} className="absolute bottom-2 right-2 flex h-7 items-center gap-1 rounded-full bg-black/40 px-2.5 text-[11px] font-medium text-[#fff] backdrop-blur-md transition hover:bg-black/60">
                    <Images size={12} />换一张
                  </button>
                  {fromLibrary?.meta?.prompt && <p className="line-clamp-1 px-3 pb-2 pt-1.5 text-[11px] text-sub" title={fromLibrary.meta.prompt}>素材库 · {fromLibrary.meta.prompt}</p>}
                </div>
              ) : <PickTiles onFiles={(p) => setImage(p[0])} onLibrary={() => setPicking('first')} />}
            </Field>
          )}

          {vmode === 'reference' && (
            <Field label="参考图" hint={`${refs.length}/${maxRefs} 张 · 第 1 张为主参考`}>
              {refs.length > 0 && (
                <div className="mb-2 grid grid-cols-3 gap-2">
                  {refs.map((p, i) => (
                    <div key={p} className="group relative aspect-square overflow-hidden rounded-[14px] bg-fill">
                      <img src={mediaUrl(p)} className="absolute inset-0 h-full w-full object-cover" />
                      <span className="absolute left-1.5 top-1.5 rounded-full bg-black/35 px-1.5 text-[10px] font-semibold tabular-nums text-[#fff] backdrop-blur-md">{i + 1}</span>
                      <IconButton size={22} title="移除" onClick={() => setRefs((r) => r.filter((x) => x !== p))} className="absolute right-1.5 top-1.5 !bg-black/40 !text-[#fff] opacity-0 backdrop-blur-md transition group-hover:opacity-100 hover:!bg-black/60"><X size={12} /></IconButton>
                    </div>
                  ))}
                </div>
              )}
              {refs.length < maxRefs && <PickTiles multiple compact={refs.length > 0} onFiles={addRefs} onLibrary={() => setPicking('ref')} />}
            </Field>
          )}

          {grsai && gModels.length > 0 && (
            <Field label="模型" hint={own ? '自己的 grsai Key · 不扣积分' : '按条扣积分'}>
              <div className="space-y-1.5">
                {gModels.map((m) => <ModelOption key={m.id} on={gcur?.id === m.id} name={m.name} desc={m.desc} onClick={() => setGModel(m.id)} />)}
              </div>
            </Field>
          )}

          <Field label="比例"><Segmented value={ratio} onChange={setRatio} options={ratios.map((r) => ({ value: r, label: r }))} /></Field>
          <Field label="时长" hint={`${seconds} 秒`}><Segmented value={String(seconds)} onChange={(v) => setSeconds(+v)} options={secondsOpts.map((s) => ({ value: String(s), label: `${s}s` }))} /></Field>
          {grsai && gcur && <Field label="分辨率"><Segmented value={resolution || gcur.defaultResolution} onChange={setResolution} options={gcur.resolutions.map((r) => ({ value: r, label: r }))} /></Field>}

          <div className="rounded-2xl bg-fill">
            <button onClick={() => setProvider(grsai ? 'comfy' : 'grsai')} className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-xs text-sub-2 transition hover:text-ink">
              <span className="flex min-w-0 items-center gap-1.5"><Cpu size={13} className="shrink-0" /><span className="truncate">高级：本地 ComfyUI</span>{!grsai && <Chip tone="ok">使用中</Chip>}</span>
              <ChevronDown size={14} className={clsx('shrink-0 transition duration-300', !grsai && 'rotate-180')} />
            </button>
            <AnimatePresence initial={false}>
              {!grsai && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                  <div className="space-y-2 px-2 pb-2">
                    <div className="flex items-center justify-between gap-2 px-1.5 text-[11px] text-sub">
                      <span className="shrink-0">Wan 工作流 · 需本机显卡</span>
                      {size && <span className="truncate tabular-nums">{size[0]}×{size[1]} · {frames} 帧 · {cur?.fps}fps</span>}
                    </div>
                    {usable.length === 0 && <p className="px-1.5 pb-1 text-xs text-sub">暂无可用的 Wan 工作流</p>}
                    {usable.map((m) => (
                      <ModelOption key={m.id} on={model === m.id} name={m.name} desc={m.desc} extra={<Chip tone="mid">≥{m.vram}GB</Chip>} onClick={() => setModel(m.id)} />
                    ))}
                    <p className="px-1.5 text-[11px] leading-4 text-faint">再次点击上方标题即切回 grsai 云端模型</p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {grsai && <GrsaiHint s={grsaiSettings} />}
          <AnimatePresence>{busy && progress && <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}><ProgressBar value={progress.value} note={progress.note} /></motion.div>}</AnimatePresence>
          <Button size="lg" className="w-full" disabled={!prompt.trim() || busy || needImage} title={needImage ? (vmode === 'first' ? '请先选择首帧图片' : '请至少添加一张参考图') : undefined} onClick={run}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Wand2 size={16} />}{busy ? '生成中…' : '生成视频'}
            {!busy && <span className="font-normal opacity-60">· {grsai ? (own ? '自己的 grsai Key · 不扣积分' : 'grsai · 按条扣积分') : '本地显卡 · 不扣积分'}</span>}
          </Button>
          {err && <Notice tone="error"><span className="select-text whitespace-pre-wrap break-all">{err.slice(0, 500)}</span></Notice>}
        </Card>

        <Card hover={false} className="min-w-0 !p-4">
          <div className="mb-3 flex items-center gap-2 px-1.5">
            <Sparkles size={14} className="text-accent" />
            <span className="text-[15px] font-semibold tracking-tight">
              {view === 'library' ? <>素材库 <span className="font-normal text-sub">{countLabel(shown.length, filter)}</span></> : <>生成记录 <span className="font-normal text-sub">{results.length} 个</span></>}
            </span>
            <div className="ml-auto flex items-center gap-2">
              {view === 'library' ? <><AssetFilterTabs value={filter} onChange={setFilter} /><IconButton title="刷新" onClick={refresh}><RefreshCw size={14} /></IconButton></>
                : results.length > 0 && <Button variant="quiet" size="sm" onClick={() => setResults(() => [])}>清空记录</Button>}
              <InlineSegmented inline value={view} onChange={setView} options={[{ value: 'records', label: '生成记录' }, { value: 'library', label: '素材库' }]} />
            </div>
          </div>
          {view === 'library' ? (
            <AssetGrid items={shown} onOpen={setLibPreview} onToVideo={(a) => toSlot(a.path)} toVideoLabel={slotLabel}
              empty={<EmptyState className="h-[520px]" size="page" title={filter === 'video' ? '还没有视频' : '还没有作品，给仓仓一个任务试试'} desc="生图和生视频的结果都会自动保存到这里" action={filter === 'video' ? undefined : <button type="button" onClick={() => go('home')} className="h-9 rounded-[var(--r-sm)] bg-[var(--ink)] px-4 text-[14px] font-medium text-[var(--bg-app)]">去首页</button>} />} />
          ) : results.length === 0 && !busy ? (
            <EmptyState className="h-[520px]" size="page" title="写好描述，点生成" desc="默认使用 grsai 云端模型，无需显卡；视频生成通常需要几分钟" />
          ) : (
            <>
              <div className="grid grid-cols-3 gap-3 2xl:grid-cols-4">
                {busy && (
                  <div className={clsx('grid place-items-center rounded-[18px] bg-fill', ratio === '16:9' ? 'aspect-video' : ratio === '1:1' ? 'aspect-square' : 'aspect-[9/16]')}>
                    <div className="flex flex-col items-center gap-2 text-xs text-sub"><Loader2 size={18} className="animate-spin" />{progress?.note ?? '生成中'}</div>
                  </div>
                )}
                {results.map((r) => (
                  <motion.div layout key={r.path + r.time} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="group flex min-w-0 flex-col gap-2">
                    <video src={mediaUrl(r.path)} muted loop playsInline preload="metadata" onClick={() => setPreview(r.path)}
                      onMouseEnter={(e) => e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()}
                      className={clsx('w-full cursor-pointer rounded-[18px] bg-black object-cover transition-shadow group-hover:shadow-[0_0_0_3px_rgb(10_132_255/0.35)]', r.ratio === '16:9' ? 'aspect-video' : r.ratio === '1:1' ? 'aspect-square' : 'aspect-[9/16]')} />
                    <div className="space-y-1.5 px-1">
                      <p className="line-clamp-2 text-xs text-ink-2" title={r.prompt}>{r.prompt}</p>
                      <div className="flex flex-wrap gap-1">
                        <Chip tone={r.mode === 't2v' ? 'mid' : 'accent'}>{r.mode === 'ref' ? '多图参考' : r.mode === 'i2v' ? '图生' : '文生'}</Chip>
                        <Chip tone="mid">{r.ratio} · {r.seconds}s</Chip>
                        <Chip tone="mid" className="max-w-[120px]"><span className="truncate">{r.provider === 'cloud' ? '云端' : r.model}</span></Chip>
                        {r.provider === 'grsai' && <Chip tone="accent">grsai</Chip>}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button variant="quiet" size="sm" className="!h-7 !px-2" onClick={() => window.toolbox.files.showInFolder(r.path)}><FolderOpen size={12} />打开文件夹</Button>
                        <IconButton size={26} title="移除记录" className="ml-auto hover:!text-danger" onClick={() => setResults((x) => x.filter((y) => y !== r))}><Trash2 size={12} /></IconButton>
                      </div>
                    </div>
                  </motion.div>
                ))}
              </div>
            </>
          )}
        </Card>
      </div>
      <AnimatePresence>{preview && <VideoModal src={preview} onClose={() => setPreview(null)} />}</AnimatePresence>
      <AssetPreview items={shown as PreviewItem[]} index={libPreview} onClose={() => setLibPreview(null)} onIndex={setLibPreview} onToVideo={(a) => toSlot(a.path)} toVideoLabel={slotLabel} />
      <AssetPicker open={!!picking} assets={assets} title={picking === 'ref' ? '从素材库选择参考图' : '从素材库选择首帧'} onClose={() => setPicking(null)}
        onPick={(a) => { if (picking === 'ref') addRefs([a.path]); else setImage(a.path); setPicking(null) }} />
    </Stagger>
  )
}

/** 空图片位：上传 / 拖入 + 从素材库选择 */
function PickTiles({ multiple = false, compact, onFiles, onLibrary }: { multiple?: boolean; compact?: boolean; onFiles: (paths: string[]) => void; onLibrary: () => void }) {
  const h = compact ? 'h-[52px] flex-row gap-2' : 'h-[88px] flex-col gap-1.5'
  return (
    <div className="grid grid-cols-2 gap-2">
      <DropZone kind="image" multiple={multiple} onFiles={onFiles} className={clsx('flex items-center justify-center', h)}>
        <span className="grid h-8 w-8 place-items-center rounded-full bg-fill text-sub-2"><ImagePlus size={15} /></span>
        <span className="text-xs text-sub">上传或拖入图片</span>
      </DropZone>
      <button type="button" onClick={onLibrary}
        className={clsx('flex items-center justify-center rounded-[18px] border border-fg/[0.08] bg-fg/[0.025] transition hover:border-accent/50 hover:bg-accent/[0.04]', h)}>
        <span className="grid h-8 w-8 place-items-center rounded-full bg-fill text-sub-2"><Images size={15} /></span>
        <span className="text-xs text-sub">从素材库选择</span>
      </button>
    </div>
  )
}

/** 模型单选行：选中为强调色描边 + 实心圆点 */
function ModelOption({ on, name, desc, extra, onClick }: { on: boolean; name: string; desc: string; extra?: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={clsx('flex w-full items-start gap-3 rounded-2xl p-3 text-left transition', on ? 'bg-accent/[0.08] shadow-[inset_0_0_0_1.5px_rgb(var(--c-accent)/0.65)]' : 'bg-fill hover:bg-fg/[0.07]')}>
      <span className={clsx('mt-[3px] grid h-4 w-4 shrink-0 place-items-center rounded-full transition', on ? 'bg-accent' : 'shadow-[inset_0_0_0_1.5px_rgb(var(--c-faint))]')}>
        {on && <span className="h-1.5 w-1.5 rounded-full bg-[#fff]" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-[13px] font-semibold text-ink">{name}{extra}</span>
        <span className="mt-0.5 block text-[11px] leading-4 text-sub">{desc}</span>
      </span>
    </button>
  )
}
