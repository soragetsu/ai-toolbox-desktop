/**
 * 办公室浮层（成人版 / 像素版共用）：审批卡、操作窗口、白板步骤、成果预览、简报、今日明细、下达任务、派活确认、收件箱。
 * 浮层贴着场景里的物件弹出（位置由场景每帧给出），外观是 v3 白卡（shadow-raise、灰阶、状态只用小圆点），不做仪表盘。
 * 今日明细（StatsCard）和收件箱（InboxList）常驻在右侧轻数据栏（OfficeRail），跟随浅 / 深主题；场景浮层固定浅色白卡。
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import { DEMO_GOAL, type ApprovalDecision, type Employee, type InboxItem, type OfficeState, type OutputRef, type Step, type Task } from '@toolbox/office'
import { KIND_TXT, ROUTE_TXT, STEP_TXT, TASK_TXT, TONE, fmtTime, spendTxt, type Tone } from './format'
import { OutputViewer, openInFolder, openWithSystem, outputPreviewKind, outputSrc } from '../../OutputViewer'
import { formatTimecode } from '../../../lib/review'
import { ShellApprovalDetail } from '../../ShellApprovalDetail'

type Approval = Extract<InboxItem, { type: 'approval' }>
export type Pos = { x: number; y: number; r?: number } | null

// ───── 外壳：跟随场景锚点 ─────

/** 场景浮层不跟主题反色：在白卡里把 v3 变量钉成浅色，共用的 Btn / Tag 才能在栏里（跟主题）和场景里（固定浅色）都对 */
const LIGHT = { '--bg-app': '#FFFFFF', '--bg-card': '#FFFFFF', '--bg-sunken': '#F5F6F8', '--bg-hover': '#ECEDF0', '--ink': '#0B0B0C', '--ink-2': '#3D3F44', '--ink-3': '#6E7178', '--ink-4': '#A3A6AD', '--divider': '#EEEFF2', '--line-input': '#E2E3E7' } as CSSProperties

/** 贴在场景锚点旁边的白卡（v3：shadow-raise、无描边无毛玻璃）；getPos 每帧调用，返回视图坐标（相对容器）。卡和锚点之间连一根 1px 灰色指向线 */
export function Anchored({ getPos, width = 340, children, onClose, title, tone, sub, radius }: {
  getPos: () => Pos; width?: number; children: ReactNode; onClose: () => void; title: ReactNode; tone?: Tone; sub?: ReactNode; radius?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const tail = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    let raf = 0
    const GAP = 36
    const tick = () => {
      const el = ref.current, box = el?.parentElement
      const p = getPos()
      if (el && box && p) {
        const W = box.clientWidth, H = box.clientHeight, w = el.offsetWidth, h = el.offsetHeight
        // 优先放在锚点右侧（从仓仓身侧弹出）；放不下就换到左边 / 下面
        const R = p.r ?? 0
        let x = p.x + R + GAP, y = p.y - h * 0.35
        let side: 'l' | 'r' = 'l'
        if (x + w > W - 16) { x = p.x - R - GAP - w; side = 'r' }
        // 锚点在视野外（镜头带到别处）时也夹在容器里，卡片不会跑到屏幕外
        x = Math.max(16, Math.min(Math.max(16, W - w - 16), x))
        y = Math.max(16, Math.min(H - h - 72, y))
        el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
        el.style.opacity = '1'
        const t = tail.current
        if (t) {
          const ty = Math.max(20, Math.min(h - 20, p.y - y))
          const len = side === 'l' ? x - p.x - R - 4 : p.x - R - (x + w) - 4
          const show = len > 4 && Math.abs(p.y - y - ty) < 2
          t.style.display = show ? 'block' : 'none'
          t.style.top = `${ty}px`
          t.style.width = `${Math.max(0, len)}px`
          t.style.left = side === 'l' ? `${-len}px` : `${w}px`
          t.dataset.side = side
        }
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [getPos])
  const r = radius ?? (width >= 380 ? 18 : 16)
  return (
    <div ref={ref} data-testid="office-overlay" className="pointer-events-auto absolute left-0 top-0 z-20 flex max-h-[min(560px,calc(100%-90px))] flex-col bg-white opacity-0 shadow-[0_0_0_.5px_rgba(15,17,21,.08),0_2px_4px_rgba(15,17,21,.04),0_16px_36px_-12px_rgba(15,17,21,.16)]"
      style={{ ...LIGHT, width, borderRadius: r }} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div ref={tail} className="group absolute h-px bg-[#C9CBD0]" style={{ display: 'none' }}>
        <span className="absolute -top-[3.5px] h-2 w-2 rotate-45 bg-white shadow-[-0.5px_0.5px_0_rgba(15,17,21,.12)] group-data-[side=l]:-right-[3px] group-data-[side=r]:-left-[3px] group-data-[side=r]:rotate-[225deg]" />
        <span className="absolute -top-[2.5px] h-1.5 w-1.5 rounded-full bg-[#C9CBD0] group-data-[side=l]:-left-[3px] group-data-[side=r]:-right-[3px]" />
      </div>
      <div className="relative flex items-start gap-2 border-b border-[#EEEFF2] px-3.5 pb-2.5 pt-3">
        {tone && <span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: TONE[tone] }} />}
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold leading-snug text-[#0B0B0C]">{title}</div>
          {sub && <div className="mt-0.5 text-[11.5px] text-[#6E7178]">{sub}</div>}
        </div>
        <button aria-label="关闭" className="-mr-1 -mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-[8px] text-[#A3A6AD] hover:bg-[#ECEDF0] hover:text-[#3D3F44]" onClick={onClose}>✕</button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-3.5 py-3 text-[12.5px] leading-relaxed text-[#3D3F44]">{children}</div>
    </div>
  )
}

export const Btn = ({ kind = 'plain', className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'go' | 'plain' | 'bad' | 'warn' }) => (
  <button {...p} className={clsx('h-8 rounded-[10px] px-3 text-[12.5px] font-medium transition-colors disabled:opacity-40',
    (kind === 'go' || kind === 'warn') && 'bg-[var(--ink)] text-[var(--bg-app)] hover:opacity-90',
    kind === 'bad' && 'bg-transparent text-[var(--ink-3)] hover:bg-[var(--bg-sunken)] hover:text-[var(--ink-2)]',
    kind === 'plain' && 'bg-[var(--bg-sunken)] text-[var(--ink)] hover:bg-[var(--bg-hover)]', className)} />
)
/** 灰底 8px 小标签；带状态时前面加一个 6px 状态点 */
export const Tag = ({ tone, children }: { tone?: Tone | 'route'; children: ReactNode }) => (
  <span className="inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[var(--bg-sunken)] px-2 text-[11px] text-[var(--ink-2)]">
    {tone && tone !== 'route' && <i className="h-1.5 w-1.5 rounded-full" style={{ background: TONE[tone] }} />}{children}
  </span>
)
export const stepTone = (s: Step['status']): Tone => s === 'done' ? 'done' : s === 'failed' ? 'fail' : s === 'waiting_approval' ? 'wait' : s === 'running' ? 'work' : 'idle'
const who = (emps: Employee[], id: string) => emps.find((e) => e.id === id)
const Who = ({ e }: { e?: Employee }) => e ? <span className="whitespace-nowrap">{e.name}</span> : null
export const credits = (n: number) => (n > 0 ? `${n} 积分` : '积分暂不计')

// ───── 审批卡 ─────

export function ApprovalCard({ item, state, employees, onDecide, onQuote }: {
  item: Approval; state: OfficeState; employees: Employee[]
  onDecide: (d: ApprovalDecision) => void; onQuote: (accept: boolean) => void
}) {
  const task = state.tasks[item.taskId]
  const e = who(employees, item.employeeId)
  if (item.kind === 'quote' && task) {
    const q = task.quote
    return (
      <div className="space-y-3">
        <p>{e?.name ?? '经理'}把任务拆成了 {task.steps.length} 步，开工前请确认报价：</p>
        <table className="w-full text-[12px]">
          <thead><tr className="text-left text-[11px] text-[#A3A6AD]"><th className="pb-1 font-normal">步骤</th><th className="pb-1 font-normal">负责</th><th className="pb-1 font-normal">路由</th><th className="pb-1 text-right font-normal">预计</th></tr></thead>
          <tbody>
            {task.steps.map((s, i) => {
              const it = q?.items.find((x) => x.stepId === s.id) ?? s.estimate
              return (
                <tr key={s.id} className="border-t border-[#EEEFF2] align-top">
                  <td className="py-1 pr-2">{i + 1}. {s.title}{s.gate && <span className="ml-1 text-[10.5px] text-[#A36F00]">{s.gate === 'external' ? '需批·对外' : '需批'}</span>}</td>
                  <td className="py-1 pr-2"><Who e={who(employees, s.expert)} /></td>
                  <td className="py-1 pr-2 whitespace-nowrap">{ROUTE_TXT[it?.route ?? s.route]}</td>
                  <td className="py-1 text-right whitespace-nowrap text-[#6E7178]">{it ? `${it.calls} 次 · ${credits(it.credits)}` : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="rounded-[10px] bg-[#F5F6F8] px-3 py-2 text-[12px]">
          合计：<b>{credits(q?.totalCredits ?? item.credits)}</b> · 自用 API 约 {q?.ownCalls ?? 0} 次 · 云端约 {q?.cloudCalls ?? 0} 次
          <div className="mt-0.5 text-[11px] text-[#A3A6AD]">标「需批」的步骤执行到那一步时还会再问你一次。</div>
        </div>
        <div className="flex gap-2"><Btn kind="go" className="flex-1" onClick={() => onQuote(true)}>确认报价，开工</Btn><Btn kind="bad" onClick={() => onQuote(false)}>取消任务</Btn></div>
      </div>
    )
  }
  const step = task?.steps.find((s) => s.id === item.stepId)
  const meta = [item.tool, item.route && ROUTE_TXT[item.route], credits(item.credits)].filter(Boolean).join(' · ')
  return (
    <div className="space-y-2.5" data-testid="approval-card">
      <p className="text-[12px] text-[#6E7178]">{e?.name ?? '员工'} 递来一张{item.kind === 'external' ? '对外发送' : ''}申请{step ? ` · 第 ${task!.steps.indexOf(step) + 1} 步` : ''}</p>
      <ul title={item.desc} className="space-y-0.5 rounded-[10px] bg-[#F5F6F8] px-2.5 py-2 text-[12px] text-[#0B0B0C]">
        {item.items?.length
          ? item.items.map((l, i) => <li key={i} className="flex justify-between gap-2"><span className="min-w-0 truncate">{l.name}</span><span className="shrink-0 text-[#6E7178]">{credits(l.credits)}</span></li>)
          : <li className="flex justify-between gap-2"><span className="min-w-0 truncate">{step?.title ?? item.title}</span><span className="shrink-0 text-[#6E7178]">{credits(item.credits)}</span></li>}
      </ul>
      {item.shell && <ShellApprovalDetail shell={item.shell} />}
      {meta && <p className="text-[11.5px] text-[#6E7178]">{meta}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <Btn kind="go" onClick={() => onDecide('approve')}>{item.shell ? '批准这一条' : '批准'}</Btn>
        {item.batch && !item.shell && <Btn kind="plain" title="本任务里同类的申请都批准" onClick={() => onDecide('approve_same_kind')}>同类都批准</Btn>}
        <Btn kind="bad" title="拒绝后这一步会被跳过，其余步骤照常进行" onClick={() => onDecide('reject')}>拒绝</Btn>
      </div>
    </div>
  )
}

// ───── 收件箱（常驻右栏） ─────

export function InboxList({ state, employees, onOpen }: { state: OfficeState; employees: Employee[]; onOpen: (t: { kind: 'approval' | 'brief'; id: string }) => void }) {
  const pend = state.inbox.filter((i): i is Approval => i.type === 'approval' && i.state === 'pending')
  const done = state.inbox.filter((i) => !(i.type === 'approval' && i.state === 'pending')).slice(-6).reverse()
  const briefs = Object.values(state.briefs)
  const row = 'flex w-full items-center gap-2 rounded-[10px] bg-[var(--bg-card)] px-2.5 py-2 text-left text-[12.5px] text-[var(--ink)] shadow-[var(--shadow-item)] transition-colors hover:bg-[var(--bg-hover)]'
  return (
    <div className="space-y-2.5" data-testid="inbox-list">
      {!pend.length && !briefs.length && !done.length && <p className="text-[12px] text-[var(--ink-4)]">收件箱是空的。点老板桌可以下达任务。</p>}
      {!!pend.length && <div className="space-y-1.5">
        <div className="text-[11px] text-[var(--ink-4)]">待你处理</div>
        {pend.map((a) => (
          <button key={a.id} onClick={() => onOpen({ kind: 'approval', id: a.id })} className={row}>
            <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-[var(--ink)] text-[10px] font-bold text-[var(--bg-app)]">!</span>
            <span className="min-w-0 flex-1 truncate">{a.title}</span><span className="shrink-0 text-[11.5px] text-[var(--ink-3)]"><Who e={who(employees, a.employeeId)} /></span>
          </button>
        ))}
      </div>}
      {briefs.map((b) => (
        <button key={b.taskId} onClick={() => onOpen({ kind: 'brief', id: b.taskId })} className={row}>
          <i className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: TONE.done }} /><span className="min-w-0 flex-1 truncate">简报：{b.title}</span>
        </button>
      ))}
      {!!done.length && <div className="space-y-1">
        <div className="text-[11px] text-[var(--ink-4)]">已处理</div>
        {done.map((i) => (
          <div key={i.id} className="flex items-center gap-2 text-[12px] text-[var(--ink-3)]">
            <span className="min-w-0 flex-1 truncate">{i.title}</span>
            {i.type === 'approval' ? <Tag tone={i.state === 'approved' ? 'done' : 'fail'}>{i.state === 'approved' ? (i.auto ? '自动批准' : i.decision === 'approve_same_kind' ? '同类都批准' : '已批准') : '已拒绝'}</Tag> : <Tag>汇报</Tag>}
          </div>
        ))}
      </div>}
    </div>
  )
}

// ───── 操作窗口 ─────

export function OperationWindow({ id, state, employees }: { id: string; state: OfficeState; employees: Employee[] }) {
  const es = state.employees[id]
  const [follow, setFollow] = useState(true)
  const box = useRef<HTMLDivElement>(null)
  const logs = es?.logs ?? []
  useEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight }, [logs.length, follow, id])
  const steps = Object.values(state.tasks).flatMap((t) => t.steps.filter((s) => s.expert === id))
  const spent = steps.reduce((a, s) => ({ credits: a.credits + s.spent.credits, ownCalls: a.ownCalls + s.spent.ownCalls, cloudCalls: a.cloudCalls + s.spent.cloudCalls }), { credits: 0, ownCalls: 0, cloudCalls: 0 })
  const outs = state.outputs.filter((o) => o.employeeId === id)
  const cur = es?.taskId ? state.tasks[es.taskId]?.steps.find((s) => s.id === es.stepId) : null
  return (
    <div className="flex min-h-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {cur ? <Tag tone={stepTone(cur.status)}>{cur.title} · {cur.status === 'running' ? cur.note || `${Math.round(cur.progress)}%` : STEP_TXT[cur.status]}</Tag> : <Tag>{es?.status === 'idle' ? '空闲' : es?.activity || '—'}</Tag>}
        <Tag tone="route">花费：{spendTxt(spent) || '暂无'}</Tag>
        <label className="ml-auto flex cursor-pointer items-center gap-1 text-[11px] text-[#6E7178]"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-[#0B0B0C]" />跟随最新</label>
      </div>
      <div ref={box} className="max-h-[300px] min-h-[120px] space-y-1.5 overflow-y-auto rounded-[10px] bg-[#F5F6F8] px-3 py-2 font-mono text-[11.5px] leading-[1.55] text-[#3D3F44]" onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight > 24) setFollow(false) }}>
        {!logs.length && <div className="text-[#A3A6AD]">还没有记录。分到活之后，这里按时间显示思考、工具调用、中间产物和花费。</div>}
        {logs.map((l, i) => (
          <div key={i} className="flex gap-2">
            <span className="w-[52px] shrink-0 text-[#A3A6AD]">{l.at > 1e11 ? fmtTime(l.at) : ''}</span>
            <span className="shrink-0" style={{ color: l.kind === 'error' ? '#D9473B' : l.kind === 'approval' ? '#A36F00' : l.kind === 'spend' ? '#3B82F6' : l.kind === 'output' ? '#1E8A5C' : '#6E7178' }}>[{KIND_TXT[l.kind]}]</span>
            <span className="min-w-0 break-words">{l.text}{l.route && <span className="text-[#A3A6AD]"> · {ROUTE_TXT[l.route]}</span>}{l.detail && <span className="block text-[#6E7178]">{l.detail}</span>}</span>
          </div>
        ))}
      </div>
      {!!outs.length && <div className="flex flex-wrap gap-1.5 text-[11.5px]"><span className="text-[#A3A6AD]">中间产物：</span>{outs.map((o) => <Tag key={o.id} tone="done">{o.name}</Tag>)}</div>}
      <div className="text-[11px] text-[#A3A6AD]">会话 {es?.sessionId}</div>
    </div>
  )
}

// ───── 白板：步骤列表 ─────

export function TaskBoard({ task, employees, onResume, onCancel }: { task: Task | null; employees: Employee[]; onResume: () => void; onCancel: () => void }) {
  if (!task) return <p className="text-[#A3A6AD]">还没有任务。点老板桌下达一个，经理会在白板上拆解步骤。</p>
  const live = task.status === 'running' || task.status === 'waiting_approval'
  return (
    <div className="space-y-3">
      <p className="text-[#6E7178]">{task.goal}</p>
      <table className="w-full text-[12px]">
        <thead><tr className="text-left text-[11px] text-[#A3A6AD]"><th className="pb-1 font-normal">步骤</th><th className="pb-1 font-normal">负责</th><th className="pb-1 font-normal">状态</th><th className="pb-1 text-right font-normal">报价 / 实际</th></tr></thead>
        <tbody>
          {task.steps.map((s, i) => {
            const est = task.quote?.items.find((x) => x.stepId === s.id) ?? s.estimate
            const act = s.spent.ownCalls + s.spent.cloudCalls
            return (
              <tr key={s.id} className="border-t border-[#EEEFF2] align-top">
                <td className="py-1 pr-2">{i + 1}. {s.title}{s.error && <div className="text-[11px] text-[#c5433a]">{s.error}</div>}</td>
                <td className="py-1 pr-2"><Who e={who(employees, s.expert)} /></td>
                <td className="py-1 pr-2 whitespace-nowrap"><Tag tone={stepTone(s.status)}>{s.status === 'running' ? s.note || `${Math.round(s.progress)}%` : STEP_TXT[s.status]}</Tag>{s.retries > 0 && <span className="ml-1 text-[10.5px] text-[#c5433a]">重试 {s.retries}</span>}</td>
                <td className="py-1 text-right whitespace-nowrap text-[#6E7178]">{est ? `${est.calls} 次` : '—'} / {act} 次</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="flex items-center gap-2 text-[12px]">
        <span className="text-[#6E7178]">合计：{spendTxt(task.spent) || '还没有花费'}</span>
        <span className="ml-auto" />
        {task.status === 'failed' && <Btn kind="warn" onClick={onResume}>从失败步骤继续</Btn>}
        {live && <Btn kind="bad" onClick={onCancel}>取消任务</Btn>}
      </div>
    </div>
  )
}

// ───── 今日明细（常驻右栏；小黑板点开也到这里） ─────

/** 今日积分只显示已用、不设上限（UI-REVAMP §8）；P1 积分恒为 0 时写「暂不计」，只记调用次数，不伪造扣费 */
export function StatsCard({ state, employees }: { state: OfficeState; employees: Employee[] }) {
  const [more, setMore] = useState(false)
  const rows = employees.map((e) => {
    const steps = Object.values(state.tasks).flatMap((t) => t.steps.filter((s) => s.expert === e.id))
    return { e, own: steps.reduce((a, s) => a + s.spent.ownCalls, 0), cloud: steps.reduce((a, s) => a + s.spent.cloudCalls, 0), credits: steps.reduce((a, s) => a + s.spent.credits, 0), outs: state.outputs.filter((o) => o.employeeId === e.id).length }
  }).filter((r) => r.own + r.cloud + r.outs > 0)
  const t = state.today
  const calls = [t.ownCalls && `自用 API ${t.ownCalls} 次`, t.cloudCalls && `云端 ${t.cloudCalls} 次`].filter(Boolean).join(' · ')
  return (
    <div data-testid="stats-card">
      <div className="text-[12px] text-[var(--ink-3)]">今日积分</div>
      <div className="mt-1 flex items-baseline gap-1.5">
        {t.credits > 0
          ? <><span className="text-[26px] font-semibold leading-none tracking-[-.02em] text-[var(--ink)] tabular-nums">{t.credits}</span><span className="text-[12px] text-[var(--ink-3)]">已用 · 不设上限</span></>
          : <><span className="text-[20px] font-semibold leading-none text-[var(--ink)]">暂不计</span><span className="text-[12px] text-[var(--ink-3)]">P1 只记次数</span></>}
      </div>
      <div className="mt-2 text-[12px] text-[var(--ink-2)]">{calls || '今天还没有调用'}{t.outputs > 0 && ` · 产出 ${t.outputs} 件`}</div>
      {!!rows.length && <button onClick={() => setMore(!more)} aria-expanded={more} className="mt-2 text-[11.5px] text-[var(--ink-3)] hover:text-[var(--ink)]">{more ? '收起明细' : '按员工明细'}</button>}
      {more && !!rows.length && (
        <table className="mt-1.5 w-full text-[11.5px] text-[var(--ink-2)]">
          <thead><tr className="text-left text-[11px] text-[var(--ink-4)]"><th className="pb-1 font-normal">员工</th><th className="pb-1 text-right font-normal">自用</th><th className="pb-1 text-right font-normal">云端</th><th className="pb-1 text-right font-normal">产出</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.e.id} className="border-t border-[var(--divider)]"><td className="py-1"><Who e={r.e} /></td><td className="py-1 text-right tabular-nums">{r.own}</td><td className="py-1 text-right tabular-nums">{r.cloud}</td><td className="py-1 text-right tabular-nums">{r.outs}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  )
}

// ───── 成果预览 ─────

const KIND_LABEL: Record<OutputRef['kind'], string> = { text: '文本', image: '图片', video: '视频', audio: '音频', card: '卡片', file: '文件' }
export function OutputPreview({ out, state, employees }: { out: OutputRef; state: OfficeState; employees: Employee[] }) {
  const task = state.tasks[out.taskId]
  const step = task?.steps.find((s) => s.id === out.stepId)
  const [viewer, setViewer] = useState(false)
  const kind = outputPreviewKind(out)
  const media = kind === 'image' || kind === 'video'
  // other 也开窗（窗内说明 + 两个按钮），不再直接跳资源管理器
  const open = () => setViewer(true)
  const comments = [...(task?.comments ?? [])].sort((a, b) => a.atMs - b.atMs)
  const latest = comments[comments.length - 1]
  return (
    <div className="space-y-2.5">
      <button type="button" onClick={open} title="点击预览" data-testid="wall-output-open"
        className="group relative grid aspect-[16/10] w-full place-items-center overflow-hidden rounded-[12px] bg-gradient-to-br from-[#F5F6F8] to-[#E6E7EA] text-[12px] tracking-wide text-[#A3A6AD] transition hover:shadow-[0_0_0_1.5px_#A3A6AD]">
        {out.kind === 'image' && out.ref
          ? <img src={outputSrc(out.ref)} alt={out.name} className="h-full w-full object-cover" />
          : <span className="flex flex-col items-center gap-1">
              <span>{KIND_LABEL[out.kind]}</span>
              <span className="text-[11px] opacity-0 transition-opacity group-hover:opacity-100">点击预览</span>
            </span>}
      </button>
      {out.preview && <p className="whitespace-pre-wrap rounded-[10px] bg-[#F5F6F8] px-3 py-2 text-[12px]">{out.preview}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <Btn kind="go" onClick={open} data-testid="wall-output-preview">{media ? '播放 / 查看' : kind === 'other' ? '查看详情' : '预览内容'}</Btn>
        {out.ref && !media && <Btn onClick={() => openWithSystem(out)}>用默认应用打开</Btn>}
        {out.ref && <Btn onClick={() => openInFolder(out)}>在文件夹中显示</Btn>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[#6E7178]">
        来自 {step ? `第 ${task!.steps.indexOf(step) + 1} 步「${step.title}」` : '—'} · <Who e={who(employees, out.employeeId)} /> · {fmtTime(out.at)}
        {latest && (
          <span data-testid="wall-comment-count" title={`最新评论 ${formatTimecode(latest.atMs)} ${latest.text}`}>
            · 评论 {comments.length}
          </span>
        )}
      </div>
      <p className="break-all text-[11px] text-[#A3A6AD]">{out.ref ? `文件：${out.ref}` : '演示数据：占位预览，真实成果在素材库里。'}</p>
      <OutputViewer output={viewer ? out : null} onClose={() => setViewer(false)} />
    </div>
  )
}

// ───── 简报 ─────

export function BriefCard({ state, taskId, employees }: { state: OfficeState; taskId: string; employees: Employee[] }) {
  const b = state.briefs[taskId]
  if (!b) return <p className="text-[#A3A6AD]">简报还没写好。</p>
  const min = Math.max(1, Math.round(b.elapsedMs / 60000))
  return (
    <div className="space-y-3">
      <ul className="list-disc space-y-1 pl-4">{b.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      {!!b.todo.length && <div className="rounded-[10px] bg-[#F5F6F8] px-3 py-2"><div className="mb-1 text-[11px] font-medium text-[#0B0B0C]">需要你来做</div><ul className="list-disc space-y-0.5 pl-4">{b.todo.map((l, i) => <li key={i}>{l}</li>)}</ul></div>}
      <div className="flex flex-wrap gap-1.5">
        <Tag tone="route">积分：报价 {b.quoteCredits} · 实际 {b.credits}</Tag><Tag tone="route">自用 API {b.ownCalls} 次</Tag>{b.cloudCalls > 0 && <Tag tone="route">云端 {b.cloudCalls} 次</Tag>}<Tag tone="route">用时约 {min} 分钟</Tag>
      </div>
      {!!b.outputs.length && <div className="flex flex-wrap gap-1.5 text-[12px]"><span className="text-[#A3A6AD]">成果：</span>{b.outputs.map((o) => <span key={o.id} className="inline-flex items-center gap-1"><Tag tone="done">{o.name}</Tag><span className="text-[10.5px] text-[#A3A6AD]"><Who e={who(employees, o.employeeId)} /></span></span>)}</div>}
    </div>
  )
}

// ───── 下达任务 ─────

export function DispatchCard({ busy, onSubmit }: { busy: Task | null; onSubmit: (goal: string) => void }) {
  const [goal, setGoal] = useState(DEMO_GOAL)
  return (
    <form className="space-y-2.5" onSubmit={(e) => { e.preventDefault(); if (goal.trim()) onSubmit(goal.trim()) }}>
      <textarea autoFocus value={goal} onChange={(e) => setGoal(e.target.value)} rows={4} className="w-full resize-none rounded-[10px] border border-[#E4E5E9] bg-white px-3 py-2 text-[12.5px] leading-relaxed outline-none focus:border-[#A3A6AD]" />
      {busy && <p className="text-[11.5px] text-[#A36F00]">「{busy.title}」还在{TASK_TXT[busy.status]}，下达新任务会让大家先放下手上的活。</p>}
      <div className="flex items-center gap-2"><span className="text-[11px] text-[#A3A6AD]">管家会先拆解并报价，你确认后才开工。</span><Btn kind="go" className="ml-auto" type="submit">下达</Btn></div>
    </form>
  )
}

// ───── 拖拽派活确认 ─────

export function AssignCard({ emp, task, steps, initial, employees, onConfirm, onCancel, unsupported }: {
  emp: Employee; task: Task; steps: Step[]; initial?: string; employees: Employee[]
  onConfirm: (stepId: string) => void; onCancel: () => void; unsupported: boolean
}) {
  const [sid, setSid] = useState(initial ?? steps[0]?.id)
  const step = steps.find((s) => s.id === sid)
  const est = step && (task.quote?.items.find((x) => x.stepId === step.id) ?? step.estimate)
  return (
    <div className="space-y-3">
      {steps.length > 1 ? (
        <label className="block"><span className="text-[11px] text-[#A3A6AD]">派给 {emp.name} 做哪一步</span>
          <select value={sid} onChange={(e) => setSid(e.target.value)} className="mt-1 h-8 w-full rounded-[10px] border border-[#E4E5E9] bg-white px-2 text-[12.5px]">
            {steps.map((s) => <option key={s.id} value={s.id}>{task.steps.indexOf(s) + 1}. {s.title}（原：{who(employees, s.expert)?.name}）</option>)}
          </select>
        </label>
      ) : step && <p>把第 {task.steps.indexOf(step) + 1} 步「{step.title}」从 <Who e={who(employees, step.expert)} /> 改派给 <Who e={emp} />？</p>}
      {step && <div className="rounded-[10px] bg-[#F5F6F8] px-3 py-2 text-[12px]">
        报价不变：{est ? `${ROUTE_TXT[est.route]} · 约 ${est.calls} 次 · ${credits(est.credits)}` : ROUTE_TXT[step.route]}
        {step.gate && <div className="text-[#A36F00]">这一步执行时仍要你审批（{step.gate === 'external' ? '对外发送' : '计费工具'}）。</div>}
        <div className="text-[11px] text-[#A3A6AD]">改派不绕过报价和审批，只换人。</div>
      </div>}
      {unsupported && <p className="text-[11.5px] text-[#c5433a]">当前宿主还不支持改派（缺 assignStep），只能在演示模式里试。</p>}
      <div className="flex gap-2"><Btn kind="go" className="flex-1" disabled={!step || unsupported} onClick={() => step && onConfirm(step.id)}>确认派活</Btn><Btn onClick={onCancel}>算了</Btn></div>
    </div>
  )
}
