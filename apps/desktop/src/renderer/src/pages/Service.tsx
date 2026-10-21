import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import clsx from 'clsx'
import {
  AlertCircle, Bot, BookOpen, CheckCircle2, ChevronDown, ClipboardPaste, FileText, Headphones, Loader2, MessageSquare, Plus, RotateCcw,
  Save, Search, Send, Settings2, Sparkles, Trash2, User, UserRound, X, Zap,
} from 'lucide-react'
import { Button, Card, PageHeader, inputCls } from '../components/ui'
import { baseName, DropZone, errMsg, Field, SectionTitle, Segmented, Toggle } from '../components/media'

type DocType = 'text' | 'txt' | 'md' | 'docx' | 'pdf'
interface Doc { id: string; title: string; source: string; type: DocType; createdAt: number; chunks: number; chars: number; preview: string }
interface Hit { docId: string; chunkId: string; title: string; source: string; text: string; snippet: string; score: number }
interface Config { persona: string; welcome: string; handoffKeywords: string[]; handoffReply: string; fallbackReply: string; autoReply: boolean; maxChars: number }
interface ChannelStatus { id: string; name: string; kind: string; state: 'running' | 'stopped' | 'unconfigured' | 'error'; detail?: string }
interface Msg { id: string; role: 'customer' | 'bot' | 'human' | 'system'; text: string; at: number; sources?: string[]; handoff?: boolean; mode?: string }
interface Conversation { id: string; userName?: string; handoff: boolean; messages: Msg[] }

type Tab = 'kb' | 'chat' | 'settings'
const invoke = <T = any,>(name: string, input: unknown = {}) => window.toolbox.tools.invoke(name, input) as Promise<T>
const TYPE_LABEL: Record<DocType, string> = { text: '文本', txt: 'TXT', md: 'MD', docx: 'Word', pdf: 'PDF' }
const TYPE_COLOR: Record<DocType, string> = { text: 'text-zinc-300 bg-white/10', txt: 'text-sky-300 bg-sky-400/10', md: 'text-emerald-300 bg-emerald-400/10', docx: 'text-blue-300 bg-blue-400/10', pdf: 'text-rose-300 bg-rose-400/10' }
const MODE_LABEL: Record<string, string> = { llm: '大模型', local: '资料摘录', keyword: '关键词转人工', nohit: '无资料', welcome: '欢迎语' }
const QUICK = ['你们有哪些套餐？', '多久发货？', '可以开发票吗？', '我要投诉']
const fmtTime = (t: number) => new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

export function ServicePage() {
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem('service.tab') as Tab) || 'kb')
  const [docs, setDocs] = useState<Doc[]>([])
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => { localStorage.setItem('service.tab', tab) }, [tab])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4000); return () => clearTimeout(t) }, [toast])
  const reload = () => invoke<{ docs: Doc[] }>('service.listKnowledge').then((r) => setDocs(r.docs)).catch((e) => setToast({ ok: false, text: errMsg(e) }))
  useEffect(() => { void reload() }, [])

  return (
    <div>
      <PageHeader title="AI 自动客服" desc="导入资料即可上岗，支持抖音企业号私信、企业微信，敏感问题自动转人工" />
      <div className="mb-5 flex items-center gap-4">
        <Segmented className="w-[420px]" value={tab} onChange={setTab} options={[
          { value: 'kb', label: <><BookOpen size={14} />知识库<span className="text-zinc-500">{docs.length || ''}</span></> },
          { value: 'chat', label: <><MessageSquare size={14} />对话测试</> },
          { value: 'settings', label: <><Settings2 size={14} />话术与渠道</> },
        ]} />
        <AnimatePresence>
          {toast && (
            <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className={clsx('flex items-center gap-2 rounded-xl px-3 py-2 text-xs', toast.ok ? 'bg-emerald-500/10 text-emerald-300' : 'bg-rose-500/10 text-rose-300')}>
              {toast.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}<span className="max-w-[520px] truncate" title={toast.text}>{toast.text}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <AnimatePresence mode="wait">
        <motion.div key={tab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }}>
          {tab === 'kb' && <KnowledgeTab docs={docs} reload={reload} notify={(ok, text) => setToast({ ok, text })} />}
          {tab === 'chat' && <ChatTab empty={!docs.length} notify={(ok, text) => setToast({ ok, text })} />}
          {tab === 'settings' && <SettingsTab notify={(ok, text) => setToast({ ok, text })} />}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

/* ---------------- 知识库 ---------------- */

function KnowledgeTab({ docs, reload, notify }: { docs: Doc[]; reload: () => Promise<void>; notify: (ok: boolean, t: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [paste, setPaste] = useState(false)
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [filter, setFilter] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [chunks, setChunks] = useState<Record<string, string[]>>({})
  const [confirmClear, setConfirmClear] = useState(false)

  const importFiles = async (paths: string[]) => {
    setBusy(true)
    try {
      const r = await invoke<{ imported: Doc[]; failed: { path: string; error: string }[] }>('service.importFile', { paths })
      await reload()
      if (r.failed.length) notify(false, `${r.imported.length} 个成功，${r.failed.length} 个失败：${r.failed.map((f) => `${baseName(f.path)}（${f.error}）`).join('；')}`)
      else notify(true, `已导入 ${r.imported.length} 份资料，共 ${r.imported.reduce((s, d) => s + d.chunks, 0)} 个片段`)
    } catch (e) { notify(false, errMsg(e)) } finally { setBusy(false) }
  }
  const addText = async () => {
    if (!text.trim()) return
    setBusy(true)
    try {
      const d = await invoke<Doc>('service.addKnowledge', { title: title.trim() || text.trim().slice(0, 12), text })
      setTitle(''); setText(''); setPaste(false)
      await reload()
      notify(true, `已加入「${d.title}」，${d.chunks} 个片段`)
    } catch (e) { notify(false, errMsg(e)) } finally { setBusy(false) }
  }
  const remove = async (id?: string) => {
    try {
      await invoke('service.deleteKnowledge', id ? { id } : { all: true })
      setConfirmClear(false)
      await reload()
    } catch (e) { notify(false, errMsg(e)) }
  }
  const toggle = async (id: string) => {
    setOpen((o) => (o === id ? null : id))
    if (!chunks[id]) {
      const r = await invoke<{ chunks: string[] }>('service.getKnowledge', { id }).catch(() => ({ chunks: [] }))
      setChunks((c) => ({ ...c, [id]: r.chunks }))
    }
  }
  const shown = useMemo(() => docs.filter((d) => !filter || d.title.includes(filter) || d.preview.includes(filter)), [docs, filter])
  const total = docs.reduce((s, d) => s + d.chunks, 0)

  return (
    <div className="grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-6">
      <div className="space-y-4">
        <Card>
          <SectionTitle icon={<Plus size={15} />} extra={
            <button className="flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-200" onClick={() => setPaste((v) => !v)}>
              <ClipboardPaste size={13} />{paste ? '收起' : '粘贴文本'}
            </button>
          }>添加资料</SectionTitle>
          <DropZone kind="doc" onFiles={importFiles} title="选择客服资料" className="py-7 text-center">
            {busy ? <Loader2 className="mx-auto animate-spin text-brand-2" /> : <FileText className="mx-auto text-brand-2" />}
            <div className="mt-2 text-sm">{busy ? '正在解析…' : '拖入文件或点击选择'}</div>
            <div className="mt-1 text-xs text-zinc-500">支持 TXT / Markdown / Word(.docx) / PDF，可多选；同一文件再次导入会覆盖</div>
          </DropZone>
          <AnimatePresence initial={false}>
            {paste && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                <div className="space-y-3 pt-4">
                  <input className={inputCls} placeholder="资料标题，如：价格表" value={title} onChange={(e) => setTitle(e.target.value)} />
                  <textarea rows={6} className={inputCls} placeholder="粘贴产品介绍、价格、FAQ…" value={text} onChange={(e) => setText(e.target.value)} />
                  <div className="flex items-center justify-between text-xs text-zinc-500">
                    <span>{text.length} 字</span>
                    <Button disabled={busy || !text.trim()} onClick={addText}>加入知识库</Button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </Card>

        <Card className="p-0">
          <div className="flex items-center gap-3 border-b border-line px-5 py-3">
            <div className="whitespace-nowrap text-sm font-medium">资料列表</div>
            <div className="whitespace-nowrap text-xs text-zinc-500">{docs.length} 份 · {total} 个片段</div>
            <input className={clsx(inputCls, 'ml-auto w-40 py-1.5 text-xs')} placeholder="筛选…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            {docs.length > 0 && (confirmClear
              ? <span className="flex items-center gap-1 text-xs"><button className="text-rose-300 hover:underline" onClick={() => remove()}>确认清空</button><button className="text-zinc-500" onClick={() => setConfirmClear(false)}>取消</button></span>
              : <button title="清空知识库" className="text-zinc-500 hover:text-rose-300" onClick={() => setConfirmClear(true)}><Trash2 size={14} /></button>)}
          </div>
          {!docs.length ? (
            <div className="px-5 py-12 text-center text-sm text-zinc-500">
              <BookOpen className="mx-auto mb-2 opacity-50" />还没有资料，先导入价格表、产品介绍或常见问题
            </div>
          ) : (
            <ul className="max-h-[480px] divide-y divide-line overflow-y-auto">
              <AnimatePresence initial={false}>
                {shown.map((d) => (
                  <motion.li key={d.id} layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, height: 0 }} className="group">
                    <div className="flex cursor-pointer items-center gap-3 px-5 py-3 hover:bg-white/[0.02]" onClick={() => toggle(d.id)}>
                      <span className={clsx('w-12 shrink-0 rounded-md py-0.5 text-center text-[10px] font-medium', TYPE_COLOR[d.type])}>{TYPE_LABEL[d.type]}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm">{d.title}</div>
                        <div className="truncate text-xs text-zinc-500" title={d.source}>{d.source === 'manual' ? '手动添加' : d.source} · {d.chunks} 段 · {d.chars} 字 · {fmtTime(d.createdAt)}</div>
                      </div>
                      <button title="删除" onClick={(e) => { e.stopPropagation(); void remove(d.id) }} className="text-zinc-600 opacity-0 transition hover:text-rose-300 group-hover:opacity-100"><Trash2 size={14} /></button>
                      <ChevronDown size={14} className={clsx('text-zinc-500 transition', open === d.id && 'rotate-180')} />
                    </div>
                    <AnimatePresence initial={false}>
                      {open === d.id && (
                        <motion.div initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} className="overflow-hidden">
                          <div className="max-h-64 space-y-2 overflow-y-auto px-5 pb-4">
                            {(chunks[d.id] ?? [d.preview]).map((c, i) => (
                              <div key={i} className="whitespace-pre-wrap rounded-lg bg-black/20 p-2.5 text-xs leading-relaxed text-zinc-400"><span className="mr-2 text-zinc-600">#{i + 1}</span>{c}</div>
                            ))}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          )}
        </Card>
      </div>
      <SearchCard empty={!docs.length} />
    </div>
  )
}

function SearchCard({ empty }: { empty: boolean }) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [err, setErr] = useState('')
  const search = async () => {
    if (!q.trim()) return
    setErr('')
    try { setHits((await invoke<{ hits: Hit[] }>('service.search', { query: q, k: 5 })).hits) } catch (e) { setErr(errMsg(e)) }
  }
  const max = Math.max(...(hits ?? []).map((h) => h.score), 1)
  return (
    <Card className="self-start">
      <SectionTitle icon={<Search size={15} />}>检索测试</SectionTitle>
      <p className="mb-3 text-xs text-zinc-500">输入客户可能问的话，查看会命中哪些资料片段。命中不准时可补充资料或换种说法写进 FAQ。</p>
      <div className="flex gap-2">
        <input className={inputCls} placeholder="如：专业版多少钱" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
        <Button variant="ghost" className="shrink-0 whitespace-nowrap" disabled={empty || !q.trim()} onClick={search}><Search size={14} />检索</Button>
      </div>
      {err && <div className="mt-3 text-xs text-rose-300">{err}</div>}
      {hits && (
        <div className="mt-4 space-y-2">
          {!hits.length && <div className="rounded-xl bg-amber-500/10 p-3 text-xs text-amber-200">没有命中任何资料，客户这样问时会回复兜底话术并转人工。</div>}
          {hits.map((h, i) => (
            <motion.div key={h.chunkId} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }} className="rounded-xl border border-line bg-black/20 p-3">
              <div className="mb-1.5 flex items-center gap-2 text-xs">
                <span className="grid h-5 w-5 place-items-center rounded-md bg-brand/20 text-[10px] text-brand-2">{i + 1}</span>
                <span className="truncate font-medium text-zinc-200">{h.title}</span>
                <span className="truncate text-zinc-600" title={h.source}>{h.source === 'manual' ? '' : baseName(h.source)}</span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5 tabular-nums text-zinc-500">
                  <span className="h-1 w-12 overflow-hidden rounded-full bg-white/5"><span className="block h-full bg-gradient-to-r from-brand to-brand-2" style={{ width: `${(h.score / max) * 100}%` }} /></span>
                  {h.score.toFixed(2)}
                </span>
              </div>
              <div className="text-xs leading-relaxed text-zinc-400">{h.snippet}</div>
            </motion.div>
          ))}
        </div>
      )}
    </Card>
  )
}

/* ---------------- 对话测试 ---------------- */

function ChatTab({ empty, notify }: { empty: boolean; notify: (ok: boolean, t: string) => void }) {
  const [convId, setConvId] = useState(() => localStorage.getItem('service.chatId') || `test-${Date.now()}`)
  const [conv, setConv] = useState<Conversation | null>(null)
  const [input, setInput] = useState('')
  const [human, setHuman] = useState('')
  const [sending, setSending] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const fullId = `local:${convId}`

  useEffect(() => {
    localStorage.setItem('service.chatId', convId)
    invoke<{ conversation: Conversation }>('service.conversations', { id: fullId }).then((r) => setConv(r.conversation)).catch(() => setConv(null))
  }, [convId])
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' }) }, [conv?.messages.length, pending])

  const send = async (text = input) => {
    const t = text.trim()
    if (!t || sending) return
    setInput(''); setPending(t); setSending(true)
    try {
      const r = await invoke<{ conversation: Conversation }>('service.simulateIncoming', { text: t, conversationId: convId, userName: '测试客户' })
      setConv(r.conversation)
    } catch (e) { notify(false, errMsg(e)) } finally { setPending(null); setSending(false) }
  }
  const act = async (action: 'handoff' | 'resume' | 'reply', text?: string) => {
    try {
      const r = await invoke<{ conversation: Conversation }>('service.conversations', { id: fullId, action, text })
      setConv(r.conversation)
      if (action === 'reply') setHuman('')
    } catch (e) { notify(false, errMsg(e)) }
  }
  const reset = async () => {
    if (conv) await invoke('service.conversations', { id: fullId, action: 'delete' }).catch(() => {})
    setConv(null)
    setConvId(`test-${Date.now()}`)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
  }
  const msgs = conv?.messages ?? []
  const lastBot = [...msgs].reverse().find((m) => m.role === 'bot' && m.mode && m.mode !== 'welcome')

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_300px] gap-6">
      <div className="flex h-[640px] flex-col overflow-hidden rounded-xl2 border border-line bg-white/[0.03]">
        <div className="flex items-center gap-3 border-b border-line px-5 py-3">
          <div className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-brand to-brand-2"><Bot size={18} /></div>
          <div>
            <div className="text-sm font-medium">智能客服</div>
            <div className={clsx('flex items-center gap-1.5 text-xs', conv?.handoff ? 'text-amber-300' : 'text-emerald-400')}>
              <span className={clsx('h-1.5 w-1.5 rounded-full', conv?.handoff ? 'bg-amber-300' : 'bg-emerald-400')} />{conv?.handoff ? '人工接待中' : '自动回复中'}
            </div>
          </div>
          <div className="ml-auto flex gap-2">
            {conv && (conv.handoff
              ? <Button variant="ghost" className="py-1.5 text-xs" onClick={() => act('resume')}><Bot size={13} />恢复自动回复</Button>
              : <Button variant="ghost" className="py-1.5 text-xs" onClick={() => act('handoff')}><Headphones size={13} />人工接管</Button>)}
            <Button variant="ghost" className="py-1.5 text-xs" onClick={reset}><RotateCcw size={13} />新会话</Button>
          </div>
        </div>

        <div ref={scroller} className="flex-1 space-y-4 overflow-y-auto bg-black/10 px-5 py-5">
          {!msgs.length && !pending && (
            <div className="grid h-full place-items-center text-center text-sm text-zinc-500">
              <div>
                <MessageSquare className="mx-auto mb-2 opacity-50" />
                以客户身份发一条消息，体验完整的自动回复流程
                {empty && <div className="mt-2 text-xs text-amber-300/80">知识库还是空的，所有问题都会走兜底话术</div>}
              </div>
            </div>
          )}
          {msgs.map((m) => <Bubble key={m.id} m={m} />)}
          {pending && (
            <>
              <Bubble m={{ id: 'p', role: 'customer', text: pending, at: Date.now() }} />
              <div className="flex items-end gap-2">
                <Avatar role="bot" />
                <div className="flex gap-1 rounded-2xl rounded-bl-md bg-white/[0.06] px-4 py-3">
                  {[0, 1, 2].map((i) => <motion.span key={i} className="h-1.5 w-1.5 rounded-full bg-zinc-400" animate={{ opacity: [0.3, 1, 0.3] }} transition={{ repeat: Infinity, duration: 1, delay: i * 0.15 }} />)}
                </div>
              </div>
            </>
          )}
        </div>

        {conv?.handoff && (
          <div className="flex gap-2 border-t border-amber-400/20 bg-amber-400/5 px-4 py-2.5">
            <Headphones size={15} className="mt-2 shrink-0 text-amber-300" />
            <input className={clsx(inputCls, 'py-1.5')} placeholder="以人工客服身份回复…" value={human} onChange={(e) => setHuman(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && human.trim() && act('reply', human)} />
            <Button variant="ghost" className="shrink-0 whitespace-nowrap py-1.5" disabled={!human.trim()} onClick={() => act('reply', human)}>回复</Button>
          </div>
        )}
        <div className="border-t border-line p-3">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {QUICK.map((q) => <button key={q} disabled={sending} onClick={() => send(q)} className="rounded-full border border-line px-2.5 py-1 text-xs text-zinc-400 transition hover:border-brand/50 hover:text-zinc-200 disabled:opacity-50">{q}</button>)}
          </div>
          <div className="flex items-end gap-2">
            <textarea rows={2} className={clsx(inputCls, 'resize-none')} placeholder="模拟客户提问，Enter 发送，Shift+Enter 换行" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} />
            <Button disabled={sending || !input.trim()} onClick={() => send()} className="h-[62px] w-16 shrink-0">{sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}</Button>
          </div>
        </div>
      </div>

      <div className="space-y-4">
        <Card>
          <SectionTitle icon={<Sparkles size={15} />}>本轮回答</SectionTitle>
          {!lastBot ? <div className="text-xs text-zinc-500">发送消息后，这里显示回答方式和引用的资料</div> : (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between"><span className="text-zinc-500">回答方式</span><ModeBadge mode={lastBot.mode} /></div>
              <div className="flex items-center justify-between"><span className="text-zinc-500">转人工</span><span className={lastBot.handoff ? 'text-amber-300' : 'text-zinc-300'}>{lastBot.handoff ? '是' : '否'}</span></div>
              <div>
                <div className="mb-1.5 text-zinc-500">引用资料</div>
                {lastBot.sources?.length ? <div className="flex flex-wrap gap-1.5">{lastBot.sources.map((s) => <span key={s} className="rounded-md bg-brand/15 px-2 py-0.5 text-brand-2">{s}</span>)}</div> : <span className="text-zinc-600">无</span>}
              </div>
              {lastBot.mode === 'local' && <div className="rounded-lg bg-sky-500/10 p-2 text-sky-200">大模型暂不可用（未登录、API Key 无效或网络异常），已直接摘录资料原文作答。</div>}
            </div>
          )}
        </Card>
        <Card className="text-xs leading-relaxed text-zinc-500">
          <div className="mb-2 flex items-center gap-1.5 text-sm font-medium text-zinc-300"><Zap size={14} className="text-brand-2" />流程说明</div>
          <ol className="list-decimal space-y-1 pl-4">
            <li>新会话先发送欢迎语</li>
            <li>命中转人工关键词 → 直接转人工</li>
            <li>知识库检索相关片段，交给大模型按人设作答</li>
            <li>资料里没有答案 → 兜底话术并转人工</li>
            <li>转人工后机器人暂停，直到恢复自动回复</li>
          </ol>
        </Card>
      </div>
    </div>
  )
}

function Avatar({ role }: { role: Msg['role'] }) {
  return (
    <div className={clsx('grid h-7 w-7 shrink-0 place-items-center rounded-full',
      role === 'customer' ? 'bg-white/10' : role === 'human' ? 'bg-amber-400/20 text-amber-300' : 'bg-gradient-to-br from-brand to-brand-2')}>
      {role === 'customer' ? <User size={14} /> : role === 'human' ? <UserRound size={14} /> : <Bot size={14} />}
    </div>
  )
}

function ModeBadge({ mode }: { mode?: string }) {
  if (!mode) return null
  return <span className={clsx('rounded-md px-1.5 py-0.5 text-[10px]', mode === 'llm' ? 'bg-brand/20 text-brand-2' : mode === 'local' ? 'bg-sky-400/10 text-sky-300' : 'bg-amber-400/10 text-amber-300')}>{MODE_LABEL[mode] ?? mode}</span>
}

function Bubble({ m }: { m: Msg }) {
  if (m.role === 'system') {
    return (
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex justify-center">
        <span className={clsx('flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px]', m.text.includes('人工') ? 'bg-amber-400/10 text-amber-300' : 'bg-rose-500/10 text-rose-300')}>
          {m.text.includes('人工') ? <Headphones size={12} /> : <AlertCircle size={12} />}{m.text}
        </span>
      </motion.div>
    )
  }
  const mine = m.role === 'customer'
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className={clsx('flex items-end gap-2', mine && 'flex-row-reverse')}>
      <Avatar role={m.role} />
      <div className={clsx('max-w-[72%] space-y-1.5', mine && 'items-end text-right')}>
        {m.role === 'human' && <div className="text-[10px] text-amber-300">人工客服</div>}
        <div className={clsx('inline-block whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-left text-sm leading-relaxed',
          mine ? 'rounded-br-md bg-gradient-to-br from-brand to-brand/70 text-white' : m.role === 'human' ? 'rounded-bl-md bg-amber-400/10 text-amber-50' : 'rounded-bl-md bg-white/[0.06] text-zinc-100')}>
          {m.text}
        </div>
        {m.role === 'bot' && (m.sources?.length || m.handoff || (m.mode && m.mode !== 'welcome')) ? (
          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-500">
            <ModeBadge mode={m.mode} />
            {m.sources?.map((s) => <span key={s} className="flex items-center gap-1 rounded-md bg-white/5 px-1.5 py-0.5"><BookOpen size={10} />{s}</span>)}
            {m.handoff && <span className="flex items-center gap-1 rounded-md bg-amber-400/10 px-1.5 py-0.5 text-amber-300"><Headphones size={10} />转人工</span>}
          </div>
        ) : null}
        <div className="text-[10px] text-zinc-600">{new Date(m.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</div>
      </div>
    </motion.div>
  )
}

/* ---------------- 话术与渠道 ---------------- */

function SettingsTab({ notify }: { notify: (ok: boolean, t: string) => void }) {
  const [cfg, setCfg] = useState<Config | null>(null)
  const [saved, setSaved] = useState('')
  const [kw, setKw] = useState('')
  const [channels, setChannels] = useState<ChannelStatus[]>([])
  useEffect(() => {
    invoke<Config>('service.getConfig').then((c) => { setCfg(c); setSaved(JSON.stringify(c)) }).catch((e) => notify(false, errMsg(e)))
    invoke<{ channels: ChannelStatus[] }>('service.channels').then((r) => setChannels(r.channels)).catch(() => {})
  }, [])
  if (!cfg) return <div className="py-20 text-center text-zinc-500"><Loader2 className="mx-auto animate-spin" /></div>
  const dirty = JSON.stringify(cfg) !== saved
  const set = <K extends keyof Config>(k: K, v: Config[K]) => setCfg({ ...cfg, [k]: v })
  const addKw = () => {
    const parts = kw.split(/[,，、\s]+/).map((s) => s.trim()).filter((s) => s && !cfg.handoffKeywords.includes(s))
    if (parts.length) set('handoffKeywords', [...cfg.handoffKeywords, ...parts])
    setKw('')
  }
  const save = async () => {
    try {
      const c = await invoke<Config>('service.saveConfig', cfg)
      setCfg(c); setSaved(JSON.stringify(c))
      notify(true, '配置已保存')
    } catch (e) { notify(false, errMsg(e)) }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-6">
      <Card className="space-y-5">
        <SectionTitle icon={<Bot size={15} />} extra={
          <Button disabled={!dirty} onClick={save} className="py-1.5 text-xs"><Save size={13} />{dirty ? '保存' : '已保存'}</Button>
        }>话术配置</SectionTitle>
        <Field label="客服人设" hint="决定语气和身份">
          <textarea rows={3} className={inputCls} value={cfg.persona} onChange={(e) => set('persona', e.target.value)} />
        </Field>
        <Field label="欢迎语" hint="新会话自动发送，留空则不发">
          <input className={inputCls} value={cfg.welcome} onChange={(e) => set('welcome', e.target.value)} />
        </Field>
        <Field label="转人工关键词" hint="客户消息包含任一关键词时立即转人工">
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-black/20 p-2">
            <AnimatePresence initial={false}>
              {cfg.handoffKeywords.map((k) => (
                <motion.span key={k} layout initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.8, opacity: 0 }}
                  className="flex items-center gap-1 rounded-lg bg-amber-400/10 px-2 py-1 text-xs text-amber-200">
                  {k}<button onClick={() => set('handoffKeywords', cfg.handoffKeywords.filter((x) => x !== k))} className="text-amber-200/60 hover:text-amber-100"><X size={11} /></button>
                </motion.span>
              ))}
            </AnimatePresence>
            <input className="min-w-[120px] flex-1 bg-transparent px-1 py-1 text-xs outline-none placeholder:text-zinc-600" placeholder="输入后回车添加，可用逗号分隔"
              value={kw} onChange={(e) => setKw(e.target.value)} onBlur={addKw}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addKw() } else if (e.key === 'Backspace' && !kw && cfg.handoffKeywords.length) set('handoffKeywords', cfg.handoffKeywords.slice(0, -1)) }} />
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="转人工回复"><input className={inputCls} value={cfg.handoffReply} onChange={(e) => set('handoffReply', e.target.value)} /></Field>
          <Field label="无资料时回复"><input className={inputCls} value={cfg.fallbackReply} onChange={(e) => set('fallbackReply', e.target.value)} /></Field>
        </div>
        <Field label="回答字数上限" hint={`${cfg.maxChars} 字`}>
          <input type="range" min={30} max={300} step={10} value={cfg.maxChars} onChange={(e) => set('maxChars', Number(e.target.value))} className="w-full accent-[#8b5cf6]" />
        </Field>
        <Toggle checked={cfg.autoReply} onChange={(v) => set('autoReply', v)} label="渠道消息自动回复（关闭后只记录消息，由人工处理）" />
        <p className="text-xs text-zinc-500">回答使用的模型（官方云端或自己的 API）可在「设置 → 模型 → 智能客服」中选择。</p>
      </Card>

      <Card className="self-start">
        <SectionTitle icon={<MessageSquare size={15} />}>接入渠道</SectionTitle>
        <div className="space-y-3">
          {channels.map((c) => (
            <div key={c.id} className="flex items-start gap-3 rounded-xl border border-line bg-black/20 p-3.5">
              <div className={clsx('mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-lg text-sm font-semibold',
                c.kind === 'douyin' ? 'bg-zinc-900 text-white ring-1 ring-white/10' : c.kind === 'wecom' ? 'bg-sky-500/15 text-sky-300' : 'bg-brand/20 text-brand-2')}>
                {c.kind === 'douyin' ? '抖' : c.kind === 'wecom' ? '企' : <Bot size={16} />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm">{c.name}<StateBadge state={c.state} /></div>
                {c.detail && <div className="mt-1 text-xs leading-relaxed text-zinc-500">{c.detail}</div>}
              </div>
            </div>
          ))}
          <div className="rounded-xl bg-white/[0.02] p-3 text-xs leading-relaxed text-zinc-500">
            抖音、企业微信消息需由云端服务接收平台回调后转发到桌面端，平台凭证保存在服务端。接入完成后，这里会显示在线状态。
          </div>
        </div>
      </Card>
    </div>
  )
}

function StateBadge({ state }: { state: ChannelStatus['state'] }) {
  const map = { running: ['运行中', 'bg-emerald-400/10 text-emerald-300'], stopped: ['已停止', 'bg-white/10 text-zinc-400'], unconfigured: ['未接入', 'bg-white/10 text-zinc-400'], error: ['待完善', 'bg-amber-400/10 text-amber-300'] } as const
  const [label, cls] = map[state]
  return <span className={clsx('rounded-md px-1.5 py-0.5 text-[10px]', cls)}>{label}</span>
}
