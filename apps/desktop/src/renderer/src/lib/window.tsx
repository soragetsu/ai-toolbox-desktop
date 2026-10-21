import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import type { WindowState } from '../../../preload'

const DEFAULT: WindowState = { focused: true, maximized: false, platform: 'win32' }
const WinCtx = createContext<WindowState>(DEFAULT)

/**
 * 窗口状态（主进程 win:state 推送）：聚焦 / 最大化 / 平台。
 * 同时写到 <html data-win-blur / data-win-max>，供 CSS 使用（红绿灯失焦变灰、最大化去圆角）。
 */
export function WindowStateProvider({ children }: { children: ReactNode }) {
  const [s, setS] = useState<WindowState>(DEFAULT)
  useEffect(() => {
    const w = window.toolbox.win as Partial<typeof window.toolbox.win>
    w.state?.().then(setS).catch(() => {})
    const off = w.onState?.(setS)
    // 兜底：DOM 的 focus / blur 也能反映 BrowserWindow 失焦
    const f = () => setS((x) => ({ ...x, focused: true }))
    const b = () => setS((x) => ({ ...x, focused: document.hasFocus() && !new URLSearchParams(location.search).has('blur') }))
    window.addEventListener('focus', f)
    window.addEventListener('blur', b)
    return () => { off?.(); window.removeEventListener('focus', f); window.removeEventListener('blur', b) }
  }, [])
  useLayoutEffect(() => {
    const d = document.documentElement
    d.toggleAttribute('data-win-blur', !s.focused)
    d.toggleAttribute('data-win-max', s.maximized)
  }, [s])
  return <WinCtx.Provider value={s}>{children}</WinCtx.Provider>
}

export const useWindowState = () => useContext(WinCtx)
