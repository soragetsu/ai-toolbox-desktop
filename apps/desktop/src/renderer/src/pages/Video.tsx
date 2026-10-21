import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import clsx from 'clsx'
import { AlertCircle, ChevronDown, Clapperboard, Cpu, FolderOpen, ImagePlus, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { Button, Card, PageHeader, inputCls } from '../components/ui'
import { DropZone, errMsg, Field, mediaUrl, ProgressBar, Segmented, useTaskProgress, VideoModal } from '../components/media'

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
    <div>
      <PageHeader title="AI 生视频" desc="文生视频 / 图生视频，默认使用 grsai 云端模型（Agnes Video / MiniMax H3），无需显卡，按条扣积分" />
      <div className="grid grid-cols-[380px_minmax(0,1fr)] gap-6">
        <Card className="space-y-5 self-start">
          <Field label="画面描述" hint={<span className={clsx('rounded-md px-1.5 py-0.5', mode === 'i2v' ? 'bg-brand-2/15 text-cyan-300' : 'bg-brand/15 text-violet-300')}>{mode === 'i2v' ? '图生视频' : '文生视频'}</span>}>
            <textarea rows={5} className={inputCls} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="描述主体、动作、运镜、光线…" />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXAMPLES.map((x) => <button key={x} onClick={() => setPrompt(x)} className="max-w-full truncate rounded-full border border-line px-2.5 py-1 text-[11px] text-zinc-400 transition hover:border-brand/50 hover:text-zinc-200">{x.slice(0, 14)}…</button>)}
            </div>
          </Field>

          <Field label="首帧图片（可选）" hint="上传后自动切换为图生视频">
            {image ? (
              <div className="group relative overflow-hidden rounded-xl border border-line">
                <img src={mediaUrl(image)} className="max-h-48 w-full object-contain bg-black/40" />
                <button onClick={() => setImage(undefined)} className="absolute right-2 top-2 rounded-full bg-black/60 p-1.5 text-zinc-300 hover:text-red-400"><X size={14} /></button>
              </div>
            ) : (
              <DropZone kind="image" multiple={false} onFiles={(p) => setImage(p[0])} className="grid h-28 place-items-center">
                <div className="text-center"><ImagePlus className="mx-auto text-zinc-500" size={20} /><p className="mt-2 text-xs text-zinc-400">点击或拖入图片作为首帧</p></div>
              </DropZone>
            )}
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="比例"><Segmented value={ratio} onChange={setRatio} options={ratios.map((r) => ({ value: r, label: r }))} /></Field>
            <Field label="时长"><Segmented value={String(seconds)} onChange={(v) => setSeconds(+v)} options={secondsOpts.map((s) => ({ value: String(s), label: `${s}s` }))} /></Field>
          </div>

          {grsai && gModels.length > 0 && (
            <>
              <Field label="模型">
                <div className="space-y-2">
                  {gModels.map((m) => (
                    <button key={m.id} onClick={() => setGModel(m.id)} className={clsx('flex w-full items-start gap-3 rounded-xl border p-3 text-left transition', gcur?.id === m.id ? 'border-brand bg-brand/10 ring-1 ring-brand/30' : 'border-line hover:bg-white/[0.03]')}>
                      <span className={clsx('mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full border-2', gcur?.id === m.id ? 'border-brand-2 bg-brand-2/40' : 'border-zinc-600')} />
                      <span className="min-w-0">
                        <span className="block text-sm">{m.name}</span>
                        <span className="mt-0.5 block text-[11px] text-zinc-500">{m.desc}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </Field>
              {gcur && <Field label="分辨率"><Segmented value={resolution || gcur.defaultResolution} onChange={setResolution} options={gcur.resolutions.map((r) => ({ value: r, label: r }))} /></Field>}
            </>
          )}

          <button onClick={() => setProvider(grsai ? 'comfy' : 'grsai')} className="flex w-full items-center justify-between rounded-xl border border-line px-3 py-2.5 text-xs text-zinc-400 hover:text-zinc-200">
            <span className="flex items-center gap-1.5"><Cpu size={12} />高级：本地 ComfyUI（Wan2.1 / 2.2）{!grsai && <span className="rounded bg-brand/20 px-1.5 text-[10px] text-violet-200">使用中</span>}</span>
            <ChevronDown size={14} className={clsx('transition', !grsai && 'rotate-180')} />
          </button>

          {!grsai && (
            <Field label="模型" hint={size && `${size[0]}×${size[1]} · ${frames} 帧 · ${cur?.fps}fps`}>
              <div className="space-y-2">
                {usable.map((m) => (
                  <button key={m.id} onClick={() => setModel(m.id)} className={clsx('flex w-full items-start gap-3 rounded-xl border p-3 text-left transition', model === m.id ? 'border-brand bg-brand/10 ring-1 ring-brand/30' : 'border-line hover:bg-white/[0.03]')}>
                    <span className={clsx('mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full border-2', model === m.id ? 'border-brand-2 bg-brand-2/40' : 'border-zinc-600')} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 text-sm">{m.name}<span className="rounded bg-white/5 px-1.5 text-[10px] text-zinc-400">≥{m.vram}GB</span></span>
                      <span className="mt-0.5 block text-[11px] text-zinc-500">{m.desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            </Field>
          )}

          <AnimatePresence>{busy && progress && <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}><ProgressBar value={progress.value} note={progress.note} /></motion.div>}</AnimatePresence>
          <Button className="w-full" disabled={!prompt.trim() || busy} onClick={run}><Wand2 size={16} />{busy ? '生成中…' : '生成视频'}</Button>
          {err && <p className="flex items-start gap-1.5 whitespace-pre-wrap break-all text-xs text-red-400"><AlertCircle size={13} className="mt-0.5 shrink-0" />{err.slice(0, 500)}</p>}
        </Card>

        <div className="min-w-0">
          {results.length === 0 ? (
            <div className="grid h-[520px] place-items-center rounded-xl2 border border-dashed border-line text-center">
              <div>
                <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-brand/30 to-brand-2/20"><Clapperboard className="text-brand-2" /></div>
                <p className="mt-4 text-sm text-zinc-300">生成的视频会出现在这里</p>
                <p className="mt-1 text-xs text-zinc-500">默认使用 grsai 云端模型，无需显卡；视频生成通常需要几分钟</p>
              </div>
            </div>
          ) : (
            <>
              <div className="mb-3 flex items-center text-sm text-zinc-400"><Sparkles size={14} className="mr-2 text-brand" />共 {results.length} 个视频
                <button className="ml-auto text-xs text-zinc-500 hover:text-zinc-300" onClick={() => setResults(() => [])}>清空记录</button>
              </div>
              <div className="grid grid-cols-3 gap-4">
                {busy && <div className={clsx('animate-pulse rounded-xl2 border border-line bg-gradient-to-br from-brand/10 to-brand-2/5', ratio === '16:9' ? 'aspect-video' : ratio === '1:1' ? 'aspect-square' : 'aspect-[9/16]')} />}
                {results.map((r) => (
                  <motion.div layout key={r.path + r.time} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="group overflow-hidden rounded-xl2 border border-line bg-black/30">
                    <video src={mediaUrl(r.path)} muted loop playsInline preload="metadata" onClick={() => setPreview(r.path)}
                      onMouseEnter={(e) => e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()}
                      className={clsx('w-full cursor-pointer bg-black object-cover', r.ratio === '16:9' ? 'aspect-video' : r.ratio === '1:1' ? 'aspect-square' : 'aspect-[9/16]')} />
                    <div className="space-y-2 p-3">
                      <p className="line-clamp-2 text-xs text-zinc-300">{r.prompt}</p>
                      <div className="flex flex-wrap gap-1 text-[10px] text-zinc-400">
                        <span className={clsx('rounded px-1.5 py-0.5', r.mode === 'i2v' ? 'bg-brand-2/10 text-cyan-300' : 'bg-brand/15 text-violet-300')}>{r.mode === 'i2v' ? '图生' : '文生'}</span>
                        <span className="rounded bg-white/5 px-1.5 py-0.5">{r.ratio} · {r.seconds}s</span>
                        <span className="rounded bg-white/5 px-1.5 py-0.5">{r.provider === 'cloud' ? '云端' : r.model}</span>
                        {r.provider === 'grsai' && <span className="rounded bg-brand/15 px-1.5 py-0.5 text-violet-300">grsai</span>}
                      </div>
                      <div className="flex items-center gap-3 text-[11px] text-zinc-400">
                        <button className="flex items-center gap-1 hover:text-white" onClick={() => window.toolbox.files.showInFolder(r.path)}><FolderOpen size={12} />打开文件夹</button>
                        <button className="ml-auto hover:text-red-400" onClick={() => setResults((x) => x.filter((y) => y !== r))}><Trash2 size={12} /></button>
                      </div>
                    </div>
                  </motion.div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <AnimatePresence>{preview && <VideoModal src={preview} onClose={() => setPreview(null)} />}</AnimatePresence>
    </div>
  )
}
