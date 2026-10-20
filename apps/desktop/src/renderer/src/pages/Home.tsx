import { Image, Clapperboard, Scissors, Headset, Magnet } from 'lucide-react'
import { Card } from '../components/ui'

const STATS = [
  { label: '今日生成图片', value: '0', icon: Image },
  { label: '今日生成视频', value: '0', icon: Clapperboard },
  { label: '批量剪辑导出', value: '0', icon: Scissors },
  { label: '客服自动回复', value: '0', icon: Headset },
  { label: '新增线索', value: '0', icon: Magnet },
]

export function HomePage() {
  return (
    <div>
      <h1 className="text-3xl font-semibold tracking-tight">欢迎回来 👋</h1>
      <p className="mt-2 text-zinc-400">一句话交给右侧 AI 助手，或从左侧选择模块开始。</p>
      <div className="mt-8 grid grid-cols-5 gap-4">
        {STATS.map(({ label, value, icon: Icon }) => (
          <Card key={label}>
            <Icon size={18} className="text-brand" />
            <div className="mt-4 text-3xl font-semibold">{value}</div>
            <div className="mt-1 text-xs text-zinc-400">{label}</div>
          </Card>
        ))}
      </div>
      <Card className="mt-6 bg-gradient-to-br from-brand/15 to-brand-2/5">
        <div className="text-sm font-medium">快速开始</div>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-zinc-300">
          <li>设置 → 选择生图模式：本地 ComfyUI 或 云端</li>
          <li>自动客服 → 导入产品资料生成知识库</li>
          <li>抖音获客 → 授权你的企业号</li>
        </ol>
      </Card>
    </div>
  )
}
