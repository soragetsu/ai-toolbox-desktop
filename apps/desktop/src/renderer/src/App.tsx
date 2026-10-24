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

const PAGES: Record<Exclude<PageId, 'home'>, () => JSX.Element | null> = {
  image: ImagePage, video: VideoPage, editor: EditorPage, service: ServicePage, leads: LeadsPage, settings: SettingsPage,
  office: OfficePage,
}
/** 需要铺满一屏的页面（内部自行处理滚动） */
const FILL: Partial<Record<PageId, true>> = { home: true, image: true, office: true }
const PAGE_IDS: PageId[] = ['home', 'image', 'video', 'editor', 'service', 'leads', 'settings', 'office']

/** 页面路由同步到 location.hash（#/image），便于刷新保持页面、截图时直达指定页面 */
const pageFromHash = (): PageId => {
  const id = location.hash.replace(/^#\/?/, '').split('?')[0] as PageId
  return PAGE_IDS.includes(id) ? id : 'home'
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
  // 任务 A 保留旧专家大厅作为可用对话入口；任务 B 再迁移为独立对话页。
  const [hallOpen, setHallOpen] = useState(() => new URLSearchParams(location.search).has('experts'))
  const [draft, setDraft] = useState('')
  const { experts, reload } = useExperts()
  const host = hostOf(experts)
  const { threads, busy, send, forward, reset } = useThreads(host)
  const working = useMemo(() => workingExperts(threads), [threads])
  const anyBusy = Object.values(busy).some(Boolean)
  const recentChats = useMemo(() => (threads.group ?? []).filter((x) => x.kind === 'user').slice(-2).reverse().map((x) => x.kind === 'user' ? x.text : ''), [threads.group])
  const hubRef = useRef<HTMLButtonElement>(null)
  const Page = page === 'home' ? null : PAGES[page]
  return (
    <NavCtx.Provider value={{ page, go }}>
      <motion.div className="glass-win relative z-[1] flex h-full" initial={false}>
        <Sidebar current={page} onChange={(p, query) => { setHallOpen(false); go(p, query) }} busy={anyBusy} recentChats={recentChats}
          hubRef={hubRef} onExperts={() => setHallOpen((v) => !v)} />
        <motion.div className="flex min-w-0 flex-1 flex-col" initial={false} animate={{ scale: hallOpen ? 0.98 : 1 }}
          transition={{ duration: 0.5, ease: EASE }} style={{ pointerEvents: hallOpen ? 'none' : undefined }} aria-hidden={hallOpen || undefined}>
          <TitleBar />
          <main className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3" data-testid="page-scroll">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={page} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.15, ease: EASE }} className={FILL[page] ? 'h-full min-h-[640px]' : 'min-h-full pb-1'}>
                <PresenceContext.Provider value={null}>
                  {page === 'home'
                    ? <HomePage busy={anyBusy} onExperts={() => setHallOpen(true)} onDraft={(text) => { setDraft(text); setHallOpen(true) }} />
                    : Page && <Page />}
                </PresenceContext.Provider>
              </motion.div>
            </AnimatePresence>
          </main>
        </motion.div>
      </motion.div>
      <ExpertHall open={hallOpen} onOpenChange={setHallOpen} origin={hubRef} experts={experts} reload={reload} host={experts.find((e) => e.id === host)}
        threads={threads} busy={busy} working={working} send={send} forward={forward} reset={reset} draft={draft} onDraftConsumed={() => setDraft('')} />
    </NavCtx.Provider>
  )
}
