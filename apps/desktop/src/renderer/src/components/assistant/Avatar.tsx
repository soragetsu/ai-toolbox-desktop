import { forwardRef, type CSSProperties } from 'react'
import clsx from 'clsx'
import { motionSkipped } from '../../lib/motion'
import { assetUrl } from '../AssetPreview'
import type { Expert } from './types'

/** 专家头像：主题色渐变圆 + 白色图形（自建角色可用生成的图片）；working 时外圈转动 */
export const Avatar = forwardRef<HTMLSpanElement, { expert?: Expert; size?: number; working?: boolean; className?: string; style?: CSSProperties; railId?: string }>(
  function Avatar({ expert, size = 28, working, className, style, railId }, ref) {
    const c = expert?.color ?? '#888', c2 = expert?.color2 ?? '#bbb'
    return (
      <span ref={ref} data-rail-av={railId} className={clsx('xp-av relative grid shrink-0 place-items-center rounded-full', working && 'xp-work', className)}
        style={{ width: size, height: size, background: `linear-gradient(135deg, ${c}, ${c2})`, ['--c' as any]: c, ...style }}>
        {expert?.avatar
          ? <img src={assetUrl(expert.avatar)} alt="" draggable={false} className="h-full w-full rounded-full object-cover" />
          : <svg viewBox="0 0 24 24" aria-hidden="true" className="h-[62%] w-[62%]" dangerouslySetInnerHTML={{ __html: expert?.glyph ?? '' }} />}
      </span>
    )
  },
)

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)

/**
 * 头像从 from 飞到 to：每帧重新测量目标位置（列表滚动、布局变化时落点不偏），
 * 中途抬高画出弧线，落地后在目标上荡开主题色波纹。
 */
export function flyAvatar(from: Element | null, to: HTMLElement | null, duration = 620) {
  if (!from || !to) return Promise.resolve()
  if (motionSkipped()) { ripple(to); return Promise.resolve() }
  const a = from.getBoundingClientRect()
  if (!a.width || !to.getBoundingClientRect().width) return Promise.resolve()
  const clone = from.cloneNode(true) as HTMLElement
  clone.classList.remove('xp-work', 'xp-sense', 'xp-on')
  clone.removeAttribute('data-rail-av')
  Object.assign(clone.style, { position: 'fixed', left: '0px', top: '0px', width: a.width + 'px', height: a.height + 'px', zIndex: '80', margin: '0', transformOrigin: '0 0', pointerEvents: 'none', transition: 'none', transform: `translate(${a.left}px, ${a.top}px)` })
  document.body.append(clone)
  to.style.visibility = 'hidden'
  return new Promise<void>((resolve) => {
    const t0 = performance.now()
    const frame = (now: number) => {
      const t = Math.min(1, (now - t0) / duration), k = easeOut(t)
      const b = to.getBoundingClientRect()
      const x = a.left + (b.left - a.left) * k
      const y = a.top + (b.top - a.top) * k - Math.sin(Math.PI * t) * 28
      const s = (1 + (b.width / a.width - 1) * k) * (1 + Math.sin(Math.PI * t) * 0.12)
      clone.style.transform = `translate(${x}px, ${y}px) scale(${s})`
      if (t < 1 && to.isConnected) return void requestAnimationFrame(frame)
      clone.remove()
      to.style.visibility = ''
      ripple(to)
      resolve()
    }
    requestAnimationFrame(frame)
  })
}

export function ripple(target: HTMLElement) {
  if (motionSkipped()) return
  const r = document.createElement('span')
  r.className = 'pointer-events-none absolute inset-0 rounded-full'
  r.style.border = '2px solid var(--c)'
  target.append(r)
  r.animate([{ transform: 'scale(1)', opacity: 0.7 }, { transform: 'scale(2.8)', opacity: 0 }], { duration: 700, easing: 'ease-out' }).finished.then(() => r.remove(), () => r.remove())
}
