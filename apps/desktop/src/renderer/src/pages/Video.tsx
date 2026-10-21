import { useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import clsx from 'clsx'
import { ChevronDown, Clapperboard, Cpu, FolderOpen, ImagePlus, Loader2, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { Button, Card, Chip, EmptyState, IconButton, Notice, PageHeader, Stagger, inputCls } from '../components/ui'
import { DropZone, errMsg, Field, mediaUrl, ProgressBar, Segmented, useTaskProgress, VideoModal } from '../components/media'
import { GrsaiHint, useGrsaiSettings } from '../components/GrsaiSettings'

type Ratio = '16:9' | '9:16' | '1:1'
/** grsai：云端模型（默认）；comfy：本地 / 自建 ComfyUI 跑 Wan（高级） */
type Provider = 'grsai' | 'comfy'
interface GrsaiModel { id: string; name: string; desc: string; ratios: Ratio[]; resolutions: string[]; defaultResolution: string; seconds: number[]; maxImages: number }
interface Model { id: string; name: string; desc: string; modes: ('t2v' | 'i2v')[]; fps: number; vram: number; sizes: Record<Ratio, [number, number]> }
interface Result { path: string; prompt: string; mode: 't2v' | 'i2v'; ratio: Ratio; seconds: number; provider: string; model: string; time: number }

const TASK = 'video-page'
/** ComfyUI Wan 的时长档位 */
const COMFY_SECONDS = [2, 3, 5, 8]
const ALL_RATIOS: Ratio[] = ['9:16', '16:9', '1:1']
const EXAMPLES = ['镜头缓慢推进，一杯拿铁冒着热气，窗外下着小雨，暖色调', '产品在旋转展台上缓慢转动，柔和棚拍灯光，干净背景', '航拍海边日落，海浪轻拍沙滩，电影感']
const loadResults = (): Result[] => { try { return JSON.parse(localStorage.getItem('video.results') ?? '[]') } catch { return [] } }

export function VideoPage() {
  const [prompt, setPrompt] = useState('')
  const [image, setImage] = useState<string>()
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
  const [progress, setProgress] = useTaskProgress(TASK)
  const grsaiSettings = useGrsaiSettings()
  const own = grsaiSettings.ownActive
  const setResults = (f: (r: Result[]) => Result[]) => setResultsRaw((r) => { const n = f(r).slice(0, 60); localStorage.setItem('video.results', JSON.stringify(n)); return n })

  const mode = image ? 'i2v' : 't2v'
  const usable = models.filter((m) => m.modes.includes(mode))
  const cur = models.find((m) => m.id === model)
  const gcur = gModels.find((m) => m.id === gModel) ?? gModels[0]
  const grsai = provider === 'grsai'
  const ratios = grsai ? gcur?.ratios ?? ALL_RATIOS : ALL_RATIOS
  const secondsOpts = grsai ? gcur?.seconds ?? [5] : COMFY_SECONDS
  useEffect(() => {
    window.toolbox.tools.invoke('video.models', {}).then((r) => { setModels(r.models ?? []); setGModels(r.grsai ?? []) }).catch(() => {})
  }, [])
  useEffect(() => { if (cur && !cur.modes.includes(mode) && usable[0]) setModel(usable[0].id) }, [mode, models])
  // 切换模型 / 通道后，把比例、时长、分辨率规整到当前模型支持的选项
  useEffect(() => {
    if (!ratios.includes(ratio)) setRatio(ratios[0])
    if (!secondsOpts.includes(seconds)) setSeconds(secondsOpts.reduce((a, b) => (Math.abs(b - seconds) < Math.abs(a - seconds) ? b : a)))
    if (gcur && !gcur.resolutions.includes(resolution)) setResolution(gcur.defaultResolution)
  }, [gModel, gModels, provider])

  async function run() {
    setBusy(true); setErr(''); setProgress({ value: 0, note: '准备中…' })
    try {
      const input = grsai
        ? { prompt, image, seconds, ratio, model: gcur?.id ?? gModel, resolution: resolution || undefined, provider, taskId: TASK }
        : { prompt, image, seconds, ratio, model, provider, taskId: TASK }
      const r = await window.toolbox.tools.invoke('video.generate', input)
      setResults((x) => [...r.videos.map((path: string) => ({ path, prompt, mode, ratio, seconds: r.seconds ?? seconds, provider: r.provider, model: r.model, time: Date.now() })), ...x])
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false); setTimeout(() => setProgress(null), 1200) }
  }

  const size = cur?.sizes[ratio]
  const frames = cur ? Math.min(60, Math.max(1, Math.round((seconds * cur.fps - 1) / 4))) * 4 + 1 : 0

  return (
    <Stagger>
      <PageHeader title="AI 生视频" desc="文生视频 / 图生视频，默认使用 grsai 云端模型（Agnes Video / MiniMax H3），无需显卡，按条扣积分"
        actions={<Chip tone="accent" round>{grsai ? <><Wand2 size={11} />grsai 云端模型</> : <><Cpu size={11} />本地 ComfyUI</>}</Chip>} />
      <div className="grid grid-cols-[380px_minmax(0,1fr)] items-start gap-4">
        <Card hover={false} className="space-y-5">
          <Field label="画面描述" hint={<Chip tone={mode === 'i2v' ? 'accent' : 'mid'}>{mode === 'i2v' ? '图生视频' : '文生视频'}</Chip>}>
            <textarea rows={5} className={clsx(inputCls, '!h-auto resize-none !rounded-2xl leading-relaxed')} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="描述主体、动作、运镜、光线…" />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXAMPLES.map((x) => <button key={x} title={x} onClick={() => setPrompt(x)} className="tag !h-[26px] max-w-full !px-2.5 !text-[11px]"><span className="truncate">{x.slice(0, 14)}…</span></button>)}
            </div>
          </Field>

          <Field label="首帧图片" hint="可选 · 上传后自动切换为图生视频">
            {image ? (
              <div className="group relative overflow-hidden rounded-[18px] bg-fill">
                <img src={mediaUrl(image)} className="max-h-48 w-full object-contain" />
                <IconButton size={28} title="移除首帧" onClick={() => setImage(undefined)} className="absolute right-2 top-2 !bg-black/40 !text-[#fff] backdrop-blur-md hover:!bg-black/60"><X size={14} /></IconButton>
              </div>
            ) : (
              <DropZone kind="image" multiple={false} onFiles={(p) => setImage(p[0])} className="flex h-[88px] items-center justify-center gap-2.5">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-fill text-sub-2"><ImagePlus size={16} /></span>
                <span className="text-xs text-sub">点击或拖入图片作为首帧</span>
              </DropZone>
            )}
          </Field>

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
          <Button size="lg" className="w-full" disabled={!prompt.trim() || busy} onClick={run}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Wand2 size={16} />}{busy ? '生成中…' : '生成视频'}
            {!busy && <span className="font-normal opacity-60">· {grsai ? (own ? '自己的 grsai Key · 不扣积分' : 'grsai · 按条扣积分') : '本地显卡 · 不扣积分'}</span>}
          </Button>
          {err && <Notice tone="error"><span className="select-text whitespace-pre-wrap break-all">{err.slice(0, 500)}</span></Notice>}
        </Card>

        <Card hover={false} className="min-w-0 !p-4">
          {results.length === 0 && !busy ? (
            <EmptyState className="h-[520px]" icon={<Clapperboard size={22} />} title="生成的视频会出现在这里" desc="默认使用 grsai 云端模型，无需显卡；视频生成通常需要几分钟" />
          ) : (
            <>
              <div className="mb-3 flex items-center gap-2 px-1.5">
                <Sparkles size={14} className="text-accent" />
                <span className="text-[15px] font-semibold tracking-tight">生成记录 <span className="font-normal text-sub">{results.length} 个</span></span>
                <Button variant="quiet" size="sm" className="ml-auto" onClick={() => setResults(() => [])}>清空记录</Button>
              </div>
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
                        <Chip tone={r.mode === 'i2v' ? 'accent' : 'mid'}>{r.mode === 'i2v' ? '图生' : '文生'}</Chip>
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
    </Stagger>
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
