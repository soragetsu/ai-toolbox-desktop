import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { House, Image, Video, Scissors, MessageCircle, Magnet, Settings, Building2, type LucideIcon } from 'lucide-react'
import { BrandMark } from './BrandMark'
import { BRAND } from '../../../shared/brand'
import clsx from 'clsx'
import { AccountBadge } from './AccountBadge'
import { TrafficLights } from './TrafficLights'
import { SPRING } from '../lib/motion'
import { useAccount } from '../lib/account'
import { ExpertEntry } from './assistant/ExpertEntry'
import type { Expert } from './assistant/types'

export type PageId = 'home' | 'image' | 'video' | 'editor' | 'service' | 'leads' | 'settings' | 'office'
type Item = { id: PageId; label: string; icon: LucideIcon }
const GROUPS: { cap?: string; items: Item[] }[] = [
  { items: [{ id: 'home', label: '工作台', icon: House }] },
  { cap: '创作', items: [{ id: 'image', label: 'AI 生图', icon: Image }, { id: 'video', label: 'AI 生视频', icon: Video }, { id: 'editor', label: '信息流剪辑', icon: Scissors }] },
  { cap: '运营', items: [{ id: 'service', label: '自动客服', icon: MessageCircle }, { id: 'leads', label: '抖音获客', icon: Magnet }] },
  { cap: '办公室', items: [{ id: 'office', label: 'AI 办公室', icon: Building2 }] },
]

/** 新线索数（侧边栏绿色徽章）：离线 / 未授权时接口会报错，静默忽略 */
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

export function Sidebar({ current, onChange, experts, working, busy, unread, hubRef, onExperts }: {
  current: PageId; onChange: (p: PageId) => void
  experts: Expert[]; working: Set<string>; busy: boolean; unread: number
  hubRef: React.RefObject<HTMLButtonElement>; onExperts(): void
}) {
  const leads = useNewLeads()
  const badge: Partial<Record<PageId, { n: number; tone: 'v' | 'g' }>> = leads ? { leads: { n: leads, tone: 'g' } } : {}
  return (
    // 侧边栏贴满窗口左侧（不画外圆角），左上角为红绿灯；顶部空白处可拖动窗口
    <nav className="glass-side side-flush relative flex w-[224px] shrink-0 flex-col gap-0.5 px-3 pb-3 pt-3">
      <div className="drag flex h-9 shrink-0 items-center px-1.5">
        <TrafficLights />
      </div>
      <div className="drag mb-3 mt-1 flex items-center gap-2.5 px-1.5">
        <span className="logo-tile grid h-[38px] w-[38px] place-items-center rounded-[11px]"><BrandMark size={22} /></span>
        <div className="leading-tight">
          <div className="text-[14px] font-bold tracking-[-0.01em] text-ink">{BRAND.short}</div>
          <div className="text-[11px] text-sub">{BRAND.tagline}</div>
        </div>
      </div>
      {GROUPS.map((g, gi) => (
        <div key={gi} className="flex flex-col gap-0.5">
          {g.cap && <div className="px-2.5 pb-1.5 pt-3.5 text-[11px] text-sub">{g.cap}</div>}
          {g.items.map((it) => <NavItem key={it.id} {...it} active={current === it.id} badge={badge[it.id]} onClick={() => onChange(it.id)} />)}
        </div>
      ))}
      <div className="mt-auto" />
      <ExpertEntry ref={hubRef} experts={experts} working={working} busy={busy} unread={unread} onClick={onExperts} />
      <NavItem id="settings" label="设置" icon={Settings} active={current === 'settings'} onClick={() => onChange('settings')} />
      <AccountBadge />
    </nav>
  )
}

function NavItem({ label, icon: Icon, active, toggled, badge, onClick, testId }: Item & { active: boolean; toggled?: boolean; badge?: { n: number; tone: 'v' | 'g' }; onClick: () => void; testId?: string }) {
  return (
    <button onClick={onClick} data-testid={testId} aria-current={active ? 'page' : undefined}
      className={clsx('group relative flex h-9 shrink-0 items-center gap-2.5 rounded-[10px] px-2.5 text-[13px] transition-colors',
        active ? 'font-semibold text-ink' : 'text-ink-2 hover:bg-fg/[0.04]', toggled && 'bg-fg/[0.05]')}>
      {/* 选中高亮块：layoutId 弹簧滑动 */}
      {active && <motion.span layoutId="nav-indicator" transition={SPRING} className="absolute inset-0 rounded-[10px]" style={{ background: 'var(--ind-bg)', boxShadow: 'var(--ind-shadow)' }} />}
      <Icon size={17} strokeWidth={1.7} className={clsx('relative transition-colors', active ? 'text-ink' : 'text-sub-2 group-hover:text-ink-2')} />
      <span className="relative">{label}</span>
      {toggled && <span className="relative ml-auto h-1.5 w-1.5 rounded-full bg-success" title="已打开" />}
      {badge && (
        <span className={clsx('relative ml-auto grid h-5 min-w-[20px] place-items-center rounded-md px-1 text-[11px] font-semibold tabular-nums', badge.tone === 'g' ? 'badge-g' : 'badge-v')}>
          {badge.n > 99 ? '99+' : badge.n}
        </span>
      )}
    </button>
  )
}
