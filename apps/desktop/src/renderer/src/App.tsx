import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, MotionConfig, PresenceContext, motion } from 'framer-motion'
import { TitleBar } from './components/TitleBar'
import { Sidebar, type PageId } from './components/Sidebar'
import { ExpertHall } from './components/assistant/ExpertHall'
import { hostOf, useExperts } from './components/assistant/experts'
import { useThreads, workingExperts } from './components/assistant/useThreads'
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
import { OfficePage } from './components/office/OfficePage'
import { AccountProvider, useAccount } from './lib/account'
import { AppearanceProvider } from './lib/appearance'
import { NavCtx } from './lib/nav'
import { WindowStateProvider } from './lib/window'
import { EASE } from './lib/motion'

const PAGES: Record<PageId, () => JSX.Element | null> = {
  home: HomePage, image: ImagePage, video: VideoPage, editor: EditorPage, service: ServicePage, leads: LeadsPage, settings: SettingsPage,
  office: OfficePage,
}
/** 需要铺满一屏的 bento 页面（内部自行处理滚动） */
const FILL: Partial<Record<PageId, true>> = { home: true, image: true, office: true }

/** 页面路由同步到 location.hash（#/image），便于刷新保持页面、截图时直达指定页面 */
const pageFromHash = (): PageId => {
  const id = location.hash.replace(/^#\/?/, '').split('?')[0] as PageId
  return id in PAGES ? id : 'home'
}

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
  useEffect(() => {
    const onHash = () => setPage(pageFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const go = (p: PageId, query?: string) => {
    history.replaceState(null, '', `${location.pathname}${location.search}#/${p}${query ? `?${query}` : ''}`)
    setPage(p)
  }
  // 专家团：大厅开关、会话状态与侧栏入口卡共用同一份；浏览器预览 ?experts 时默认展开
  const [hallOpen, setHallOpen] = useState(() => new URLSearchParams(location.search).has('experts'))
  const { experts, reload } = useExperts()
  const host = hostOf(experts)
  const { threads, busy, send, forward, reset } = useThreads(host)
  const working = useMemo(() => workingExperts(threads), [threads])
  const anyBusy = Object.values(busy).some(Boolean)
  const hubRef = useRef<HTMLButtonElement>(null)
  // 大厅关着时专家跑完一轮，入口卡记一个未读；打开大厅即清零
  const [unread, setUnread] = useState(0)
  const wasBusy = useRef(false)
  useEffect(() => {
    if (anyBusy) { wasBusy.current = true; return }
    if (wasBusy.current && !hallOpen) setUnread((n) => n + 1)
    wasBusy.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyBusy])
  useEffect(() => { if (hallOpen) setUnread(0) }, [hallOpen])
  const Page = PAGES[page]
  return (
    <NavCtx.Provider value={{ page, go }}>
      {/* 最外层铺满窗口、不画圆角 / 外边距：Win11 由系统 DWM 提供窗口圆角与阴影，最大化时自动直角 */}
      <motion.div className="glass-win relative z-[1] flex h-full" initial={false}>
        {/* 侧栏始终可见：大厅只盖住右侧主区域，入口卡就是大厅的展开起点 */}
        <Sidebar current={page} onChange={(p) => { setHallOpen(false); go(p) }} experts={experts} working={working} busy={anyBusy} unread={unread}
          hubRef={hubRef} onExperts={() => setHallOpen((v) => !v)} />
        {/* 大厅展开时主区域略缩小（模糊变暗由大厅的遮罩层负责，不在这里加 filter，否则子元素毛玻璃会失效） */}
        <motion.div className="flex min-w-0 flex-1 gap-3 p-3" initial={false} animate={{ scale: hallOpen ? 0.98 : 1 }}
          transition={{ duration: 0.5, ease: EASE }} style={{ pointerEvents: hallOpen ? 'none' : undefined }} aria-hidden={hallOpen || undefined}>
          <div className="flex min-w-0 flex-1 flex-col">
            <TitleBar />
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
        </motion.div>
      </motion.div>
      <ExpertHall open={hallOpen} onOpenChange={setHallOpen} origin={hubRef} experts={experts} reload={reload} host={experts.find((e) => e.id === host)}
        threads={threads} busy={busy} working={working} send={send} forward={forward} reset={reset} />
    </NavCtx.Provider>
  )
}
