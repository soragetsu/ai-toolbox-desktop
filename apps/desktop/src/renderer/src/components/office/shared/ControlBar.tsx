/** 左下角唯一的控制胶囊：播放 / 速度 / 时间 / 缩放 / 回到全景 / 更多（白卡 + shadow-card，黑白灰） */
import clsx from 'clsx'
import { Building2, Check, Clock, Minus, Moon, MoreHorizontal, Pause, Play, Plus, RefreshCw, Sun, Sunset } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DemoControls } from '../demo/source'
import { TIME_TXT, type TimeMode } from '../studio/lighting'

export const SHADOW_CARD = 'shadow-[0_0_0_.5px_rgba(15,17,21,.07),0_1px_2px_rgba(15,17,21,.04),0_6px_16px_-6px_rgba(15,17,21,.08)]'
export const SHADOW_RAISE = 'shadow-[0_0_0_.5px_rgba(15,17,21,.08),0_2px_4px_rgba(15,17,21,.04),0_16px_36px_-12px_rgba(15,17,21,.16)]'

export const Ctl = ({ on, title, children, onClick, disabled }: { on?: boolean; title: string; children: ReactNode; onClick: () => void; disabled?: boolean }) => (
  <button title={title} aria-label={title} aria-pressed={on} disabled={disabled} onClick={onClick}
    className={clsx('flex h-8 min-w-[32px] items-center justify-center gap-1 rounded-[10px] px-2 text-[12px] transition-colors disabled:opacity-40', on ? 'bg-[#0B0B0C] text-white' : 'text-[#3D3F44] hover:bg-[#ECEDF0]')}>{children}</button>
)
const Sep = () => <span className="mx-1 h-4 w-px bg-[#EEEFF2]" />

const TIMES: TimeMode[] = ['auto', 'day', 'dusk', 'night', 'cycle']
const SPEEDS = [1, 2, 4]

export function ControlBar({ demo, reduced, setReduced, time, setTime, follow, setFollow, onHome, onZoom }: {
  demo?: DemoControls; reduced: boolean; setReduced: (v: boolean) => void; time: TimeMode; setTime: (t: TimeMode) => void; follow: boolean; setFollow: (v: boolean) => void
  onHome: () => void; onZoom: (f: number) => void
}) {
  const [more, setMore] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!more) return
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setMore(false) }
    addEventListener('pointerdown', off); return () => removeEventListener('pointerdown', off)
  }, [more])
  const TimeIcon = time === 'night' ? Moon : time === 'dusk' ? Sunset : time === 'cycle' ? RefreshCw : time === 'day' ? Sun : Clock
  const item = (label: string, on: boolean | null, fn: () => void) => (
    <button key={label} onClick={fn} className="flex h-8 w-full items-center justify-between gap-6 rounded-[8px] px-2.5 text-left text-[12.5px] text-[#0B0B0C] hover:bg-[#F5F6F8]">
      {label}{on === null ? null : <Check size={13} className={on ? 'text-[#0B0B0C]' : 'text-transparent'} />}
    </button>
  )
  return (
    <div ref={box} onPointerDown={(e) => e.stopPropagation()} data-testid="office-controls"
      className={clsx('pointer-events-auto absolute bottom-4 left-4 z-10 flex items-center rounded-[14px] bg-white p-1', SHADOW_CARD)}>
      {demo && <>
        <Ctl title={demo.playing ? '暂停' : '播放'} onClick={() => (demo.playing ? demo.pause() : demo.play())}>{demo.playing ? <Pause size={14} /> : <Play size={14} />}</Ctl>
        <Ctl title={`速度 ${demo.speed}×（点击切换）`} onClick={() => demo.setSpeed(SPEEDS[(SPEEDS.indexOf(demo.speed) + 1) % SPEEDS.length])}><span className="tabular-nums">{demo.speed}×</span></Ctl>
        <Sep />
      </>}
      <Ctl title={`时间：${TIME_TXT[time]}（点击切换）`} onClick={() => setTime(TIMES[(TIMES.indexOf(time) + 1) % TIMES.length])}><TimeIcon size={14} /></Ctl>
      <Sep />
      <Ctl title="缩小" onClick={() => onZoom(1 / 1.25)}><Minus size={14} /></Ctl>
      <Ctl title="回到全景" onClick={onHome}><Building2 size={14} /></Ctl>
      <Ctl title="放大" onClick={() => onZoom(1.25)}><Plus size={14} /></Ctl>
      <Sep />
      <Ctl title="更多" on={more} onClick={() => setMore(!more)}><MoreHorizontal size={14} /></Ctl>
      {more && (
        <div className={clsx('absolute bottom-full left-0 mb-2 min-w-[180px] rounded-[14px] bg-white p-1', SHADOW_RAISE)}>
          <div className="px-2.5 pb-1 pt-1.5 text-[11px] text-[#A3A6AD]">时间 · {TIME_TXT[time]}</div>
          {demo && item('重置演示', null, () => { demo.reset(); setMore(false) })}
          {demo && item('自动批准（演示）', demo.autoApprove, () => demo.setAutoApprove(!demo.autoApprove))}
          {item('减少动画', reduced, () => setReduced(!reduced))}
          {item('点员工时镜头跟随', follow, () => setFollow(!follow))}
        </div>
      )}
    </div>
  )
}
