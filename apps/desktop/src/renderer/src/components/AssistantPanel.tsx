import { useEffect, useRef, useState } from 'react'
import { Send, Bot, Trash2, AlertTriangle, Info } from 'lucide-react'
import { motion } from 'framer-motion'
import { Markdown } from './Markdown'
import { ToolCard, type ToolPart } from './ToolCard'
import { AssetPreview } from './AssetPreview'
import { isMock } from '../lib/mock'
import { useAccount } from '../lib/account'

type Part = { kind: 'text'; text: string } | ToolPart | { kind: 'error'; text: string } | { kind: 'notice'; text: string }
type Msg = { id: string; role: 'user' | 'assistant'; parts: Part[]; local?: boolean }

const uid = () => Math.random().toString(36).slice(2)
const WELCOME: Msg = { id: 'welcome', role: 'assistant', local: true, parts: [{ kind: 'text', text: '你好！我可以帮你**生图**、做视频、批量剪辑、回复客户。\n\n试试：“帮我生成 3 张咖啡店海报”' }] }
/** 离线体验模式：助手依赖云端 LLM 中转，欢迎语下方提示 */
const OFFLINE_NOTICE: Part = { kind: 'notice', text: '离线体验模式：AI 助手需要连接云端服务，当前无法对话；本地生图、剪辑、知识库可在左侧页面直接使用。' }
const SUGGESTIONS = ['帮我生成 2 张咖啡店海报', '做一张国潮风月饼礼盒主图', '最近生成了哪些图片？']

/** 把单个 AgentEvent 合并进助手消息：text 增量拼接到最后一个文本段，工具调用 / 结果更新对应卡片 */
function applyEvent(parts: Part[], ev: any): Part[] {
  const next = [...parts]
  const last = next[next.length - 1]
  switch (ev.type) {
    case 'text':
      if (last?.kind === 'text') next[next.length - 1] = { ...last, text: last.text + ev.delta }
      else next.push({ kind: 'text', text: ev.delta })
      return next
    case 'tool_call':
      next.push({ kind: 'tool', id: ev.id ?? uid(), name: ev.name, input: ev.input, status: 'running' })
      return next
    case 'tool_result': {
      let idx = next.findIndex((p) => p.kind === 'tool' && ev.id && p.id === ev.id)
      if (idx < 0) idx = next.findIndex((p) => p.kind === 'tool' && p.name === ev.name && p.status === 'running')
      const failed = ev.error || Boolean(ev.output?.error)
      if (idx >= 0) next[idx] = { ...(next[idx] as ToolPart), output: ev.output, status: failed ? 'error' : 'done' }
      return next
    }
    case 'fallback':
      // 高级 Agent 内核出错，已自动切到直连：只提示一次
      if (!next.some((p) => p.kind === 'notice')) next.push({ kind: 'notice', text: ev.message || '已切换到兼容模式' })
      return next
    case 'error':
      next.push({ kind: 'error', text: ev.message })
      return next
    default:
      return parts
  }
}

/** 发给 Agent 的历史：用户消息 + 助手的文本内容 */
function toHistory(msgs: Msg[]) {
  return msgs
    .filter((m) => !m.local)
    .map((m) => ({ role: m.role, content: m.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('') }))
    .filter((m) => m.content.trim())
}

export function AssistantPanel() {
  const { localMode } = useAccount()
  const [msgs, setMsgs] = useState<Msg[]>(() => [localMode ? { ...WELCOME, parts: [...WELCOME.parts, OFFLINE_NOTICE] } : WELCOME])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<{ paths: string[]; index: number } | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const demoed = useRef(false)

  // 流式输出时自动跟随到底部；用户向上翻阅时不打扰
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [msgs])

  async function send(text = input) {
    if (!text.trim() || busy) return
    const user: Msg = { id: uid(), role: 'user', parts: [{ kind: 'text', text }] }
    const reply: Msg = { id: uid(), role: 'assistant', parts: [] }
    const history = toHistory([...msgs, user])
    setMsgs((m) => [...m, user, reply])
    setInput('')
    setBusy(true)
    stick.current = true
    const update = (ev: any) => setMsgs((m) => m.map((x) => (x.id === reply.id ? { ...x, parts: applyEvent(x.parts, ev) } : x)))
    try {
      await window.toolbox.agent.chat(history, (ev) => {
        if (ev.type === 'done') setBusy(false)
        else update(ev)
      })
    } catch (e: any) {
      update({ type: 'error', message: String(e?.message ?? e) })
    } finally {
      setBusy(false)
    }
  }

  // 浏览器预览：?demo 时自动演示一轮对话（用于截图）
  useEffect(() => {
    if (demoed.current) return
    demoed.current = true
    if (isMock() && new URLSearchParams(location.search).has('demo')) void send(SUGGESTIONS[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <aside className="glass flex w-[340px] shrink-0 flex-col rounded-xl2">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm font-medium">
        <Bot size={16} className="text-brand" /> AI 助手
        {busy && <span className="h-2 w-2 animate-pulse rounded-full bg-brand-2" />}
        <button title="清空对话" disabled={busy} onClick={() => setMsgs([WELCOME])}
          className="ml-auto grid h-7 w-7 place-items-center rounded-lg text-zinc-500 transition hover:bg-white/10 hover:text-zinc-200 disabled:opacity-40"><Trash2 size={14} /></button>
      </div>
      <div ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}
        className="flex-1 space-y-3 overflow-y-auto p-4">
        {msgs.map((m) => (
          <motion.div key={m.id} initial={m.local ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
            className={m.role === 'user' ? 'ml-8 select-text whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-gradient-to-r from-brand/80 to-brand-2/70 px-3 py-2 text-sm' : 'mr-4 space-y-2'}>
            {m.role === 'user' ? (m.parts[0] as any).text : m.parts.length === 0 ? <Typing /> : m.parts.map((p, i) =>
              p.kind === 'text' ? <div key={i} className="select-text rounded-2xl rounded-tl-sm bg-white/5 px-3 py-2 text-zinc-200"><Markdown text={p.text} /></div>
                : p.kind === 'tool' ? <ToolCard key={p.id} part={p} onOpenImage={(paths, index) => setPreview({ paths, index })} />
                  : p.kind === 'notice' ? <div key={i} className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300"><Info size={12} />{p.text}</div>
                  : <div key={i} className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{p.text}</div>,
            )}
          </motion.div>
        ))}
        {msgs.length === 1 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {SUGGESTIONS.map((s) => (
              <button key={s} onClick={() => send(s)} className="rounded-full border border-line px-3 py-1 text-xs text-zinc-400 transition hover:border-brand/50 hover:text-zinc-200">{s}</button>
            ))}
          </div>
        )}
      </div>
      <div className="p-3">
        <div className="flex items-end gap-2 rounded-2xl border border-line bg-black/20 p-2 focus-within:border-brand/60">
          <textarea rows={2} value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), send())}
            placeholder="输入任务，Enter 发送，Shift+Enter 换行" className="flex-1 resize-none bg-transparent px-2 py-1 text-sm outline-none placeholder:text-zinc-500" />
          <button onClick={() => send()} disabled={busy || !input.trim()} className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-r from-brand to-brand-2 disabled:opacity-50"><Send size={15} /></button>
        </div>
      </div>
      <AssetPreview items={(preview?.paths ?? []).map((path) => ({ path }))} index={preview?.index ?? null}
        onClose={() => setPreview(null)} onIndex={(index) => setPreview((p) => p && { ...p, index })} />
    </aside>
  )
}

function Typing() {
  return (
    <div className="inline-flex gap-1 rounded-2xl rounded-tl-sm bg-white/5 px-3 py-3">
      {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-400" style={{ animationDelay: `${i * 120}ms` }} />)}
    </div>
  )
}
