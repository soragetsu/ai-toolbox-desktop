import { MotionGlobalConfig } from 'framer-motion'

/**
 * 入场动画兜底：framer-motion 的 opacity 动画走 WAAPI，在无头 Chromium 截图 / 后台标签页等环境里
 * 时间线可能不推进，元素会停在 initial 的 opacity:0 导致白屏。
 * 以下情况直接跳过动画（元素立即处于最终状态）：
 * - 用户开启了“减少动态效果”
 * - 自动化 / 无头环境（navigator.webdriver、HeadlessChrome UA）
 * - URL 带 ?noanim
 */
export function configureMotion() {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const headless = navigator.webdriver || /HeadlessChrome/.test(navigator.userAgent)
  const forced = new URLSearchParams(location.search).has('noanim')
  if (reduce || headless || forced) MotionGlobalConfig.skipAnimations = true
  return MotionGlobalConfig.skipAnimations
}
