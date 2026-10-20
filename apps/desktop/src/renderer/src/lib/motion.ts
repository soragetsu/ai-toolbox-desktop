import { MotionGlobalConfig, type Transition, type Variants } from 'framer-motion'

/**
 * 入场动画兜底：framer-motion 的 opacity 动画走 WAAPI，在无头 Chromium 截图 / 后台标签页等环境里
 * 时间线可能不推进，元素会停在 initial 的 opacity:0 导致白屏。
 * 以下情况直接跳过动画（元素立即处于最终状态）：
 * - 用户开启了“减少动态效果”
 * - 自动化 / 无头环境（navigator.webdriver、HeadlessChrome UA）
 * - URL 带 ?noanim
 * URL 带 ?anim 时强制开启（仅用于在无头环境下自检动效）。
 */
export function configureMotion() {
  const q = new URLSearchParams(location.search)
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const headless = navigator.webdriver || /HeadlessChrome/.test(navigator.userAgent)
  const forced = q.has('noanim')
  if ((reduce || headless || forced) && !q.has('anim')) MotionGlobalConfig.skipAnimations = true
  if (MotionGlobalConfig.skipAnimations) document.documentElement.setAttribute('data-noanim', '')
  return MotionGlobalConfig.skipAnimations
}

export const motionSkipped = () => Boolean(MotionGlobalConfig.skipAnimations)

/** 设计稿统一缓动：cubic-bezier(.2,.8,.2,1) */
export const EASE = [0.2, 0.8, 0.2, 1] as const
/** 弹簧：侧边栏高亮块、分段控件滑块 */
export const SPRING: Transition = { type: 'spring', stiffness: 520, damping: 34, mass: 0.9 }
/** 带一点回弹的弹簧：竖条升起等 */
export const BOUNCE = [0.34, 1.5, 0.64, 1] as const

/** 容器：子元素依次浮入，间隔 70ms */
export const stagger = (delay = 0.04, gap = 0.07): Variants => ({
  hidden: {},
  show: { transition: { staggerChildren: gap, delayChildren: delay } },
})

/** 卡片入场：y 14→0、scale .985→1、opacity 0→1 */
export const rise: Variants = {
  hidden: { opacity: 0, y: 14, scale: 0.985 },
  show: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.7, ease: EASE } },
}

/** 列表行入场（线索、消息等） */
export const rowIn: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EASE } },
}

/** 弹窗 / 预览：缩放 + 模糊淡入 */
export const popIn = {
  initial: { opacity: 0, scale: 0.96, y: 8, filter: 'blur(8px)' },
  animate: { opacity: 1, scale: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.35, ease: EASE } },
  exit: { opacity: 0, scale: 0.97, y: 6, filter: 'blur(6px)', transition: { duration: 0.2, ease: EASE } },
}
export const fadeIn = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.25 } },
  exit: { opacity: 0, transition: { duration: 0.2 } },
}
