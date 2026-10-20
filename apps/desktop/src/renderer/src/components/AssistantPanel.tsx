import { useRef, useState } from 'react'
import { Send, Bot, Wrench } from 'lucide-react'
import { motion } from 'framer-motion'

type Msg = { role: 'user' | 'assistant' | 'tool'; content: string }

export function AssistantPanel() {
  const [msgs, setMsgs] = useState<Msg[]>([{ role: 'assistant', content: '你好！我可以帮你生图、做视频、批量剪辑、回复客户。试试：“帮我生成 3 张咖啡店海报”' }])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const end = useRef<HTMLDivElement>(null)

  async function send() {
    if (!input.trim() || busy) return
    const next = [...msgs, { role: 'user' as const, content: input }]
    setMsgs(next); setInput(''); setBusy(true)
    await window.toolbox.agent.chat(next.filter((m) => m.role !== 'tool'), (ev) => {
      if (ev.type === 'text') setMsgs((m) => [...m, { role: 'assistant', content: ev.delta }])
      if (ev.type === 'tool_call') setMsgs((m) => [...m, { role: 'tool', content: `调用 ${ev.name}` }])
      if (ev.type === 'error') setMsgs((m) => [...m, { role: 'assistant', content: `⚠️ ${ev.message}` }])
      if (ev.type === 'done') setBusy(false)
      setTimeout(() => end.current?.scrollIntoView({ behavior: 'smooth' }))
    })
  }

  return (
    <aside className="glass flex w-[340px] shrink-0 flex-col rounded-xl2">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm font-medium">
        <Bot size={16} className="text-brand" /> AI 助手
        {busy && <span className="ml-auto h-2 w-2 animate-pulse rounded-full bg-brand-2" />}
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {msgs.map((m, i) => (
          <motion.div key={i} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
            className={m.role === 'user' ? 'ml-8 rounded-2xl rounded-tr-sm bg-gradient-to-r from-brand/80 to-brand-2/70 px-3 py-2 text-sm'
              : m.role === 'tool' ? 'flex items-center gap-2 text-xs text-zinc-500' : 'mr-6 rounded-2xl rounded-tl-sm bg-white/5 px-3 py-2 text-sm text-zinc-200'}>
            {m.role === 'tool' && <Wrench size={12} />}{m.content}
          </motion.div>
        ))}
        <div ref={end} />
      </div>
      <div className="p-3">
        <div className="flex items-end gap-2 rounded-2xl border border-line bg-black/20 p-2 focus-within:border-brand/60">
          <textarea rows={2} value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), send())}
            placeholder="输入任务，Enter 发送" className="flex-1 resize-none bg-transparent px-2 py-1 text-sm outline-none placeholder:text-zinc-500" />
          <button onClick={send} disabled={busy} className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-r from-brand to-brand-2 disabled:opacity-50"><Send size={15} /></button>
        </div>
      </div>
    </aside>
  )
}
