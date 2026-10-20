import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, Link2, MessageCircle, MessageSquareText, RefreshCw, Send, Sparkles, Trash2, X } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, PageHeader, inputCls } from '../components/ui'
import { errMsg } from '../lib/account'

type LeadStatus = 'new' | 'replied' | 'won' | 'lost'
type Lead = {
  id: string; kind: 'comment' | 'message'; user: string; avatar?: string | null; text: string
  score: number; reason: string; status: LeadStatus; time: number; draft?: string; replyText?: string; repliedAt?: number
}
type Account = { openId: string; nickname: string | null; avatar: string | null; status: 'active' | 'expired' | 'revoked'; expiresAt: number }

const COLUMNS: { key: LeadStatus; title: string; tone: string }[] = [
  { key: 'new', title: '新线索', tone: 'text-sky-300' },
  { key: 'replied', title: '已回复', tone: 'text-violet-300' },
  { key: 'won', title: '成交', tone: 'text-emerald-300' },
  { key: 'lost', title: '无效', tone: 'text-zinc-400' },
]
const ACCOUNT_STATUS: Record<Account['status'], string> = { active: '正常', expired: '已过期，请重新授权', revoked: '已失效' }

const invoke = (name: string, input: unknown = {}) => window.toolbox.tools.invoke(name, input) as Promise<any>
const fmtTime = (t: number) => new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

export function LeadsPage() {
  const [leads, setLeads] = useState<Lead[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [minScore, setMinScore] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [dragOver, setDragOver] = useState<LeadStatus | null>(null)
  const [active, setActive] = useState<Lead | null>(null)

  const fail = (e: unknown) => setNotice({ type: 'err', text: errMsg(e) })
  const loadAccounts = useCallback(() => invoke('leads.accounts').then((r) => setAccounts(r.accounts ?? [])).catch(fail), [])
  const loadLeads = useCallback(() => invoke('leads.list').then((r) => setLeads(r.leads ?? [])).catch(fail), [])
  useEffect(() => { void loadAccounts(); void loadLeads() }, [loadAccounts, loadLeads])

  const upsert = (l: Lead) => { setLeads((ls) => ls.map((x) => (x.id === l.id ? l : x))); setActive((a) => (a?.id === l.id ? l : a)) }

  async function sync() {
    setSyncing(true); setNotice(null)
    try {
      const r = await invoke('leads.sync')
      setLeads(r.leads ?? [])
      setNotice({ type: 'ok', text: r.added ? `新增 ${r.added} 条线索` : '暂无新互动' })
    } catch (e) { fail(e) } finally { setSyncing(false) }
  }
  async function authorize() {
    try {
      const { url } = await invoke('leads.authorize')
      window.open(url) // 主进程拦截后用系统浏览器打开
      setNotice({ type: 'ok', text: '已在浏览器打开抖音授权页，完成扫码授权后点“刷新账号”' })
    } catch (e) { fail(e) }
  }
  async function unbind(a: Account) {
    if (!confirm(`确定解绑抖音账号「${a.nickname ?? a.openId}」？解绑后将不再接收它的评论和私信。`)) return
    try { await invoke('leads.unbindAccount', { openId: a.openId }); await loadAccounts() } catch (e) { fail(e) }
  }
  async function move(id: string, status: LeadStatus) {
    const lead = leads.find((l) => l.id === id)
    if (!lead || lead.status === status) return
    upsert({ ...lead, status })
    try { upsert((await invoke('leads.setStatus', { leadId: id, status })).lead) } catch (e) { upsert(lead); fail(e) }
  }
  async function exportCsv() {
    try {
      const r = await invoke('leads.exportCsv', { minScore })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv;charset=utf-8' }))
      a.download = String(r.path).split(/[\\/]/).pop() || 'leads.csv'
      a.click()
      URL.revokeObjectURL(a.href)
      setNotice({ type: 'ok', text: `已导出 ${r.count} 条线索（副本保存在 ${r.path}）` })
    } catch (e) { fail(e) }
  }

  const visible = useMemo(() => leads.filter((l) => l.score >= minScore), [leads, minScore])

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="抖音获客" desc="汇总已授权企业号的评论与私信，AI 识别高意向客户并起草回复，人工确认后经官方接口发送" />

      <Card className="mb-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">已授权账号</span>
          {accounts.length === 0 && <span className="text-sm text-zinc-500">尚未授权，请先授权你的抖音企业号</span>}
          {accounts.map((a) => (
            <span key={a.openId} className="inline-flex items-center gap-2 rounded-xl border border-line bg-fill px-3 py-1.5 text-sm">
              {a.avatar ? <img src={a.avatar} className="h-5 w-5 rounded-full" /> : <span className="h-5 w-5 rounded-full bg-fg/[0.08]" />}
              {a.nickname ?? a.openId.slice(0, 8)}
              <span className={clsx('text-xs', a.status === 'active' ? 'text-emerald-400' : 'text-amber-400')}>{ACCOUNT_STATUS[a.status]}</span>
              <button title="解绑" onClick={() => unbind(a)} className="text-zinc-500 hover:text-rose-400"><Trash2 size={13} /></button>
            </span>
          ))}
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={() => loadAccounts()}><RefreshCw size={14} />刷新账号</Button>
            <Button variant="ghost" onClick={authorize}><Link2 size={14} />授权抖音企业号</Button>
          </div>
        </div>
      </Card>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button onClick={sync} disabled={syncing}><RefreshCw size={16} className={syncing ? 'animate-spin' : ''} />{syncing ? '同步中…' : '同步新互动'}</Button>
        <Button variant="ghost" onClick={exportCsv} disabled={!visible.length}><Download size={14} />导出 CSV</Button>
        <label className="ml-2 flex items-center gap-3 text-sm text-zinc-400">
          意向分 ≥ <span className="w-6 text-zinc-200">{minScore}</span>
          <input type="range" min={0} max={100} step={10} value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} className="w-40 accent-[rgb(var(--c-accent))]" />
        </label>
        {notice && (
          <span className={clsx('text-sm', notice.type === 'ok' ? 'text-emerald-400' : 'text-rose-400')}>
            {notice.text}<button className="ml-2 align-middle text-zinc-500" onClick={() => setNotice(null)}><X size={12} /></button>
          </span>
        )}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-4 gap-3">
        {COLUMNS.map((c) => {
          const items = visible.filter((l) => l.status === c.key)
          return (
            <div key={c.key}
              onDragOver={(e) => { e.preventDefault(); setDragOver(c.key) }}
              onDragLeave={() => setDragOver((d) => (d === c.key ? null : d))}
              onDrop={(e) => { e.preventDefault(); setDragOver(null); void move(e.dataTransfer.getData('text/plain'), c.key) }}
              className={clsx('flex min-h-0 flex-col rounded-[18px] border bg-white/[0.02] p-3 transition', dragOver === c.key ? 'border-brand/60 bg-brand/5' : 'border-line')}>
              <div className="mb-3 flex items-center justify-between px-1 text-sm">
                <span className={clsx('font-medium', c.tone)}>{c.title}</span>
                <span className="text-xs text-zinc-500">{items.length}</span>
              </div>
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
                {items.map((l) => <LeadCard key={l.id} lead={l} onOpen={() => setActive(l)} />)}
                {!items.length && <div className="py-6 text-center text-xs text-zinc-600">拖动卡片到这里</div>}
              </div>
            </div>
          )
        })}
      </div>

      {active && <ReplyDialog lead={active} onClose={() => setActive(null)} onUpdate={upsert} />}
    </div>
  )
}

function LeadCard({ lead: l, onOpen }: { lead: Lead; onOpen: () => void }) {
  return (
    <div draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', l.id); e.dataTransfer.effectAllowed = 'move' }}
      onClick={onOpen}
      className="cursor-grab rounded-xl border border-line bg-fill p-3 transition hover:border-line active:cursor-grabbing">
      <div className="flex items-center gap-2">
        <span className={clsx('grid h-7 w-9 shrink-0 place-items-center rounded-lg text-xs font-semibold',
          l.score >= 80 ? 'bg-emerald-500/20 text-emerald-300' : l.score >= 50 ? 'bg-amber-500/20 text-amber-300' : 'bg-fg/[0.05] text-zinc-400')}>{l.score}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{l.user}</span>
        {l.kind === 'comment' ? <MessageSquareText size={13} className="text-zinc-500" /> : <MessageCircle size={13} className="text-zinc-500" />}
      </div>
      <div className="mt-2 line-clamp-3 text-sm text-zinc-300">{l.text}</div>
      <div className="mt-2 flex items-center justify-between text-xs text-zinc-500">
        <span className="truncate">{l.reason}</span><span className="shrink-0">{fmtTime(l.time)}</span>
      </div>
      {l.draft && <div className="mt-2 text-xs text-violet-300">有待确认的回复草稿</div>}
    </div>
  )
}

function ReplyDialog({ lead, onClose, onUpdate }: { lead: Lead; onClose: () => void; onUpdate: (l: Lead) => void }) {
  const [text, setText] = useState(lead.draft ?? '')
  const [busy, setBusy] = useState<'draft' | 'send' | null>(null)
  const [err, setErr] = useState('')
  const limit = lead.kind === 'comment' ? 100 : 500

  async function draft() {
    setBusy('draft'); setErr('')
    try {
      const r = await invoke('leads.draftReply', { leadId: lead.id })
      setText(r.draft); onUpdate({ ...lead, draft: r.draft })
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(null) }
  }
  async function send() {
    const t = text.trim()
    if (!t) return
    if (!confirm(`确认以企业号身份${lead.kind === 'comment' ? '公开回复该评论' : '回复该私信'}？\n\n${t}`)) return
    setBusy('send'); setErr('')
    try {
      const r = await invoke('leads.sendReply', { leadId: lead.id, text: t })
      onUpdate(r.lead); onClose()
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(null) }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="w-[560px] max-w-[92vw] rounded-[18px] border border-line glass-pop p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between">
          <div>
            <div className="text-base font-semibold">{lead.user}</div>
            <div className="mt-0.5 text-xs text-zinc-500">{lead.kind === 'comment' ? '视频评论' : '私信'} · 意向分 {lead.score} · {lead.reason} · {fmtTime(lead.time)}</div>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200"><X size={18} /></button>
        </div>
        <div className="rounded-xl bg-fg/[0.05] p-3 text-sm text-zinc-200">{lead.text}</div>
        {lead.replyText && <div className="mt-3 text-sm text-zinc-400">已回复：<span className="text-zinc-200">{lead.replyText}</span></div>}

        <div className="mt-4 flex items-center justify-between">
          <span className="text-sm font-medium">回复内容</span>
          <Button variant="ghost" className="px-3 py-1.5" onClick={draft} disabled={!!busy}>
            <Sparkles size={14} className={busy === 'draft' ? 'animate-pulse' : ''} />{busy === 'draft' ? '起草中…' : text ? '重新起草' : 'AI 起草'}
          </Button>
        </div>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={limit}
          placeholder="点击“AI 起草”生成回复，或直接输入；发送前可自由修改" className={clsx(inputCls, 'mt-2 resize-none')} />
        <div className="mt-1 flex justify-between text-xs text-zinc-500">
          <span>{lead.kind === 'comment' ? '评论回复公开可见，请勿留联系方式' : '私信需在用户最近一次消息后的有效期内回复'}</span>
          <span>{text.length}/{limit}</span>
        </div>
        {err && <div className="mt-3 text-sm text-rose-400">{err}</div>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button onClick={send} disabled={!!busy || !text.trim()}><Send size={14} />{busy === 'send' ? '发送中…' : '确认发送'}</Button>
        </div>
      </div>
    </div>
  )
}
