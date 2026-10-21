import { createContext, useContext } from 'react'
import type { PageId } from '../components/Sidebar'

/** 页面内跳转（例如工作台卡片上的「去生图」）与 AI 助手面板开关；query 附在 hash 上（#/video?image=…），由目标页读取一次 */
export type Nav = { page: PageId; go: (p: PageId, query?: string) => void; assistantOpen: boolean; toggleAssistant: (open?: boolean) => void }
export const NavCtx = createContext<Nav>({ page: 'home', go: () => {}, assistantOpen: false, toggleAssistant: () => {} })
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
