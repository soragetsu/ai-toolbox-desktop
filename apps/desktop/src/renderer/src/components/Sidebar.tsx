import { motion } from 'framer-motion'
import { LayoutGrid, Image, Clapperboard, Scissors, Headset, Magnet, Settings } from 'lucide-react'
import clsx from 'clsx'

export type PageId = 'home' | 'image' | 'video' | 'editor' | 'service' | 'leads' | 'settings'
const ITEMS: { id: PageId; label: string; icon: any }[] = [
  { id: 'home', label: '工作台', icon: LayoutGrid },
  { id: 'image', label: 'AI 生图', icon: Image },
  { id: 'video', label: 'AI 生视频', icon: Clapperboard },
  { id: 'editor', label: '信息流剪辑', icon: Scissors },
  { id: 'service', label: '自动客服', icon: Headset },
  { id: 'leads', label: '抖音获客', icon: Magnet },
]

export function Sidebar({ current, onChange }: { current: PageId; onChange: (p: PageId) => void }) {
  return (
    <nav className="glass flex w-52 shrink-0 flex-col gap-1 rounded-xl2 p-3">
      {ITEMS.map((item) => <NavItem key={item.id} {...item} active={current === item.id} onClick={() => onChange(item.id)} />)}
      <div className="mt-auto" />
      <NavItem id="settings" label="设置" icon={Settings} active={current === 'settings'} onClick={() => onChange('settings')} />
      <div className="mt-1 rounded-xl border border-line p-3 text-xs text-zinc-400">
        剩余积分 <span className="grad-text text-base font-semibold">1,000</span>
      </div>
    </nav>
  )
}

function NavItem({ label, icon: Icon, active, onClick }: { id: PageId; label: string; icon: any; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick}
      className={clsx('relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition', active ? 'text-white' : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200')}>
      {active && <motion.div layoutId="nav" className="absolute inset-0 rounded-xl bg-gradient-to-r from-brand/30 to-brand-2/10 shadow-glow" transition={{ type: 'spring', duration: 0.4 }} />}
      <Icon size={18} className="relative" />
      <span className="relative">{label}</span>
    </button>
  )
}
