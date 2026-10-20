import { useEffect, useState } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'framer-motion'
import { TitleBar } from './components/TitleBar'
import { Sidebar, type PageId } from './components/Sidebar'
import { AssistantPanel } from './components/AssistantPanel'
import { HomePage } from './pages/Home'
import { ImagePage } from './pages/Image'
import { VideoPage } from './pages/Video'
import { EditorPage } from './pages/Editor'
import { ServicePage } from './pages/Service'
import { LeadsPage } from './pages/Leads'
import { LoginPage } from './pages/Login'
import { SettingsPage } from './pages/Settings'
import { AccountProvider, useAccount } from './lib/account'

const PAGES: Record<PageId, () => JSX.Element | null> = {
  home: HomePage, image: ImagePage, video: VideoPage, editor: EditorPage, service: ServicePage, leads: LeadsPage, settings: SettingsPage,
}

/** 页面路由同步到 location.hash（#/image），便于刷新保持页面、截图时直达指定页面 */
const pageFromHash = (): PageId => {
  const id = location.hash.replace(/^#\/?/, '').split('?')[0] as PageId
  return id in PAGES ? id : 'home'
}

export default function App() {
  return (
    <AccountProvider>
      <AuthGate />
    </AccountProvider>
  )
}

/** 未登录时显示全屏登录页 */
function AuthGate() {
  const { ready, user } = useAccount()
  if (ready && user) return <Shell />
  return (
    <div className="relative flex h-full flex-col">
      <div className="pointer-events-none absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-brand/20 blur-[120px]" />
      <div className="pointer-events-none absolute -bottom-40 right-0 h-[420px] w-[420px] rounded-full bg-brand-2/10 blur-[120px]" />
      <TitleBar />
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
  const go = (p: PageId) => {
    setPage(p)
    history.replaceState(null, '', `${location.pathname}${location.search}#/${p}`)
  }
  const Page = PAGES[page]
  return (
    // reducedMotion="user"：系统开启“减少动态效果”时只保留透明度过渡
    <MotionConfig reducedMotion="user">
    <div className="relative flex h-full flex-col">
      {/* 背景光晕 */}
      <div className="pointer-events-none absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-brand/20 blur-[120px]" />
      <div className="pointer-events-none absolute -bottom-40 right-0 h-[420px] w-[420px] rounded-full bg-brand-2/10 blur-[120px]" />
      <TitleBar />
      <div className="relative flex min-h-0 flex-1 gap-3 px-3 pb-3">
        <Sidebar current={page} onChange={go} />
        <main className="glass min-w-0 flex-1 overflow-y-auto rounded-xl2">
          {/* initial={false}：首屏直接渲染最终状态，动画不执行时内容也可见 */}
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={page} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.18 }} className="p-8">
              <Page />
            </motion.div>
          </AnimatePresence>
        </main>
        <AssistantPanel />
      </div>
    </div>
    </MotionConfig>
  )
}
