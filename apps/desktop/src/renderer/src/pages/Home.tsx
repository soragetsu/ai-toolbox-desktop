import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ArrowUp, AtSign, ImageIcon, MessageCircle, Play, Scissors, Video } from 'lucide-react'
import clsx from 'clsx'
import { Cangcang, type CangcangExpert } from '../components/ui/Cangcang'
import { AssetPreview, assetUrl } from '../components/AssetPreview'
import { useAccount } from '../lib/account'
import { useNav } from '../lib/nav'
import { useOffice } from '../components/office/shared/useOffice'
import type { Asset } from '../../../preload'
import type { TaskFile } from '@toolbox/office'
import { TaskAttachmentButton, TaskAttachmentChips, TaskDropHint, TaskWorkDirButton, TaskWorkDirChip, useTaskFileDrop } from '../components/assistant/TaskAttachments'
import { mergeTaskFiles, type ChatDraft } from '../components/assistant/dispatch'
import vacTop from '../assets/home/vac-top-black.jpg'
import vacSide from '../assets/home/vac-side-black.jpg'
import vacDock from '../assets/home/vac-dock-white.jpg'
import sceneLiving from '../assets/home/scene-living.jpg'
import sceneSofa from '../assets/home/scene-sofa-9x16.jpg'
import sceneReading from '../assets/home/scene-reading.jpg'

type Lead = { id: string; user: string; text: string; score: number; status: string }
type Template = {
  id: string; category: string; title: string; desc: string; prompt: string
  experts: CangcangExpert[]; owner: string; cost: number; visual: 'product' | 'video' | 'comments' | 'image' | 'edit' | 'service'
}
const TEMPLATES: Template[] = [
  { id: 'clone', category: '短视频', title: '一键复刻爆款', desc: '先免费拆片和出模板，确认报价后再出片', prompt: '@爆款导演 帮我复刻一条爆款视频。请使用我附上的抖音链接或本机视频作为参考，并以我接下来提供的产品名称、真实卖点和目标观众为准。先只做拆片报告和复刻模板，等我确认结构后再汇总报价；我确认报价前不要生成配音、素材或成片，也不要编造任何产品数据。', experts: ['guan', 'jian'], owner: '爆款导演、阿剪', cost: 0, visual: 'video' },
  { id: 'product', category: '电商主图', title: '新品主图一套', desc: '3 张白底主图 + 2 张居家场景图，电商风', prompt: '给新品扫地机做一套 618 主图：3 张白底主图和 2 张居家场景图，先等我确认方向再生成。', experts: ['ya'], owner: '小雅', cost: 36, visual: 'product' },
  { id: 'video', category: '短视频', title: '15 秒种草视频', desc: '居家生活感，结尾露出到手价', prompt: '做一条 15 秒扫地机种草视频，居家生活感，结尾露出到手价。先给我脚本和分镜。', experts: ['ya', 'jian'], owner: '小雅、阿剪', cost: 80, visual: 'video' },
  { id: 'leads', category: '获客', title: '评论区找意向客户', desc: '按意向打分，引导私信', prompt: '分析扫地机相关视频评论区，找出高意向客户并按意向打分，先不要发送任何私信。', experts: ['tuo'], owner: '阿拓', cost: 10, visual: 'comments' },
  { id: 'scene', category: '电商主图', title: '白底图变场景图', desc: '保留产品结构，换成真实居家环境', prompt: '选一张我的产品白底图，生成自然居家场景图，保持产品外观和结构不变。', experts: ['ya'], owner: '小雅', cost: 20, visual: 'image' },
  { id: 'mix', category: '混剪投放', title: '素材混剪三个版本', desc: '不同开场与文案，方便对比投放', prompt: '用我的素材混剪 3 个 15 秒竖屏版本，分别测试不同开场和卖点文案。', experts: ['jian'], owner: '阿剪', cost: 60, visual: 'edit' },
  { id: 'service', category: '客服', title: '整理客服 FAQ', desc: '从产品资料整理常见问题和回答', prompt: '根据我的产品资料整理一份客服 FAQ，覆盖价格、售后、使用方法和常见问题。', experts: ['nuan'], owner: '暖暖', cost: 10, visual: 'service' },
]
const CATEGORIES = ['推荐', '电商主图', '短视频', '混剪投放', '客服', '获客']
const greet = () => { const h = new Date().getHours(); return h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好' }

export function HomePage({ onDraft, onExperts, busy }: { onDraft(draft: ChatDraft): void; onExperts(): void; busy: boolean }) {
  const { go } = useNav()
  const { localMode } = useAccount()
  const { state } = useOffice()
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState<TaskFile[]>([])
  const [workDir, setWorkDir] = useState<string>()
  const [category, setCategory] = useState('推荐')
  const [all, setAll] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const assets = useAssets(8)
  const leads = useNewLeads(localMode)
  const [preview, setPreview] = useState<number | null>(null)
  const tasks = Object.values(state.tasks)
  const running = tasks.filter((t) => !['done', 'canceled', 'failed'].includes(t.status))
  const latestDone = !running.length && tasks.some((t) => t.status === 'done')
  const mascotState = busy || running.length ? 'work' : latestDone ? 'done' : 'idle'
  const approvals = state.inbox.filter((i) => i.type === 'approval' && i.state === 'pending').length
  const status = localMode ? '离线体验 · 本地功能可在专业模式使用' : busy ? '仓仓和专家团队正在处理你的任务' : running.length ? `办公室有 ${running.length} 个任务正在推进` : latestDone ? '最近任务已完成 · 产出已就绪' : '仓仓在待命 · 今天还没开工'
  const shown = all ? TEMPLATES : category === '推荐' ? TEMPLATES.slice(0, 3) : TEMPLATES.filter((t) => t.category === category)
  useEffect(() => {
    const focus = () => { setDraft(''); setFiles([]); setWorkDir(undefined); input.current?.focus() }
    window.addEventListener('hela:new-task', focus)
    return () => window.removeEventListener('hela:new-task', focus)
  }, [])
  const addFiles = (added: TaskFile[]) => setFiles((current) => mergeTaskFiles(current, added))
  const { dragging, dropProps } = useTaskFileDrop(addFiles)
  const submit = () => { if (!localMode && draft.trim()) onDraft({ text: draft.trim(), files, workDir }) }
  return (
    <div className="home-page mx-auto w-full max-w-[var(--content-max)] px-1 pb-8 pt-7 text-ink">
      <section className="flex items-center gap-6">
        <div className="home-mascot relative shrink-0"><Cangcang state={mascotState} size={148} className="relative z-[1] h-[148px] w-[148px] object-contain" /></div>
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[var(--ink-3)]">仓仓 · Hela 营销小同事</div>
          <h1 className="mt-2 text-[30px] font-semibold leading-[1.25] tracking-[-.02em]">{greet()}，今天想做点什么？</h1>
          <div className="mt-3 flex items-center gap-2.5 text-[14px] text-[var(--ink-2)]"><span className={clsx('h-[7px] w-[7px] shrink-0 rounded-full', busy || running.length ? 'bg-[var(--dot-run)]' : 'bg-[var(--dot-idle)]')} />{status}</div>
        </div>
      </section>

      <section {...dropProps} className="relative mt-5 flex min-h-[128px] flex-col rounded-[18px] bg-[var(--bg-card)] px-5 pb-4 pt-5 shadow-[0_0_0_1px_var(--line-input),var(--shadow-raise)] transition-shadow duration-200" data-testid="home-composer">
        <textarea ref={input} value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} aria-label="任务内容" data-testid="home-task-input"
          placeholder={localMode ? '离线体验下，可从左侧专业模式使用本地功能' : '告诉仓仓你要什么，比如「给新品扫地机做一套 618 主图」'}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }}
          className="min-h-[52px] w-full resize-none bg-transparent text-[16px] leading-relaxed text-ink outline-none placeholder:text-[var(--ink-4)]" />
        <div className="mb-2 flex flex-wrap gap-1.5 empty:hidden"><TaskAttachmentChips files={files} onRemove={(path) => setFiles((current) => current.filter((file) => file.path !== path))} /><TaskWorkDirChip path={workDir} onRemove={() => setWorkDir(undefined)} /></div>
        <div className="mt-auto flex items-center gap-2">
          <TaskAttachmentButton onAdd={addFiles} />
          <TaskWorkDirButton value={workDir} onChange={setWorkDir} />
          <button onClick={onExperts} disabled={localMode} title={localMode ? '离线体验模式无法使用专家团' : '选择成员'} className="flex h-8 items-center gap-1.5 rounded-[10px] bg-[var(--bg-sunken)] px-3 text-[13px] font-medium text-[var(--ink-2)] transition hover:bg-[var(--bg-hover)] disabled:opacity-45"><AtSign size={15} />成员</button>
          <span className="ml-auto mr-2 text-[13px] tabular-nums text-[var(--ink-4)]">{localMode ? '暂不计积分' : '约 0 积分'}</span>
          <button onClick={submit} disabled={localMode || !draft.trim()} aria-label="进入对话草稿" title={localMode ? '离线体验模式无法使用专家团' : '进入对话草稿，不会直接发送'} data-testid="home-task-submit"
            className="grid h-9 w-9 place-items-center rounded-full bg-[var(--ink)] text-[var(--bg-app)] shadow-sm transition disabled:bg-[var(--bg-hover)] disabled:text-[var(--ink-4)] disabled:shadow-none"><ArrowUp size={17} /></button>
        </div>
        <TaskDropHint active={dragging} />
      </section>

      <div className="mt-8 flex items-center gap-1 overflow-x-auto">
        {CATEGORIES.map((c) => <button key={c} onClick={() => { setCategory(c); setAll(false) }} className={clsx('h-8 shrink-0 rounded-full px-3.5 text-[14px] transition', !all && category === c ? 'bg-[var(--ink)] font-medium text-[var(--bg-app)]' : 'text-[var(--ink-3)] hover:bg-[var(--bg-sunken)]')}>{c}</button>)}
        <button onClick={() => setAll((v) => !v)} className="ml-auto flex shrink-0 items-center gap-1 pl-3 text-[13px] font-medium text-[var(--ink-2)]">{all ? '收起' : '全部模板'}<ArrowRight size={13} /></button>
      </div>

      <section className={clsx('mt-4 grid gap-4', all ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 md:grid-cols-4')} data-testid="template-grid">
        {shown.map((t, i) => <TemplateCard key={t.id} template={t} big={!all && category === '推荐' && i === 0} disabled={localMode} onClick={() => { setDraft(t.prompt); input.current?.focus() }} />)}
      </section>

      {(approvals > 0 || leads > 0 || assets.length > 0) && <section className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[var(--divider)] pt-5 text-[13px] text-[var(--ink-2)]">
        {approvals > 0 && <button onClick={() => go('office')} className="flex items-center gap-2"><span className="h-[7px] w-[7px] rounded-full bg-[var(--dot-wait)]" /><b className="font-semibold text-ink">{approvals}</b>个审批待确认</button>}
        {leads > 0 && <button onClick={() => go('leads')}><b className="font-semibold text-ink">{leads}</b> 条新线索</button>}
        {assets.length > 0 && <div className="ml-auto flex items-center gap-2"><span className="mr-1 text-[var(--ink-3)]">最近产出</span>{assets.slice(0, 4).map((a, i) => <button key={a.path} onClick={() => setPreview(i)} className="h-11 w-11 overflow-hidden rounded-lg bg-[var(--bg-sunken)] shadow-[var(--shadow-item)]">{a.kind === 'image' ? <img src={assetUrl(a.path)} alt={a.meta?.prompt ?? a.name} className="h-full w-full object-cover" /> : <Video size={16} className="m-auto" />}</button>)}<button onClick={() => go('image', 'view=library')} aria-label="查看全部产出" className="pl-1 text-[var(--ink-3)] hover:text-ink"><ArrowRight size={15} /></button></div>}
      </section>}
      <AssetPreview items={assets} index={preview} onClose={() => setPreview(null)} onIndex={setPreview} />
    </div>
  )
}

function TemplateCard({ template: t, big, disabled, onClick }: { template: Template; big: boolean; disabled: boolean; onClick(): void }) {
  return <button onClick={onClick} disabled={disabled} title={disabled ? '此模板需要登录云端账号' : '填入输入框，不会直接发送'} data-template={t.id}
    className={clsx('group flex min-w-0 flex-col rounded-[16px] bg-[var(--bg-card)] p-2 text-left shadow-[var(--shadow-card)] transition duration-200 hover:-translate-y-0.5 hover:shadow-[var(--shadow-raise)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:translate-y-0', big && 'md:col-span-2')}>
    <TemplateVisual kind={t.visual} />
    <div className="flex w-full min-w-0 flex-1 flex-col px-2 pb-2 pt-3.5">
      <h3 className="text-[16px] font-semibold leading-snug">{t.title}{disabled && <span className="ml-2 text-[12px] font-normal text-[var(--ink-3)]">需登录</span>}</h3>
      <p className="mt-1 truncate text-[13px] text-[var(--ink-2)]">{t.desc}</p>
      <div className="mt-3 flex items-center gap-2 text-[12px] text-[var(--ink-2)]"><span className="flex">{t.experts.map((e) => <span key={e} className="-mr-1 rounded-full bg-[var(--bg-card)]"><Cangcang expert={e} size={24} className="h-6 w-6 object-contain" /></span>)}</span><span className="truncate">{t.owner}</span><span className="ml-auto shrink-0 font-medium tabular-nums text-ink">{disabled ? '需登录' : `约 ${t.cost} 积分`}</span></div>
    </div>
  </button>
}

function TemplateVisual({ kind }: { kind: Template['visual'] }) {
  if (kind === 'product') return <div className="grid h-[164px] grid-cols-[1.3fr_1fr_1fr] grid-rows-2 gap-1.5 overflow-hidden rounded-[14px] bg-[var(--bg-sunken)]"><PreviewImage src={vacTop} className="row-span-2" /><PreviewImage src={vacSide} /><PreviewImage src={vacDock} /><PreviewImage src={sceneLiving} /><PreviewImage src={sceneSofa} /></div>
  if (kind === 'video') return <div className="relative h-[164px] overflow-hidden rounded-[14px] bg-[var(--bg-sunken)]"><img src={sceneReading} alt="居家种草视频模板" className="h-full w-full object-cover" /><span className="absolute left-1/2 top-1/2 grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white shadow-lg"><Play size={17} fill="currentColor" className="ml-0.5 text-[#0B0B0C]" /></span><span className="absolute bottom-2.5 left-2.5 rounded-md bg-black/60 px-2 py-0.5 text-[12px] text-white">0:15</span></div>
  if (kind === 'comments') return <div className="flex h-[164px] flex-col justify-center gap-2 rounded-[14px] bg-[var(--bg-sunken)] p-3">{[['多少钱？', '高意向'], ['能扫猫毛吗', '中'], ['有券吗', '高意向'], ['拍得真好看', '—']].map(([text, score], i) => <div key={text} className={clsx('flex items-center gap-2 rounded-[10px] bg-[var(--bg-card)] px-2.5 py-1.5 text-[12px] shadow-sm', i === 3 && 'opacity-50')}><span className="h-4 w-4 rounded-full bg-[var(--bg-hover)]" /><span>{text}</span><b className="ml-auto text-[11px] font-medium">{score}</b></div>)}</div>
  const Icon = kind === 'edit' ? Scissors : kind === 'service' ? MessageCircle : ImageIcon
  return <div className="grid h-[140px] place-items-center rounded-[14px] bg-[var(--bg-sunken)] text-[var(--ink-3)]"><Icon size={38} strokeWidth={1.2} /></div>
}
function PreviewImage({ src, className }: { src: string; className?: string }) {
  return <div className={clsx('min-h-0 overflow-hidden bg-white', className)}><img src={src} alt="主图模板示例" className="h-full w-full object-cover mix-blend-multiply" /></div>
}

function useAssets(limit: number) {
  const [assets, setAssets] = useState<Asset[]>([])
  useEffect(() => { window.toolbox.assets.list({ limit }).then(setAssets).catch(() => setAssets([])) }, [limit])
  return assets
}
function useNewLeads(localMode: boolean) {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (localMode) { setN(0); return }
    window.toolbox.tools.invoke('leads.list', {}).then((r: any) => setN((r?.leads ?? []).filter((l: Lead) => l.status === 'new').length)).catch(() => setN(0))
  }, [localMode])
  return n
}
