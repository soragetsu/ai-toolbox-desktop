import { useState } from 'react'
import { Wand2 } from 'lucide-react'
import { Button, Card, PageHeader, inputCls } from '../components/ui'

const RATIOS = [{ l: '1:1', w: 1024, h: 1024 }, { l: '3:4', w: 896, h: 1152 }, { l: '9:16', w: 768, h: 1344 }, { l: '16:9', w: 1344, h: 768 }]

export function ImagePage() {
  const [prompt, setPrompt] = useState('')
  const [ratio, setRatio] = useState(RATIOS[0])
  const [count, setCount] = useState(2)
  const [images, setImages] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function run() {
    setBusy(true); setErr('')
    try {
      const r = await window.toolbox.tools.invoke('image.generate', { prompt, width: ratio.w, height: ratio.h, count })
      setImages((x) => [...r.images, ...x])
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }

  return (
    <div>
      <PageHeader title="AI 生图" desc="基于 ComfyUI 工作流，支持本地显卡或云端算力" />
      <div className="grid grid-cols-[360px_1fr] gap-6">
        <Card className="space-y-5">
          <div>
            <label className="mb-2 block text-xs text-zinc-400">画面描述</label>
            <textarea rows={6} className={inputCls} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="例如：极简风咖啡店海报，暖色调，晨光，高级感" />
          </div>
          <div>
            <label className="mb-2 block text-xs text-zinc-400">比例</label>
            <div className="grid grid-cols-4 gap-2">
              {RATIOS.map((r) => (
                <button key={r.l} onClick={() => setRatio(r)} className={`rounded-lg border py-2 text-xs transition ${ratio.l === r.l ? 'border-brand bg-brand/20' : 'border-line hover:bg-white/5'}`}>{r.l}</button>
              ))}
            </div>
          </div>
          <div>
            <label className="mb-2 block text-xs text-zinc-400">数量：{count}</label>
            <input type="range" min={1} max={8} value={count} onChange={(e) => setCount(+e.target.value)} className="w-full accent-violet-500" />
          </div>
          <Button className="w-full" disabled={!prompt || busy} onClick={run}><Wand2 size={16} />{busy ? '生成中…' : '立即生成'}</Button>
          {err && <p className="text-xs text-red-400">{err}</p>}
        </Card>
        <div className="grid auto-rows-[220px] grid-cols-3 gap-4">
          {images.length === 0 && <div className="col-span-3 grid place-items-center rounded-xl2 border border-dashed border-line text-sm text-zinc-500">生成的图片会出现在这里</div>}
          {images.map((src) => <img key={src} src={`file://${src}`} className="h-full w-full rounded-xl2 object-cover" />)}
        </div>
      </div>
    </div>
  )
}
