import { useWindowState } from '../lib/window'

/**
 * 苹果风窗口控制「红绿灯」：红 = 关闭、黄 = 最小化、绿 = 最大化 / 还原。
 * 12px 圆点、间距 8px；鼠标移入整组显示 × − + 图标；窗口失焦时变灰（悬停时恢复颜色）。
 * 整组 no-drag，周围区域仍可拖动窗口（双击拖动区由系统最大化 / 还原）。
 * macOS 使用系统自带红绿灯（titleBarStyle: hidden + trafficLightPosition），这里只占位。
 */
export function TrafficLights({ className = '' }: { className?: string }) {
  const { maximized, platform } = useWindowState()
  if (platform === 'darwin') return <div className={`h-3 w-[52px] shrink-0 ${className}`} aria-hidden />
  const w = window.toolbox.win
  return (
    <div className={`tl no-drag flex shrink-0 items-center gap-2 ${className}`} role="group" aria-label="窗口控制" data-testid="traffic-lights">
      <button className="tl-dot tl-close" title="关闭" aria-label="关闭" onClick={() => w.close()}>
        <svg viewBox="0 0 12 12" aria-hidden><path d="M3.8 3.8l4.4 4.4M8.2 3.8L3.8 8.2" /></svg>
      </button>
      <button className="tl-dot tl-min" title="最小化" aria-label="最小化" onClick={() => w.minimize()}>
        <svg viewBox="0 0 12 12" aria-hidden><path d="M3.2 6h5.6" /></svg>
      </button>
      <button className="tl-dot tl-max" title={maximized ? '还原' : '最大化'} aria-label={maximized ? '还原' : '最大化'} onClick={() => w.maximize()}>
        <svg viewBox="0 0 12 12" aria-hidden><path d="M6 3.2v5.6M3.2 6h5.6" /></svg>
      </button>
    </div>
  )
}
