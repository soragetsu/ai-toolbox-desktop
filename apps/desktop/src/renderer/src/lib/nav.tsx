import { createContext, useContext } from 'react'
import type { PageId } from '../components/Sidebar'

/** 页面内跳转（例如工作台卡片上的「去生图」）；query 附在 hash 上（#/video?image=…），由目标页读取一次 */
export type Nav = {
  page: PageId
  go: (p: PageId, query?: string) => void
  /** 工具页「交给仓仓」：把草稿带进新对话 */
  handoff: (text: string) => void
}
export const NavCtx = createContext<Nav>({ page: 'home', go: () => {}, handoff: () => {} })
export const useNav = () => useContext(NavCtx)

/** 读取并移除 hash 上的一次性参数（#/video?image=… → #/video） */
export function takeHashParam(key: string) {
  const [path, qs = ''] = location.hash.split('?')
  const q = new URLSearchParams(qs)
  const v = q.get(key)
  if (v == null) return null
  q.delete(key)
  const rest = q.toString()
  history.replaceState(null, '', `${location.pathname}${location.search}${path}${rest ? `?${rest}` : ''}`)
  return v
}
