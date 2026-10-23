/**
 * 办公室浮层（成人版 / 像素版共用）：审批卡、操作窗口、白板步骤、成果预览、简报、今日明细、下达任务、派活确认、收件箱。
 * 浮层贴着场景里的物件弹出（位置由场景每帧给出），外观做成纸面 / 便签材质，不做仪表盘。
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { DEMO_GOAL, type ApprovalDecision, type Employee, type InboxItem, type OfficeState, type OutputRef, type Step, type Task } from '@toolbox/office'
import { KIND_TXT, ROUTE_TXT, STEP_TXT, TASK_TXT, TONE, fmtTime, spendTxt, type Tone } from './format'

type Approval = Extract<InboxItem, { type: 'approval' }>
export type Pos = { x: number; y: number } | null

// ───── 外壳：跟随场景锚点 ─────

/** 贴在场景锚点旁边的纸面卡片；getPos 每帧调用，返回视图坐标（相对容器） */
export function Anchored({ getPos, width = 340, children, onClose, title, tone, sub }: {
  getPos: () => Pos; width?: number; children: ReactNode; onClose: () => void; title: ReactNode; tone?: Tone; sub?: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const tail = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    let raf = 0
    const tick = () => {
      const el = ref.current, box = el?.parentElement
      const p = getPos()
      if (el && box && p) {
        const W = box.clientWidth, H = box.clientHeight, w = el.offsetWidth, h = el.offsetHeight
        // 优先放在锚点右上；放不下就换到左边 / 下面
        let x = p.x + 26, y = p.y - h * 0.55
        let side: 'l' | 'r' = 'l'
        if (x + w > W - 12) { x = p.x - 26 - w; side = 'r' }
        if (x < 12) x = Math.max(12, Math.min(W - w - 12, p.x - w / 2))
        y = Math.max(12, Math.min(H - h - 64, y))
        el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
        el.style.opacity = '1'
        if (tail.current) {
          const ty = Math.max(18, Math.min(h - 18, p.y - y))
          tail.current.style.top = `${ty - 7}px`
          tail.current.style.left = side === 'l' ? '-7px' : `${w - 7}px`
          tail.current.style.display = p.x > x - 40 && p.x < x + w + 40 ? 'block' : 'none'
        }
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [getPos])
  return (
    <div ref={ref} data-testid="office-overlay" className="pointer-events-auto rounded-xl border border-[#e3d5bd] bg-[#fffaf0] shadow-[0_14px_34px_rgba(70,50,20,.2),0_2px_0_#eadcc4] absolute left-0 top-0 z-20 flex max-h-[min(560px,calc(100%-90px))] flex-col opacity-0"
      style={{ width }} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div ref={tail} className="absolute h-3.5 w-3.5 rotate-45 border-b border-l border-[#e3d5bd] bg-[#fffaf0]" />
      <div className="relative flex items-start gap-2 border-b border-dashed border-[#e6d8c0] px-4 pb-2.5 pt-3">
        {tone && <span className="mt-[7px] h-2 w-2 shrink-0 rounded-full" style={{ background: TONE[tone] }} />}
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold leading-snug text-[#3a3128]">{title}</div>
          {sub && <div className="mt-0.5 text-[11.5px] text-[#8c7f6d]">{sub}</div>}
        </div>
        <button aria-label="关闭" className="-mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-[#a89884] hover:bg-[#f2e8d8] hover:text-[#5a4b3a]" onClick={onClose}>✕</button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[12.5px] leading-relaxed text-[#4a4035]">{children}</div>
    </div>
  )
}

const Btn = ({ kind = 'plain', className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'go' | 'plain' | 'bad' | 'warn' }) => (
  <button {...p} className={clsx('h-8 rounded-lg px-3 text-[12.5px] font-medium transition-colors disabled:opacity-50',
    kind === 'go' && 'bg-[#2f9e63] text-white hover:bg-[#278a55]',
    kind === 'warn' && 'bg-[#e59a1a] text-white hover:bg-[#cf8913]',
    kind === 'bad' && 'border border-[#e7c3bd] bg-white text-[#c5433a] hover:bg-[#fdf0ee]',
    kind === 'plain' && 'border border-[#e3d5bd] bg-white text-[#5a4b3a] hover:bg-[#f8f0e2]', className)} />
)
const Tag = ({ tone, children }: { tone?: Tone | 'route'; children: ReactNode }) => (
  <span className="inline-flex h-[18px] items-center rounded px-1.5 text-[10.5px] font-medium"
    style={tone && tone !== 'route' ? { background: TONE[tone] + '1f', color: TONE[tone] } : { background: '#efe6d6', color: '#7a6a55' }}>{children}</span>
)
const stepTone = (s: Step['status']): Tone => s === 'done' ? 'done' : s === 'failed' ? 'fail' : s === 'waiting_approval' ? 'wait' : s === 'running' ? 'work' : 'idle'
const who = (emps: Employee[], id: string) => emps.find((e) => e.id === id)
const Who = ({ e }: { e?: Employee }) => e ? <span className="inline-flex items-center gap-1 whitespace-nowrap"><i className="inline-block h-2 w-2 rounded-[2px]" style={{ background: e.color }} />{e.name}</span> : null
const credits = (n: number) => (n > 0 ? `${n} 积分` : '积分暂不计')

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
          <thead><tr className="text-left text-[11px] text-[#9a8b76]"><th className="pb-1 font-normal">步骤</th><th className="pb-1 font-normal">负责</th><th className="pb-1 font-normal">路由</th><th className="pb-1 text-right font-normal">预计</th></tr></thead>
          <tbody>
            {task.steps.map((s, i) => {
              const it = q?.items.find((x) => x.stepId === s.id) ?? s.estimate
              return (
                <tr key={s.id} className="border-t border-[#f0e6d6] align-top">
                  <td className="py-1 pr-2">{i + 1}. {s.title}{s.gate && <span className="ml-1 text-[10.5px] text-[#c98612]">{s.gate === 'external' ? '需批·对外' : '需批'}</span>}</td>
                  <td className="py-1 pr-2"><Who e={who(employees, s.expert)} /></td>
                  <td className="py-1 pr-2 whitespace-nowrap">{ROUTE_TXT[it?.route ?? s.route]}</td>
                  <td className="py-1 text-right whitespace-nowrap text-[#7a6a55]">{it ? `${it.calls} 次 · ${credits(it.credits)}` : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="rounded-lg bg-[#f7efe1] px-3 py-2 text-[12px]">
          合计：<b>{credits(q?.totalCredits ?? item.credits)}</b> · 自用 API 约 {q?.ownCalls ?? 0} 次 · 云端约 {q?.cloudCalls ?? 0} 次
          <div className="mt-0.5 text-[11px] text-[#9a8b76]">标「需批」的步骤执行到那一步时还会再问你一次。</div>
        </div>
        <div className="flex gap-2"><Btn kind="go" className="flex-1" onClick={() => onQuote(true)}>确认报价，开工</Btn><Btn kind="bad" onClick={() => onQuote(false)}>取消任务</Btn></div>
      </div>
    )
  }
  const step = task?.steps.find((s) => s.id === item.stepId)
  return (
    <div className="space-y-3">
      <p><Who e={e} /> 想要{item.kind === 'external' ? '对外发送' : '调用会计费的工具'}：<b>{item.title}</b></p>
      {item.desc && <p className="text-[#7a6a55]">{item.desc}</p>}
      <div className="flex flex-wrap gap-1.5">
        {step && <Tag tone="route">第 {task!.steps.indexOf(step) + 1} 步 · {step.title}</Tag>}
        {item.tool && <Tag tone="route">工具 {item.tool}</Tag>}
        {item.route && <Tag tone="route">{ROUTE_TXT[item.route]}</Tag>}
        <Tag tone="wait">{credits(item.credits)}</Tag>
      </div>
      {!!item.items?.length && (
        <ul className="rounded-lg bg-[#f7efe1] px-3 py-2 text-[12px]">
          {item.items.map((l, i) => <li key={i} className="flex justify-between gap-2"><span>{l.name}</span><span className="text-[#9a8b76]">{credits(l.credits)}</span></li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Btn kind="go" onClick={() => onDecide('approve')}>批准</Btn>
        {item.batch && <Btn kind="plain" onClick={() => onDecide('approve_same_kind')}>本任务同类都批准</Btn>}
        <Btn kind="bad" onClick={() => onDecide('reject')}>拒绝</Btn>
      </div>
      <p className="text-[11px] text-[#9a8b76]">拒绝后这一步会被跳过，其余步骤照常进行。</p>
    </div>
  )
}

// ───── 收件箱 ─────

export function InboxList({ state, employees, onOpen }: { state: OfficeState; employees: Employee[]; onOpen: (t: { kind: 'approval' | 'brief'; id: string }) => void }) {
  const pend = state.inbox.filter((i): i is Approval => i.type === 'approval' && i.state === 'pending')
  const done = state.inbox.filter((i) => !(i.type === 'approval' && i.state === 'pending')).slice(-6).reverse()
  const briefs = Object.values(state.briefs)
  return (
    <div className="space-y-3">
      {!pend.length && !briefs.length && !done.length && <p className="text-[#9a8b76]">收件箱是空的。点老板桌可以下达任务。</p>}
      {!!pend.length && <div className="space-y-1.5">
        <div className="text-[11px] text-[#9a8b76]">待你处理</div>
        {pend.map((a) => (
          <button key={a.id} onClick={() => onOpen({ kind: 'approval', id: a.id })} className="flex w-full items-center gap-2 rounded-lg border border-[#f0d9a8] bg-[#fff6e3] px-2.5 py-2 text-left hover:bg-[#ffefcc]">
            <span className="grid h-5 w-5 place-items-center rounded-full bg-[#e59a1a] text-[11px] font-bold text-white">!</span>
            <span className="min-w-0 flex-1 truncate">{a.title}</span><Who e={who(employees, a.employeeId)} />
          </button>
        ))}
      </div>}
      {briefs.map((b) => (
        <button key={b.taskId} onClick={() => onOpen({ kind: 'brief', id: b.taskId })} className="flex w-full items-center gap-2 rounded-lg border border-[#cfe6d8] bg-[#f0faf4] px-2.5 py-2 text-left hover:bg-[#e4f5ea]">
          <span className="text-[13px]">📋</span><span className="min-w-0 flex-1 truncate">简报：{b.title}</span>
        </button>
      ))}
      {!!done.length && <div className="space-y-1">
        <div className="text-[11px] text-[#9a8b76]">已处理</div>
        {done.map((i) => (
          <div key={i.id} className="flex items-center gap-2 text-[12px] text-[#7a6a55]">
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
        <label className="ml-auto flex cursor-pointer items-center gap-1 text-[11px] text-[#8c7f6d]"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-[#2f9e63]" />跟随最新</label>
      </div>
      <div ref={box} className="max-h-[300px] min-h-[120px] space-y-1.5 overflow-y-auto rounded-lg bg-[#2a2622] px-3 py-2 font-mono text-[11.5px] leading-[1.55] text-[#e9e1d3]" onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight > 24) setFollow(false) }}>
        {!logs.length && <div className="text-[#8f8577]">还没有记录。分到活之后，这里按时间显示思考、工具调用、中间产物和花费。</div>}
        {logs.map((l, i) => (
          <div key={i} className="flex gap-2">
            <span className="w-[52px] shrink-0 text-[#8f8577]">{l.at > 1e11 ? fmtTime(l.at) : ''}</span>
            <span className="shrink-0" style={{ color: l.kind === 'error' ? '#ff8a7a' : l.kind === 'approval' ? '#f5c56a' : l.kind === 'spend' ? '#9fd3ff' : l.kind === 'output' ? '#8fe0b0' : '#c8b9a2' }}>[{KIND_TXT[l.kind]}]</span>
            <span className="min-w-0 break-words">{l.text}{l.route && <span className="text-[#8f8577]"> · {ROUTE_TXT[l.route]}</span>}{l.detail && <span className="block text-[#a99d8b]">{l.detail}</span>}</span>
          </div>
        ))}
      </div>
      {!!outs.length && <div className="flex flex-wrap gap-1.5 text-[11.5px]"><span className="text-[#9a8b76]">中间产物：</span>{outs.map((o) => <Tag key={o.id} tone="done">{o.name}</Tag>)}</div>}
      <div className="text-[11px] text-[#9a8b76]">会话 {es?.sessionId}</div>
    </div>
  )
}

// ───── 白板：步骤列表 ─────

export function TaskBoard({ task, employees, onResume, onCancel }: { task: Task | null; employees: Employee[]; onResume: () => void; onCancel: () => void }) {
  if (!task) return <p className="text-[#9a8b76]">还没有任务。点老板桌下达一个，经理会在白板上拆解步骤。</p>
  const live = task.status === 'running' || task.status === 'waiting_approval'
  return (
    <div className="space-y-3">
      <p className="text-[#7a6a55]">{task.goal}</p>
      <table className="w-full text-[12px]">
        <thead><tr className="text-left text-[11px] text-[#9a8b76]"><th className="pb-1 font-normal">步骤</th><th className="pb-1 font-normal">负责</th><th className="pb-1 font-normal">状态</th><th className="pb-1 text-right font-normal">报价 / 实际</th></tr></thead>
        <tbody>
          {task.steps.map((s, i) => {
            const est = task.quote?.items.find((x) => x.stepId === s.id) ?? s.estimate
            const act = s.spent.ownCalls + s.spent.cloudCalls
            return (
              <tr key={s.id} className="border-t border-[#f0e6d6] align-top">
                <td className="py-1 pr-2">{i + 1}. {s.title}{s.error && <div className="text-[11px] text-[#c5433a]">{s.error}</div>}</td>
                <td className="py-1 pr-2"><Who e={who(employees, s.expert)} /></td>
                <td className="py-1 pr-2 whitespace-nowrap"><Tag tone={stepTone(s.status)}>{s.status === 'running' ? s.note || `${Math.round(s.progress)}%` : STEP_TXT[s.status]}</Tag>{s.retries > 0 && <span className="ml-1 text-[10.5px] text-[#c5433a]">重试 {s.retries}</span>}</td>
                <td className="py-1 text-right whitespace-nowrap text-[#7a6a55]">{est ? `${est.calls} 次` : '—'} / {act} 次</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="flex items-center gap-2 text-[12px]">
        <span className="text-[#7a6a55]">合计：{spendTxt(task.spent) || '还没有花费'}</span>
        <span className="ml-auto" />
        {task.status === 'failed' && <Btn kind="warn" onClick={onResume}>从失败步骤继续</Btn>}
        {live && <Btn kind="bad" onClick={onCancel}>取消任务</Btn>}
      </div>
    </div>
  )
}

// ───── 小黑板：今日明细 ─────

export function StatsCard({ state, employees }: { state: OfficeState; employees: Employee[] }) {
  const rows = employees.map((e) => {
    const steps = Object.values(state.tasks).flatMap((t) => t.steps.filter((s) => s.expert === e.id))
    return { e, own: steps.reduce((a, s) => a + s.spent.ownCalls, 0), cloud: steps.reduce((a, s) => a + s.spent.cloudCalls, 0), credits: steps.reduce((a, s) => a + s.spent.credits, 0), outs: state.outputs.filter((o) => o.employeeId === e.id).length }
  }).filter((r) => r.own + r.cloud + r.outs > 0)
  const t = state.today
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2 text-center">
        {[['今日积分', t.credits], ['自用 API', `${t.ownCalls} 次`], ['产出', `${t.outputs} 件`]].map(([k, v]) => (
          <div key={k} className="rounded-lg bg-[#f7efe1] px-2 py-2"><div className="text-[16px] font-semibold text-[#3a3128]">{v}</div><div className="text-[11px] text-[#9a8b76]">{k}</div></div>
        ))}
      </div>
      {t.cloudCalls > 0 && <p className="text-[12px] text-[#7a6a55]">云端调用 {t.cloudCalls} 次</p>}
      {rows.length ? (
        <table className="w-full text-[12px]">
          <thead><tr className="text-left text-[11px] text-[#9a8b76]"><th className="pb-1 font-normal">员工</th><th className="pb-1 text-right font-normal">自用</th><th className="pb-1 text-right font-normal">云端</th><th className="pb-1 text-right font-normal">积分</th><th className="pb-1 text-right font-normal">产出</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.e.id} className="border-t border-[#f0e6d6]"><td className="py-1"><Who e={r.e} /></td><td className="py-1 text-right">{r.own}</td><td className="py-1 text-right">{r.cloud}</td><td className="py-1 text-right">{r.credits}</td><td className="py-1 text-right">{r.outs}</td></tr>)}</tbody>
        </table>
      ) : <p className="text-[#9a8b76]">今天还没有花费。</p>}
      <p className="text-[11px] text-[#9a8b76]">P1 暂不计积分，自用 API 与云端只记次数。</p>
    </div>
  )
}

// ───── 成果预览 ─────

const KIND_ART: Record<OutputRef['kind'], [string, string, string]> = {
  text: ['#fdf3dc', '#f1d9a6', '📝'], image: ['#dff0ff', '#a9cff3', '🖼️'], video: ['#efe6ff', '#c2acf0', '🎬'],
  audio: ['#e5f7ee', '#a6dcbf', '🎧'], card: ['#ffe9ef', '#f3b4c4', '📇'], file: ['#eef0f3', '#c6ccd6', '📦'],
}
export function OutputPreview({ out, state, employees }: { out: OutputRef; state: OfficeState; employees: Employee[] }) {
  const task = state.tasks[out.taskId]
  const step = task?.steps.find((s) => s.id === out.stepId)
  const [a, b, icon] = KIND_ART[out.kind]
  return (
    <div className="space-y-2.5">
      <div className="grid aspect-[16/10] place-items-center rounded-lg border border-[#eadfcb] text-[38px]" style={{ background: `linear-gradient(135deg, ${a}, ${b})` }}>{icon}</div>
      {out.preview && <p className="whitespace-pre-wrap rounded-lg bg-[#f7efe1] px-3 py-2 text-[12px]">{out.preview}</p>}
      <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[#7a6a55]">
        来自 {step ? `第 ${task!.steps.indexOf(step) + 1} 步「${step.title}」` : '—'} · <Who e={who(employees, out.employeeId)} /> · {fmtTime(out.at)}
      </div>
      <p className="text-[11px] text-[#9a8b76]">{out.ref ? `素材库：${out.ref}` : '演示数据：占位预览，真实成果在素材库里。'}</p>
    </div>
  )
}

// ───── 简报 ─────

export function BriefCard({ state, taskId, employees }: { state: OfficeState; taskId: string; employees: Employee[] }) {
  const b = state.briefs[taskId]
  if (!b) return <p className="text-[#9a8b76]">简报还没写好。</p>
  const min = Math.max(1, Math.round(b.elapsedMs / 60000))
  return (
    <div className="space-y-3">
      <ul className="list-disc space-y-1 pl-4">{b.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      {!!b.todo.length && <div className="rounded-lg border border-[#f0d9a8] bg-[#fff6e3] px-3 py-2"><div className="mb-1 text-[11px] font-medium text-[#b9790e]">需要你来做</div><ul className="list-disc space-y-0.5 pl-4">{b.todo.map((l, i) => <li key={i}>{l}</li>)}</ul></div>}
      <div className="flex flex-wrap gap-1.5">
        <Tag tone="route">积分：报价 {b.quoteCredits} · 实际 {b.credits}</Tag><Tag tone="route">自用 API {b.ownCalls} 次</Tag>{b.cloudCalls > 0 && <Tag tone="route">云端 {b.cloudCalls} 次</Tag>}<Tag tone="route">用时约 {min} 分钟</Tag>
      </div>
      {!!b.outputs.length && <div className="flex flex-wrap gap-1.5 text-[12px]"><span className="text-[#9a8b76]">成果：</span>{b.outputs.map((o) => <span key={o.id} className="inline-flex items-center gap-1"><Tag tone="done">{o.name}</Tag><span className="text-[10.5px] text-[#9a8b76]"><Who e={who(employees, o.employeeId)} /></span></span>)}</div>}
    </div>
  )
}

// ───── 下达任务 ─────

export function DispatchCard({ busy, onSubmit }: { busy: Task | null; onSubmit: (goal: string) => void }) {
  const [goal, setGoal] = useState(DEMO_GOAL)
  return (
    <form className="space-y-2.5" onSubmit={(e) => { e.preventDefault(); if (goal.trim()) onSubmit(goal.trim()) }}>
      <textarea autoFocus value={goal} onChange={(e) => setGoal(e.target.value)} rows={4} className="w-full resize-none rounded-lg border border-[#e3d5bd] bg-white px-3 py-2 text-[12.5px] leading-relaxed outline-none focus:border-[#c9a96e]" />
      {busy && <p className="text-[11.5px] text-[#b9790e]">「{busy.title}」还在{TASK_TXT[busy.status]}，下达新任务会让大家先放下手上的活。</p>}
      <div className="flex items-center gap-2"><span className="text-[11px] text-[#9a8b76]">管家会先拆解并报价，你确认后才开工。</span><Btn kind="go" className="ml-auto" type="submit">下达</Btn></div>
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
        <label className="block"><span className="text-[11px] text-[#9a8b76]">派给 {emp.name} 做哪一步</span>
          <select value={sid} onChange={(e) => setSid(e.target.value)} className="mt-1 h-8 w-full rounded-lg border border-[#e3d5bd] bg-white px-2 text-[12.5px]">
            {steps.map((s) => <option key={s.id} value={s.id}>{task.steps.indexOf(s) + 1}. {s.title}（原：{who(employees, s.expert)?.name}）</option>)}
          </select>
        </label>
      ) : step && <p>把第 {task.steps.indexOf(step) + 1} 步「{step.title}」从 <Who e={who(employees, step.expert)} /> 改派给 <Who e={emp} />？</p>}
      {step && <div className="rounded-lg bg-[#f7efe1] px-3 py-2 text-[12px]">
        报价不变：{est ? `${ROUTE_TXT[est.route]} · 约 ${est.calls} 次 · ${credits(est.credits)}` : ROUTE_TXT[step.route]}
        {step.gate && <div className="text-[#b9790e]">这一步执行时仍要你审批（{step.gate === 'external' ? '对外发送' : '计费工具'}）。</div>}
        <div className="text-[11px] text-[#9a8b76]">改派不绕过报价和审批，只换人。</div>
      </div>}
      {unsupported && <p className="text-[11.5px] text-[#c5433a]">当前宿主还不支持改派（缺 assignStep），只能在演示模式里试。</p>}
      <div className="flex gap-2"><Btn kind="go" className="flex-1" disabled={!step || unsupported} onClick={() => step && onConfirm(step.id)}>确认派活</Btn><Btn onClick={onCancel}>算了</Btn></div>
    </div>
  )
}
