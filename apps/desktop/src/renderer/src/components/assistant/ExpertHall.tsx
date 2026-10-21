import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, PanelRight, Play, Plus, Square, UserPlus } from 'lucide-react'
import clsx from 'clsx'
import { AnimatePresence, motion } from 'framer-motion'
import { EASE, motionSkipped } from '../../lib/motion'
import { isMock } from '../../lib/mock'
import { useAccount } from '../../lib/account'
import { AssetPreview } from '../AssetPreview'
import { Avatar, flyAvatar } from './Avatar'
import { Composer, type ComposerHandle } from './Composer'
import { ExpertEditor } from './ExpertEditor'
import { snapshotExpert, withRetired, type ExpertSnapshot } from '@toolbox/agent/src/experts'
import { hostOf, useExperts } from './experts'
import { Thread } from './Thread'
import { useThreads, workingExperts } from './useThreads'
import type { Expert, Item, ThreadId } from './types'

const ROUND = 26
const greet = () => {
  const h = new Date().getHours()
  return (h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好') + '，今天想做点什么？'
}
const clipOf = (r: DOMRect | null, H: DOMRect) => r
  ? `inset(${r.top - H.top}px ${H.right - r.right}px ${H.bottom - r.bottom}px ${r.left - H.left}px round ${ROUND}px)`
  : `inset(0px 0px 0px 0px round ${ROUND}px)`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * AI 助手「专家团」：右下角胶囊（收起）→ 盖在主界面上的大厅（展开）。
 * 大厅左栏是专家，主区是 Grok 式群聊；点头像可看偏好提示词、@TA 或进入私聊。
 */
export function ExpertHall({ open, onOpenChange, hideCapsule, onSidePanel }: {
  open: boolean
  onOpenChange(open: boolean): void
  hideCapsule?: boolean
  /** 切换到窄侧栏（原 AI 助手面板） */
  onSidePanel?(): void
}) {
  const { experts, reload } = useExperts()
  // 已删除的自建角色：会话还在内存里，旧消息按删除前的名字和头像显示
  const [retired, setRetired] = useState<Record<string, ExpertSnapshot>>({})
  const shown = useMemo(() => withRetired(experts, retired), [experts, retired])
  const host = hostOf(experts)
  const { threads, busy, send, forward, reset } = useThreads(host)
  const working = useMemo(() => workingExperts(threads), [threads])
  const anyBusy = Object.values(busy).some(Boolean)
  const capsule = useRef<HTMLButtonElement>(null)
  const [capRect, setCapRect] = useState<DOMRect | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!open) setCapRect(capsule.current?.getBoundingClientRect() ?? null)
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onOpenChange])

  const host_ = experts.find((e) => e.id === host)
  return (
    <>
      <AnimatePresence>
        {!open && !hideCapsule && (
          <motion.button ref={capsule} key="capsule" data-testid="experts-capsule" aria-label="打开专家团（Ctrl 或 ⌘ + K）"
            initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1, transition: { delay: 0.2, type: 'spring', stiffness: 420, damping: 28 } }} exit={{ opacity: 0, scale: 0.92, transition: { duration: 0.18 } }}
            whileHover={{ y: -2 }}
            onClick={() => { setCapRect(capsule.current?.getBoundingClientRect() ?? null); onOpenChange(true) }}
            className={clsx('xp-capsule fixed bottom-[22px] right-[22px] z-40 flex h-[52px] items-center gap-2.5 rounded-[26px] pl-2 pr-4', anyBusy && 'xp-busy')}>
            <span className="flex">
              {experts.slice(0, 5).map((e, i) => <Avatar key={e.id} expert={e} size={32} className={clsx('xp-stack', i > 0 && '-ml-2.5')} />)}
            </span>
            <span className="whitespace-nowrap text-[13px] font-semibold text-ink">{anyBusy ? '专家工作中…' : '问专家团'}</span>
            <span className="xp-kbd">⌘K</span>
          </motion.button>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {open && (
          <motion.div key="scrim" className="xp-scrim fixed inset-0 z-[39]" onClick={() => onOpenChange(false)}
            initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.5, ease: EASE } }} exit={{ opacity: 0, transition: { duration: 0.4 } }} />
        )}
        {open && (
          <Hall key="hall" experts={experts} shown={shown} reload={reload} host={host_} capRect={capRect} threads={threads} busy={busy} working={working}
            send={send} forward={forward} reset={reset} onClose={() => onOpenChange(false)} onSidePanel={onSidePanel}
            onRetire={(e) => setRetired((r) => ({ ...r, [e.id]: snapshotExpert(e) }))} />
        )}
      </AnimatePresence>
    </>
  )
}

function Hall({ experts, shown, reload, host, capRect, threads, busy, working, send, forward, reset, onClose, onSidePanel, onRetire }: {
  experts: Expert[]
  /** 消息列表用：当前名单 + 已删除角色的展示信息 */
  shown: Expert[]
  reload(): Promise<void>
  /** 删除自建角色前记下它的展示信息 */
  onRetire(e: Expert): void
  host?: Expert
  capRect: DOMRect | null
  threads: Record<string, Item[]>
  busy: Record<string, boolean>
  working: Set<string>
  send(tid: ThreadId, text: string, mentions?: string[]): Promise<void>
  forward(expert: string, item: Item): void
  reset(): void
  onClose(): void
  onSidePanel?(): void
}) {
  const { localMode } = useAccount()
  const hall = useRef<HTMLDivElement>(null)
  const main = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const dmComposer = useRef<ComposerHandle>(null)
  // 大厅是 fixed inset-3，尺寸可直接由窗口算出（首帧就要用于 clip-path 起点）
  const [H] = useState(() => new DOMRect(12, 12, window.innerWidth - 24, window.innerHeight - 24))
  const [sensed, setSensed] = useState<string[]>([])
  const [card, setCard] = useState<{ id: string; top: number } | null>(null)
  const [dm, setDm] = useState<string | null>(null)
  /** 角色编辑器：新建 / 复制内置（无 id）/ 编辑自建 */
  const [editing, setEditing] = useState<Partial<Expert> | null>(null)
  const [preview, setPreview] = useState<{ paths: string[]; index: number } | null>(null)
  const [demo, setDemo] = useState(false)
  const demoRun = useRef(0)
  const byId = (id: string) => experts.find((e) => e.id === id)
  const group = threads.group ?? []
  const chatting = group.length > 0
  const dmTid = dm ? (`dm:${dm}` as ThreadId) : null

  // 输入框从胶囊飞到中央
  useLayoutEffect(() => {
    const el = composer.current?.root()
    if (!el || !capRect || motionSkipped()) return
    const K = el.getBoundingClientRect()
    el.animate([
      { transform: `translate(${capRect.left - K.left}px, ${capRect.top - K.top}px) scale(${capRect.width / K.width}, ${capRect.height / K.height})`, transformOrigin: '0 0', opacity: 0.4 },
      { transform: 'none', transformOrigin: '0 0', opacity: 1 },
    ], { duration: 620, delay: 60, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' })
    composer.current?.focus()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || preview || editing) return
      if (card) return setCard(null)
      if (dm) return setDm(null)
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [card, dm, preview, editing, onClose])

  // 新消息时跟随到底部
  const stick = useRef(true)
  useEffect(() => {
    const el = body.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [group])

  // 当前发言人：私聊为该专家；群聊忙碌时为最后一条专家消息
  const stage = useMemo(() => {
    if (dm) return [dm]
    if (!busy.group) return []
    const last = [...group].reverse().find((x) => x.kind === 'expert')
    return last && last.kind === 'expert' ? [last.expert] : []
  }, [dm, busy.group, group])

  const showCard = (id: string, el: HTMLElement) => {
    if (card?.id === id) return setCard(null)
    const hr = hall.current!.getBoundingClientRect(), r = el.getBoundingClientRect()
    setCard({ id, top: r.top - hr.top })
  }
  const atExpert = (id: string) => { setCard(null); setDm(null); setTimeout(() => { composer.current?.addChip(id); composer.current?.focus() }, 0) }
  const sendGroup = (text: string, mentions: string[]) => { stick.current = true; void send('group', text, mentions) }

  // 浏览器预览 ?experts=demo：自动演示群聊接力、@ 两位专家、私聊并发回群里
  async function runDemo() {
    if (demo) { demoRun.current++; setDemo(false); return }
    const run = ++demoRun.current, alive = () => run === demoRun.current
    setDemo(true)
    try {
      reset(); setDm(null); await sleep(500)
      const sugs = host?.suggestions ?? []
      for (const s of sugs.slice(0, 2)) {
        if (!alive()) return
        await composer.current?.typeIn(s); await sleep(300)
        composer.current?.submit()
        await sleep(600)
        while (alive() && document.querySelector('[data-busy="group"]')) await sleep(200)
        await sleep(1200)
      }
      if (!alive()) return
      const jian = experts.find((e) => e.id === 'jian') ?? experts[1]
      if (!jian) return
      setDm(jian.id); await sleep(900)
      await dmComposer.current?.typeIn('把刚才的视频加上中英双语字幕'); await sleep(300)
      dmComposer.current?.submit()
    } finally { if (alive()) setDemo(false) }
  }
  useEffect(() => {
    if (isMock() && new URLSearchParams(location.search).get('experts') === 'demo') void runDemo()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const from = clipOf(capRect, H)
  const to = `inset(0px 0px 0px 0px round ${ROUND}px)`
  return (
    <motion.section ref={hall} aria-label="专家团" data-testid="experts-hall" data-busy={busy.group ? 'group' : undefined}
      initial={capRect && !motionSkipped() ? { clipPath: from } : { opacity: 0 }}
      animate={{ clipPath: to, opacity: 1, transition: { duration: 0.56, ease: EASE } }}
      exit={{ clipPath: from, opacity: 0.6, transition: { duration: 0.42, ease: EASE } }}
      className="xp-hall fixed inset-3 z-40 grid grid-cols-[92px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden rounded-[26px]">
      {/* 左栏：专家 */}
      <nav className="relative z-[3] flex min-h-0 flex-col items-center gap-1.5 overflow-y-auto overscroll-contain border-r border-line py-[18px]">
        <div className="mb-1.5 text-[11px] tracking-[.08em] text-faint">专家团</div>
        {experts.map((e, i) => {
          const on = stage.includes(e.id), sense = sensed.includes(e.id)
          return (
            <motion.button key={e.id} aria-label={`${e.name}（${e.role}）`} data-testid={`rail-${e.id}`}
              initial={{ opacity: 0, y: 10, scale: 0.6 }} animate={{ opacity: 1, y: 0, scale: 1, x: on ? 5 : 0 }}
              transition={{ type: 'spring', stiffness: 420, damping: 24, delay: 0.3 + i * 0.045 }}
              onClick={(ev) => { ev.stopPropagation(); showCard(e.id, ev.currentTarget) }}
              className={clsx('relative flex w-[76px] flex-col items-center gap-[5px] rounded-[14px] px-1 py-2 transition-colors hover:bg-fg/[0.06]', card?.id === e.id && 'bg-fg/[0.06]')}>
              <Avatar railId={e.id} expert={e} size={40} working={working.has(e.id)}
                className={clsx('transition-[transform,box-shadow] duration-300 ease-spring', sense && 'xp-sense', on && 'xp-on')} />
              <span className={clsx('whitespace-nowrap text-[11.5px]', on || sense ? 'font-semibold text-ink' : 'text-sub')}>{e.name}</span>
              <span className="absolute right-3.5 top-2 h-[9px] w-[9px] rounded-full bg-success ring-2 ring-[var(--pop-bg)]" />
            </motion.button>
          )
        })}
        <button onClick={() => { setCard(null); setEditing({}) }} data-testid="expert-new" title="新角色"
          className="mt-1 flex w-[76px] shrink-0 flex-col items-center gap-[5px] rounded-[14px] px-1 py-2 text-sub transition-colors hover:bg-fg/[0.06] hover:text-ink">
          <span className="grid h-10 w-10 place-items-center rounded-full ring-1 ring-inset ring-[var(--line)]"><UserPlus size={17} /></span>
          <span className="whitespace-nowrap text-[11.5px]">新角色</span>
        </button>
      </nav>

      {/* 主区 */}
      <div ref={main} className="relative grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)]">
        <motion.header initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: { delay: 0.26, duration: 0.38, ease: EASE } }}
          className="flex items-center gap-2.5 pb-2.5 pl-[22px] pr-[18px] pt-3.5">
          <div className="leading-tight">
            <b className="text-[15px] tracking-tight text-ink">群聊</b>
            <span className="block text-[11.5px] text-sub">{localMode ? '离线体验 · 需在设置里选择自定义模型' : `${experts.length} 位专家在线 · 输入 @ 点名`}</span>
          </div>
          <div className="flex-1" />
          {isMock() && (
            <button onClick={() => void runDemo()} className={clsx('pill !h-8 !px-3 !text-[12.5px]', demo ? '!bg-primary !text-on-primary' : 'pill-quiet')}>
              {demo ? <><Square size={12} />停止演示</> : <><Play size={12} />演示</>}
            </button>
          )}
          <IconBtn title="新对话" onClick={() => { demoRun.current++; setDemo(false); reset(); setDm(null) }}><Plus size={16} /></IconBtn>
          {onSidePanel && <IconBtn title="切换到侧栏" onClick={onSidePanel}><PanelRight size={16} /></IconBtn>}
          <IconBtn title="收起（Esc）" onClick={onClose}><ChevronDown size={17} /></IconBtn>
        </motion.header>

        <div className={clsx('flex min-h-0 flex-col', !chatting && 'justify-center')}>
          {chatting ? (
            <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
              onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60 }}>
              <Thread items={group} experts={shown} working={working} onOpenImage={(paths, index) => setPreview({ paths, index })} />
            </div>
          ) : (
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: { delay: 0.3, duration: 0.38, ease: EASE } }}
              className="flex flex-col items-center gap-2 px-5 pb-5 text-center">
              <h2 className="text-balance text-[clamp(24px,3.4vw,34px)] font-semibold tracking-[-0.02em] text-ink">{greet()}</h2>
              <p className="text-[13.5px] text-sub">{experts.length} 位 AI 专家随时待命，说需求就行，也可以 @ 点名</p>
            </motion.div>
          )}
          <motion.div layout="position" transition={{ duration: 0.5, ease: EASE }} className={clsx('mx-auto w-full px-[22px]', chatting ? 'max-w-[804px] pb-4 pt-1.5' : 'max-w-[724px]')}>
            <Composer ref={composer} experts={experts} busy={busy.group} onSend={sendGroup} onSense={setSensed} />
          </motion.div>
          {!chatting && (
            <div className="flex flex-col items-center gap-4 px-5 pt-3">
              <div className="flex flex-wrap justify-center gap-2.5">
                {experts.map((e, i) => (
                  <motion.button key={e.id} initial={{ opacity: 0, y: 10, scale: 0.6 }} animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 24, delay: 0.3 + i * 0.045 }} whileHover={{ y: -2 }}
                    onClick={() => atExpert(e.id)} className="glass-card flex items-center gap-2.5 rounded-[22px] py-2 pl-2 pr-3.5 text-left">
                    <Avatar expert={e} size={30} />
                    <span className="leading-tight"><b className="block text-[13px] text-ink">{e.name}</b><span className="text-[11.5px] text-sub">{e.role}</span></span>
                  </motion.button>
                ))}
              </div>
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: 0.5 } }} className="flex max-w-[720px] flex-wrap justify-center gap-2">
                {(host?.suggestions ?? []).map((s) => (
                  <button key={s} onClick={async () => { await composer.current?.typeIn(s, 24); await sleep(200); composer.current?.submit() }}
                    className="rounded-[18px] bg-fg/[0.06] px-3.5 py-2 text-[12.5px] text-ink-2 ring-1 ring-inset ring-[var(--line)] transition hover:bg-fg/[0.1]">{s}</button>
                ))}
              </motion.div>
            </div>
          )}
        </div>

        <AnimatePresence>
          {dm && dmTid && (
            <DmRoom key={dm} expert={byId(dm)!} experts={experts} main={main} items={threads[dmTid] ?? []} busy={Boolean(busy[dmTid])} working={working}
              composerRef={dmComposer} onSend={(t) => void send(dmTid, t)} onBack={() => setDm(null)}
              onForward={(item) => { forward(dm, item); setDm(null) }} onOpenImage={(paths, index) => setPreview({ paths, index })} />
          )}
        </AnimatePresence>
        <AnimatePresence>
          {editing && (
            <ExpertEditor key={editing.id ?? 'new'} draft={editing} onCancel={() => setEditing(null)}
              onSaved={() => { setEditing(null); void reload() }} />
          )}
        </AnimatePresence>
      </div>

      {/* 专家卡片：挂在大厅顶层，始终在私聊房间之上 */}
      <AnimatePresence>
        {card && byId(card.id) && (
          <ExpertCard key={card.id} expert={byId(card.id)!} top={card.top} onClose={() => setCard(null)}
            onAt={() => atExpert(card.id)} onDm={() => { setCard(null); setDm(card.id) }}
            onEdit={(draft) => { setCard(null); setEditing(draft) }}
            onDelete={async () => { const e = byId(card.id)!; setCard(null); if (dm === e.id) setDm(null); await window.toolbox.agent.deleteExpert(e.id); onRetire(e); await reload() }} />
        )}
      </AnimatePresence>
      <AssetPreview items={(preview?.paths ?? []).map((path) => ({ path }))} index={preview?.index ?? null}
        onClose={() => setPreview(null)} onIndex={(index) => setPreview((p) => p && { ...p, index })} />
    </motion.section>
  )
}

function IconBtn({ title, onClick, children }: { title: string; onClick(): void; children: React.ReactNode }) {
  return (
    <button title={title} aria-label={title} onClick={onClick}
      className="grid h-[34px] w-[34px] place-items-center rounded-full text-sub transition hover:bg-fg/[0.07] hover:text-ink">{children}</button>
  )
}

function ExpertCard({ expert, top, onClose, onAt, onDm, onEdit, onDelete }: {
  expert: Expert; top: number; onClose(): void; onAt(): void; onDm(): void
  /** 内置专家传去掉 id 的副本（复制为我的角色），自建角色传自身 */
  onEdit(draft: Partial<Expert>): void
  onDelete(): void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('[data-testid^="rail-"]')) onClose() }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [onClose])
  return (
    <motion.div ref={ref} initial={{ opacity: 0, x: -8, scale: 0.96 }} animate={{ opacity: 1, x: 0, scale: 1 }} exit={{ opacity: 0, x: -6, scale: 0.97 }}
      transition={{ duration: 0.24, ease: EASE }} style={{ top }} data-testid="expert-card"
      className="glass-pop absolute left-[88px] z-50 grid w-[248px] gap-2.5 rounded-[18px] p-3.5">
      <div className="flex items-center gap-2.5">
        <Avatar expert={expert} size={36} />
        <div className="leading-tight"><b className="block text-[14px] text-ink">{expert.name}</b><span className="text-[12px] text-sub">{expert.role} · 在线</span></div>
      </div>
      <div className="line-clamp-6 rounded-[10px] bg-fg/[0.06] px-2.5 py-2 text-[12px] leading-relaxed text-ink-2">
        <em className="mb-0.5 block text-[11px] not-italic tracking-[.04em] text-faint">偏好提示词</em>{expert.prompt}
      </div>
      <div className="flex gap-2">
        <button onClick={onAt} className="pill pill-quiet !h-8 !px-3 !text-[12.5px]">在群里 @TA</button>
        <button onClick={onDm} data-testid="expert-dm" className="pill !h-8 !bg-primary !px-3 !text-[12.5px] !text-on-primary">私聊</button>
      </div>
      <div className="flex gap-1 border-t border-line pt-2">
        {expert.builtin ? (
          <button onClick={() => { const { id: _id, builtin: _b, ...rest } = expert; onEdit({ ...rest, name: '' }) }} data-testid="expert-copy"
            className="pill pill-quiet !h-7 !px-2.5 !text-[12px]">复制为我的角色</button>
        ) : confirming ? (
          <>
            <span className="self-center px-1 text-[12px] text-sub">删除「{expert.name}」？</span>
            <button onClick={onDelete} data-testid="expert-delete-confirm" className="pill pill-quiet pill-danger !h-7 !px-2.5 !text-[12px]">删除</button>
            <button onClick={() => setConfirming(false)} className="pill pill-quiet !h-7 !px-2.5 !text-[12px]">取消</button>
          </>
        ) : (
          <>
            <button onClick={() => onEdit(expert)} data-testid="expert-edit" className="pill pill-quiet !h-7 !px-2.5 !text-[12px]">编辑</button>
            <button onClick={() => setConfirming(true)} data-testid="expert-delete" className="pill pill-quiet pill-danger !h-7 !px-2.5 !text-[12px]">删除</button>
          </>
        )}
      </div>
    </motion.div>
  )
}

/** 私聊房间：从左栏头像位置圆形展开，头像飞到顶栏；独立记录 */
function DmRoom({ expert, experts, main, items, busy, working, composerRef, onSend, onBack, onForward, onOpenImage }: {
  expert: Expert; experts: Expert[]; main: React.RefObject<HTMLDivElement>; items: Item[]; busy: boolean; working: Set<string>
  composerRef: React.RefObject<ComposerHandle>; onSend(text: string): void; onBack(): void; onForward(item: Item): void; onOpenImage(paths: string[], index: number): void
}) {
  const big = useRef<HTMLSpanElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [origin] = useState(() => {
    const src = document.querySelector(`[data-rail-av="${expert.id}"]`)?.getBoundingClientRect(), mr = main.current?.getBoundingClientRect()
    if (!src || !mr) return { x: 0, y: 0, r: 2000 }
    return { x: src.left + src.width / 2 - mr.left, y: src.top + src.height / 2 - mr.top, r: Math.hypot(mr.width, mr.height) }
  })
  useLayoutEffect(() => { void flyAvatar(document.querySelector(`[data-rail-av="${expert.id}"]`), big.current) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight }, [items])
  const welcome: Item[] = items.length ? items : [{ kind: 'expert', id: 'hello', expert: expert.id, parts: [{ kind: 'text', text: `${expert.greeting}这里只有我们俩，细节慢慢聊，做好了可以一键发回群里。` }], done: true }]
  return (
    <motion.div initial={motionSkipped() ? { opacity: 0 } : { clipPath: `circle(0px at ${origin.x}px ${origin.y}px)` }}
      animate={{ clipPath: `circle(${origin.r}px at ${origin.x}px ${origin.y}px)`, opacity: 1, transition: { duration: 0.56, ease: EASE } }}
      exit={motionSkipped() ? { opacity: 0 } : { clipPath: `circle(0px at ${origin.x}px ${origin.y}px)`, transition: { duration: 0.42, ease: EASE } }}
      className="absolute inset-0 z-20 grid grid-rows-[auto_minmax(0,1fr)_auto]" data-testid="dm-room"
      style={{ background: `color-mix(in srgb, ${expert.color} 11%, rgb(var(--c-canvas)))` }}>
      <div className="flex items-center gap-3 border-b border-line px-[18px] py-3.5">
        <IconBtn title="返回群聊" onClick={onBack}><ChevronLeft size={18} /></IconBtn>
        <Avatar ref={big} expert={expert} size={48} />
        <div className="leading-tight">
          <b className="text-[16px] text-ink">{expert.name}</b>
          <div className="text-[12px] text-sub">私聊 · {expert.role} · 只有你和 TA</div>
        </div>
        <div className="ml-auto hidden max-h-[3.4em] max-w-[340px] overflow-hidden rounded-[14px] bg-fg/[0.06] px-3 py-1.5 text-[12px] text-ink-2 md:block">偏好：{expert.prompt}</div>
      </div>
      <div ref={scroller} className="min-h-0 overflow-y-auto overscroll-contain pt-3">
        <Thread items={welcome} experts={experts} working={working} onOpenImage={onOpenImage} onForward={onForward} />
      </div>
      <div className="mx-auto w-full max-w-[804px] px-[22px] pb-4 pt-1.5">
        <Composer ref={composerRef} experts={experts} busy={busy} mention={false} placeholder={`私聊 ${expert.name}…`} onSend={(t) => onSend(t)} />
      </div>
    </motion.div>
  )
}
