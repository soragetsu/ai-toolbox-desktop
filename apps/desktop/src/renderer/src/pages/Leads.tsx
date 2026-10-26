import { useCallback, useEffect, useMemo, useState } from 'react'
import { ToolPage } from '../components/ui/ToolPage'
import { leadsHandoff } from '../lib/handoff'
import { Download, ExternalLink, Link2, MessageCircle, MessageSquareText, Play, RefreshCw, Search, Send, Sparkles, Trash2, X } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, CardTitle, Chip, EmptyState, Notice, Segmented, Switch, inputCls } from '../components/ui'
import { errMsg } from '../lib/account'
import { AssistMode } from './leads/AssistMode'
import { AutoMode } from './leads/AutoMode'

type LeadStatus = 'new' | 'replied' | 'won' | 'lost'
type Lead = {
  id: string; kind: 'comment' | 'message' | 'search' | 'browser'; user: string; avatar?: string | null; text: string
  score: number; reason: string; status: LeadStatus; time: number; draft?: string; replyText?: string; repliedAt?: number
  keyword?: string; videoTitle?: string; videoUrl?: string | null; skipReason?: string
}
type ScanResult = { videos: number; comments: number; added: number; replied: number; replyError?: string }
type KeywordTask = {
  id: string; keyword: string; openId?: string; autoReply: boolean; minScore: number; patrol: boolean
  createdAt: number; lastRunAt?: number; lastResult?: ScanResult; lastError?: string
}
type Source = 'all' | 'search' | 'own'
type Account = { openId: string; nickname: string | null; avatar: string | null; status: 'active' | 'expired' | 'revoked'; expiresAt: number }

const COLUMNS: { key: LeadStatus; title: string; tone: string }[] = [
  { key: 'new', title: '新线索', tone: 'text-sky-300' },
  { key: 'replied', title: '已回复', tone: 'text-violet-300' },
  { key: 'won', title: '成交', tone: 'text-emerald-300' },
  { key: 'lost', title: '无效', tone: 'text-zinc-400' },
]
const ACCOUNT_STATUS: Record<Account['status'], string> = { active: '正常', expired: '已过期，请重新授权', revoked: '已失效' }

const invoke = (name: string, input: unknown = {}) => window.toolbox.tools.invoke(name, input) as Promise<any>
const KIND_LABEL: Record<Lead['kind'], string> = { comment: '视频评论', message: '私信', search: '同类视频评论', browser: '浏览器互动' }
const SCORE_OPTIONS = [50, 60, 70, 80, 90]
const scanText = (r: ScanResult) => `搜到 ${r.videos} 个视频、${r.comments} 条评论，新增 ${r.added} 条线索${r.replied ? `，自动回复 ${r.replied} 条` : ''}${r.replyError ? `（自动回复已暂停：${r.replyError}）` : ''}`
const fmtTime = (t: number) => new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

export function LeadsPage() {
  const [mode, setMode] = useState<'official' | 'assist' | 'auto'>(() => (localStorage.getItem('leads:mode') as any) || 'official')
  const changeMode = (next: 'official' | 'assist' | 'auto') => { setMode(next); localStorage.setItem('leads:mode', next) }
  const MODE_NAME = { official: '官方企业号', assist: '浏览器助手', auto: '浏览器托管' }
  return (
    <ToolPage title="抖音获客" desc="企业号官方接口与浏览器辅助模式共享线索看板" handoff={leadsHandoff({ mode: MODE_NAME[mode] })}
      actions={
        <Segmented value={mode} onChange={changeMode} inline options={[
          { value: 'official', label: '官方企业号' },
          { value: 'assist', label: '浏览器助手' },
          { value: 'auto', label: '浏览器托管' },
        ]} />
      }
      right={<div className="min-h-0 min-w-0 overflow-y-auto">{mode === 'official' ? <OfficialMode /> : mode === 'assist' ? <AssistMode /> : <AutoMode />}</div>} />
  )
}

function OfficialMode() {
  const [leads, setLeads] = useState<Lead[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [minScore, setMinScore] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [dragOver, setDragOver] = useState<LeadStatus | null>(null)
  const [active, setActive] = useState<Lead | null>(null)
  const [keywords, setKeywords] = useState<KeywordTask[]>([])
  const [source, setSource] = useState<Source>('all')
  const [kwFilter, setKwFilter] = useState<string | null>(null)

  const fail = (e: unknown) => setNotice({ type: 'err', text: errMsg(e) })
  const loadAccounts = useCallback(() => invoke('leads.accounts').then((r) => setAccounts(r.accounts ?? [])).catch(fail), [])
  const loadLeads = useCallback(() => invoke('leads.list').then((r) => setLeads(r.leads ?? [])).catch(fail), [])
  const loadKeywords = useCallback(() => invoke('leads.keywords').then((r) => setKeywords(r.keywords ?? [])).catch(fail), [])
  useEffect(() => { void loadAccounts(); void loadLeads(); void loadKeywords() }, [loadAccounts, loadLeads, loadKeywords])
  // 定时巡检在后台运行，页面打开时定期刷新结果
  useEffect(() => {
    if (!keywords.some((k) => k.patrol)) return
    const t = setInterval(() => { void loadLeads(); void loadKeywords() }, 60_000)
    return () => clearInterval(t)
  }, [keywords, loadLeads, loadKeywords])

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

  const visible = useMemo(() => leads.filter((l) => l.score >= minScore
    && (source === 'all' || (source === 'search') === (l.kind === 'search'))
    && (!kwFilter || l.keyword === kwFilter)), [leads, minScore, source, kwFilter])

  return (
    <div className="flex h-full flex-col">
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

      <KeywordPanel keywords={keywords} disabled={!accounts.some((a) => a.status === 'active')} filter={kwFilter}
        onFilter={(k) => { setKwFilter(k); if (k) setSource('search') }}
        onChanged={(r) => { setKeywords(r.keywords); if (r.leads) setLeads(r.leads) }} onNotice={setNotice} />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented inline size="sm" value={source} onChange={(v) => { setSource(v); if (v !== 'search') setKwFilter(null) }}
          options={[{ value: 'all', label: '全部' }, { value: 'search', label: '关键词获客' }, { value: 'own', label: '我的评论私信' }]} />
        {kwFilter && <Chip tone="accent" round>{kwFilter}<button className="ml-1 align-middle" onClick={() => setKwFilter(null)}><X size={11} /></button></Chip>}
        <Button onClick={sync} disabled={syncing}><RefreshCw size={16} className={syncing ? 'animate-spin' : ''} />{syncing ? '同步中…' : '同步我的互动'}</Button>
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

      {!leads.length ? (
        <EmptyState mascot="think" title="还没找到意向客户，先设一个关键词" desc="在上方添加关键词巡检，或点「同步我的互动」拉取评论和私信" className="min-h-[320px] flex-1" testId="leads-empty" />
      ) : (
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
      )}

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
        {l.kind === 'search' ? <Search size={13} className="text-zinc-500" /> : l.kind === 'comment' ? <MessageSquareText size={13} className="text-zinc-500" /> : <MessageCircle size={13} className="text-zinc-500" />}
      </div>
      <div className="mt-2 line-clamp-3 text-sm text-zinc-300">{l.text}</div>
      {l.kind === 'search' && (
        <div className="mt-2 flex items-center gap-1.5 text-xs text-zinc-500">
          <Chip round className="shrink-0">{l.keyword}</Chip><span className="truncate">{l.videoTitle}</span>
        </div>
      )}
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
  const limit = lead.kind === 'message' ? 500 : 100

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
    if (!confirm(`确认以企业号身份${lead.kind === 'message' ? '回复该私信' : '公开回复该评论'}？\n\n${t}`)) return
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
            <div className="mt-0.5 text-xs text-zinc-500">{KIND_LABEL[lead.kind]}{lead.keyword ? `（${lead.keyword}）` : ''} · 意向分 {lead.score} · {lead.reason} · {fmtTime(lead.time)}</div>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200"><X size={18} /></button>
        </div>
        {lead.kind === 'search' && lead.videoTitle && (
          <button onClick={() => lead.videoUrl && window.open(lead.videoUrl)} disabled={!lead.videoUrl}
            className="mb-2 flex max-w-full items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200 disabled:hover:text-zinc-400">
            <span className="truncate">视频：{lead.videoTitle}</span>{lead.videoUrl && <ExternalLink size={12} className="shrink-0" />}
          </button>
        )}
        <div className="rounded-xl bg-fg/[0.05] p-3 text-sm text-zinc-200">{lead.text}</div>
        {lead.skipReason && <div className="mt-2 text-xs text-amber-400">未自动回复：{lead.skipReason}</div>}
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
          <span>{lead.kind === 'search' ? '回复公开显示在他人视频下，请勿留联系方式，引导对方私信' : lead.kind === 'comment' ? '评论回复公开可见，请勿留联系方式' : '私信需在用户最近一次消息后的有效期内回复'}</span>
          <span>{text.length}/{limit}</span>
        </div>
        {err && <div className="mt-3 text-sm text-rose-400">{err}</div>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button onClick={send} disabled={!!busy || !text.trim() || lead.kind === 'browser'} title={lead.kind === 'browser' ? '浏览器互动线索请在 B 档内置浏览器里填入后手动发送' : undefined}><Send size={14} />{busy === 'send' ? '发送中…' : '确认发送'}</Button>
        </div>
      </div>
    </div>
  )
}

/** 关键词获客：输入产品关键词 → 搜同类视频 → 评论区找购买意向 → （可选）自动回复引导私信 */
function KeywordPanel({ keywords, disabled, filter, onFilter, onChanged, onNotice }: {
  keywords: KeywordTask[]; disabled: boolean; filter: string | null
  onFilter: (k: string | null) => void
  onChanged: (r: { keywords: KeywordTask[]; leads?: Lead[] }) => void
  onNotice: (n: { type: 'ok' | 'err'; text: string } | null) => void
}) {
  const [keyword, setKeyword] = useState('')
  const [autoReply, setAutoReply] = useState(false)
  const [minScore, setMinScore] = useState(70)
  const [patrol, setPatrol] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const refresh = async (leads?: Lead[]) => onChanged({ keywords: (await invoke('leads.keywords')).keywords ?? [], leads })

  async function run(input: { keyword: string; autoReply?: boolean; minScore?: number; patrol?: boolean }) {
    if (input.autoReply && !keywords.find((k) => k.keyword === input.keyword)?.autoReply
      && !confirm(`开启自动回复后，意向分 ≥ ${input.minScore ?? 70} 的评论会以企业号身份公开回复（AI 起草，同一用户只回一次，按分钟 / 天限频）。确定开启？`)) return
    setBusy(input.keyword); onNotice(null)
    try {
      const r = await invoke('leads.keywordScan', input)
      await refresh(r.leads)
      onNotice({ type: r.result.replyError ? 'err' : 'ok', text: `「${input.keyword}」${scanText(r.result)}` })
      onFilter(input.keyword)
    } catch (e) { onNotice({ type: 'err', text: errMsg(e) }); void refresh() } finally { setBusy(null) }
  }
  async function search() {
    const k = keyword.trim()
    if (!k) return
    await run({ keyword: k, autoReply, minScore, patrol })
    setKeyword('')
  }
  async function patch(t: KeywordTask, p: Partial<KeywordTask>) {
    if (p.autoReply && !confirm(`开启「${t.keyword}」的自动回复？意向分 ≥ ${t.minScore} 的评论会以企业号身份公开回复。`)) return
    try { await invoke('leads.saveKeyword', { keyword: t.keyword, ...p }); await refresh() } catch (e) { onNotice({ type: 'err', text: errMsg(e) }) }
  }
  async function remove(t: KeywordTask) {
    if (!confirm(`删除关键词「${t.keyword}」？已获取的线索会保留。`)) return
    try { await invoke('leads.removeKeyword', { id: t.id }); if (filter === t.keyword) onFilter(null); await refresh() } catch (e) { onNotice({ type: 'err', text: errMsg(e) }) }
  }

  return (
    <Card hover={false} className="mb-4">
      <CardTitle extra="经抖音官方关键词视频搜索">
        <Search size={15} />关键词获客
      </CardTitle>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <input value={keyword} onChange={(e) => setKeyword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void search()}
          maxLength={50} placeholder="输入你的产品关键词，如：扫地机器人" className={clsx(inputCls, 'min-w-[220px] flex-1')} />
        <Button onClick={search} disabled={disabled || !keyword.trim() || !!busy}>
          <Search size={14} className={busy && busy === keyword.trim() ? 'animate-pulse' : ''} />{busy ? '搜索中…' : '搜索获客'}
        </Button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-sub-2">
        <label className="flex items-center gap-2"><Switch checked={autoReply} onChange={setAutoReply} label="自动回复" />自动回复高意向评论</label>
        <label className="flex items-center gap-2">意向分 ≥
          <select value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} className={clsx(inputCls, 'h-8 w-20 py-0')}>
            {SCORE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2"><Switch checked={patrol} onChange={setPatrol} label="定时巡检" />每小时自动搜索新评论</label>
      </div>
      {disabled && <Notice tone="warn" className="mt-3">需要先授权抖音企业号，并在开放平台开通「关键词视频管理」能力</Notice>}
      {autoReply && <Notice className="mt-3">自动回复以企业号身份公开发在他人视频评论区，AI 起草、不留联系方式，引导对方私信；同一用户只回一次，按分钟和天限频，对方私信后在下方看板跟进。</Notice>}

      {keywords.length > 0 && (
        <div className="mt-4 space-y-2">
          {keywords.map((t) => (
            <div key={t.id} className={clsx('flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-fill px-3 py-2.5 text-xs', filter === t.keyword && 'shadow-[0_0_0_1px_rgb(var(--c-accent))]')}>
              <button className="text-[13px] font-semibold text-ink hover:underline" title="只看该关键词的线索" onClick={() => onFilter(filter === t.keyword ? null : t.keyword)}>{t.keyword}</button>
              <span className={clsx('min-w-0 flex-1 truncate', t.lastError ? 'text-danger' : 'text-sub')}>
                {busy === t.keyword ? '搜索中…' : t.lastError ? `上次失败：${t.lastError}` : t.lastResult ? `${fmtTime(t.lastRunAt!)} · ${scanText(t.lastResult)}` : '尚未搜索'}
              </span>
              <label className="flex items-center gap-1.5 text-sub-2"><Switch checked={t.autoReply} onChange={(v) => patch(t, { autoReply: v })} label="自动回复" />自动回复 ≥{t.minScore}</label>
              <label className="flex items-center gap-1.5 text-sub-2"><Switch checked={t.patrol} onChange={(v) => patch(t, { patrol: v })} label="定时巡检" />巡检</label>
              <Button size="sm" variant="ghost" disabled={disabled || !!busy} onClick={() => run({ keyword: t.keyword })}><Play size={12} />立即搜索</Button>
              <button title="删除" onClick={() => remove(t)} className="text-zinc-500 hover:text-rose-400"><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
