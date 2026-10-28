/**
 * AI 办公室（成人版等距 2.5D）：场景 + 贴着物件弹出的浮层 + 角落控制条 + 右侧可收起轻数据栏（UI-REVAMP §4.3）。
 * 数据只来自 OfficeApi 事件 + reduce()（shared/useOffice）；场景文件里没有业务逻辑。
 * 预览参数：?open=board|chalk|inbox|dispatch|brief|approval|ops:<id>（chalk / inbox 映射到栏内分区）、?tab=team、?task=<id>|active、?rail=open|closed。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { activeTask, pendingApprovals, type ApprovalDecision, type Employee, type Step } from '@toolbox/office'
import { StudioScene, type SceneHandle } from './studio/StudioScene'
import type { DropHint, DropZone } from './studio/render'
import type { TimeMode } from './studio/lighting'
import { useOffice, usePrefersReduced } from './shared/useOffice'
import { Anchored, ApprovalCard, AssignCard, BriefCard, DispatchCard, OperationWindow, OutputPreview, TaskBoard } from './shared/overlays'
import { ControlBar, SHADOW_CARD } from './shared/ControlBar'
import { OfficeRail, type RailActions, type RailSection, type RailTab } from './shared/OfficeRail'
import { EmployeeEditor } from './EmployeeEditor'
import { BuddySheet } from './studio/BuddySheet'
import { TASK_TXT, currentStep } from './shared/format'
import { legacyOfficeTaskId } from '../../lib/office-navigation'
import { routeQuery, subscribeRouteQuery } from '../../lib/route-query'
import { OUTPUT_EXPIRED_HINT } from '../../lib/output-preview'
import { chatForTask, resolveTaskFocus } from '../../lib/office-focus'
import { ANCHOR_FALLBACK, resolveAnchor, wallOutput } from './shared/output-anchor'

type Open =
  | { kind: 'approval'; id: string }
  | { kind: 'ops'; id: string }
  | { kind: 'board' } | { kind: 'dispatch' }
  /** anchor：产出浮层贴哪；只有「点墙上画框」才用 gallery:<n>，从列表点开一律老板桌（画框只有 8 个） */
  | { kind: 'output'; id: string; anchor: string }
  | { kind: 'brief'; id: string }
  | { kind: 'assign'; emp: string; steps: string[]; initial?: string }

/** 窗口宽度 < 1200 时右栏默认收起成 40px 竖条（UI-REVAMP §4.3） */
const RAIL_BREAK = 1200
const wide = () => innerWidth >= RAIL_BREAK

/**
 * chats / openChat / openTaskChat 三个都由 App 传入，缺一不可：
 * 任务卡的「回到对话」按 openTaskChat 查链接会话并跳 #/chat。按钮本身始终可点，
 * 所以漏传不会报错，只会表现为「点了没反应」——加参数时记得回 App.tsx 的 <OfficePage> 同步。
 */
export interface OfficePageProps { chats?: { id: string; taskId?: string }[]; openChat?(id: string): void; openTaskChat?(task: { id: string; goal?: string; title: string }): void }

export function OfficePage({ chats, openChat, openTaskChat }: OfficePageProps = {}) {
  const [query, setQuery] = useState(() => routeQuery(location))
  useEffect(() => subscribeRouteQuery(window, () => setQuery(routeQuery(location))), [])
  if (query.get('sheet') === 'buddy') return <div className="relative h-full min-h-[600px]"><BuddySheet /></div>
  return <Office q={query} chats={chats} openChat={openChat} openTaskChat={openTaskChat} />
}

function Office({ q, chats, openChat, openTaskChat }: { q: URLSearchParams } & OfficePageProps) {
  const { store, state, demo } = useOffice()
  const scene = useRef<SceneHandle>(null)
  const sysReduced = usePrefersReduced()
  const [reduced, setReduced] = useState(sysReduced || q.has('noanim'))
  const [time, setTime] = useState<TimeMode>((q.get('time') as TimeMode) || 'auto')
  const [follow, setFollow] = useState(true)
  const [selected, setSelected] = useState<string | null>(null)
  const [open, setOpen] = useState<Open | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [railOpen, setRailOpen] = useState(() => (q.get('rail') === 'open' ? true : q.get('rail') === 'closed' ? false : wide()))
  const [tab, setTab] = useState<RailTab>(q.get('tab') === 'team' ? 'team' : 'overview')
  const [focus, setFocus] = useState<string | null>(null)
  const [flash, setFlash] = useState<{ section: RailSection; n: number } | null>(null)
  const [editing, setEditing] = useState<Partial<Employee> | null>(null)
  const employees = store.employees
  const task = activeTask(state)
  const src = store.src

  // 跨过 1200 宽度时跟着展开 / 收起（同一侧内用户手动切换的结果保留）
  useEffect(() => {
    let was = wide()
    const f = () => { const w = wide(); if (w !== was) { was = w; setRailOpen(w) } }
    addEventListener('resize', f); return () => removeEventListener('resize', f)
  }, [])
  /** 原「今日明细」「老板收件箱」浮层改成栏内常驻：展开栏、切到概览、滚到对应分区闪一下 */
  const reveal = useCallback((section: RailSection) => { setRailOpen(true); setTab('overview'); setFocus(null); setFlash((f) => ({ section, n: (f?.n ?? 0) + 1 })) }, [])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 3200); return () => clearTimeout(t) }, [toast])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(null); setSelected(null) } }
    addEventListener('keydown', k); return () => removeEventListener('keydown', k)
  }, [])
  // 审批处理完（自己点的或自动批准）就收起审批卡
  useEffect(() => {
    if (open?.kind === 'approval' && !pendingApprovals(state).some((a) => a.id === open.id)) setOpen(null)
  }, [state, open])
  // 截图 / 调试：?open=board|chalk|inbox|dispatch|ops:<id>|approval（第一个待批）；chalk / inbox 映射到栏内
  const auto = useRef(q.get('open'))
  // task= 每个 query 对象只消费一次：query 每变一次（含连点同一任务）都是新对象，会重新聚焦；
  // 任务还没同步进 state 时不记，等 state 变化再试
  const taskDone = useRef<URLSearchParams | null>(null)
  useEffect(() => {
    auto.current = q.get('open')
  }, [q])
  useEffect(() => {
    if (taskDone.current !== q) {
      const hit = resolveTaskFocus(q.get('task'), state.activeTaskId, state.tasks)
      if (hit) { taskDone.current = q; setFocus(hit.id); setTab('overview'); if (!wide()) setRailOpen(true) }
    }
    const o = auto.current
    if (!o) return
    const legacyTask = legacyOfficeTaskId(o, state.tasks)
    if (legacyTask) { setFocus(legacyTask); setTab('overview'); auto.current = null; return }
    if (o === 'chalk' || o === 'inbox') { reveal(o === 'chalk' ? 'stats' : 'inbox'); auto.current = null; return }
    if (o === 'team') { setRailOpen(true); setTab('team'); auto.current = null; return }
    if (o === 'approval') { const a = pendingApprovals(state)[0]; if (a) { setOpen({ kind: 'approval', id: a.id }); auto.current = null } return }
    if (o.startsWith('ops:')) setOpen({ kind: 'ops', id: o.slice(4) }), setSelected(o.slice(4))
    else if (o === 'brief') { const b = Object.keys(state.briefs)[0]; if (!b) return; setOpen({ kind: 'brief', id: b }) }
    else if (o === 'board' || o === 'dispatch') setOpen({ kind: o })
    else return
    auto.current = null
  }, [state, reveal, q])
  // 离线预览：?play 直接开始演示脚本
  useEffect(() => { if (q.has('play') && src.kind === 'demo' && !activeTask(store.get())) void src.createTask({ goal: q.get('goal') || '' }) }, [src, store, q])

  // 演示模式下给无头截图脚本留个口子（宿主模式不暴露）
  useEffect(() => {
    if (src.kind !== 'demo') return
    const w = window as unknown as { __officeUi?: unknown }
    w.__officeUi = { store, open: (o: Open | null) => setOpen(o), select: setSelected, scene: () => scene.current, setTime, setFollow, rail: { setOpen: setRailOpen, setTab, setFocus } }
    return () => { delete w.__officeUi }
  }, [src, store])

  const err = (e: unknown) => setToast(e instanceof Error ? e.message : String(e))
  const name = (id: string) => employees.find((e) => e.id === id)?.name ?? id

  const pick = useCallback((hit: string | null) => {
    const s = store.get()
    if (!hit || hit.startsWith('room:')) { setOpen(null); setSelected(null); return }
    if (hit.startsWith('actor:')) {
      const id = hit.slice(6)
      setSelected((cur) => (cur === id && open?.kind === 'ops' ? null : id))
      setOpen((cur) => (cur?.kind === 'ops' && cur.id === id ? null : { kind: 'ops', id }))
      // 点到手上有活的员工：栏里聚焦到他那条任务
      const tid = s.employees[id]?.taskId
      if (tid && s.tasks[tid] && tab === 'overview') setFocus(tid)
      return
    }
    if (hit.startsWith('approval:')) { setOpen({ kind: 'approval', id: hit.slice(9) }); return }
    if (hit.startsWith('gallery:')) {
      // 墙上第 n 个画框 = 当前任务第 n 条产出（不是全局产出数组的第 n 条）
      const n = Number(hit.slice(8))
      const o = wallOutput(s.outputs, activeTask(s)?.id ?? null, n)
      if (o) setOpen({ kind: 'output', id: o.id, anchor: hit })
      return
    }
    if (hit === 'inbox') { const p = pendingApprovals(s); if (p.length === 1) setOpen({ kind: 'approval', id: p[0].id }); else reveal('inbox'); return }
    if (hit === 'bossDesk') {
      const t = activeTask(s)
      const p = pendingApprovals(s)
      if (p.length) reveal('inbox')
      else if (t && s.briefs[t.id]) setOpen({ kind: 'brief', id: t.id })
      else setOpen({ kind: 'dispatch' })
      return
    }
    if (hit === 'chalk') { reveal('stats'); return }
    if (hit === 'board') { setOpen({ kind: hit }); return }
  }, [store, open, tab, reveal])

  /** 拖拽派活：能不能放（只做判断，不改状态） */
  const movable = (empId: string): Step[] => {
    const t = activeTask(store.get())
    if (!t || !['quoted', 'running', 'waiting_approval'].includes(t.status)) return []
    return t.steps.filter((st) => st.status === 'pending' && st.expert !== empId)
  }
  const judge = useCallback((empId: string, zone: DropZone, id?: string) => {
    if (zone === 'meeting') return { ok: true, label: `叫${name(empId)}去会议室开会` }
    if (zone === 'door') return { ok: true, label: `让${name(empId)}来汇报进度` }
    const t = activeTask(store.get())
    if (!t || !['quoted', 'running', 'waiting_approval'].includes(t.status)) return { ok: false, label: '现在没有进行中的任务' }
    const steps = movable(empId)
    if (zone === 'desk') {
      if (id === empId) return { ok: false, label: '这是他自己的工位' }
      const st = steps.find((x) => x.expert === id)
      return st ? { ok: true, label: `接手${name(id!)}的「${st.title}」` } : { ok: false, label: `${name(id!)}手上没有待开始的步骤` }
    }
    if (zone === 'board') return steps.length ? { ok: true, label: '从白板上选一步派给他' } : { ok: false, label: '没有能改派的步骤（只改派还没开始的）' }
    return { ok: false, label: '这里不能放' }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, employees])
  const drop = useCallback((empId: string, hint: DropHint) => {
    const now = performance.now()
    if (hint.zone === 'meeting') { store.director.send(empId, 'meeting', '', now); return }
    if (hint.zone === 'door') {
      const st = currentStep(store.get(), empId)
      store.director.send(empId, 'report', st ? `老板，「${st.title}」${st.status === 'running' ? `做到 ${st.note || Math.round(st.progress) + '%'}` : st.status === 'waiting_approval' ? '在等您批' : '好了'}` : '老板，我手上没活，随时待命', now)
      return
    }
    const steps = movable(empId)
    const initial = hint.zone === 'desk' ? steps.find((s) => s.expert === hint.id)?.id : undefined
    const list = hint.zone === 'desk' && initial ? [initial] : steps.map((s) => s.id)
    if (list.length) { setSelected(empId); setOpen({ kind: 'assign', emp: empId, steps: list, initial }) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store])

  const decide = (id: string, d: ApprovalDecision) => { src.resolveApproval(id, d).catch(err); setOpen(null) }

  // ───── 浮层 ─────
  const anchorOf = (o: Open): string => {
    switch (o.kind) {
      case 'approval': { const a = pendingApprovals(state).find((x) => x.id === o.id); return a ? (a.kind === 'quote' ? `actor:${a.employeeId}` : `side:${a.employeeId}`) : 'door' }
      case 'ops': return `actor:${o.id}`
      case 'assign': return `actor:${o.emp}`
      case 'board': return 'board'
      case 'output': return o.anchor
      default: return 'bossDesk'
    }
  }
  const anchorKey = open ? anchorOf(open) : ''
  // 锚点解析失败不许静默（Anchored 拿到 null 就什么都不画）：退到老板桌，同一个锚点只 warn 一次
  const warned = useRef(new Set<string>())
  const getPos = useMemo(() => () => {
    const r = resolveAnchor(anchorKey, (t) => scene.current?.anchor(t) ?? null)
    if (r.fellBack && !warned.current.has(anchorKey)) {
      warned.current.add(anchorKey)
      console.warn(`[office] 浮层锚点「${anchorKey}」解析失败（成果墙画框只有 8 个），已兜底到 ${ANCHOR_FALLBACK}`)
    }
    return r.pos
  }, [anchorKey])
  const close = () => { setOpen(null) }

  let overlay: JSX.Element | null = null
  if (open) {
    const box = (title: React.ReactNode, body: React.ReactNode, w = 340, tone?: 'work' | 'wait' | 'fail' | 'done' | 'idle', sub?: React.ReactNode, radius?: number) =>
      <Anchored key={open.kind + ('id' in open ? open.id : '')} getPos={getPos} width={w} onClose={close} title={title} tone={tone} sub={sub} radius={radius}>{body}</Anchored>
    if (open.kind === 'approval') {
      const a = pendingApprovals(state).find((x) => x.id === open.id)
      if (a) overlay = box(a.kind === 'quote' ? `报价确认 · ${state.tasks[a.taskId]?.title ?? ''}` : `审批 · ${a.title}`,
        <ApprovalCard item={a} state={state} employees={employees} onDecide={(d) => decide(a.id, d)} onQuote={(ok) => { src.confirmQuote(a.taskId, ok).catch(err); setOpen(null) }} />,
        a.kind === 'quote' ? 420 : 248, 'wait', a.kind === 'quote' ? '所有人都停下等你确认' : undefined, 18)
    } else if (open.kind === 'ops') {
      const e = employees.find((x) => x.id === open.id)
      if (e) overlay = box(`${e.name}的操作窗口`,
        <OperationWindow id={e.id} state={state} employees={employees} />, 380, undefined, e.role)
    } else if (open.kind === 'board') {
      overlay = box(task ? `白板 · ${task.title}` : '任务白板', <TaskBoard task={task} employees={employees} onResume={() => task && src.resumeTask(task.id).catch(err)} onCancel={() => task && src.cancelTask(task.id).catch(err)} />, 440, undefined, task ? TASK_TXT[task.status] : undefined)
    } else if (open.kind === 'dispatch') {
      overlay = box('下达任务', <DispatchCard busy={task && ['draft', 'quoted', 'running', 'waiting_approval'].includes(task.status) ? task : null} onSubmit={(goal) => { src.createTask({ goal }).catch(err); setOpen(null); scene.current?.home() }} />, 360, undefined, '写一句你想要的结果，交给管家')
    } else if (open.kind === 'output') {
      const o = state.outputs.find((x) => x.id === open.id)
      overlay = o
        ? box(o.name, <OutputPreview out={o} state={state} employees={employees} />, 320, 'done', open.anchor.startsWith('gallery:') ? '成果墙' : '产出')
        : box('产出记录已过期', <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]" data-testid="output-expired">{OUTPUT_EXPIRED_HINT}</p>, 320, 'idle', '成果墙')
    } else if (open.kind === 'brief') {
      const b = state.briefs[open.id]
      overlay = box(`简报 · ${b?.title ?? ''}`, <BriefCard state={state} taskId={open.id} employees={employees} />, 380, 'done', '经理放在老板桌上的')
    } else if (open.kind === 'assign') {
      const e = employees.find((x) => x.id === open.emp)
      const steps = task ? task.steps.filter((s) => open.steps.includes(s.id) && s.status === 'pending') : []
      if (e && task) overlay = box(`派活给${e.name}`, steps.length
        ? <AssignCard emp={e} task={task} steps={steps} initial={open.initial} employees={employees} unsupported={!src.assignStep}
            onCancel={close} onConfirm={(stepId) => { src.assignStep?.({ taskId: task.id, stepId, employeeId: e.id }).then(() => setToast(`已改派给${e.name}`)).catch(err); setOpen(null) }} />
        : <p className="text-[#A3A6AD]">这一步已经开始了，不能再改派。</p>, 340, 'work')
    }
  }

  /** 镜头带到员工身边：只拉近到能看清人和工位的中景，不贴脸 */
  const flyTo = (id: string) => { setSelected(id); const a = store.director.actors.get(id); if (a) scene.current?.focus(a.x, a.y, 0.55) }
  const act: RailActions = {
    openApproval: (id) => { const a = pendingApprovals(store.get()).find((x) => x.id === id); if (!a) return; setFocus(a.taskId); flyTo(a.employeeId); setOpen({ kind: 'approval', id }) },
    openBrief: (id) => { setOpen({ kind: 'brief', id }) },
    openOutput: (id) => { const s = store.get(); if (!s.outputs.some((o) => o.id === id)) { setToast(OUTPUT_EXPIRED_HINT); return } setOpen({ kind: 'output', id, anchor: ANCHOR_FALLBACK }) },
    chatFor: (taskId) => chatForTask(chats, taskId)?.id,
    openChat: (id) => openChat?.(id),
    openChatFor: (task) => openTaskChat?.(task),
    flyTo,
    openOps: (id) => setOpen({ kind: 'ops', id }),
    cancelTask: (id) => { src.cancelTask(id).catch(err) },
    resumeTask: (id) => { src.resumeTask(id).catch(err) },
    dispatch: () => setOpen({ kind: 'dispatch' }),
    editEmployee: (d) => setEditing(d),
  }
  const deleteEmployee = async (id: string) => {
    try { await window.toolbox.office.deleteEmployee(id); setToast('已删除员工') } catch (e) { err(e) }
  }

  // 审批卡打开时，那只仓仓的气泡收起（保持递纸姿势，卡片替它说话）
  const muted = open?.kind === 'approval' ? pendingApprovals(state).find((x) => x.id === open.id)?.employeeId ?? null : null
  const ui = { selected, follow, reduced, time, muted }
  const idle = !task || ['done', 'canceled', 'failed'].includes(task.status)
  return (
    <div className="relative flex h-full min-h-[600px] overflow-hidden rounded-[18px] border border-[var(--line)] bg-[#FAFAF8]" data-testid="office-page">
      <div className="relative min-w-0 flex-1" data-testid="office-scene">
        <StudioScene ref={scene} store={store} ui={ui} onPick={pick} judge={judge} onDrop={drop} />
        <div className="pointer-events-none absolute inset-0">
          {idle && !open && <Sign getPos={() => scene.current?.anchor('bossDesk') ?? null} text={task?.status === 'done' ? '简报在老板桌上 · 点桌子查看或再下达一个任务' : '点老板桌，下达任务'} />}
          {overlay}
          {toast && <div className="absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full bg-[#0B0B0C] px-3.5 py-1.5 text-[12px] text-white shadow-[0_8px_24px_-8px_rgba(15,17,21,.35)]">{toast}</div>}
          <ControlBar demo={demo} reduced={reduced} setReduced={setReduced} time={time} setTime={setTime} follow={follow} setFollow={setFollow} onHome={() => scene.current?.home()} onZoom={(f) => scene.current?.zoomBy(f)} />
        </div>
      </div>
      <OfficeRail state={state} employees={employees} open={railOpen} setOpen={setRailOpen} tab={tab} setTab={setTab} focus={focus} setFocus={setFocus} flash={flash}
        onDeleteEmployee={deleteEmployee} act={act} />
      {editing && (
        <EmployeeEditor key={editing.id ?? 'new'} draft={editing} onCancel={() => setEditing(null)}
          onSaved={(e) => { setEditing(null); setToast(`已保存「${e.name}」`) }} />
      )}
    </div>
  )
}

/** 老板桌上方的白卡提示（跟随镜头） */
function Sign({ getPos, text }: { getPos: () => { x: number; y: number } | null; text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let raf = 0
    const tick = () => { const p = getPos(); const el = ref.current; if (el && p) { el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y - 54)}px) translateX(-50%)`; el.style.opacity = '1' } raf = requestAnimationFrame(tick) }
    tick(); return () => cancelAnimationFrame(raf)
  })
  return (
    <div ref={ref} className={`absolute left-0 top-0 z-[5] whitespace-nowrap rounded-[10px] bg-white px-3 py-1.5 text-[12px] text-[#0B0B0C] opacity-0 ${SHADOW_CARD}`}>
      {text}
      <span className="absolute left-1/2 top-full -mt-[5px] h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-white" />
    </div>
  )
}
