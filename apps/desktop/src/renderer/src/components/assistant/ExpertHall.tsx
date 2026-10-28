import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Building2, ChevronLeft, Play, Plus, Send, Square } from 'lucide-react'
import clsx from 'clsx'
import { AnimatePresence, motion } from 'framer-motion'
import { EASE } from '../../lib/motion'
import { isMock } from '../../lib/mock'
import { useAccount } from '../../lib/account'
import { useNav } from '../../lib/nav'
import { AssetPreview } from '../AssetPreview'
import { Cangcang } from '../ui/Cangcang'
import { useOffice } from '../office/shared/useOffice'
import { Avatar } from './Avatar'
import { Composer, type ComposerHandle } from './Composer'
import { ExpertEditor } from './ExpertEditor'
import { snapshotExpert, withRetired, type ExpertSnapshot } from '@toolbox/agent/src/experts'
import { Thread } from './Thread'
import { ExecutionRail } from './ExecutionRail'
import { TaskMessages } from './TaskCard'
import { handoffGoal, selectChatExecution } from './execution'
import { routeQuery, subscribeRouteQuery } from '../../lib/route-query'
import { newItemId, type Conversation } from './useThreads'
import type { Expert, Item, ThreadId } from './types'
import { DEMO_GOAL, type Employee, type TaskFile } from '@toolbox/office'
import { mergeTaskFiles, resolveAssignTo, type ChatDraft } from './dispatch'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 专家团独立对话页：沿用群聊、私聊、@成员、草稿与 IPC，不再覆盖主区。 */
/** 对话与办公室任务的关联操作（useThreads 提供） */
export interface ChatLinks {
  conversation: Conversation
  append(item: Item, cid?: string): void
  linkTask(cid: string, taskId: string): void
  adoptTask(taskId: string): void
}

export function ExpertHall({ experts, employees, reload, host, threads, busy, working, send, forward, reset, draft, onDraftConsumed, links }: {
  experts: Expert[]
  employees: Employee[]
  reload(): Promise<void>
  host?: Expert
  threads: Record<string, Item[]>
  busy: Record<string, boolean>
  working: Set<string>
  send(tid: ThreadId, text: string, mentions?: string[], files?: TaskFile[], workDir?: string): Promise<void>
  forward(expert: string, item: Item): void
  reset(): void
  draft?: ChatDraft
  onDraftConsumed?(): void
  links: ChatLinks
}) {
  // 已删除的自建角色：会话还在内存里，旧消息按删除前的名字和头像显示。
  const [retired, setRetired] = useState<Record<string, ExpertSnapshot>>({})
  const shown = useMemo(() => withRetired(experts, retired), [experts, retired])
  return <ChatPage experts={experts} employees={employees} shown={shown} reload={reload} host={host} threads={threads} busy={busy} working={working}
    send={send} forward={forward} reset={reset} draft={draft} onDraftConsumed={onDraftConsumed} links={links}
    onRetire={(expert) => setRetired((current) => ({ ...current, [expert.id]: snapshotExpert(expert) }))} />
}

function ChatPage({ experts, employees, shown, reload, host, threads, busy, working, send, forward, reset, onRetire, draft, onDraftConsumed, links }: {
  experts: Expert[]
  employees: Employee[]
  shown: Expert[]
  reload(): Promise<void>
  onRetire(expert: Expert): void
  host?: Expert
  threads: Record<string, Item[]>
  busy: Record<string, boolean>
  working: Set<string>
  send(tid: ThreadId, text: string, mentions?: string[], files?: TaskFile[], workDir?: string): Promise<void>
  forward(expert: string, item: Item): void
  reset(): void
  draft?: ChatDraft
  onDraftConsumed?(): void
  links: ChatLinks
}) {
  const { localMode } = useAccount()
  const { go } = useNav()
  const { store, state } = useOffice()
  const { conversation, append, linkTask, adoptTask } = links
  const taskId = conversation.taskId
  const execution = useMemo(() => selectChatExecution(state, taskId), [state, taskId])
  const body = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const dmComposer = useRef<ComposerHandle>(null)
  const [card, setCard] = useState<string | null>(null)
  const [dm, setDm] = useState<string | null>(null)
  const [editing, setEditing] = useState<Partial<Expert> | null>(null)
  const [preview, setPreview] = useState<{ paths: string[]; index: number } | null>(null)
  const [demo, setDemo] = useState(false)
  const [taskError, setTaskError] = useState('')
  const [handing, setHanding] = useState(false)
  const demoRun = useRef(0)
  const demoStarted = useRef(false)
  const officeStarted = useRef(false)
  const byId = (id: string) => experts.find((expert) => expert.id === id)
  const group = threads.group ?? []
  const chatting = group.length > 0
  const dmTid = dm ? (`dm:${dm}` as ThreadId) : null
  const firstRequest = group.find((item) => item.kind === 'user')
  const title = firstRequest?.kind === 'user' && firstRequest.text.trim() ? firstRequest.text : execution?.task.title || '新对话'
  const goal = handoffGoal(group)
  const task = execution?.task
  const subtitle = localMode ? '离线体验 · 需在设置里选择自定义模型'
    : task?.status === 'done' ? `已完成 · ${task.spent.credits > 0 ? `用了 ${task.spent.credits} 积分` : '积分暂不计'} · ${execution!.outputs.length} 件产出`
      : task ? `已交给办公室 · ${execution!.completedSteps}/${task.steps.length} 步` : `${experts.length} 位成员 · 输入 @ 点名`

  /** 明确「交给办公室」：@员工时直达派工；附件和报价审批信息仍随同一任务流转 */
  async function handoff(text = goal, cid = conversation.id) {
    if (!text.trim() || handing) return
    setHanding(true); setTaskError('')
    try {
      const files = mergeTaskFiles([], group.flatMap((item) => item.kind === 'user' ? item.files ?? [] : []))
      const workDir = group.flatMap((item) => item.kind === 'user' && item.workDir ? [item.workDir] : []).at(-1)
      const created = await store.src.createTask({ goal: text, assignTo: resolveAssignTo(text, employees), files, workDir })
      linkTask(cid, created.id)
      append({ kind: 'office', id: newItemId(), taskId: created.id }, cid)
      stick.current = true
    } catch (error) {
      setTaskError(error instanceof Error ? error.message : String(error))
    } finally { setHanding(false) }
  }

  useEffect(() => { if (draft) onDraftConsumed?.() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // 从办公室带任务来（#/chat?task=<id>）：切到关联的对话，没有就新开一段。
  // 对话页常驻不重挂载，所以订阅路由 query：每次 go() / hashchange / popstate 都产生新的 query 对象，
  // 按「query 对象」重新消费（含连点同一任务）；不带 task= 时什么都不做。
  const [query, setQuery] = useState(() => routeQuery(location))
  useEffect(() => subscribeRouteQuery(window, () => setQuery(routeQuery(location))), [])
  useEffect(() => {
    const id = query.get('task')
    if (id) adoptTask(id)
  }, [query]) // eslint-disable-line react-hooks/exhaustive-deps

  // 浏览器 mock 截图捷径 ?play：等同于在空对话里说一句需求再点「交给办公室」。
  useEffect(() => {
    const query = new URLSearchParams(location.search)
    if (!isMock() || !query.has('play') || officeStarted.current || taskId || group.length) return
    officeStarted.current = true
    const text = query.get('goal') || DEMO_GOAL
    append({ kind: 'user', id: newItemId(), text, mentions: [] })
    void handoff(text)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || preview || editing) return
      if (card) return setCard(null)
      if (dm) return setDm(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [card, dm, preview, editing])

  const stick = useRef(true)
  useEffect(() => { stick.current = true; setDm(null); setCard(null); setTaskError('') }, [conversation.id])
  useEffect(() => {
    const element = body.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [group, execution])

  const atExpert = (id: string) => {
    setCard(null); setDm(null)
    window.setTimeout(() => { composer.current?.addChip(id); composer.current?.focus() }, 0)
  }
  const sendGroup = (text: string, mentions: string[], files: TaskFile[], workDir?: string) => { stick.current = true; void send('group', text, mentions, files, workDir) }

  // 浏览器预览 ?experts=demo：保留原有群聊接力、@成员与私聊演示。
  async function runDemo() {
    if (demo) { demoRun.current++; setDemo(false); return }
    const run = ++demoRun.current, alive = () => run === demoRun.current
    setDemo(true)
    try {
      reset(); setDm(null); await sleep(300)
      for (const suggestion of (host?.suggestions ?? []).slice(0, 2)) {
        if (!alive()) return
        await composer.current?.typeIn(suggestion); await sleep(200)
        composer.current?.submit()
        await sleep(400)
        while (alive() && document.querySelector('[data-busy="group"]')) await sleep(200)
        await sleep(500)
      }
      if (!alive()) return
      const jian = experts.find((expert) => expert.id === 'jian') ?? experts[1]
      if (!jian) return
      setDm(jian.id); await sleep(400)
      await dmComposer.current?.typeIn('把刚才的视频加上中英双语字幕'); await sleep(200)
      dmComposer.current?.submit()
    } finally { if (alive()) setDemo(false) }
  }
  useEffect(() => {
    if (demoStarted.current) return
    demoStarted.current = true
    if (isMock() && new URLSearchParams(location.search).get('experts') === 'demo') void runDemo()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section aria-label="专家团对话" data-testid="chat-page" data-busy={busy.group ? 'group' : undefined}
      className="chat-page flex h-full min-h-0 min-w-0 overflow-hidden rounded-[16px] bg-[var(--bg-app)] text-ink shadow-[var(--shadow-card)]">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-[64px] shrink-0 items-center gap-3 border-b border-[var(--divider)] px-4 py-3">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[16px] font-semibold leading-[1.25] text-ink" title={title}>{title}</h1>
            <p className="mt-1 truncate text-[12px] text-[var(--ink-3)]" data-testid="chat-subtitle">{subtitle}</p>
          </div>
          <div className="flex shrink-0 items-center pr-1" data-testid="chat-participants" aria-label="参与成员">
            {experts.map((expert) => (
              <button key={expert.id} onClick={() => setCard((current) => current === expert.id ? null : expert.id)}
                aria-label={`${expert.name}（${expert.role}）`} title={`${expert.name} · ${expert.role}`} data-testid={`chat-member-${expert.id}`}
                className={clsx('-ml-1.5 rounded-full bg-[var(--bg-app)] ring-2 ring-[var(--bg-app)] transition first:ml-0 hover:z-10 hover:bg-[var(--bg-hover)]', card === expert.id && 'z-10 bg-[var(--bg-hover)]')}>
                <Avatar railId={expert.id} expert={expert} size={28} working={working.has(expert.id)} />
              </button>
            ))}
          </div>
          {isMock() && <button onClick={() => void runDemo()} title={demo ? '停止演示' : '演示'} aria-label={demo ? '停止演示' : '演示'}
            className={clsx('grid h-8 shrink-0 place-items-center rounded-[10px] px-2 text-[12px] transition', demo ? 'bg-[var(--ink)] text-[var(--bg-app)]' : 'bg-[var(--bg-sunken)] text-[var(--ink-2)] hover:bg-[var(--bg-hover)]')}>
            {demo ? <Square size={13} /> : <Play size={13} />}
          </button>}
          {execution ? (
            <button onClick={() => go('office', 'open=board')} aria-label="在办公室看" title="在办公室看" data-testid="chat-open-office" className="flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] bg-[var(--bg-sunken)] px-3 text-[13px] font-medium text-ink transition hover:bg-[var(--bg-hover)]">
              <span className="hidden min-[1100px]:inline">在办公室看</span><Building2 size={15} strokeWidth={1.6} className="min-[1100px]:hidden" /><ArrowRight size={13} className="hidden min-[1100px]:inline" />
            </button>
          ) : (
            <button onClick={() => void handoff()} disabled={!goal || handing || busy.group} data-testid="chat-handoff"
              title={goal ? '把这段对话里的需求交给办公室拆解、报价和执行' : '先说说要做什么，再交给办公室'}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] bg-[var(--ink)] px-3 text-[13px] font-medium text-[var(--bg-app)] transition disabled:bg-[var(--bg-sunken)] disabled:text-[var(--ink-4)]">
              <Send size={14} strokeWidth={1.8} />{handing ? '交接中…' : '交给办公室'}
            </button>
          )}
          <button onClick={() => { demoRun.current++; setDemo(false); reset(); setDm(null); setCard(null) }} aria-label="新对话" title="新对话"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink"><Plus size={17} /></button>
        </header>

        {taskError && <div role="alert" className="shrink-0 border-b border-[var(--divider)] px-4 py-2 text-[12px] text-[var(--dot-wait)]">{taskError}</div>}
        {chatting ? (
          <div ref={body} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain"
            onScroll={(event) => { const element = event.currentTarget; stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60 }}>
            <Thread key={conversation.id} items={group} experts={shown} working={working} onOpenImage={(paths, index) => setPreview({ paths, index })}
              renderTask={(id) => <TaskMessages taskId={id} experts={shown} onOpenImage={(paths, index) => setPreview({ paths, index })} />} />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-5 text-center" data-testid="chat-empty">
            <Cangcang state={busy.group ? 'work' : execution?.task.status === 'done' ? 'done' : 'idle'} size={96} className="h-24 w-24 object-contain" />
            <h2 className="mt-3 text-[24px] font-semibold tracking-[-.02em] text-ink">今天想做点什么？</h2>
            <p className="mt-2 text-[13px] text-[var(--ink-3)]">说需求就行，也可以 @ 某位成员</p>
            <div className="mt-5 flex max-w-[680px] flex-wrap justify-center gap-2">
              {(host?.suggestions ?? []).map((suggestion) => (
                <button key={suggestion} onClick={async () => { await composer.current?.typeIn(suggestion, 12); composer.current?.submit() }}
                  className="rounded-[12px] bg-[var(--bg-sunken)] px-3 py-2 text-[12px] text-[var(--ink-2)] transition hover:bg-[var(--bg-hover)]">{suggestion}</button>
              ))}
            </div>
          </div>
        )}
        <div className="mx-auto w-full max-w-[804px] shrink-0 px-4 pb-3 pt-2">
          <Composer ref={composer} experts={experts} employees={employees} busy={busy.group} onSend={sendGroup} initialText={draft?.text} initialFiles={draft?.files} initialWorkDir={draft?.workDir}
            placeholder={chatting ? '继续说，或 @ 某位成员' : '说说你要做什么，输入 @ 点名员工'} />
        </div>

        <AnimatePresence>
          {card && byId(card) && <ExpertCard key={card} expert={byId(card)!} onClose={() => setCard(null)}
            onAt={() => atExpert(card)} onDm={() => { setDm(card); setCard(null) }}
            onEdit={(value) => { setCard(null); setEditing(value) }}
            onDelete={async () => { const expert = byId(card)!; setCard(null); if (dm === expert.id) setDm(null); await window.toolbox.agent.deleteExpert(expert.id); onRetire(expert); await reload() }} />}
        </AnimatePresence>
        <AnimatePresence>
          {dm && dmTid && byId(dm) && <DmRoom key={dm} expert={byId(dm)!} experts={shown} items={threads[dmTid] ?? []} busy={Boolean(busy[dmTid])} working={working}
            composerRef={dmComposer} onSend={(text) => void send(dmTid, text)} onBack={() => setDm(null)}
            onForward={(item) => { forward(dm, item); setDm(null) }} onOpenImage={(paths, index) => setPreview({ paths, index })} />}
        </AnimatePresence>
        <AnimatePresence>
          {editing && <ExpertEditor key={editing.id ?? 'new'} draft={editing} onCancel={() => setEditing(null)}
            onSaved={() => { setEditing(null); void reload() }} />}
        </AnimatePresence>
      </div>
      <ExecutionRail key={conversation.id} execution={execution} onOpenImage={(paths, index) => setPreview({ paths, index })} />
      <AssetPreview items={(preview?.paths ?? []).map((path) => ({ path }))} index={preview?.index ?? null}
        onClose={() => setPreview(null)} onIndex={(index) => setPreview((current) => current && { ...current, index })} />
    </section>
  )
}

function ExpertCard({ expert, onClose, onAt, onDm, onEdit, onDelete }: {
  expert: Expert; onClose(): void; onAt(): void; onDm(): void
  onEdit(draft: Partial<Expert>): void
  onDelete(): void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node) && !(event.target as Element).closest?.('[data-testid^="chat-member-"]')) onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [onClose])
  return (
    <motion.div ref={ref} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.15, ease: EASE }}
      data-testid="expert-card" className="absolute right-4 top-[60px] z-50 grid w-[280px] max-w-[calc(100%-32px)] gap-3 rounded-[16px] bg-[var(--bg-card)] p-4 shadow-[var(--shadow-raise)]">
      <div className="flex items-center gap-3">
        <Avatar expert={expert} size={40} />
        <div className="min-w-0 leading-tight"><b className="block truncate text-[14px] text-ink">{expert.name}</b><span className="text-[12px] text-[var(--ink-3)]">{expert.role} · 在线</span></div>
      </div>
      <div className="max-h-32 overflow-y-auto rounded-[10px] bg-[var(--bg-sunken)] px-3 py-2 text-[12px] leading-relaxed text-[var(--ink-2)]">
        <em className="mb-1 block text-[12px] not-italic text-[var(--ink-3)]">偏好提示词</em>{expert.prompt}
      </div>
      <div className="flex gap-2">
        <button onClick={onAt} className="h-8 flex-1 rounded-[9px] bg-[var(--bg-sunken)] px-3 text-[12px] font-medium text-ink transition hover:bg-[var(--bg-hover)]">在群里 @TA</button>
        <button onClick={onDm} data-testid="expert-dm" className="h-8 flex-1 rounded-[9px] bg-[var(--ink)] px-3 text-[12px] font-medium text-[var(--bg-app)]">私聊</button>
      </div>
      <div className="flex flex-wrap gap-1 border-t border-[var(--divider)] pt-2">
        {expert.builtin ? (
          <button onClick={() => { const { id: _id, builtin: _builtin, ...rest } = expert; onEdit({ ...rest, name: '' }) }} data-testid="expert-copy" className="h-7 rounded-[8px] px-2 text-[12px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-ink">复制为我的角色</button>
        ) : confirming ? (
          <>
            <span className="self-center px-1 text-[12px] text-[var(--ink-3)]">删除「{expert.name}」？</span>
            <button onClick={onDelete} data-testid="expert-delete-confirm" className="h-7 rounded-[8px] px-2 text-[12px] text-ink hover:bg-[var(--bg-hover)]">删除</button>
            <button onClick={() => setConfirming(false)} className="h-7 rounded-[8px] px-2 text-[12px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)]">取消</button>
          </>
        ) : (
          <>
            <button onClick={() => onEdit(expert)} data-testid="expert-edit" className="h-7 rounded-[8px] px-2 text-[12px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-ink">编辑</button>
            <button onClick={() => setConfirming(true)} data-testid="expert-delete" className="h-7 rounded-[8px] px-2 text-[12px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-ink">删除</button>
          </>
        )}
      </div>
    </motion.div>
  )
}

function DmRoom({ expert, experts, items, busy, working, composerRef, onSend, onBack, onForward, onOpenImage }: {
  expert: Expert; experts: Expert[]; items: Item[]; busy: boolean; working: Set<string>
  composerRef: React.RefObject<ComposerHandle>; onSend(text: string): void; onBack(): void; onForward(item: Item): void; onOpenImage(paths: string[], index: number): void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight }, [items])
  const welcome: Item[] = items.length ? items : [{ kind: 'expert', id: 'hello', expert: expert.id, parts: [{ kind: 'text', text: `${expert.greeting}这里只有我们俩，细节慢慢聊，做好了可以一键发回群里。` }], done: true }]
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}
      className="absolute inset-0 z-20 flex min-h-0 flex-col bg-[var(--bg-app)]" data-testid="dm-room">
      <div className="flex min-h-[64px] shrink-0 items-center gap-3 border-b border-[var(--divider)] px-4 py-3">
        <button onClick={onBack} aria-label="返回群聊" title="返回群聊" className="grid h-8 w-8 place-items-center rounded-[10px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-ink"><ChevronLeft size={18} /></button>
        <Avatar expert={expert} size={36} />
        <div className="min-w-0 leading-tight"><b className="block truncate text-[16px] text-ink">{expert.name}</b><div className="mt-1 text-[12px] text-[var(--ink-3)]">私聊 · {expert.role} · 只有你和 TA</div></div>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain pt-3">
        <Thread items={welcome} experts={experts} working={working} onOpenImage={onOpenImage} onForward={onForward} />
      </div>
      <div className="mx-auto w-full max-w-[804px] shrink-0 px-4 pb-3 pt-2">
        <Composer ref={composerRef} experts={experts} busy={busy} mention={false} placeholder={`私聊 ${expert.name}…`} onSend={onSend} />
      </div>
    </motion.div>
  )
}
