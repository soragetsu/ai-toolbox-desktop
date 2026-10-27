import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Wand2, ChevronDown, Dices, Lock, Unlock, RefreshCw, ImageOff, Cpu, Cloud, Loader2, ImagePlus, X } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, Chip, EmptyState, IconButton, Label, ProgressRing, Segmented, Stagger, inputCls } from '../components/ui'
import { rowIn, stagger } from '../lib/motion'
import { AssetPreview, type PreviewItem } from '../components/AssetPreview'
import { AssetCell, AssetFilterTabs, AssetGrid, countLabel, filterAssets, useAssetFilter, useAssetLibrary } from '../components/AssetLibrary'
import { useNav } from '../lib/nav'
import { DropZone, baseName, mediaUrl } from '../components/media'
import type { Settings } from '../../../preload'
import { GrsaiHint, useGrsaiSettings } from '../components/GrsaiSettings'
// 纯数据模块（无 node 依赖），与插件 / server 的 grsai 映射保持一致
import { DEFAULT_GRSAI_IMAGE_MODEL, GRSAI_IMAGE_MODELS, GRSAI_RATIOS, type GrsaiImageSize } from '@toolbox/plugin-image/src/grsai-models'
import { IMAGE_TEMPLATES, TEMPLATE_CATEGORIES, applyTemplate, type ImageTemplate } from '@toolbox/plugin-image/src/templates'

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
const COUNTS = ['1', '2', '4', '8'] as const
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
  const { assets, refresh } = useAssetLibrary()
  const [filter, setFilter] = useAssetFilter('image', 'image')
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<number | null>(null)
  const [previewItems, setPreviewItems] = useState<PreviewItem[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [model, setModel] = useState(DEFAULT_GRSAI_IMAGE_MODEL)
  const [size, setSize] = useState<GrsaiImageSize>('1K')
  const [refImage, setRefImage] = useState<string>()
  const [view, setView] = useState<'batch' | 'library'>('library')
  const [batch, setBatch] = useState<{ n: number; paths: string[] } | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [tplOpen, setTplOpen] = useState(false)
  const [tplCat, setTplCat] = useState<string>(TEMPLATE_CATEGORIES[0])
  const [tpl, setTpl] = useState<ImageTemplate | null>(null)
  const [tplVars, setTplVars] = useState<Record<string, string>>({})
  const [tplErr, setTplErr] = useState('')
  const startAt = useRef(0)
  const grsaiSettings = useGrsaiSettings()
  const { go } = useNav()

  // 素材库在 useAssetLibrary 里随任务完成自动刷新
  useEffect(() => {
    window.toolbox.settings.get().then(setSettings).catch(() => {})
    return window.toolbox.onProgress((p) => { if (p.taskId === 'image') setProgress({ value: p.value, note: p.note }) })
  }, [])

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

  function applyTpl() {
    if (!tpl) return
    try {
      const run = applyTemplate(tpl.id, tplVars).runs[0]
      setPrompt(run.prompt)
      if (run.negative) { setNegative(run.negative); setNegOpen(true) }
      if (grsai) {
        setModel(run.model); setRatio(run.ratio); setCount(run.count)
        if (run.size) setSize(run.size)
      }
      setTplErr(''); setTpl(null); setTplVars({})
    } catch (e: any) { setTplErr(String(e?.message ?? e)) }
  }

  // 生成计时（本次生成 · 已用 N 秒）
  useEffect(() => {
    if (!busy) return
    const t = setInterval(() => setElapsed(Math.round((Date.now() - startAt.current) / 1000)), 500)
    return () => clearInterval(t)
  }, [busy])

  async function run() {
    setBusy(true); setErr(''); setProgress({ value: 0, note: '提交任务' })
    setBatch({ n: count, paths: [] }); setView('batch'); setSelected(null); startAt.current = Date.now(); setElapsed(0)
    const useSeed = seed
    try {
      const res = await window.toolbox.tools.invoke('image.generate', {
        prompt, negative: negative.trim() || undefined, width: r.w, height: r.h, count, seed: useSeed,
        ...(grsai ? { model: cur.id, ratio: r.l, size: cur.sizes.includes(size) ? size : undefined, images: refImage ? [refImage] : undefined } : {}),
      })
      setFresh(new Set(res.images as string[]))
      setBatch({ n: count, paths: res.images as string[] })
      setSelected((res.images as string[])[0] ?? null)
      await refresh()
      if (!seedLocked) setSeed(randomSeed())
    } catch (e: any) {
      setErr(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setBatch((b) => (b && b.paths.length ? b : null))
    } finally { setBusy(false); setElapsed(Math.round((Date.now() - startAt.current) / 1000)) }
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
  const costLabel = grsai ? (grsaiSettings.ownActive ? '自己的 grsai Key · 不扣积分' : 'grsai · 按张扣积分') : settings?.imageMode === 'cloud' ? '云端算力 · 消耗积分' : '本地显卡 · 不扣积分'
  const done = busy ? Math.min(count - 1, Math.floor(progress.value * count)) : batch?.paths.length ?? 0
  const batchItems: PreviewItem[] = (batch?.paths ?? []).map((p) => assets.find((a) => a.path === p) ?? { path: p, kind: 'image' })
  const shown = filterAssets(assets, filter)
  const openIn = (items: PreviewItem[], i: number) => { setPreviewItems(items); setPreview(i) }
  const toVideo = (item: PreviewItem) => go('video', new URLSearchParams({ image: item.path }).toString())
  const cols = (n: number) => (n <= 1 ? 1 : n <= 4 ? 2 : 4)

  return (
    <Stagger className="grid h-full min-h-0 grid-cols-[340px_minmax(0,1fr)] gap-4">
      {/* 左：参数卡 */}
      <Card hover={false} pad={false} className="flex min-h-0 flex-col">
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-[22px] pb-3">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h1 className="text-[20px] font-bold tracking-[-0.02em]">AI 生图</h1>
              {settings && <Chip tone="accent" round><ModeIcon size={11} />{modeLabel}</Chip>}
            </div>
            <p className="mt-1 text-xs text-sub">
              {grsai ? 'Nano Banana / GPT Image 云端出图，无需显卡' : 'ComfyUI 工作流（高级模式，可在设置中切回 grsai）'}，Ctrl / ⌘ + Enter 快速生成
            </p>
          </div>

          <div>
            <button type="button" onClick={() => setTplOpen((v) => !v)} className="flex w-full items-center justify-between text-left">
              <Label hint={tplOpen ? '' : `${IMAGE_TEMPLATES.length} 个`}>模板库</Label>
              <ChevronDown size={14} className={clsx('text-sub transition-transform', tplOpen && 'rotate-180')} />
            </button>
            {tplOpen && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {TEMPLATE_CATEGORIES.map((c) => (
                    <button key={c} onClick={() => { setTplCat(c); setTpl(null); setTplErr('') }} className={clsx('tag', tplCat === c && 'tag-on')}>{c}</button>
                  ))}
                </div>
                <div className="grid gap-1.5">
                  {IMAGE_TEMPLATES.filter((t) => t.category === tplCat).map((t) => (
                    <button key={t.id} onClick={() => { setTpl(t); setTplVars({}); setTplErr('') }}
                      className={clsx('rounded-2xl bg-fill p-2.5 text-left text-xs transition', tpl?.id === t.id && 'ring-1 ring-accent')}>
                      <div className="font-medium text-ink-2">{t.emoji} {t.name}</div>
                      <div className="mt-0.5 text-sub">{t.desc}</div>
                    </button>
                  ))}
                </div>
                {tpl && (
                  <div className="space-y-2 rounded-2xl bg-fill p-3">
                    {tpl.vars.map((v) => (
                      <div key={v.key}>
                        <Label hint={v.required ? '必填' : '可选'}>{v.label}</Label>
                        <input className={inputCls} value={tplVars[v.key] ?? ''} placeholder={v.placeholder ?? v.default}
                          onChange={(e) => setTplVars((m) => ({ ...m, [v.key]: e.target.value }))} />
                      </div>
                    ))}
                    {tpl.needsRef && <p className="text-[11px] leading-4 text-sub">此模板需要参考图，套用后请在下方添加。</p>}
                    {tpl.compareModels && <p className="text-[11px] leading-4 text-sub">此处套用推荐模型；要对比多个模型，可让 AI 助手套用本模板分别出图。</p>}
                    {tplErr && <p className="text-[11px] leading-4 text-danger">{tplErr}</p>}
                    <Button onClick={applyTpl}>套用到表单</Button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div>
            <Label>画面描述</Label>
            <div className="relative">
              <textarea rows={5} className={clsx(inputCls, '!h-auto resize-none !rounded-2xl !pb-7 leading-relaxed')} value={prompt} onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && prompt && !busy && run()}
                placeholder="例如：极简风咖啡店海报，暖色调，晨光，高级感" />
              <span className="pointer-events-none absolute bottom-2.5 right-3 text-[11px] tabular-nums text-faint">{prompt.length} 字</span>
            </div>
          </div>

          <div>
            <Label hint={activeStyles.size ? `已选 ${activeStyles.size}` : '可多选'}>风格</Label>
            <div className="flex flex-wrap gap-1.5">
              {STYLES.map((s) => (
                <button key={s.name} onClick={() => toggleStyle(s)} title={s.text} className={clsx('tag', activeStyles.has(s.name) && 'tag-on')}>
                  <span>{s.emoji}</span>{s.name}
                </button>
              ))}
            </div>
          </div>

          {grsai && (
            <div>
              <Label>模型</Label>
              <select className={inputCls} value={model} onChange={(e) => setModel(e.target.value)}>
                {GRSAI_IMAGE_MODELS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              <p className="mt-1.5 px-1 text-[11px] leading-4 text-sub">{cur.desc}</p>
            </div>
          )}
          {grsai && cur.sizes.length > 0 && (
            <div>
              <Label hint="越高越清晰，耗时更长">分辨率</Label>
              <Segmented value={cur.sizes.includes(size) ? size : cur.sizes[0]} onChange={setSize} options={cur.sizes.map((x) => ({ value: x, label: x }))} />
            </div>
          )}
          {grsai && (
            <div>
              <Label hint={refImage ? '已添加 · 图生图' : '可选 · 图生图 / 改图'}>参考图</Label>
              {refImage ? (
                <div className="group relative flex items-center gap-3 rounded-2xl bg-fill p-2">
                  <img src={mediaUrl(refImage)} className="h-16 w-16 shrink-0 rounded-xl object-cover" />
                  <div className="min-w-0 flex-1 text-xs">
                    <div className="truncate font-medium text-ink-2" title={refImage}>{baseName(refImage)}</div>
                    <div className="mt-0.5 text-sub">按此图的内容和构图生成</div>
                  </div>
                  <IconButton size={28} title="移除参考图" onClick={() => setRefImage(undefined)} className="hover:!text-danger"><X size={14} /></IconButton>
                </div>
              ) : (
                <DropZone kind="image" multiple={false} onFiles={(p) => setRefImage(p[0])} className="flex h-[72px] items-center justify-center gap-2.5">
                  <span className="grid h-9 w-9 place-items-center rounded-full bg-fill text-sub-2"><ImagePlus size={16} /></span>
                  <span className="text-xs text-sub">点击选择或拖入一张图片</span>
                </DropZone>
              )}
            </div>
          )}

          <div>
            <Label hint={grsai ? r.l : `${r.w}×${r.h}`}>比例</Label>
            <Segmented size={RATIOS.length > 4 ? 'sm' : 'md'} value={r.l} onChange={setRatio} options={RATIOS.map((x) => ({ value: x.l, label: x.l }))} />
          </div>
          <div>
            <Label hint={`${count} 张`}>数量</Label>
            <Segmented value={String(count) as (typeof COUNTS)[number]} onChange={(v) => setCount(+v)} options={COUNTS.map((x) => ({ value: x, label: x }))} />
          </div>

          {!grsai && <div>
            <Label hint={seedLocked ? '已锁定，可复现结果' : '每次生成后随机'}>种子</Label>
            <div className="flex items-center gap-1.5">
              <input className={clsx(inputCls, 'font-mono !text-xs')} value={seed} inputMode="numeric"
                onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); setSeed(Math.min(MAX_SEED, Number(v || 0))); setSeedLocked(true) }} />
              <IconButton size={36} title="随机种子" onClick={() => setSeed(randomSeed())}><Dices size={15} /></IconButton>
              <IconButton size={36} title={seedLocked ? '解锁：每次生成后换新种子' : '锁定：固定种子以复现结果'} active={seedLocked} onClick={() => setSeedLocked((v) => !v)}>
                {seedLocked ? <Lock size={14} /> : <Unlock size={14} />}
              </IconButton>
            </div>
          </div>}

          <div className="rounded-2xl bg-fill">
            <button onClick={() => setNegOpen((v) => !v)} className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs text-sub-2 transition hover:text-ink">
              <span>负面提示词 <span className="text-faint">· 不希望出现的内容</span></span>
              <ChevronDown size={14} className={clsx('transition duration-300', negOpen && 'rotate-180')} />
            </button>
            <AnimatePresence initial={false}>
              {negOpen && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                  <div className="px-2 pb-2">
                    <textarea rows={3} className={clsx(inputCls, '!h-auto resize-none !text-xs leading-relaxed')} value={negative} onChange={(e) => setNegative(e.target.value)} />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        <div className="space-y-2 p-[22px] pt-3">
          {grsai && <GrsaiHint s={grsaiSettings} />}
          {err && <p className="line-clamp-3 select-text text-xs text-danger">{err}</p>}
          <Button size="lg" className="w-full" disabled={!prompt.trim() || busy} onClick={run}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Wand2 size={16} />}
            {busy ? `生成中 ${Math.round(progress.value * 100)}%` : <>生成 {count} 张<span className="font-normal opacity-60">· {costLabel}</span></>}
          </Button>
        </div>
      </Card>

      {/* 右：舞台 */}
      <Card hover={false} pad={false} className="flex min-h-0 flex-col p-4">
        <div className="flex items-center gap-3 px-1.5 pb-3 pt-0.5">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-tight">
              {view === 'library' ? <>素材库 <span className="font-normal text-sub">{countLabel(shown.length, filter)}</span></>
                : batch ? <>本次生成 {busy ? done : batch.paths.length}/{batch.n} <span className="font-normal text-sub">· 已用 {elapsed} 秒</span></> : '本次生成'}
            </div>
            {view === 'batch' && busy && <div className="mt-0.5 truncate text-[11px] text-sub">{progress.note ?? '生成中'}</div>}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {view === 'library' && <><AssetFilterTabs value={filter} onChange={setFilter} /><IconButton title="刷新" onClick={refresh}><RefreshCw size={14} /></IconButton></>}
            <Segmented inline value={view} onChange={setView} options={[{ value: 'batch', label: '本次' }, { value: 'library', label: '素材库' }]} />
          </div>
        </div>

        <div className="min-h-0 flex-1">
          <AnimatePresence mode="wait" initial={false}>
            {view === 'batch' ? (
              <motion.div key="batch" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.25 }} className="h-full">
                {!batch ? (
                  <EmptyState className="h-full" size="page" title="写好描述，点生成" desc="在左侧写下画面描述，生成的图片会出现在这里" />
                ) : (
                  <motion.div variants={stagger(0, 0.06)} initial="hidden" animate="show" className="grid h-full gap-3"
                    style={{ gridTemplateColumns: `repeat(${cols(batch.n)}, minmax(0,1fr))`, gridAutoRows: 'minmax(0,1fr)' }}>
                    {Array.from({ length: batch.n }, (_, i) => {
                      const item = batchItems[i]
                      if (item) return (
                        <AssetCell key={item.path} n={i + 1} path={item.path} title={item.meta?.prompt} selected={selected === item.path}
                          onSelect={() => setSelected(item.path)} onOpen={() => openIn(batchItems, i)} onToVideo={() => toVideo(item)} />
                      )
                      return (
                        <motion.div key={`p${i}`} variants={rowIn} className="relative grid min-h-0 place-items-center overflow-hidden rounded-[18px] bg-fill">
                          {busy && i === done ? (
                            <div className="flex flex-col items-center gap-3">
                              <ProgressRing value={Math.min(1, progress.value * count - done)} size={64} />
                              <span className="text-xs text-sub">正在生成第 {i + 1} 张</span>
                            </div>
                          ) : busy ? <span className="text-xs text-faint">{i < done ? '等待返回' : '排队中'}</span>
                            : <span className="flex items-center gap-1.5 text-xs text-faint"><ImageOff size={14} />未生成</span>}
                          <span className="absolute left-2.5 top-2.5 rounded-full bg-fg/[0.08] px-2 py-0.5 text-[11px] font-semibold text-sub">#{i + 1}</span>
                        </motion.div>
                      )
                    })}
                  </motion.div>
                )}
              </motion.div>
            ) : (
              <motion.div key="lib" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.25 }} className="h-full overflow-y-auto pr-1">
                <AssetGrid items={shown} fresh={fresh} selected={selected} onSelect={(a) => setSelected(a.path)} onOpen={(i) => openIn(shown, i)} onToVideo={toVideo}
                  empty={<EmptyState className="h-full" size="page" title={filter === 'video' ? '还没有视频' : '还没有作品，给仓仓一个任务试试'} desc={filter === 'video' ? '在「AI 生视频」生成的视频会出现在这里' : '生成的图片和视频会自动保存到这里'} action={filter === 'video' ? undefined : <button type="button" onClick={() => go('home')} className="h-9 rounded-[var(--r-sm)] bg-[var(--ink)] px-4 text-[14px] font-medium text-[var(--bg-app)]">去首页</button>} />} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </Card>

      <AssetPreview items={previewItems} index={preview} onClose={() => setPreview(null)} onIndex={setPreview} onReuse={reuse} onToVideo={toVideo} />
    </Stagger>
  )
}
