/**
 * AI 办公室（成人版等距 2.5D）：场景 + 贴着物件弹出的浮层 + 角落控制条。
 * 数据只来自 OfficeApi 事件 + reduce()（shared/useOffice）；场景文件里没有业务逻辑。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { activeTask, pendingApprovals, type ApprovalDecision, type Step } from '@toolbox/office'
import { useNav } from '../../lib/nav'
import { StudioScene, type SceneHandle } from './studio/StudioScene'
import type { DropHint, DropZone } from './studio/render'
import type { TimeMode } from './studio/lighting'
import { useOffice, usePrefersReduced } from './shared/useOffice'
import { Anchored, ApprovalCard, AssignCard, BriefCard, DispatchCard, InboxList, OperationWindow, OutputPreview, StatsCard, TaskBoard } from './shared/overlays'
import { ControlBar, SHADOW_CARD } from './shared/ControlBar'
import { BuddySheet } from './studio/BuddySheet'
import { TASK_TXT, currentStep } from './shared/format'

type Open =
  | { kind: 'approval'; id: string }
  | { kind: 'ops'; id: string }
  | { kind: 'board' } | { kind: 'chalk' } | { kind: 'inbox' } | { kind: 'dispatch' }
  | { kind: 'output'; id: string; slot: number }
  | { kind: 'brief'; id: string }
  | { kind: 'assign'; emp: string; steps: string[]; initial?: string }

const PRO: { id: 'image' | 'video' | 'editor' | 'service' | 'leads'; label: string }[] = [
  { id: 'image', label: 'AI 生图' }, { id: 'video', label: 'AI 生视频' }, { id: 'editor', label: '信息流剪辑' }, { id: 'service', label: '自动客服' }, { id: 'leads', label: '抖音获客' },
]
const q = new URLSearchParams(location.search)

export function OfficePage() {
  if (q.get('sheet') === 'buddy') return <div className="relative h-full min-h-[600px]"><BuddySheet /></div>
  return <Office />
}

function Office() {
  const { store, state, demo } = useOffice()
  const { go } = useNav()
  const scene = useRef<SceneHandle>(null)
  const sysReduced = usePrefersReduced()
  const [reduced, setReduced] = useState(sysReduced || q.has('noanim'))
  const [time, setTime] = useState<TimeMode>((q.get('time') as TimeMode) || 'auto')
  const [follow, setFollow] = useState(true)
  const [selected, setSelected] = useState<string | null>(null)
  const [open, setOpen] = useState<Open | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const employees = store.employees
  const task = activeTask(state)
  const src = store.src

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 3200); return () => clearTimeout(t) }, [toast])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(null); setSelected(null) } }
    addEventListener('keydown', k); return () => removeEventListener('keydown', k)
  }, [])
  // 审批处理完（自己点的或自动批准）就收起审批卡
  useEffect(() => {
    if (open?.kind === 'approval' && !pendingApprovals(state).some((a) => a.id === open.id)) setOpen(null)
  }, [state, open])
  // 截图 / 调试：?open=board|chalk|inbox|dispatch|ops:<id>|approval（第一个待批）
  const auto = useRef(q.get('open'))
  useEffect(() => {
    const o = auto.current
    if (!o) return
    if (o === 'approval') { const a = pendingApprovals(state)[0]; if (a) { setOpen({ kind: 'approval', id: a.id }); auto.current = null } return }
    if (o.startsWith('ops:')) setOpen({ kind: 'ops', id: o.slice(4) }), setSelected(o.slice(4))
    else if (o === 'brief') { const b = Object.keys(state.briefs)[0]; if (!b) return; setOpen({ kind: 'brief', id: b }) }
    else setOpen({ kind: o } as Open)
    auto.current = null
  }, [state])
  // 离线预览：?play 直接开始演示脚本
  useEffect(() => { if (q.has('play') && src.kind === 'demo' && !activeTask(store.get())) void src.createTask({ goal: q.get('goal') || '' }) }, [src, store])

  // 演示模式下给无头截图脚本留个口子（宿主模式不暴露）
  useEffect(() => {
    if (src.kind !== 'demo') return
    const w = window as unknown as { __officeUi?: unknown }
    w.__officeUi = { store, open: (o: Open | null) => setOpen(o), select: setSelected, scene: () => scene.current, setTime, setFollow }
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
      return
    }
    if (hit.startsWith('approval:')) { setOpen({ kind: 'approval', id: hit.slice(9) }); return }
    if (hit.startsWith('gallery:')) { const n = Number(hit.slice(8)); const o = s.outputs[n - 1]; if (o) setOpen({ kind: 'output', id: o.id, slot: n }); return }
    if (hit === 'inbox') { const p = pendingApprovals(s); setOpen(p.length === 1 ? { kind: 'approval', id: p[0].id } : { kind: 'inbox' }); return }
    if (hit === 'bossDesk') {
      const t = activeTask(s)
      const p = pendingApprovals(s)
      if (p.length) setOpen({ kind: 'inbox' })
      else if (t && s.briefs[t.id]) setOpen({ kind: 'brief', id: t.id })
      else setOpen({ kind: 'dispatch' })
      return
    }
    if (hit === 'board' || hit === 'chalk') { setOpen({ kind: hit }); return }
  }, [store, open])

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
      case 'chalk': return 'chalk'
      case 'output': return `gallery:${o.slot}`
      case 'inbox': return 'inbox'
      default: return 'bossDesk'
    }
  }
  const anchorKey = open ? anchorOf(open) : ''
  const getPos = useMemo(() => () => scene.current?.anchor(anchorKey) ?? null, [anchorKey])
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
    } else if (open.kind === 'chalk') {
      overlay = box('今日明细', <StatsCard state={state} employees={employees} />, 340)
    } else if (open.kind === 'inbox') {
      overlay = box('老板收件箱', <InboxList state={state} employees={employees} onOpen={(t) => setOpen(t.kind === 'approval' ? { kind: 'approval', id: t.id } : { kind: 'brief', id: t.id })} />, 320)
    } else if (open.kind === 'dispatch') {
      overlay = box('下达任务', <DispatchCard busy={task && ['draft', 'quoted', 'running', 'waiting_approval'].includes(task.status) ? task : null} onSubmit={(goal) => { src.createTask({ goal }).catch(err); setOpen(null); scene.current?.home() }} />, 360, undefined, '写一句你想要的结果，交给管家')
    } else if (open.kind === 'output') {
      const o = state.outputs.find((x) => x.id === open.id)
      if (o) overlay = box(o.name, <OutputPreview out={o} state={state} employees={employees} />, 320, 'done', '成果墙')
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

  // 审批卡打开时，那只仓仓的气泡收起（保持递纸姿势，卡片替它说话）
  const muted = open?.kind === 'approval' ? pendingApprovals(state).find((x) => x.id === open.id)?.employeeId ?? null : null
  const ui = { selected, follow, reduced, time, muted }
  const idle = !task || ['done', 'canceled', 'failed'].includes(task.status)
  return (
    <div className="relative h-full min-h-[600px] overflow-hidden rounded-[18px] border border-[var(--line)] bg-[#FAFAF8]" data-testid="office-page">
      <StudioScene ref={scene} store={store} ui={ui} onPick={pick} judge={judge} onDrop={drop} />
      <div className="pointer-events-none absolute inset-0">
        {idle && !open && <Sign getPos={() => scene.current?.anchor('bossDesk') ?? null} text={task?.status === 'done' ? '简报在老板桌上 · 点桌子查看或再下达一个任务' : '点老板桌，下达任务'} />}
        {overlay}
        {toast && <div className="absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full bg-[#0B0B0C] px-3.5 py-1.5 text-[12px] text-white shadow-[0_8px_24px_-8px_rgba(15,17,21,.35)]">{toast}</div>}
        <div onPointerDown={(e) => e.stopPropagation()} className={`pointer-events-auto absolute right-4 top-4 z-10 flex items-center gap-0.5 rounded-[14px] bg-white p-1 text-[12px] text-[#3D3F44] ${SHADOW_CARD}`}>
          <span className="px-2 text-[#A3A6AD]">专业模式</span>
          {PRO.map((p) => <button key={p.id} onClick={() => go(p.id)} className="h-7 rounded-[8px] px-2 hover:bg-[#ECEDF0]">{p.label}</button>)}
        </div>
        <ControlBar demo={demo} reduced={reduced} setReduced={setReduced} time={time} setTime={setTime} follow={follow} setFollow={setFollow} onHome={() => scene.current?.home()} onZoom={(f) => scene.current?.zoomBy(f)} />
      </div>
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
