import { Minus, Square, X } from 'lucide-react'
import { BrandMark } from './BrandMark'
import { BRAND } from '../../../shared/brand'
import { TrafficLights } from './TrafficLights'
import { useWindowState } from '../lib/window'

/** 极简窗口栏：不再放主题色点；Windows 使用与 v3 一致的线性窗口控件。 */
export function TitleBar({ brand }: { brand?: boolean }) {
  const { maximized, platform } = useWindowState()
  const win = window.toolbox.win
  return (
    <div className="drag relative z-10 flex h-[var(--titlebar-h)] shrink-0 items-center px-3">
      {brand && platform === 'darwin' && <TrafficLights className="mr-3" />}
      {brand && <div className="flex items-center gap-2.5 text-[13px] font-semibold text-ink"><BrandMark size={18} />{BRAND.short}</div>}
      {platform !== 'darwin' && <div className="no-drag ml-auto flex h-full items-center" role="group" aria-label="窗口控制">
        <button onClick={() => win.minimize()} aria-label="最小化" title="最小化" className="grid h-full w-11 place-items-center text-[var(--ink-2)] transition hover:bg-[var(--bg-hover)]"><Minus size={14} strokeWidth={1.4} /></button>
        <button onClick={() => win.maximize()} aria-label={maximized ? '还原' : '最大化'} title={maximized ? '还原' : '最大化'} className="grid h-full w-11 place-items-center text-[var(--ink-2)] transition hover:bg-[var(--bg-hover)]"><Square size={11} strokeWidth={1.4} /></button>
        <button onClick={() => win.close()} aria-label="关闭" title="关闭" className="grid h-full w-11 place-items-center text-[var(--ink-2)] transition hover:bg-[#E81123] hover:text-white"><X size={15} strokeWidth={1.4} /></button>
      </div>}
    </div>
  )
}
