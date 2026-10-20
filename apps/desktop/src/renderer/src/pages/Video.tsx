import { useState } from 'react'
import { Clapperboard } from 'lucide-react'
import { Button, Card, PageHeader, inputCls } from '../components/ui'

export function VideoPage() {
  const [prompt, setPrompt] = useState('')
  const [videos, setVideos] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  async function run() {
    setBusy(true)
    try { setVideos((await window.toolbox.tools.invoke('video.generate', { prompt })).videos) } finally { setBusy(false) }
  }
  return (
    <div>
      <PageHeader title="AI 生视频" desc="文生视频 / 图生视频，建议 16GB 以上显存或使用云端模式" />
      <Card className="space-y-4">
        <textarea rows={4} className={inputCls} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="镜头缓慢推进，一杯拿铁冒着热气，窗外下着小雨…" />
        <Button disabled={!prompt || busy} onClick={run}><Clapperboard size={16} />{busy ? '生成中…' : '生成视频'}</Button>
      </Card>
      <div className="mt-6 grid grid-cols-3 gap-4">{videos.map((v) => <video key={v} src={`file://${v}`} controls className="rounded-xl2" />)}</div>
    </div>
  )
}
