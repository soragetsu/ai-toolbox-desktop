import { useEffect, useState } from 'react'
import { AnimatePresence, MotionConfig, PresenceContext, motion } from 'framer-motion'
import { TitleBar } from './components/TitleBar'
import { Sidebar, type PageId } from './components/Sidebar'
import { AssistantPanel } from './components/AssistantPanel'
import { ExpertHall } from './components/assistant/ExpertHall'
import { Wallpaper } from './components/Wallpaper'
import { HomePage } from './pages/Home'
import { ImagePage } from './pages/Image'
import { VideoPage } from './pages/Video'
import { EditorPage } from './pages/Editor'
import { ServicePage } from './pages/Service'
import { LeadsPage } from './pages/Leads'
import { FloatPanel } from './pages/leads/FloatPanel'
import { LoginPage } from './pages/Login'
import { SettingsPage } from './pages/Settings'
import { AccountProvider, useAccount } from './lib/account'
import { AppearanceProvider } from './lib/appearance'
import { NavCtx } from './lib/nav'
import { WindowStateProvider } from './lib/window'
import { EASE } from './lib/motion'

const PAGES: Record<PageId, () => JSX.Element | null> = {
  home: HomePage, image: ImagePage, video: VideoPage, editor: EditorPage, service: ServicePage, leads: LeadsPage, settings: SettingsPage,
}
/** 需要铺满一屏的 bento 页面（内部自行处理滚动） */
const FILL: Partial<Record<PageId, true>> = { home: true, image: true }

/** 页面路由同步到 location.hash（#/image），便于刷新保持页面、截图时直达指定页面 */
const pageFromHash = (): PageId => {
  const id = location.hash.replace(/^#\/?/, '').split('?')[0] as PageId
  return id in PAGES ? id : 'home'
}

const ASSISTANT_KEY = 'toolbox:assistantOpen'
/** #/float/*：悬浮小窗（抖音工作台旁的助手面板），透明窗口，不带侧栏与登录页 */
const FLOAT = /^#\/?float\//.test(location.hash)
if (FLOAT) document.documentElement.setAttribute('data-float', '')

export default function App() {
  if (FLOAT) {
    return (
      <MotionConfig reducedMotion="user">
        <AppearanceProvider>
          <FloatPanel />
        </AppearanceProvider>
      </MotionConfig>
    )
  }
  return (
    // reducedMotion="user"：系统开启“减少动态效果”时只保留透明度过渡
    <MotionConfig reducedMotion="user">
      <AppearanceProvider>
        <AccountProvider>
          <WindowStateProvider>
            <Wallpaper />
            <AuthGate />
          </WindowStateProvider>
        </AccountProvider>
      </AppearanceProvider>
    </MotionConfig>
  )
}

/** 未登录时显示全屏登录页 */
function AuthGate() {
  const { ready, user } = useAccount()
  if (ready && user) return <Shell />
  return (
    <div className="glass-win relative z-[1] flex h-full flex-col p-3">
      <TitleBar brand />
      {ready && <LoginPage />}
    </div>
  )
}

function Shell() {
  const [page, setPage] = useState<PageId>(pageFromHash)
  const [assistantOpen, setAssistantOpen] = useState(() => new URLSearchParams(location.search).has('demo') || localStorage.getItem(ASSISTANT_KEY) === '1')
  useEffect(() => {
    const onHash = () => setPage(pageFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const go = (p: PageId, query?: string) => {
    history.replaceState(null, '', `${location.pathname}${location.search}#/${p}${query ? `?${query}` : ''}`)
    setPage(p)
  }
  // 专家团大厅：浏览器预览 ?experts 时默认展开
  const [hallOpen, setHallOpen] = useState(() => new URLSearchParams(location.search).has('experts'))
  const toggleAssistant = (open?: boolean) => setAssistantOpen((v) => {
    const next = open ?? !v
    localStorage.setItem(ASSISTANT_KEY, next ? '1' : '0')
    return next
  })
  const Page = PAGES[page]
  return (
    <NavCtx.Provider value={{ page, go, assistantOpen, toggleAssistant }}>
      {/* 最外层铺满窗口、不画圆角 / 外边距：Win11 由系统 DWM 提供窗口圆角与阴影，最大化时自动直角 */}
      {/* 大厅展开时背后的主界面略缩小（模糊变暗由大厅的遮罩层负责，不在这里加 filter，否则子元素毛玻璃会失效） */}
      <motion.div className="glass-win relative z-[1] flex h-full" initial={false} animate={{ scale: hallOpen ? 0.98 : 1 }}
        transition={{ duration: 0.5, ease: EASE }} style={{ pointerEvents: hallOpen ? 'none' : undefined }} aria-hidden={hallOpen || undefined}>
        <Sidebar current={page} onChange={go} assistantOpen={hallOpen} onAssistant={() => setHallOpen((v) => !v)} />
        <div className="flex min-w-0 flex-1 gap-3 p-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <TitleBar assistant={{ open: assistantOpen, toggle: () => toggleAssistant() }} />
          <main className="relative mt-2 min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-testid="page-scroll">
            {/* initial={false}：首屏不做页面级淡入，动画不执行时内容也可见；页面切换时淡入上移 */}
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={page} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.28, ease: EASE }} className={FILL[page] ? 'h-full min-h-[640px]' : 'min-h-full pb-1'}>
                {/* 重置 presence 上下文：首屏卡片仍可依次浮入（无头 / ?noanim / 减少动态效果时由 configureMotion 跳过动画） */}
                <PresenceContext.Provider value={null}>
                  <Page />
                </PresenceContext.Provider>
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
        <AssistantPanel open={assistantOpen} onClose={() => toggleAssistant(false)} />
        </div>
      </motion.div>
      <ExpertHall open={hallOpen} onOpenChange={setHallOpen} hideCapsule={assistantOpen}
        onSidePanel={() => { setHallOpen(false); toggleAssistant(true) }} />
    </NavCtx.Provider>
  )
}
