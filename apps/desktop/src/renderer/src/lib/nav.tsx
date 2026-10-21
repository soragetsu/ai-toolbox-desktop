import { createContext, useContext } from 'react'
import type { PageId } from '../components/Sidebar'

/** 页面内跳转（例如工作台卡片上的「去生图」）与 AI 助手面板开关 */
export type Nav = { page: PageId; go: (p: PageId) => void; assistantOpen: boolean; toggleAssistant: (open?: boolean) => void }
export const NavCtx = createContext<Nav>({ page: 'home', go: () => {}, assistantOpen: false, toggleAssistant: () => {} })
export const useNav = () => useContext(NavCtx)
