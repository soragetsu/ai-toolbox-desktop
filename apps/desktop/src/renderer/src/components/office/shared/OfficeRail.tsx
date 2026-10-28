/**
 * 办公室右侧轻数据栏（UI-REVAMP §4.3）：钱、量、任务清单三块 + 收件箱，是场景的索引，不是仪表盘。
 * 「概览」页签：今日积分（StatsCard）、进行中 / 待批 / 完成、任务清单（点任务进入任务聚焦）、收件箱（InboxList）。
 * 「成员」页签（?tab=team）：仓仓团队 + 自建员工（office:saveEmployee / deleteEmployee，保存后可 @ 派工）。
 * 栏跟随浅 / 深主题（外框），场景本身不反色。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { ArrowLeft, ChevronsLeft, ChevronsRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { isCustomEmployee, pendingApprovals, type Employee, type OfficeState, type Task } from '@toolbox/office'
import { InboxList, StatsCard, Btn, Tag, credits, stepTone } from './overlays'
import { ShellPromptCard } from '../../assistant/ShellPromptCard'
import { NO_CHAT_HINT } from '../../../lib/office-focus'
import { STEP_TXT, TASK_TXT, TONE, spendTxt, type Tone } from './format'

export type RailTab = 'overview' | 'team'
export type RailSection = 'stats' | 'inbox' | 'tasks'
export const RAIL_W = 260
export const RAIL_MIN = 40

const LIVE = new Set(['draft', 'quoted', 'running', 'waiting_approval'])
const taskTone = (t: Task): Tone => t.status === 'done' ? 'done' : t.status === 'failed' ? 'fail' : t.status === 'waiting_approval' || t.status === 'quoted' ? 'wait' : t.status === 'running' || t.status === 'draft' ? 'work' : 'idle'
const Dot = ({ tone }: { tone: Tone }) => <i className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: TONE[tone] }} />
const Bang = ({ n }: { n?: number }) => <span className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-[var(--ink)] px-1 text-[10px] font-bold leading-none text-[var(--bg-app)]">{n && n > 1 ? n : '!'}</span>
const Section = ({ title, extra, children, id, flash }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; id: RailSection; flash?: boolean }) => (
  <section data-rail-section={id} className={clsx('rounded-[16px] px-0.5 transition-[background-color,box-shadow] duration-500', flash && 'bg-[var(--bg-hover)] shadow-[0_0_0_6px_var(--bg-hover)]')}>
    {title && <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-[var(--ink)]">{title}<span className="ml-auto text-[11.5px] font-normal text-[var(--ink-3)]">{extra}</span></div>}
    {children}
  </section>
)
const Card = ({ children, className }: { children: ReactNode; className?: string }) => <div className={clsx('rounded-[16px] bg-[var(--bg-card)] p-3.5 shadow-[var(--shadow-card)]', className)}>{children}</div>

export interface RailActions {
  openApproval(id: string): void
  openBrief(taskId: string): void
  openOutput(id: string): void
  /** 镜头飞到员工身边并选中 */
  flyTo(empId: string): void
  openOps(empId: string): void
  cancelTask(id: string): void
  resumeTask(id: string): void
  dispatch(): void
  /** 创建该任务的会话 id；没有 = 办公室直接下达的 */
  chatFor(taskId: string): string | undefined
  openChat(chatId: string): void
  /** 回到创建这条任务的对话；没有链接会话时新开一条并预填任务目标 */
  openChatFor(task: Task): void
  editEmployee(draft: Partial<Employee>): void
}

export function OfficeRail({ state, employees, open, setOpen, tab, setTab, focus, setFocus, flash, onDeleteEmployee, act }: {
  state: OfficeState; employees: Employee[]
  open: boolean; setOpen(v: boolean): void
  tab: RailTab; setTab(t: RailTab): void
  focus: string | null; setFocus(id: string | null): void
  /** 要滚动到并闪一下的分区（?open=inbox / 点小黑板等映射过来） */
  flash: { section: RailSection; n: number } | null
  onDeleteEmployee(id: string): Promise<void>
  act: RailActions
}) {
  const pend = pendingApprovals(state)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!flash || !open) return
    const el = body.current?.querySelector(`[data-rail-section=${flash.section}]`)
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [flash, open, tab, focus])

  if (!open) {
    return (
      <aside data-testid="office-rail" data-state="closed" className="flex shrink-0 flex-col items-center gap-2 border-l border-[var(--divider)] bg-[var(--bg-sidebar)] py-3" style={{ width: RAIL_MIN }}>
        <button title="展开数据栏" aria-label="展开数据栏" onClick={() => setOpen(true)} className="grid h-7 w-7 place-items-center rounded-[8px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"><ChevronsLeft size={15} /></button>
        {!!pend.length && <button title={`${pend.length} 项待批`} aria-label={`${pend.length} 项待批`} onClick={() => { setOpen(true); setTab('overview'); if (pend.length === 1) act.openApproval(pend[0].id) }} className="grid place-items-center gap-1 rounded-[10px] px-1 py-1.5 hover:bg-[var(--bg-hover)]">
          <Bang n={pend.length} /><span className="text-[10.5px] leading-tight text-[var(--ink-3)] [writing-mode:vertical-rl]">待批</span>
        </button>}
      </aside>
    )
  }
  const focused = focus ? state.tasks[focus] ?? null : null
  return (
    <aside data-testid="office-rail" data-state="open" onPointerDown={(e) => e.stopPropagation()} className="flex shrink-0 flex-col border-l border-[var(--divider)] bg-[var(--bg-sidebar)]" style={{ width: RAIL_W }}>
      <div className="flex items-center gap-1 px-3 pb-2 pt-3">
        <div role="tablist" className="flex gap-0.5 rounded-[10px] bg-[var(--bg-hover)] p-0.5 text-[12px]">
          {([['overview', '概览'], ['team', '成员']] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={clsx('h-6 rounded-[8px] px-2.5 transition-colors', tab === k ? 'bg-[var(--bg-card)] font-medium text-[var(--ink)] shadow-[var(--shadow-item)]' : 'text-[var(--ink-3)] hover:text-[var(--ink)]')}>{l}</button>
          ))}
        </div>
        <button title="收起数据栏" aria-label="收起数据栏" onClick={() => setOpen(false)} className="ml-auto grid h-7 w-7 place-items-center rounded-[8px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"><ChevronsRight size={15} /></button>
      </div>
      <div ref={body} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-4 pt-1">
        {tab === 'team'
          ? <Team state={state} employees={employees} onDelete={onDeleteEmployee} act={act} />
          : focused
            ? <Focus task={focused} state={state} employees={employees} onBack={() => setFocus(null)} act={act} />
            : <Overview state={state} employees={employees} flash={flash} setFocus={setFocus} act={act} />}
      </div>
    </aside>
  )
}

// ───── 概览 ─────

function Overview({ state, employees, flash, setFocus, act }: { state: OfficeState; employees: Employee[]; flash: { section: RailSection; n: number } | null; setFocus(id: string): void; act: RailActions }) {
  const [lit, setLit] = useState<RailSection | null>(null)
  useEffect(() => { if (!flash) return; setLit(flash.section); const t = setTimeout(() => setLit(null), 1400); return () => clearTimeout(t) }, [flash])
  const tasks = Object.values(state.tasks).sort((a, b) => b.createdAt - a.createdAt)
  const steps = tasks.flatMap((t) => t.steps)
  const pend = pendingApprovals(state)
  const counts: [string, number][] = [['进行中', steps.filter((s) => s.status === 'running').length], ['待批', pend.length], ['完成', steps.filter((s) => s.status === 'done').length]]
  const name = (id: string) => employees.find((e) => e.id === id)?.name ?? id
  return (
    <>
      <Section id="stats" flash={lit === 'stats'}>
        <Card><StatsCard state={state} employees={employees} /></Card>
      </Section>
      <div className="grid grid-cols-3 gap-1.5" data-testid="rail-counts">
        {counts.map(([k, v]) => <div key={k} className="rounded-[12px] bg-[var(--bg-card)] px-2 py-1.5 text-center shadow-[var(--shadow-item)]"><div className="text-[15px] font-semibold tabular-nums text-[var(--ink)]">{v}</div><div className="text-[11px] text-[var(--ink-3)]">{k}</div></div>)}
      </div>
      <Section id="tasks" title="任务" extra={<button onClick={act.dispatch} className="hover:text-[var(--ink)]">下达任务</button>} flash={lit === 'tasks'}>
        {!tasks.length && <p className="text-[12px] text-[var(--ink-4)]">还没有任务。点老板桌或「下达任务」交给管家。</p>}
        <div className="space-y-1">
          {tasks.map((t) => {
            const done = t.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
            const cur = t.steps.find((s) => s.status === 'waiting_approval') ?? t.steps.find((s) => s.status === 'running')
            const wait = pend.filter((a) => a.taskId === t.id)
            return (
              <button key={t.id} data-testid="rail-task" onClick={() => { setFocus(t.id); act.flyTo(cur?.expert ?? t.owner) }}
                className="flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left text-[12.5px] text-[var(--ink)] transition-colors hover:bg-[var(--bg-hover)]">
                {wait.length ? <Bang n={wait.length} /> : <span className="grid w-4 shrink-0 place-items-center"><Dot tone={taskTone(t)} /></span>}
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
                <span className="shrink-0 text-[11.5px] text-[var(--ink-3)]">{LIVE.has(t.status) ? `${cur ? name(cur.expert) + ' ' : ''}${done}/${t.steps.length}` : TASK_TXT[t.status]}</span>
              </button>
            )
          })}
        </div>
      </Section>
      <Section id="inbox" title="收件箱" extra={pend.length ? `${pend.length} 项待批` : undefined} flash={lit === 'inbox'}>
        <InboxList state={state} employees={employees} onOpen={(t) => (t.kind === 'approval' ? act.openApproval(t.id) : act.openBrief(t.id))} />
      </Section>
    </>
  )
}

// ───── 任务聚焦：步骤 / 审批 / 产出 ─────

function Focus({ task, state, employees, onBack, act }: { task: Task; state: OfficeState; employees: Employee[]; onBack(): void; act: RailActions }) {
  const pend = pendingApprovals(state).filter((a) => a.taskId === task.id)
  const outs = state.outputs.filter((o) => o.taskId === task.id)
  const expired = task.outputs.length > outs.length
  const name = (id: string) => employees.find((e) => e.id === id)?.name ?? id
  const quoteTotal = task.quote?.totalCredits ?? 0
  const live = task.status === 'running' || task.status === 'waiting_approval'
  const chatId = act.chatFor(task.id)
  const [outsOpen, setOutsOpen] = useState(false)
  return (
    <div className="space-y-4" data-testid="rail-focus" data-task={task.id}>
      <div>
        <button onClick={onBack} className="-ml-1 mb-1.5 flex h-6 items-center gap-1 rounded-[8px] px-1 text-[11.5px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"><ArrowLeft size={13} />全部任务</button>
        <div className="text-[14px] font-semibold leading-snug text-[var(--ink)]">{task.title}</div>
        <div className="mt-1.5 flex flex-wrap gap-1.5"><Tag tone={taskTone(task)}>{TASK_TXT[task.status]}</Tag><Tag tone="route">{quoteTotal > 0 ? `约 ${quoteTotal} 积分` : '积分暂不计'}</Tag></div>
        {spendTxt(task.spent) && <div className="mt-1.5 text-[11.5px] text-[var(--ink-3)]">已花：{spendTxt(task.spent)}</div>}
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Btn title={chatId ? '回到创建这条任务的对话' : '没有链接会话，将新开一条并填好任务目标'} onClick={() => act.openChatFor(task)} data-testid="rail-back-to-chat">回到对话</Btn>
          {state.briefs[task.id] && <Btn onClick={() => act.openBrief(task.id)}>看简报</Btn>}
        </div>
      </div>
      {!!pend.length && (
        <Card className="!p-3 ring-1 ring-[var(--ink)]">
          <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ink)]"><Dot tone="wait" />等你确认 {pend.length} 项</div>
          <div className="space-y-1">
            {pend.map((a) => (
              <button key={a.id} data-testid="rail-approval" onClick={() => act.openApproval(a.id)} className="flex w-full items-center gap-2 rounded-[8px] px-1 py-1 text-left text-[12px] text-[var(--ink)] hover:bg-[var(--bg-hover)]">
                <span className="min-w-0 flex-1 truncate">{a.kind === 'quote' ? '确认报价' : a.title}</span>
                <span className="shrink-0 text-[11.5px] text-[var(--ink-3)]">{a.kind === 'quote' ? (quoteTotal > 0 ? `约 ${quoteTotal}` : '暂不计') : credits(a.credits).replace(' 积分', '')}</span>
              </button>
            ))}
          </div>
          <Btn kind="go" className="mt-2 w-full" onClick={() => act.openApproval(pend[0].id)}>去处理</Btn>
        </Card>
      )}
      {state.shellPrompts?.[task.id] && <ShellPromptCard prompt={state.shellPrompts[task.id]} employeeName={name(state.shellPrompts[task.id].employeeId)} />}
      <Section id="tasks" title="步骤" extra={`${task.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length} / ${task.steps.length}`}>
        <ol className="relative space-y-0.5" data-testid="rail-steps">
          {task.steps.map((s, i) => {
            const est = task.quote?.items.find((x) => x.stepId === s.id) ?? s.estimate
            const tone = stepTone(s.status)
            return (
              <li key={s.id}>
                <button onClick={() => act.flyTo(s.expert)} title={`看${name(s.expert)}`} className="flex w-full gap-2.5 rounded-[10px] px-1.5 py-1.5 text-left hover:bg-[var(--bg-hover)]">
                  <span className={clsx('mt-[1px] grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full text-[10px] tabular-nums',
                    s.status === 'done' ? 'bg-[var(--ink)] text-[var(--bg-app)]' : 'border border-[var(--line-input)] text-[var(--ink-3)]')} style={tone === 'work' || tone === 'wait' || tone === 'fail' ? { borderColor: TONE[tone], color: TONE[tone] } : undefined}>{s.status === 'done' ? '✓' : i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className={clsx('block truncate text-[12.5px]', s.status === 'pending' || s.status === 'skipped' || s.status === 'canceled' ? 'text-[var(--ink-3)]' : 'text-[var(--ink)]')}>{s.title}</span>
                    <span className="block truncate text-[11px] text-[var(--ink-3)]">{name(s.expert)} · {s.status === 'running' ? s.note || `${Math.round(s.progress)}%` : s.status === 'waiting_approval' ? '等你确认' : STEP_TXT[s.status]}</span>
                    {s.status === 'running' && <span className="mt-1 block h-[3px] w-full overflow-hidden rounded-full bg-[var(--bg-hover)]"><span className="block h-full rounded-full bg-[var(--ink)]" style={{ width: `${Math.max(4, Math.min(100, s.progress))}%` }} /></span>}
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-[var(--ink-4)]">{est ? (est.credits > 0 ? `约 ${est.credits}` : `${est.calls} 次`) : ''}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </Section>
      <Section id="stats" title="产出" extra={<button onClick={() => setOutsOpen((v) => !v)} className="hover:text-[var(--ink)]" data-testid="rail-outputs-toggle">{outs.length ? `${outs.length} 条 · ${outsOpen ? '收起' : '展开'}` : '—'}</button>}>
        {!outs.length ? <p className="text-[12px] text-[var(--ink-4)]">{expired ? '产出记录已过期，旧版本未保存完整产出信息。' : '还没有产出，做完的会挂上成果墙。'}</p> : !outsOpen ? null : (
          <div className="grid grid-cols-2 gap-1.5" data-testid="rail-outputs">
            {outs.map((o) => (
              <button key={o.id} onClick={() => act.openOutput(o.id)} title={o.name} className="rounded-[12px] bg-[var(--bg-card)] p-1.5 text-left shadow-[var(--shadow-item)] hover:shadow-[var(--shadow-card)]">
                <span className="grid aspect-[4/3] place-items-center rounded-[8px] bg-[var(--bg-sunken)] text-[10.5px] text-[var(--ink-4)]">{o.kind === 'video' ? '视频' : o.kind === 'image' ? '图片' : o.kind === 'text' ? '文本' : '文件'}</span>
                <span className="mt-1 block truncate text-[11px] text-[var(--ink-2)]">{o.name}</span>
              </button>
            ))}
          </div>
        )}
        {expired && !!outs.length && <p className="mt-2 text-[12px] text-[var(--ink-4)]">部分产出记录已过期，旧版本未保存完整产出信息。</p>}
      </Section>
      <div className="flex flex-wrap gap-1.5">
        {/* 回到对话已移到标题下方 */}
        {state.briefs[task.id] && <Btn onClick={() => act.openBrief(task.id)}>看简报</Btn>}
        {task.status === 'failed' && <Btn kind="warn" onClick={() => act.resumeTask(task.id)}>从失败步骤继续</Btn>}
        {live && <Btn kind="bad" onClick={() => act.cancelTask(task.id)}>取消任务</Btn>}
      </div>
    </div>
  )
}

// ───── 成员：仓仓团队 + 自建角色 ─────

function Team({ state, employees, onDelete, act }: { state: OfficeState; employees: Employee[]; onDelete(id: string): Promise<void>; act: RailActions }) {
  const [confirm, setConfirm] = useState<string | null>(null)
  const custom = employees.filter(isCustomEmployee)
  const builtins = employees.filter((e) => !isCustomEmployee(e))
  return (
    <>
      <Section id="tasks" title="仓仓团队" extra={`${builtins.length} 位`}>
        <div className="space-y-1" data-testid="team-list">
          {builtins.map((e) => {
            const es = state.employees[e.id]
            const wait = pendingApprovals(state).some((a) => a.employeeId === e.id)
            const tone: Tone = wait ? 'wait' : es?.status === 'working' || es?.status === 'handoff' ? 'work' : es?.status === 'celebrate' ? 'done' : 'idle'
            return (
              <button key={e.id} onClick={() => { act.flyTo(e.id); act.openOps(e.id) }} className="flex w-full items-center gap-2.5 rounded-[12px] bg-[var(--bg-card)] px-2.5 py-2 text-left shadow-[var(--shadow-item)] hover:bg-[var(--bg-hover)]">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#141414] text-[11px] font-medium text-white">{e.name.slice(0, 1)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium text-[var(--ink)]">{e.name}</span>
                  <span className="block truncate text-[11px] text-[var(--ink-3)]">{e.role}</span>
                </span>
                <span className="flex max-w-[84px] shrink-0 items-center gap-1 text-[11px] text-[var(--ink-3)]"><Dot tone={tone} /><span className="truncate">{wait ? '等审批' : tone === 'work' ? '工作中' : tone === 'done' ? '交付' : '空闲'}</span></span>
              </button>
            )
          })}
        </div>
      </Section>
      <Section id="inbox" title="自建员工" extra={<button onClick={() => act.editEmployee({})} className="inline-flex items-center gap-0.5 hover:text-[var(--ink)]" data-testid="employee-new"><Plus size={12} />新员工</button>}>
        {!custom.length ? (
          <p className="text-[12px] text-[var(--ink-4)]">还没有自建员工。新建一个，在对话里 @ 它就能干活。</p>
        ) : (
          <div className="space-y-1" data-testid="custom-employees">
            {custom.map((x) => (
              <div key={x.id} data-testid="custom-employee" className="group flex items-center gap-2.5 rounded-[12px] bg-[var(--bg-card)] px-2.5 py-2 shadow-[var(--shadow-item)]">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[11px] font-medium text-white" style={{ background: x.color }}>{x.name.slice(0, 1)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium text-[var(--ink)]">{x.name}</span>
                  <span className="block truncate text-[11px] text-[var(--ink-3)]">{x.role}</span>
                </span>
                {confirm === x.id ? (
                  <span className="flex shrink-0 gap-1">
                    <button onClick={() => { setConfirm(null); void onDelete(x.id) }} className="h-6 rounded-[8px] bg-[var(--ink)] px-2 text-[11px] text-[var(--bg-app)]">删除</button>
                    <button onClick={() => setConfirm(null)} className="h-6 rounded-[8px] px-1.5 text-[11px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)]">算了</button>
                  </span>
                ) : (
                  <span className="flex shrink-0 gap-0.5">
                    <button title="编辑" aria-label={`编辑${x.name}`} onClick={() => act.editEmployee(x)} className="grid h-6 w-6 place-items-center rounded-[8px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"><Pencil size={12} /></button>
                    <button title="删除" aria-label={`删除${x.name}`} onClick={() => setConfirm(x.id)} className="grid h-6 w-6 place-items-center rounded-[8px] text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"><Trash2 size={12} /></button>
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--ink-4)]">自建员工会按顺序获得工位，保存后立刻可在对话里 @ 点名并派工。</p>
      </Section>
    </>
  )
}
