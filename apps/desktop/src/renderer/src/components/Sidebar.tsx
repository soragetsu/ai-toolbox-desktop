import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Image, Video, Scissors, MessageCircle, Magnet, Settings, Building2, Search, SquarePen,
  LayoutGrid, Clock3, ChevronDown, ChevronRight, X, FileImage, type LucideIcon,
} from 'lucide-react'
import clsx from 'clsx'
import { BrandMark } from './BrandMark'
import { AccountBadge } from './AccountBadge'
import { BRAND } from '../../../shared/brand'
import { useAccount } from '../lib/account'
import { useOffice } from './office/shared/useOffice'
import { officeTaskQuery } from '../lib/office-navigation'
import type { Asset } from '../../../preload'

export type PageId = 'home' | 'chat' | 'image' | 'video' | 'editor' | 'service' | 'leads' | 'settings' | 'office'
type Item = { id: PageId; label: string; icon: LucideIcon }

const TOOLS: Item[] = [
  { id: 'image', label: 'AI 生图', icon: Image },
  { id: 'video', label: 'AI 生视频', icon: Video },
  { id: 'editor', label: '信息流剪辑', icon: Scissors },
  { id: 'service', label: '自动客服', icon: MessageCircle },
  { id: 'leads', label: '抖音获客', icon: Magnet },
]

function useNewLeads() {
  const { localMode } = useAccount()
  const [n, setN] = useState(0)
  useEffect(() => {
    if (localMode) return setN(0)
    const load = () => window.toolbox.tools.invoke('leads.list', {}).then((r: any) => setN((r?.leads ?? []).filter((l: any) => l.status === 'new').length)).catch(() => setN(0))
    void load()
    const t = setInterval(load, 120_000)
    return () => clearInterval(t)
  }, [localMode])
  return n
}

export interface RecentChat { id: string; title: string; taskId?: string }

export function Sidebar({ current, onChange, onChat, busy, recentChats, activeChat }: {
  current: PageId
  onChange(p: PageId, query?: string): void
  onChat(id?: string): void
  busy: boolean
  recentChats: RecentChat[]
  activeChat?: string
}) {
  const leads = useNewLeads()
  const { state } = useOffice()
  const [autoOpen, setAutoOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const tasks = useMemo(() => Object.values(state.tasks).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4), [state.tasks])
  // 已关联对话的办公室任务在「最近」里以对话出现，点开回到对话
  const linked = new Set(recentChats.map((chat) => chat.taskId).filter(Boolean))
  const officeOnly = tasks.filter((task) => !linked.has(task.id))
  const dotOf = (status?: string): 'run' | 'wait' | 'ok' | 'idle' => !status ? 'idle' : status === 'done' ? 'ok' : status === 'waiting_approval' || status === 'quoted' ? 'wait' : ['canceled', 'failed'].includes(status) ? 'idle' : 'run'
  const activeTask = tasks.find((t) => !['done', 'canceled', 'failed'].includes(t.status))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const newTask = () => {
    onChange('home')
    window.setTimeout(() => window.dispatchEvent(new Event('hela:new-task')), 0)
  }
  return (
    <nav className="relative flex w-[var(--sidebar-w)] shrink-0 flex-col bg-[var(--bg-sidebar)] px-3 pb-2 pt-4 text-ink" aria-label="主导航">
      <div className="drag flex h-8 shrink-0 items-center gap-2.5 px-2.5">
        <BrandMark size={23} className={clsx('text-ink', busy && 'windmill-spinning')} />
        <b className="text-[17px] font-semibold tracking-[-.02em]">{BRAND.short}</b>
      </div>
      <button onClick={() => setSearchOpen(true)} className="no-drag mt-4 flex h-[38px] shrink-0 items-center gap-2.5 rounded-[10px] bg-[var(--bg-card)] px-3 text-left text-[13px] text-[var(--ink-4)] shadow-[var(--shadow-item)] transition hover:text-[var(--ink-2)]" data-testid="global-search">
        <Search size={15} strokeWidth={1.6} /><span>搜索</span><kbd className="ml-auto font-sans text-[12px]">Ctrl K</kbd>
      </button>
      <div className="mt-3 min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-2">
        <div className="flex flex-col gap-0.5">
          <SideItem label="新建任务" icon={SquarePen} active={current === 'home'} onClick={newTask} testId="new-task" />
          <SideItem label="素材库" icon={LayoutGrid} onClick={() => onChange('image', 'view=library')} />
          <button onClick={() => setAutoOpen((v) => !v)} aria-expanded={autoOpen} className="flex h-9 items-center gap-2.5 rounded-[10px] px-3 text-[14px] text-[var(--ink-2)] transition hover:bg-[var(--bg-hover)]">
            <Clock3 size={16} strokeWidth={1.6} className="text-[var(--ink-3)]" /><span>自动任务</span>
            {autoOpen ? <ChevronDown size={14} className="ml-auto text-[var(--ink-3)]" /> : <ChevronRight size={14} className="ml-auto text-[var(--ink-3)]" />}
          </button>
          <AnimatePresence initial={false}>{autoOpen && <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.15 }}
            className="mb-1 ml-[26px] flex flex-col border-l border-[var(--divider)] pl-2 text-[13px]">
            <button className="rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-2)] hover:bg-[var(--bg-hover)]" onClick={() => onChange('leads')}>获客巡检</button>
            <button className="rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-2)] hover:bg-[var(--bg-hover)]" onClick={() => onChange('service')}>客服托管</button>
          </motion.div>}</AnimatePresence>
        </div>
        <SectionTitle>专业模式</SectionTitle>
        <div className="flex flex-col gap-0.5">
          {TOOLS.map((it) => <SideItem key={it.id} {...it} active={current === it.id} onClick={() => onChange(it.id)}
            trailing={it.id === 'leads' && leads > 0 ? <span className="ml-auto rounded-md bg-[var(--bg-hover)] px-1.5 text-[12px] tabular-nums text-[var(--ink-3)]">{leads > 99 ? '99+' : leads}</span> : undefined} />)}
        </div>
        <SectionTitle>团队</SectionTitle>
        <SideItem label="办公室" icon={Building2} active={current === 'office'} onClick={() => onChange('office')}
          trailing={activeTask ? <span className="ml-auto max-w-[72px] truncate text-[12px] text-[var(--ink-3)]">任务进行中</span> : undefined} />
        <SectionTitle>最近</SectionTitle>
        <div className="flex flex-col gap-0.5">
          {recentChats.slice(0, 4).map((chat) => <RecentItem key={chat.id} title={chat.title} active={chat.id === activeChat} testId="recent-chat"
            dot={dotOf(chat.taskId ? state.tasks[chat.taskId]?.status : undefined)} onClick={() => onChat(chat.id)} />)}
          {officeOnly.slice(0, Math.max(1, 5 - recentChats.length)).map((task) => <RecentItem key={task.id} title={task.title} dot={dotOf(task.status)} onClick={() => onChange('office', officeTaskQuery(task.id))} />)}
          {!recentChats.length && !tasks.length && <div className="px-3 py-2 text-[12px] text-[var(--ink-3)]">暂无最近任务</div>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 border-t border-[var(--divider)] pt-1.5">
        <div className="min-w-0 flex-1"><AccountBadge /></div>
        <button onClick={() => onChange('settings')} aria-label="设置" title="设置" className={clsx('grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink', current === 'settings' && 'bg-[var(--bg-card)] text-ink shadow-[var(--shadow-item)]')}><Settings size={17} strokeWidth={1.6} /></button>
      </div>
      <AnimatePresence>{searchOpen && <SearchPalette tasks={tasks} chats={recentChats} onClose={() => setSearchOpen(false)} onGo={(p, q) => { setSearchOpen(false); onChange(p, q) }} onChat={(id) => { setSearchOpen(false); onChat(id) }} />}</AnimatePresence>
    </nav>
  )
}

const SideItem = ({ buttonRef, label, icon: Icon, active, onClick, trailing, testId }: {
  buttonRef?: React.Ref<HTMLButtonElement>; label: string; icon: LucideIcon; active?: boolean
  onClick(): void; trailing?: React.ReactNode; testId?: string
}) => <button ref={buttonRef} onClick={onClick} data-testid={testId} aria-current={active ? 'page' : undefined}
  className={clsx('flex h-9 shrink-0 items-center gap-2.5 rounded-[10px] px-3 text-left text-[14px] transition hover:bg-[var(--bg-hover)]', active ? 'bg-[var(--bg-card)] font-medium text-ink shadow-[var(--shadow-item)]' : 'text-[var(--ink-2)]')}>
  <Icon size={16} strokeWidth={1.6} className={active ? 'text-ink' : 'text-[var(--ink-3)]'} /><span className="truncate">{label}</span>{trailing}
</button>

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="px-3 pb-1.5 pt-5 text-[12px] font-medium text-[var(--ink-3)]">{children}</div>
}

function RecentItem({ title, dot, onClick, active, testId }: { title: string; dot: 'run' | 'wait' | 'ok' | 'idle'; onClick(): void; active?: boolean; testId?: string }) {
  const color = { run: 'var(--dot-run)', wait: 'var(--dot-wait)', ok: 'var(--dot-ok)', idle: 'var(--dot-idle)' }[dot]
  return <button onClick={onClick} data-testid={testId} aria-current={active ? 'page' : undefined} className={clsx('flex h-9 min-w-0 shrink-0 items-center gap-2.5 rounded-[10px] px-3 text-left text-[13px] transition hover:bg-[var(--bg-hover)]', active ? 'bg-[var(--bg-card)] font-medium text-ink shadow-[var(--shadow-item)]' : 'text-[var(--ink-2)]')} title={title}>
    <span className="h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: color }} /><span className="truncate">{title}</span>
  </button>
}

type SearchTask = { id: string; title: string }
function SearchPalette({ tasks, chats, onClose, onGo, onChat }: {
  tasks: SearchTask[]; chats: RecentChat[]; onClose(): void; onGo(p: PageId, q?: string): void; onChat(id: string): void
}) {
  const [q, setQ] = useState('')
  const [assets, setAssets] = useState<Asset[]>([])
  const [leads, setLeads] = useState<any[]>([])
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
    window.toolbox.assets.list({ limit: 100 }).then(setAssets).catch(() => {})
    window.toolbox.tools.invoke('leads.list', {}).then((r: any) => setLeads(r?.leads ?? [])).catch(() => {})
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  const pages = [{ id: 'home', label: '首页', icon: SquarePen }, ...TOOLS, { id: 'office', label: '办公室', icon: Building2 }, { id: 'settings', label: '设置', icon: Settings }] as Item[]
  const needle = q.trim().toLowerCase()
  const match = (s: string) => !needle || s.toLowerCase().includes(needle)
  const pageResults = pages.filter((p) => match(p.label))
  const taskResults = tasks.filter((t) => match(t.title)).slice(0, 4)
  const chatResults = chats.filter((chat) => match(chat.title)).slice(0, 4)
  const assetResults = assets.filter((a) => match(a.meta?.prompt ?? a.name)).slice(0, 4)
  const leadResults = leads.filter((l) => match(`${l.user} ${l.text}`)).slice(0, 4)
  const empty = needle && !pageResults.length && !taskResults.length && !chatResults.length && !assetResults.length && !leadResults.length
  return createPortal(<motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="fixed inset-0 z-[70] flex items-start justify-center bg-black/20 px-6 pt-[12vh]" onClick={onClose}>
    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.16 }} className="max-h-[70vh] w-full max-w-[620px] overflow-hidden rounded-[18px] bg-[var(--bg-card)] shadow-[var(--shadow-raise)]" onClick={(e) => e.stopPropagation()} data-testid="search-palette">
      <div className="flex h-14 items-center gap-3 border-b border-[var(--divider)] px-4"><Search size={18} className="text-[var(--ink-3)]" /><input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索对话、素材、线索、功能" className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none" /><button onClick={onClose} aria-label="关闭搜索" className="text-[var(--ink-3)]"><X size={17} /></button></div>
      <div className="max-h-[calc(70vh-56px)] overflow-y-auto p-2">
        {pageResults.length > 0 && <SearchGroup title="功能">{pageResults.map((p) => <SearchRow key={p.id} icon={p.icon} title={p.label} onClick={() => onGo(p.id)} />)}</SearchGroup>}
        {chatResults.length > 0 && <SearchGroup title="对话">{chatResults.map((chat) => <SearchRow key={chat.id} icon={MessageCircle} title={chat.title} onClick={() => onChat(chat.id)} />)}</SearchGroup>}
        {taskResults.length > 0 && <SearchGroup title="任务">{taskResults.map((t) => <SearchRow key={t.id} icon={Clock3} title={t.title} onClick={() => onGo('office', `open=${encodeURIComponent(t.id)}`)} />)}</SearchGroup>}
        {assetResults.length > 0 && <SearchGroup title="素材">{assetResults.map((a) => <SearchRow key={a.path} icon={FileImage} title={a.meta?.prompt ?? a.name} onClick={() => onGo('image', 'view=library')} />)}</SearchGroup>}
        {leadResults.length > 0 && <SearchGroup title="线索">{leadResults.map((l) => <SearchRow key={l.id} icon={Magnet} title={`${l.user}：${l.text}`} onClick={() => onGo('leads')} />)}</SearchGroup>}
        {empty && <div className="px-4 py-10 text-center text-[14px] text-[var(--ink-3)]">没有找到“{q}”</div>}
      </div>
    </motion.div>
  </motion.div>, document.body)
}

function SearchGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mb-2"><h3 className="px-3 pb-1 pt-2 text-[12px] text-[var(--ink-3)]">{title}</h3>{children}</section>
}
function SearchRow({ icon: Icon, title, onClick }: { icon: LucideIcon; title: string; onClick(): void }) {
  return <button onClick={onClick} className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[14px] text-[var(--ink-2)] hover:bg-[var(--bg-hover)]"><Icon size={16} className="shrink-0 text-[var(--ink-3)]" /><span className="truncate">{title}</span></button>
}
