import { useState } from 'react'
import { RefreshCw, Sparkles } from 'lucide-react'
import { Button, Card, PageHeader } from '../components/ui'

type Lead = { id: string; user: string; text: string; score: number; reason: string; status: string; kind: string }

export function LeadsPage() {
  const [leads, setLeads] = useState<Lead[]>([])
  const [busy, setBusy] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  async function sync() {
    setBusy(true)
    try { setLeads((await window.toolbox.tools.invoke('leads.sync', {})).leads) } finally { setBusy(false) }
  }
  return (
    <div>
      <PageHeader title="抖音获客" desc="自动汇总企业号评论与私信，AI 识别高意向客户并起草回复" />
      <Button onClick={sync} disabled={busy}><RefreshCw size={16} className={busy ? 'animate-spin' : ''} />同步新互动</Button>
      <div className="mt-6 space-y-3">
        {leads.length === 0 && <Card className="text-sm text-zinc-500">暂无线索。先在设置中授权抖音企业号。</Card>}
        {leads.map((l) => (
          <Card key={l.id} className="flex items-start gap-4">
            <div className={`grid h-12 w-12 shrink-0 place-items-center rounded-xl text-sm font-semibold ${l.score >= 80 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`}>{l.score}</div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{l.user} <span className="ml-2 text-xs text-zinc-500">{l.kind === 'comment' ? '评论' : '私信'} · {l.reason}</span></div>
              <div className="mt-1 text-sm text-zinc-300">{l.text}</div>
              {drafts[l.id] && <div className="mt-2 rounded-lg bg-white/5 p-2 text-sm text-zinc-200">{drafts[l.id]}</div>}
            </div>
            <Button variant="ghost" onClick={async () => { const r = await window.toolbox.tools.invoke('leads.draftReply', { leadId: l.id }); setDrafts((d) => ({ ...d, [l.id]: r.draft })) }}>
              <Sparkles size={14} />AI 回复
            </Button>
          </Card>
        ))}
      </div>
    </div>
  )
}
