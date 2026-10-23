/** 角落的小控制条（小而不抢眼）+ 小地图 + 专业模式入口；两个场景共用 */
import clsx from 'clsx'
import { Building2, Clock, Map as MapIcon, Minus, Moon, Pause, Play, Plus, RefreshCw, RotateCcw, Sun, Sunset } from 'lucide-react'
import type { ReactNode, RefObject } from 'react'
import type { DemoControls } from '../demo/source'
import { TIME_TXT, type TimeMode } from '../studio/lighting'

const Pill = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div onPointerDown={(e) => e.stopPropagation()} className={clsx('pointer-events-auto flex items-center gap-0.5 rounded-xl border border-white/60 bg-[#fffaf0]/85 p-1 text-[12px] text-[#5a4b3a] shadow-[0_6px_18px_rgba(70,50,20,.14)] backdrop-blur', className)}>{children}</div>
)
export const Ctl = ({ on, title, children, onClick, disabled }: { on?: boolean; title: string; children: ReactNode; onClick: () => void; disabled?: boolean }) => (
  <button title={title} aria-label={title} aria-pressed={on} disabled={disabled} onClick={onClick}
    className={clsx('flex h-7 min-w-[28px] items-center justify-center gap-1 rounded-lg px-1.5 transition-colors disabled:opacity-40', on ? 'bg-[#5a4b3a] text-white' : 'hover:bg-[#f0e5d2]')}>{children}</button>
)
const Sep = () => <span className="mx-0.5 h-4 w-px bg-[#e3d5bd]" />

const TIMES: TimeMode[] = ['auto', 'day', 'dusk', 'night', 'cycle']

export function ControlBar({ demo, reduced, setReduced, time, setTime, follow, setFollow }: {
  demo?: DemoControls; reduced: boolean; setReduced: (v: boolean) => void; time: TimeMode; setTime: (t: TimeMode) => void; follow: boolean; setFollow: (v: boolean) => void
}) {
  return (
    <Pill className="absolute bottom-3 left-3 z-10" >
      {demo && <>
        <Ctl title={demo.playing ? '暂停' : '播放'} onClick={() => (demo.playing ? demo.pause() : demo.play())}>{demo.playing ? <Pause size={13} /> : <Play size={13} />}</Ctl>
        {[1, 2, 4].map((n) => <Ctl key={n} title={`${n} 倍速`} on={demo.speed === n} onClick={() => demo.setSpeed(n)}>{n}×</Ctl>)}
        <Ctl title="重置演示" onClick={() => demo.reset()}><RotateCcw size={13} /></Ctl>
        <Ctl title="自动批准（演示）" on={demo.autoApprove} onClick={() => demo.setAutoApprove(!demo.autoApprove)}>自动批准</Ctl>
        <Sep />
      </>}
      <Ctl title={`时间：${TIME_TXT[time]}（点击切换）`} onClick={() => setTime(TIMES[(TIMES.indexOf(time) + 1) % TIMES.length])}>{time === 'night' ? <Moon size={13} /> : time === 'dusk' ? <Sunset size={13} /> : time === 'cycle' ? <RefreshCw size={13} /> : time === 'day' ? <Sun size={13} /> : <Clock size={13} />}<span>{TIME_TXT[time]}</span></Ctl>
      <Ctl title="减少动画" on={reduced} onClick={() => setReduced(!reduced)}>减少动画</Ctl>
      <Ctl title="点员工时镜头跟随" on={follow} onClick={() => setFollow(!follow)}>跟随</Ctl>
    </Pill>
  )
}

export function CameraBar({ minimap, onHome, onOverview, onZoom }: { minimap: RefObject<HTMLCanvasElement>; onHome: () => void; onOverview: () => void; onZoom: (f: number) => void }) {
  return (
    <div className="absolute bottom-3 right-3 z-10 flex flex-col items-end gap-1.5">
      <Pill className="!p-1.5"><canvas ref={minimap} width={176} height={120} title="小地图：点哪看哪" className="block h-[120px] w-[176px] cursor-pointer rounded-lg bg-[#e8e2d4]" /></Pill>
      <Pill>
        <Ctl title="回到办公室" onClick={onHome}><Building2 size={13} />回到办公室</Ctl>
        <Ctl title="全景" onClick={onOverview}><MapIcon size={13} />全景</Ctl>
        <Sep />
        <Ctl title="缩小" onClick={() => onZoom(1 / 1.25)}><Minus size={13} /></Ctl>
        <Ctl title="放大" onClick={() => onZoom(1.25)}><Plus size={13} /></Ctl>
      </Pill>
    </div>
  )
}
