import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { ArrowRight, Cpu, ImageIcon, MessageCircle, Plus, Search, Sparkles } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, CardTitle, Chip, CountUp, EmptyState, Segmented, Stagger, Stripes } from '../components/ui'
import { AccountSheet } from '../components/AccountBadge'
import { AssetPreview, assetUrl } from '../components/AssetPreview'
import { useAccount } from '../lib/account'
import { useNav } from '../lib/nav'
import { BOUNCE, rowIn, stagger } from '../lib/motion'
import type { Asset } from '../../../preload'

type Lead = { id: string; user: string; text: string; score: number; status: string; time: number; kind: 'comment' | 'message' }
type Comfy = { state: 'busy' | 'ok' | 'error'; device?: string; vram?: number; mode?: string; error?: string }

const greet = () => { const h = new Date().getHours(); return h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好' }
const DAY = 86_400_000
const ago = (t: number) => { const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前` }

/** 工作台：bento 布局（积分 / 本周产出 / 本地显卡 + 最近作品 / 抖音新线索） */
export function HomePage() {
  const { go } = useNav()
  const [q, setQ] = useState('')
  const [ref, w] = useWidth<HTMLDivElement>()
  /** 内容区 ≥ 820px 用参考稿比例；更窄时（小窗口 / 打开助手）自动换行，整页滚动 */
  const wide = w === 0 || w >= 820
  return (
    <Stagger ref={ref} className="flex min-h-full flex-col gap-4">
      <motion.header variants={rowIn} className="flex items-center gap-3 px-1">
        <div className="min-w-0">
          <h1 className="truncate text-[26px] font-bold leading-tight tracking-[-0.02em]">{greet()}，欢迎回来</h1>
          <p className="mt-0.5 truncate text-xs text-sub">一句话交给 AI 助手，或从左侧选择模块开始。</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <form className="relative" onSubmit={(e) => { e.preventDefault(); if (q.trim()) go('image') }}>
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索作品、线索、功能" className="field !h-9 w-44 !rounded-full !pl-8 xl:w-60" />
          </form>
          <Button onClick={() => go('image')}><Plus size={15} />新建任务</Button>
        </div>
      </motion.header>
      <div className="grid shrink-0 auto-rows-[250px] gap-4" style={{ gridTemplateColumns: wide ? '1.05fr 1fr .9fr' : 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <CreditsCard />
        <OutputCard />
        <GpuCard onGo={() => go('image')} />
      </div>
      <div className="grid min-h-[300px] flex-1 gap-4" style={{ gridTemplateColumns: wide ? 'minmax(0,1.6fr) minmax(0,1fr)' : 'minmax(0,1fr)', gridAutoRows: wide ? undefined : 'minmax(320px, auto)' }}>
        <RecentCard onGo={() => go('image')} />
        <LeadsCard onGo={() => go('leads')} />
      </div>
    </Stagger>
  )
}

function CreditsCard() {
  const { user, localMode } = useAccount()
  const [tab, setTab] = useState<'bal' | 'used' | 'log'>('bal')
  const [open, setOpen] = useState(false)
  const credits = user?.credits ?? 0
  return (
    <Card className="flex flex-col">
      <CardTitle extra={<Segmented size="sm" inline value={tab} onChange={setTab} options={[{ value: 'bal', label: '余额' }, { value: 'used', label: '本月消耗' }, { value: 'log', label: '充值记录' }]} />}>积分</CardTitle>
      <div className="mt-auto">
        {localMode ? (
          <>
            <div className="big text-[44px] text-faint">—</div>
            <p className="mt-2 text-xs text-sub">离线体验模式不消耗积分，本地显卡生图免费。</p>
          </>
        ) : tab === 'bal' ? (
          <>
            <CountUp value={credits} className="text-[52px]" suffix=" 分" />
            <p className="mt-2 text-xs text-sub">{user?.vip ? '会员 · ' : ''}云端生图约 10 分/张，本地显卡不扣积分</p>
          </>
        ) : (
          <>
            <div className="big text-[44px] text-faint">—</div>
            <p className="mt-2 text-xs text-sub">{tab === 'used' ? '消耗明细' : '充值记录'}可在账号菜单中查看</p>
          </>
        )}
      </div>
      <div className="mt-4 flex gap-2">
        <Button size="sm" onClick={() => setOpen(true)}>{localMode ? '连接云端' : '充值 / 兑换卡密'}</Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>账号</Button>
      </div>
      <AccountSheet open={open} onClose={() => setOpen(false)} />
    </Card>
  )
}

function useAssets(limit = 200) {
  const [list, setList] = useState<Asset[] | null>(null)
  useEffect(() => { window.toolbox.assets.list({ limit }).then(setList).catch(() => setList([])) }, [limit])
  return list
}

function OutputCard() {
  const [range, setRange] = useState<'d' | 'w' | 'm'>('w')
  const list = useAssets()
  const { img, vid, total } = useMemo(() => {
    const span = range === 'd' ? DAY : range === 'w' ? 7 * DAY : 30 * DAY
    const recent = (list ?? []).filter((a) => Date.now() - a.mtime < span)
    const img = recent.filter((a) => a.kind === 'image').length
    return { img, vid: recent.length - img, total: recent.length }
  }, [list, range])
  const pct = list?.length ? Math.max(6, Math.round((total / list.length) * 100)) : 6
  return (
    <Card className="flex flex-col">
      <CardTitle extra={<Segmented size="sm" inline value={range} onChange={setRange} options={[{ value: 'd', label: '日' }, { value: 'w', label: '周' }, { value: 'm', label: '月' }]} />}>
        {range === 'd' ? '今日' : range === 'w' ? '本周' : '本月'}产出
      </CardTitle>
      <div className="mt-auto flex items-end justify-between gap-3">
        <div>
          <CountUp key={range} value={total} className="text-[52px]" suffix=" 件" />
          <div className="mt-2 flex gap-3 text-xs text-sub"><span>图片 <b className="text-ink-2">{img}</b></span><span>视频 <b className="text-ink-2">{vid}</b></span></div>
        </div>
        <Stripes count={7} />
      </div>
      <div className="mt-4 h-2 overflow-hidden rounded-full bg-fill">
        <motion.div key={range} className="bar-solid h-full rounded-full" initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.9, delay: 0.3, ease: BOUNCE }} />
      </div>
    </Card>
  )
}

function GpuCard({ onGo }: { onGo: () => void }) {
  const [c, setC] = useState<Comfy>({ state: 'busy' })
  useEffect(() => {
    let alive = true
    window.toolbox.settings.get().then(async (s) => {
      const r = await window.toolbox.settings.testComfy()
      if (alive) setC(r.ok ? { state: 'ok', device: r.device, vram: r.vramTotal, mode: s.imageMode } : { state: 'error', error: r.error, mode: s.imageMode })
    }).catch((e) => alive && setC({ state: 'error', error: String(e?.message ?? e) }))
    return () => { alive = false }
  }, [])
  const gb = c.vram ? `${(c.vram / 1024 ** 3).toFixed(0)} GB` : ''
  return (
    <Card className="flex flex-col overflow-hidden">
      <motion.div aria-hidden className="orb pointer-events-none absolute -bottom-14 -right-12 h-44 w-44 rounded-full opacity-75 blur-[2px]"
        animate={{ y: [0, 10, 0], x: [0, -6, 0] }} transition={{ duration: 6, repeat: Infinity, ease: 'easeInOut' }} />
      <CardTitle extra={<Chip tone={c.state === 'ok' ? 'ok' : c.state === 'busy' ? 'mid' : 'warn'} round>{c.state === 'ok' ? '已就绪' : c.state === 'busy' ? '检测中' : '未连接'}</Chip>}>本地显卡</CardTitle>
      <div className="relative mt-auto">
        <Cpu size={20} className="text-sub" />
        <div className="mt-2 truncate text-[17px] font-semibold tracking-tight">{c.state === 'ok' ? (c.device ?? 'ComfyUI') : c.state === 'busy' ? '正在检测 ComfyUI…' : 'ComfyUI 未启动'}</div>
        <p className="mt-1 truncate text-xs text-sub">{c.state === 'ok' ? `${gb ? gb + ' 显存 · ' : ''}本地生图不扣积分` : c.state === 'busy' ? '127.0.0.1:8188' : '可在设置中修改地址，或切换云端生图'}</p>
      </div>
      <Button size="sm" className="relative mt-4 self-start" onClick={onGo}><Sparkles size={13} />去生图</Button>
    </Card>
  )
}

/** 按卡片宽度决定缩略图列数，窗口变窄 / 打开助手时不溢出 */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

function RecentCard({ onGo }: { onGo: () => void }) {
  const list = useAssets(24)
  const [ref, w] = useWidth<HTMLDivElement>()
  const cols = w >= 520 ? 3 : 2
  const all = (list ?? []).filter((a) => a.kind === 'image')
  const items = all.slice(0, cols * 2)
  const [idx, setIdx] = useState<number | null>(null)
  return (
    <Card className="flex min-h-0 min-w-0 flex-col">
      <CardTitle extra={<button onClick={onGo} className="flex items-center gap-1 text-xs text-sub transition hover:text-ink">全部作品<ArrowRight size={12} /></button>}>最近作品</CardTitle>
      <div ref={ref} className="mt-4 flex min-h-0 flex-1 flex-col">
        {list && items.length === 0 ? (
          <EmptyState className="flex-1" icon={<ImageIcon size={22} />} title="还没有作品" desc="生成的图片会自动保存到素材库" action={<Button size="sm" onClick={onGo}>去生图</Button>} />
        ) : (
          <motion.div variants={stagger(0.25, 0.06)} initial="hidden" animate="show" className="grid min-h-0 flex-1 gap-x-3 gap-y-3"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gridTemplateRows: 'repeat(2, minmax(0,1fr))' }}>
            {items.map((a, i) => {
              const name = a.meta?.prompt ?? a.name.replace(/\.[^.]+$/, '')
              return (
                <motion.button key={a.path} variants={rowIn} onClick={() => setIdx(i)} title={name} className="group flex min-h-0 min-w-0 flex-col gap-1.5 text-left">
                  <span className="relative block min-h-0 w-full flex-1 overflow-hidden rounded-[18px] bg-fill">
                    <img src={assetUrl(a.path)} loading="lazy" className="absolute inset-0 h-full w-full object-cover transition duration-500 ease-out group-hover:scale-[1.06]" />
                  </span>
                  <span className="flex w-full min-w-0 items-baseline gap-2 px-1 text-[12px] leading-tight">
                    <span className="min-w-0 flex-1 truncate font-medium text-ink-2">{name}</span>
                    <span className="shrink-0 text-[11px] text-sub">{ago(a.mtime)}</span>
                  </span>
                </motion.button>
              )
            })}
          </motion.div>
        )}
      </div>
      <AssetPreview items={items} index={idx} onClose={() => setIdx(null)} onIndex={setIdx} />
    </Card>
  )
}

function LeadsCard({ onGo }: { onGo: () => void }) {
  const { localMode } = useAccount()
  const [leads, setLeads] = useState<Lead[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    window.toolbox.tools.invoke('leads.list', {}).then((r: any) => setLeads((r?.leads ?? []) as Lead[])).catch((e) => { setErr(String(e?.message ?? e)); setLeads([]) })
  }, [])
  const rows = (leads ?? []).filter((l) => l.status === 'new').sort((a, b) => b.score - a.score).slice(0, 4)
  return (
    <Card className="flex min-h-0 flex-col">
      <CardTitle extra={<button onClick={onGo} className="flex items-center gap-1 text-xs text-sub transition hover:text-ink">线索看板<ArrowRight size={12} /></button>}>抖音新线索</CardTitle>
      {leads && rows.length === 0 ? (
        <EmptyState className="flex-1" icon={<MessageCircle size={22} />} title={localMode || err ? '暂不可用' : '暂无新线索'}
          desc={localMode ? '离线体验模式无法同步抖音线索' : err ? '线索服务连接失败，稍后再试' : '授权企业号后，高意向评论和私信会出现在这里'} />
      ) : (
        <motion.ul variants={stagger(0.3, 0.07)} initial="hidden" animate="show" className="mt-3 min-h-0 flex-1 space-y-1 overflow-y-auto">
          {rows.map((l) => (
            <motion.li key={l.id} variants={rowIn}>
              <button onClick={onGo} className="flex w-full items-center gap-3 rounded-[14px] px-2 py-2 text-left transition hover:bg-fg/[0.05]">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-fill text-xs font-semibold text-ink-2">{l.user.slice(0, 1)}</span>
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13px] font-semibold">{l.user}</b>
                  <span className="block truncate text-[11.5px] text-sub">{l.text}</span>
                </span>
                <Chip tone={l.score >= 80 ? 'ok' : l.score >= 50 ? 'warn' : 'mid'} round className={clsx('shrink-0')}>{l.score >= 80 ? '高意向' : l.score >= 50 ? '跟进' : '低意向'}</Chip>
              </button>
            </motion.li>
          ))}
        </motion.ul>
      )}
    </Card>
  )
}
