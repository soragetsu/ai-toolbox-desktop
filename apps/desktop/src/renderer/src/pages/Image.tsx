import { useCallback, useEffect, useMemo, useState, type ButtonHTMLAttributes } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Wand2, ChevronDown, Dices, Lock, Unlock, RefreshCw, ImageOff, Cpu, Cloud, ImagePlus, X } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, PageHeader, Label, Segmented, ProgressBar, inputCls } from '../components/ui'
import { AssetPreview, assetUrl, type PreviewItem } from '../components/AssetPreview'
import { DropZone, mediaUrl } from '../components/media'
import type { Asset, Settings } from '../../../preload'
// 纯数据模块（无 node 依赖），与插件 / server 的 grsai 映射保持一致
import { DEFAULT_GRSAI_IMAGE_MODEL, GRSAI_IMAGE_MODELS, GRSAI_RATIOS, type GrsaiImageSize } from '@toolbox/plugin-image/src/grsai-models'

/** ComfyUI（高级）工作流的比例 / 尺寸 */
const COMFY_RATIOS = [
  { l: '1:1', w: 1024, h: 1024 },
  { l: '3:4', w: 896, h: 1152 },
  { l: '9:16', w: 768, h: 1344 },
  { l: '16:9', w: 1344, h: 768 },
] as const
type Ratio = string

/** 常用中文风格预设：一键追加到提示词 */
const STYLES = [
  { name: '电商主图', emoji: '🛍️', text: '电商产品主图，纯净背景，柔和棚拍光，产品居中，细节清晰，商业摄影' },
  { name: '极简海报', emoji: '◻️', text: '极简主义海报设计，大面积留白，高级配色，构图干净，质感' },
  { name: '国潮插画', emoji: '🏮', text: '国潮风格插画，中国传统纹样，朱红与金色，祥云，扁平化，喜庆' },
  { name: '写实摄影', emoji: '📷', text: '超写实摄影，85mm 镜头，浅景深，自然光，8K，细节丰富' },
  { name: '日系清新', emoji: '🌸', text: '日系清新风格，低饱和，柔光，胶片质感，通透，治愈' },
  { name: '赛博朋克', emoji: '🌃', text: '赛博朋克风格，霓虹灯光，夜晚雨景，紫青色调，未来感' },
  { name: '3D 卡通', emoji: '🧸', text: '3D 卡通渲染，C4D，圆润造型，糖果色，柔和阴影，可爱' },
  { name: '水彩手绘', emoji: '🎨', text: '水彩手绘风格，晕染笔触，纸张纹理，淡雅' },
]
const DEFAULT_NEGATIVE = '低质量，模糊，水印，文字错误，变形，多余的手指，lowres, blurry, watermark, deformed'
const MAX_SEED = 2 ** 32 - 1
const randomSeed = () => Math.floor(Math.random() * MAX_SEED)

export function ImagePage() {
  const [prompt, setPrompt] = useState('')
  const [ratio, setRatio] = useState<Ratio>('1:1')
  const [count, setCount] = useState(2)
  const [negOpen, setNegOpen] = useState(false)
  const [negative, setNegative] = useState(DEFAULT_NEGATIVE)
  const [seed, setSeed] = useState<number>(randomSeed)
  const [seedLocked, setSeedLocked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ value: number; note?: string }>({ value: 0 })
  const [err, setErr] = useState('')
  const [assets, setAssets] = useState<Asset[]>([])
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<number | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [model, setModel] = useState(DEFAULT_GRSAI_IMAGE_MODEL)
  const [size, setSize] = useState<GrsaiImageSize>('1K')
  const [refImage, setRefImage] = useState<string>()

  const refresh = useCallback(async () => {
    try { setAssets(await window.toolbox.assets.list({ kind: 'image' })) } catch {}
  }, [])
  useEffect(() => {
    void refresh()
    window.toolbox.settings.get().then(setSettings).catch(() => {})
    return window.toolbox.onProgress((p) => {
      if (p.taskId !== 'image') return
      setProgress({ value: p.value, note: p.note })
      // AI 助手在后台生图完成后，同步刷新素材库
      if (p.value >= 1) setTimeout(refresh, 300)
    })
  }, [refresh])

  // 设置未加载前按默认的 grsai 渲染
  const grsai = !settings || settings.imageMode === 'grsai' || !settings.imageMode
  const RATIOS: readonly { l: string; w: number; h: number }[] = grsai ? GRSAI_RATIOS : COMFY_RATIOS
  const r = RATIOS.find((x) => x.l === ratio) ?? RATIOS[0]
  const cur = GRSAI_IMAGE_MODELS.find((m) => m.id === model) ?? GRSAI_IMAGE_MODELS[0]
  const activeStyles = useMemo(() => new Set(STYLES.filter((s) => prompt.includes(s.text)).map((s) => s.name)), [prompt])

  function toggleStyle(s: (typeof STYLES)[number]) {
    setPrompt((p) => {
      if (p.includes(s.text)) return p.replace(s.text, '').replace(/，{2,}/g, '，').replace(/^，|，$/g, '').trim()
      return p.trim() ? `${p.trim().replace(/[，,。]$/, '')}，${s.text}` : s.text
    })
  }

  async function run() {
    setBusy(true); setErr(''); setProgress({ value: 0, note: '提交任务' })
    const useSeed = seed
    try {
      const res = await window.toolbox.tools.invoke('image.generate', {
        prompt, negative: negative.trim() || undefined, width: r.w, height: r.h, count, seed: useSeed,
        ...(grsai ? { model: cur.id, ratio: r.l, size: cur.sizes.includes(size) ? size : undefined, images: refImage ? [refImage] : undefined } : {}),
      })
      setFresh(new Set(res.images as string[]))
      await refresh()
      if (!seedLocked) setSeed(randomSeed())
    } catch (e: any) {
      setErr(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally { setBusy(false) }
  }

  function reuse(item: PreviewItem) {
    const m = item.meta ?? {}
    if (m.prompt) setPrompt(m.prompt)
    if (m.negative) { setNegative(m.negative); setNegOpen(true) }
    if (m.seed != null) { setSeed(m.seed); setSeedLocked(true) }
    const match = RATIOS.find((x) => x.l === m.ratio) ?? RATIOS.find((x) => x.w === m.width && x.h === m.height)
    if (match) setRatio(match.l)
    if (typeof m.model === 'string' && GRSAI_IMAGE_MODELS.some((x) => x.id === m.model)) setModel(m.model)
    if (m.size === '1K' || m.size === '2K' || m.size === '4K') setSize(m.size)
  }

  const ModeIcon = grsai ? Wand2 : settings?.imageMode === 'cloud' ? Cloud : Cpu
  const modeLabel = grsai ? 'grsai 云端模型' : settings?.imageMode === 'cloud' ? '云端 ComfyUI' : '本地 ComfyUI'

  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <PageHeader title="AI 生图" desc={grsai ? 'grsai 云端模型（Nano Banana / GPT Image），无需显卡，按张扣积分' : '基于 ComfyUI 工作流（高级模式，可在设置中切回 grsai）'} />
        {settings && (
          <span className="mt-1 inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line px-3 py-1 text-xs text-zinc-400">
            <ModeIcon size={12} className="text-brand-2" />{modeLabel}
          </span>
        )}
      </div>

      <Card className="space-y-5">
        <div>
          <Label hint={`${prompt.length} 字`}>画面描述</Label>
          <textarea rows={4} className={clsx(inputCls, 'resize-none')} value={prompt} onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && prompt && !busy && run()}
            placeholder="例如：极简风咖啡店海报，暖色调，晨光，高级感" />
          <div className="mt-3 flex flex-wrap gap-2">
            {STYLES.map((s) => (
              <button key={s.name} onClick={() => toggleStyle(s)} title={s.text}
                className={clsx('rounded-full border px-3 py-1 text-xs transition', activeStyles.has(s.name) ? 'border-brand/60 bg-brand/20 text-white' : 'border-line text-zinc-400 hover:border-brand/40 hover:text-zinc-200')}>
                <span className="mr-1">{s.emoji}</span>{s.name}
              </button>
            ))}
          </div>
        </div>

        {grsai && (
          <div className="grid grid-cols-[minmax(0,1fr)_200px] gap-5">
            <div>
              <Label hint={cur.desc}>模型</Label>
              <select className={clsx(inputCls, 'py-2')} value={model} onChange={(e) => setModel(e.target.value)}>
                {GRSAI_IMAGE_MODELS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              {cur.sizes.length > 0 && (
                <div className="mt-3">
                  <Label>分辨率</Label>
                  <Segmented value={cur.sizes.includes(size) ? size : cur.sizes[0]} onChange={setSize} options={cur.sizes.map((x) => ({ value: x, label: x }))} />
                </div>
              )}
            </div>
            <div>
              <Label hint="可选">参考图</Label>
              {refImage ? (
                <div className="relative h-[104px] overflow-hidden rounded-xl border border-line bg-black/40">
                  <img src={mediaUrl(refImage)} className="h-full w-full object-contain" />
                  <button onClick={() => setRefImage(undefined)} className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1 text-zinc-300 hover:text-red-400"><X size={12} /></button>
                </div>
              ) : (
                <DropZone kind="image" multiple={false} onFiles={(p) => setRefImage(p[0])} className="grid h-[104px] place-items-center">
                  <div className="text-center"><ImagePlus className="mx-auto text-zinc-500" size={18} /><p className="mt-1.5 text-[11px] text-zinc-400">图生图 / 改图</p></div>
                </DropZone>
              )}
            </div>
          </div>
        )}

        <div className={clsx('grid gap-5', grsai ? 'grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : 'grid-cols-3')}>
          <div>
            <Label hint={grsai ? r.l : `${r.w}×${r.h}`}>比例</Label>
            <Segmented value={r.l} onChange={setRatio} options={RATIOS.map((x) => ({ value: x.l, label: x.l }))} />
          </div>
          <div>
            <Label hint={`${count} 张`}>数量</Label>
            <input type="range" min={1} max={8} value={count} onChange={(e) => setCount(+e.target.value)} className="mt-2 w-full accent-violet-500" />
          </div>
          {!grsai && <div>
            <Label hint={seedLocked ? '已锁定' : '每次随机'}>种子</Label>
            <div className="flex gap-1.5">
              <input className={clsx(inputCls, 'py-1.5 font-mono text-xs')} value={seed} inputMode="numeric"
                onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); setSeed(Math.min(MAX_SEED, Number(v || 0))); setSeedLocked(true) }} />
              <IconBtn title="随机种子" onClick={() => setSeed(randomSeed())}><Dices size={14} /></IconBtn>
              <IconBtn title={seedLocked ? '解锁：每次生成后换新种子' : '锁定：固定种子以复现结果'} active={seedLocked} onClick={() => setSeedLocked((v) => !v)}>
                {seedLocked ? <Lock size={14} /> : <Unlock size={14} />}
              </IconBtn>
            </div>
          </div>}
        </div>

        <div className="rounded-xl border border-line">
          <button onClick={() => setNegOpen((v) => !v)} className="flex w-full items-center justify-between px-3 py-2.5 text-xs text-zinc-400 hover:text-zinc-200">
            <span>负面提示词 <span className="text-zinc-600">· 不希望画面出现的内容</span></span>
            <ChevronDown size={14} className={clsx('transition', negOpen && 'rotate-180')} />
          </button>
          <AnimatePresence initial={false}>
            {negOpen && (
              <motion.div initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} className="overflow-hidden">
                <div className="px-3 pb-3">
                  <textarea rows={2} className={clsx(inputCls, 'resize-none text-xs')} value={negative} onChange={(e) => setNegative(e.target.value)} />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            {busy ? (
              <div>
                <ProgressBar value={progress.value} />
                <div className="mt-1.5 flex justify-between text-xs text-zinc-500"><span>{progress.note ?? '生成中'}</span><span>{Math.round(progress.value * 100)}%</span></div>
              </div>
            ) : err ? <p className="text-xs text-red-400">{err}</p> : <p className="text-xs text-zinc-500">Ctrl / ⌘ + Enter 快速生成</p>}
          </div>
          <Button className="w-40 shrink-0" disabled={!prompt.trim() || busy} onClick={run}><Wand2 size={16} />{busy ? '生成中…' : '立即生成'}</Button>
        </div>
      </Card>

      <div className="mb-3 mt-8 flex items-center justify-between">
        <div className="text-sm font-medium">生成历史 <span className="ml-1 text-xs text-zinc-500">{assets.length} 张</span></div>
        <button onClick={refresh} className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-200"><RefreshCw size={12} />刷新</button>
      </div>
      <div className="grid grid-cols-3 gap-3 xl:grid-cols-4">
        {busy && Array.from({ length: count }, (_, i) => (
          <div key={`s${i}`} className="relative aspect-square overflow-hidden rounded-xl2 border border-line bg-white/[0.03]">
            <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-brand/10 to-brand-2/5" />
            <div className="absolute inset-x-3 bottom-3"><ProgressBar value={progress.value} /></div>
          </div>
        ))}
        {assets.map((a, i) => (
          <motion.button key={a.path} layout onClick={() => setPreview(i)}
            className="group relative aspect-square overflow-hidden rounded-xl2 border border-line bg-black/20 text-left">
            <img src={assetUrl(a.path)} loading="lazy" className="h-full w-full object-cover transition duration-300 group-hover:scale-105" />
            {fresh.has(a.path) && <span className="absolute left-2 top-2 rounded-full bg-gradient-to-r from-brand to-brand-2 px-2 py-0.5 text-[10px] font-medium">新</span>}
            <div className="absolute inset-x-0 bottom-0 translate-y-1 bg-gradient-to-t from-black/80 to-transparent p-3 pt-8 opacity-0 transition group-hover:translate-y-0 group-hover:opacity-100">
              <div className="line-clamp-2 text-xs text-zinc-200">{a.meta?.prompt ?? a.name}</div>
              <div className="mt-1 text-[10px] text-zinc-400">{new Date(a.mtime).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>
            </div>
          </motion.button>
        ))}
        {!busy && assets.length === 0 && (
          <div className="col-span-full grid h-56 place-items-center rounded-xl2 border border-dashed border-line text-sm text-zinc-500">
            <div className="flex flex-col items-center gap-2"><ImageOff size={20} />生成的图片会出现在这里</div>
          </div>
        )}
      </div>

      <AssetPreview items={assets} index={preview} onClose={() => setPreview(null)} onIndex={setPreview} onReuse={reuse} />
    </div>
  )
}

function IconBtn({ active, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return <button {...p} className={clsx('grid h-[34px] w-[34px] shrink-0 place-items-center rounded-xl border transition', active ? 'border-brand/60 bg-brand/20 text-white' : 'border-line text-zinc-400 hover:bg-white/5 hover:text-zinc-200', className)} />
}
