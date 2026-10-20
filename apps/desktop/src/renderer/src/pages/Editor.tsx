import { Scissors, Upload } from 'lucide-react'
import { Button, Card, PageHeader } from '../components/ui'

const STEPS = ['导入素材', 'AI 写脚本', '字幕 / 配音', '选择模板', '批量导出']

export function EditorPage() {
  return (
    <div>
      <PageHeader title="信息流剪辑" desc="一组素材，批量混剪出多个版本，适配抖音 / 快手 / 视频号竖屏投放" />
      <div className="mb-6 flex gap-2">
        {STEPS.map((s, i) => (
          <div key={s} className="flex flex-1 items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs text-zinc-300">
            <span className="grid h-5 w-5 place-items-center rounded-full bg-brand/30 text-[10px]">{i + 1}</span>{s}
          </div>
        ))}
      </div>
      <Card className="grid h-64 place-items-center border-dashed">
        <div className="text-center">
          <Upload className="mx-auto text-zinc-500" />
          <p className="mt-3 text-sm text-zinc-400">拖入视频片段、BGM、字幕文件</p>
          <Button className="mt-4"><Scissors size={16} />开始批量混剪</Button>
        </div>
      </Card>
    </div>
  )
}
