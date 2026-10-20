import { useState } from 'react'
import { BookOpen, MessageSquare } from 'lucide-react'
import { Button, Card, PageHeader, inputCls } from '../components/ui'

export function ServicePage() {
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [a, setA] = useState('')
  return (
    <div>
      <PageHeader title="AI 自动客服" desc="导入资料即可上岗，支持抖音企业号私信、企业微信，敏感问题自动转人工" />
      <div className="grid grid-cols-2 gap-6">
        <Card className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-medium"><BookOpen size={16} className="text-brand" />知识库</div>
          <input className={inputCls} placeholder="资料标题，如：价格表" value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea rows={8} className={inputCls} placeholder="粘贴产品介绍、价格、FAQ…" value={text} onChange={(e) => setText(e.target.value)} />
          <Button onClick={() => window.toolbox.tools.invoke('service.addKnowledge', { title, text }).then(() => { setTitle(''); setText('') })}>加入知识库</Button>
        </Card>
        <Card className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-medium"><MessageSquare size={16} className="text-brand-2" />测试对话</div>
          <input className={inputCls} placeholder="模拟客户提问" value={q} onChange={(e) => setQ(e.target.value)} />
          <Button variant="ghost" onClick={async () => setA((await window.toolbox.tools.invoke('service.reply', { question: q })).answer)}>试一下</Button>
          {a && <div className="rounded-xl bg-white/5 p-3 text-sm">{a}</div>}
        </Card>
      </div>
    </div>
  )
}
