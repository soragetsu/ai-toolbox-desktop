import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCheck, Globe, Pause, Play, ShieldAlert, Trash2, X } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, CardTitle, Chip, Notice, ProgressBar, Segmented, StatusDot, Switch, inputCls } from '../../components/ui'
import { errMsg } from '../../lib/account'

type Kind = 'comment' | 'reply' | 'dm'
type Bucket = { comment: number; dm: number }
type QueueStatus = 'pending' | 'confirmed' | 'sending' | 'sent' | 'failed'
type QueueItem = {
  id: string; target: { kind: Kind; awemeId?: string; cid?: string; userId?: string }; text: string; status: QueueStatus; createdAt: number
  video?: { title: string; author: string; ipLocation?: string; url: string }
  comment?: { user: string; text: string; ipLocation?: string }
  inbox?: { type: string; user: string; text?: string }
  score?: number; sameCity?: boolean; reason?: string; contact?: string; similarity: number; similar: boolean; error?: string; sentAt?: number
}
type Status = {
  consent: { accepted: boolean; at?: number; version: string; title: string; items: string[]; checkbox: string }
  browserReady: boolean; dmSendReady: boolean; running: boolean; browsing: boolean; phase: 'idle' | 'inbox' | 'browsing' | 'sending'
  paused: boolean; pauseReason?: string; activity: string; browsed: number; lastError?: string
  settings: { source: 'feed' | 'search'; keyword?: string; dwellMs: number; gapMs: number; minScore: number; sameCityOnly: boolean; maxVideos: number; includeInbox: boolean }
  limits: Bucket; defaults: Bucket; hard: Bucket; used: Bucket; today: { failures: number }
  risk: { score: number; level: 'green' | 'yellow' | 'red'; tip: string }
  counts: Record<QueueStatus, number>
}
type Filter = 'pending' | 'confirmed' | 'sent' | 'failed' | 'all'

const invoke = (name: string, input: unknown = {}) => window.toolbox.tools.invoke(name, input) as Promise<any>
const KIND_LABEL: Record<Kind, string> = { comment: '观点评论', reply: '回复评论', dm: '私信' }
const STATUS_LABEL: Record<QueueStatus, string> = { pending: '待确认', confirmed: '已确认待发', sending: '发送中', sent: '已发送', failed: '失败' }
const PHASE_LABEL: Record<Status['phase'], string> = { idle: '空闲', inbox: '查看收件箱', browsing: '浏览中', sending: '发送中' }
const RISK: Record<Status['risk']['level'], { label: string; tone: 'ok' | 'warn' | 'bad'; color: string }> = {
  green: { label: '低', tone: 'ok', color: 'text-emerald-400' },
  yellow: { label: '中', tone: 'warn', color: 'text-amber-400' },
  red: { label: '高', tone: 'bad', color: 'text-rose-400' },
}
const DM_NOT_READY = '私信定位待完善，暂不能发送'
const dmBlocked = (i: QueueItem, dmReady: boolean) => i.target.kind === 'dm' && !dmReady
const canConfirm = (i: QueueItem, dmReady: boolean) => (i.status === 'pending' || i.status === 'failed') && !i.contact && !dmBlocked(i, dmReady)

/** 获客 C 档：浏览器托管（风险确认 → 自动浏览起草 → 审核待发队列 → 确认后逐条发送） */
export function AutoMode() {
  const [status, setStatus] = useState<Status | null>(null)
  const [items, setItems] = useState<QueueItem[]>([])
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [consentOpen, setConsentOpen] = useState(false)
  const [filter, setFilter] = useState<Filter>('pending')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  const fail = (e: unknown) => setNotice({ type: 'err', text: errMsg(e) })
  const refresh = useCallback(async () => {
    try {
      const s: Status = await invoke('leads.auto.status')
      setStatus(s)
      if (s.consent.accepted) setItems((await invoke('leads.auto.queue')).items ?? [])
    } catch (e) { fail(e) }
  }, [])
  // 运行状态靠轮询，不加推送 IPC
  useEffect(() => {
    void refresh()
    const t = setInterval(() => void refresh(), 1500)
    return () => clearInterval(t)
  }, [refresh])

  async function run(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true); setNotice(null)
    try { await fn(); if (ok) setNotice({ type: 'ok', text: ok }); await refresh() } catch (e) { fail(e) } finally { setBusy(false) }
  }

  const visible = useMemo(() => items.filter((i) => filter === 'all' || i.status === filter || (filter === 'confirmed' && i.status === 'sending')), [items, filter])
  const dmReady = !!status?.dmSendReady
  const selectable = visible.filter((i) => canConfirm(i, dmReady))
  const picked = selectable.filter((i) => selected.has(i.id))
  const allPicked = selectable.length > 0 && picked.length === selectable.length

  async function confirmPicked() {
    if (!status || !picked.length) return
    const similar = picked.filter((i) => i.similar).length
    if (!confirm(`确认发送选中的 ${picked.length} 条？\n\n将在内置浏览器里逐条填入并发送，每条间隔 ${Math.round(status.settings.gapMs / 1000)} 秒。${similar ? `\n其中 ${similar} 条与其它内容相似度过高，建议先改写。` : ''}`)) return
    await run(async () => {
      const r = await invoke('leads.auto.confirm', { ids: picked.map((i) => i.id) })
      setSelected(new Set())
      if (r.skipped?.length) setNotice({ type: 'err', text: `已确认 ${r.confirmed.length} 条，跳过 ${r.skipped.length} 条：${r.skipped[0].reason}` })
    }, `已确认 ${picked.length} 条，将按顺序发送`)
  }

  if (!status) return <div className="py-10 text-center text-sm text-zinc-500">加载中…</div>

  if (!status.consent.accepted) {
    return (
      <>
        <Card className="p-6">
          <div className="flex items-start gap-4">
            <ShieldAlert size={28} className="shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1">
              <div className="text-base font-semibold">浏览器托管</div>
              <p className="mt-1 text-sm leading-6 text-zinc-400">
                软件在可见的内置浏览器里按固定节奏刷推荐流或关键词结果，识别相关视频和有意向的评论，起草观点评论、回复和私信放进待发队列。
                你审核后批量确认，软件再逐条填入并发送；每天有上限，出现异常会自动暂停。
              </p>
              <Button className="mt-4" onClick={() => setConsentOpen(true)}>了解风险并开启</Button>
            </div>
          </div>
        </Card>
        {consentOpen && <ConsentDialog consent={status.consent} onClose={() => setConsentOpen(false)}
          onAccept={() => run(() => invoke('leads.auto.consent', { accept: true }), '已开启浏览器托管').then(() => setConsentOpen(false))} />}
      </>
    )
  }

  const risk = RISK[status.risk.level]
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-3">
        <RunCard status={status} busy={busy} run={run} />
        <Card className="p-4">
          <CardTitle extra={<Chip tone={risk.tone} round>风险{risk.label}</Chip>}>今日风险指数</CardTitle>
          <div className={clsx('mt-2 text-3xl font-semibold tabular-nums', risk.color)}>{status.risk.score}<span className="ml-1 text-sm text-zinc-500">/ 100</span></div>
          <ProgressBar value={status.risk.score / 100} className="mt-2" tone="accent" />
          <p className="mt-2 text-xs leading-5 text-zinc-400">{status.risk.tip}</p>
          {status.today.failures > 0 && <p className="mt-1 text-xs text-zinc-500">今日发送失败 {status.today.failures} 次</p>}
        </Card>
        <LimitsCard status={status} run={run} />
      </div>

      {status.paused && status.pauseReason && <Notice tone="warn">托管已暂停：{status.pauseReason}</Notice>}
      {notice && (
        <div className={clsx('text-sm', notice.type === 'ok' ? 'text-emerald-400' : 'text-rose-400')}>
          {notice.text}<button className="ml-2 align-middle text-zinc-500" onClick={() => setNotice(null)}><X size={12} /></button>
        </div>
      )}

      <BrowserPane onChange={refresh} onError={fail} />

      <Card className="flex min-h-0 flex-1 flex-col p-4">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">待发队列</span>
          <Segmented inline size="sm" value={filter} onChange={(v) => { setFilter(v); setSelected(new Set()) }} options={[
            { value: 'pending', label: `待确认 ${status.counts.pending}` },
            { value: 'confirmed', label: `待发 ${status.counts.confirmed + status.counts.sending}` },
            { value: 'sent', label: `已发 ${status.counts.sent}` },
            { value: 'failed', label: `失败 ${status.counts.failed}` },
            { value: 'all', label: '全部' },
          ]} />
          <label className="ml-auto flex items-center gap-2 text-xs text-zinc-400">
            <input type="checkbox" checked={allPicked} disabled={!selectable.length}
              onChange={(e) => setSelected(e.target.checked ? new Set(selectable.map((i) => i.id)) : new Set())} />全选可确认的
          </label>
          <Button size="sm" onClick={confirmPicked} disabled={busy || !picked.length}><CheckCheck size={14} />确认发送 {picked.length || ''}</Button>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          {visible.map((i) => (
            <QueueRow key={i.id} item={i} dmReady={dmReady} checked={selected.has(i.id)}
              onCheck={(v) => setSelected((s) => { const n = new Set(s); if (v) n.add(i.id); else n.delete(i.id); return n })}
              onSave={(text) => run(() => invoke('leads.auto.updateItem', { id: i.id, text }))}
              onRemove={() => run(() => invoke('leads.auto.removeItem', { id: i.id }))} />
          ))}
          {!visible.length && <div className="py-8 text-center text-xs text-zinc-500">{filter === 'pending' ? '暂无待确认内容，开始托管后起草的内容会出现在这里' : '暂无'}</div>}
        </div>
        <div className="mt-3 flex items-center justify-between text-xs text-zinc-500">
          <span>每条内容都要你确认后才会发出；含联系方式的不能确认，相似度过高的标红。</span>
          <button className="hover:text-zinc-300" onClick={() => { if (confirm('撤销风险确认后托管会暂停，再次使用需重新确认。')) void run(() => invoke('leads.auto.consent', { accept: false })) }}>撤销风险确认</button>
        </div>
      </Card>
    </div>
  )
}

function ConsentDialog({ consent, onClose, onAccept }: { consent: Status['consent']; onClose: () => void; onAccept: () => void }) {
  const [checked, setChecked] = useState(false)
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="w-[600px] max-w-[92vw] rounded-[18px] border border-line glass-pop p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-base font-semibold"><ShieldAlert size={18} className="text-amber-400" />{consent.title}</div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200"><X size={18} /></button>
        </div>
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-6 text-zinc-300">
          {consent.items.map((t) => <li key={t}>{t}</li>)}
        </ol>
        <label className="mt-5 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>{consent.checkbox}</span>
        </label>
        <div className="mt-5 flex items-center justify-between">
          <span className="text-xs text-zinc-500">说明版本 {consent.version}，确认记录只保存在本机</span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button onClick={onAccept} disabled={!checked}>我已了解，开启托管</Button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** 内置抖音窗口（B 的 WebContentsView）嵌在这里；托管的所有动作都在这个可见窗口里执行，离开本页即关闭（托管随之暂停） */
function BrowserPane({ onChange, onError }: { onChange: () => unknown; onError: (e: unknown) => void }) {
  const slot = useRef<HTMLDivElement>(null)
  const [opened, setOpened] = useState(false)
  const shown = opened
  const sync = useCallback(() => {
    const el = slot.current
    if (!el || !shown) return
    const r = el.getBoundingClientRect()
    const onScreen = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
    void window.toolbox.douyinView.setBounds(onScreen ? { x: r.left, y: r.top, width: r.width, height: r.height } : { x: 0, y: 0, width: 0, height: 0 })
  }, [shown])
  useEffect(() => {
    if (!shown) return
    sync()
    const ob = new ResizeObserver(sync)
    if (slot.current) ob.observe(slot.current)
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync, true)
    return () => { ob.disconnect(); window.removeEventListener('resize', sync); window.removeEventListener('scroll', sync, true) }
  }, [shown, sync])
  useEffect(() => () => {
    void window.toolbox.douyinView.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    void invoke('leads.browser.close').catch(() => {})
  }, [])
  async function toggle() {
    try {
      if (shown) { await invoke('leads.browser.close'); setOpened(false) }
      else { await invoke('leads.browser.open'); setOpened(true) }
      await onChange()
    } catch (e) { onError(e) }
  }
  return (
    <Card className="p-4">
      <CardTitle extra={<Button size="sm" variant="ghost" onClick={toggle}><Globe size={13} />{shown ? '收起内置浏览器' : '打开内置浏览器'}</Button>}>内置抖音浏览器</CardTitle>
      {shown
        ? <div ref={slot} className="mt-3 h-[420px] overflow-hidden rounded-[16px] border border-line bg-[#111]" />
        : <p className="mt-2 text-xs text-zinc-500">托管只在这个可见窗口里操作。首次使用请打开后扫码登录抖音。</p>}
    </Card>
  )
}

function RunCard({ status, busy, run }: { status: Status; busy: boolean; run: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const s = status.settings
  const [source, setSource] = useState(s.source)
  const [keyword, setKeyword] = useState(s.keyword ?? '')
  const [sameCity, setSameCity] = useState(s.sameCityOnly)
  const [gap, setGap] = useState(Math.round(s.gapMs / 1000))
  const active = status.running && !status.paused
  const tone = status.paused ? 'warn' : active ? 'busy' : 'idle'
  return (
    <Card className="p-4">
      <CardTitle extra={<span className="flex items-center gap-1.5 text-xs text-zinc-400"><StatusDot tone={tone} />{status.paused ? '已暂停' : active ? PHASE_LABEL[status.phase] : '未运行'}</span>}>运行状态</CardTitle>
      <div className="mt-2 truncate text-xs text-zinc-400" title={status.activity}>{status.activity}{status.browsed ? ` · 本轮已浏览 ${status.browsed} 个` : ''}</div>
      {!status.browserReady && <div className="mt-1 text-xs text-amber-400">请先打开内置浏览器并登录抖音</div>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Segmented inline size="sm" value={source} onChange={setSource} options={[{ value: 'feed', label: '推荐流' }, { value: 'search', label: '关键词' }]} />
        {source === 'search' && <input value={keyword} onChange={(e) => setKeyword(e.target.value)} maxLength={50} placeholder="如：防盗窗" className={clsx(inputCls, 'h-8 w-32 text-xs')} />}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-zinc-400">
        <span className="flex items-center gap-2"><Switch checked={sameCity} onChange={setSameCity} label="只看同城" />只看同城</span>
        <label className="flex items-center gap-1">发送间隔<input type="number" min={30} max={600} value={gap} onChange={(e) => setGap(Number(e.target.value))} className={clsx(inputCls, 'h-7 w-16 text-xs')} />秒</label>
      </div>
      <div className="mt-3 flex gap-2">
        <Button size="sm" disabled={busy || active} onClick={() => run(() => invoke('leads.auto.start', { source, keyword, sameCityOnly: sameCity, gapSeconds: gap }), '已开始托管：起草的内容会进入待发队列')}>
          <Play size={14} />开始托管
        </Button>
        {status.paused
          ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => invoke('leads.auto.resume'))}><Play size={14} />继续</Button>
          : <Button size="sm" variant="ghost" disabled={busy || !status.running} onClick={() => run(() => invoke('leads.auto.pause'))}><Pause size={14} />暂停</Button>}
      </div>
    </Card>
  )
}

function LimitsCard({ status, run }: { status: Status; run: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const [edit, setEdit] = useState<Bucket | null>(null)
  const rows: { key: keyof Bucket; label: string }[] = [{ key: 'comment', label: '评论（含回复）' }, { key: 'dm', label: '私信（仅互动过的人）' }]
  return (
    <Card className="p-4">
      <CardTitle extra={edit
        ? <span className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>取消</Button><Button size="sm" onClick={() => run(() => invoke('leads.auto.limits', edit), '已保存每日上限').then(() => setEdit(null))}>保存</Button></span>
        : <Button size="sm" variant="ghost" onClick={() => setEdit({ ...status.limits })}>调整上限</Button>}>今日计数</CardTitle>
      <div className="mt-2 space-y-3">
        {rows.map(({ key, label }) => (
          <div key={key}>
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>{label}</span>
              {edit
                ? <span className="flex items-center gap-1">上限<input type="number" min={0} max={status.hard[key]} value={edit[key]} onChange={(e) => setEdit({ ...edit, [key]: Number(e.target.value) })} className={clsx(inputCls, 'h-7 w-16 text-xs')} />/ 最多 {status.hard[key]}</span>
                : <span className={clsx('tabular-nums', status.used[key] >= status.limits[key] ? 'text-rose-400' : 'text-zinc-200')}>{status.used[key]} / {status.limits[key]}</span>}
            </div>
            <ProgressBar value={status.limits[key] ? status.used[key] / status.limits[key] : 1} className="mt-1.5" />
          </div>
        ))}
        {edit && (edit.comment > status.defaults.comment || edit.dm > status.defaults.dm) && (
          <p className="text-xs text-amber-400">超过建议值（评论 {status.defaults.comment} / 私信 {status.defaults.dm}），被限流或封号的风险更高</p>
        )}
      </div>
    </Card>
  )
}

function QueueRow({ item: i, dmReady, checked, onCheck, onSave, onRemove }: {
  item: QueueItem; dmReady: boolean; checked: boolean; onCheck: (v: boolean) => void; onSave: (text: string) => Promise<void>; onRemove: () => void
}) {
  const [text, setText] = useState(i.text)
  const last = useRef(i.text)
  // 轮询拿到新内容时同步（自己正在改的不覆盖）
  useEffect(() => { if (i.text !== last.current) { last.current = i.text; setText(i.text) } }, [i.text])
  const editable = i.status === 'pending' || i.status === 'failed' || i.status === 'confirmed'
  const source = i.target.kind === 'dm'
    ? `${i.inbox?.user ?? ''} ${i.reason ?? ''}${i.inbox?.text ? `：${i.inbox.text}` : ''}`
    : i.target.kind === 'reply' ? `${i.comment?.user ?? ''}：${i.comment?.text ?? ''}` : i.video?.title ?? ''
  return (
    <div className={clsx('rounded-xl border bg-fill p-3', i.contact || i.similar ? 'border-rose-500/50' : 'border-line')}>
      <div className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={checked} disabled={!canConfirm(i, dmReady)} onChange={(e) => onCheck(e.target.checked)} />
        <Chip round tone={i.target.kind === 'dm' ? 'accent' : 'mid'}>{KIND_LABEL[i.target.kind]}</Chip>
        <span className="min-w-0 flex-1 truncate text-zinc-400" title={source}>{source}</span>
        {i.video?.ipLocation && <span className="shrink-0 text-zinc-500">{i.video.ipLocation}{i.sameCity ? ' · 同城' : ''}</span>}
        {i.score !== undefined && <span className="shrink-0 text-zinc-500">{i.target.kind === 'comment' ? '相关度' : '意向'} {i.score}</span>}
        <span className={clsx('shrink-0', i.status === 'sent' ? 'text-emerald-400' : i.status === 'failed' ? 'text-rose-400' : 'text-zinc-500')}>{STATUS_LABEL[i.status]}</span>
        <button title="删除" disabled={i.status === 'sending'} onClick={onRemove} className="shrink-0 text-zinc-500 hover:text-rose-400 disabled:opacity-40"><Trash2 size={13} /></button>
      </div>
      <textarea value={text} disabled={!editable} rows={2} maxLength={i.target.kind === 'dm' ? 300 : 100}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { const t = text.trim(); if (t && t !== i.text) { last.current = t; void onSave(t) } else setText(i.text) }}
        className={clsx(inputCls, 'mt-2 resize-none text-sm')} />
      <div className="mt-1 flex flex-wrap gap-2 text-xs">
        {dmBlocked(i, dmReady) && <Chip tone="warn">{DM_NOT_READY}</Chip>}
        {i.contact && <Chip tone="bad">{i.contact}，不能确认</Chip>}
        {i.similar && <Chip tone="bad">相似度 {Math.round(i.similarity * 100)}%，建议改写</Chip>}
        {i.status === 'confirmed' && <span className="text-zinc-500">修改后需重新确认</span>}
        {i.error && <span className="text-rose-400">{i.error}</span>}
      </div>
    </div>
  )
}
