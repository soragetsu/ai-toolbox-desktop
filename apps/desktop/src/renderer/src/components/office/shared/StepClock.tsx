/**
 * 运行中步骤的「已用 mm:ss」+ 阶段 note。步数不可知的步骤（读片等）不画百分比，只给时间和文字。
 * 纯前端计时：起点用步骤 startedAt，每 5 秒刷新一次，不走 IPC。
 */
import { useEffect, useState } from 'react'

export const CLOCK_TICK_MS = 5000

/** 毫秒 → mm:ss（超过一小时用 h:mm:ss） */
export function fmtElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
    return () => clearInterval(t)
  }, [active])
  return now
}

export function StepClock({ startedAt, note, now, showNote = true }: { startedAt?: number; note?: string; now?: number; showNote?: boolean }) {
  const live = useNow(now === undefined && startedAt !== undefined)
  const at = now ?? live
  return (
    <>
      {startedAt !== undefined && <span data-testid="step-elapsed" className="tabular-nums">已用 {fmtElapsed(at - startedAt)}</span>}
      {showNote && !!note && <span data-testid="step-note">{startedAt !== undefined ? ' · ' : ''}{note}</span>}
    </>
  )
}
