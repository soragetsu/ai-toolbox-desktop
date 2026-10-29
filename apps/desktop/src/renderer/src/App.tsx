import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, MotionConfig, PresenceContext, motion } from 'framer-motion'
import { TitleBar } from './components/TitleBar'
import { Sidebar, type PageId } from './components/Sidebar'
import { ExpertHall } from './components/assistant/ExpertHall'
import { hostOf, useExperts } from './components/assistant/experts'
import { conversationTitle, useThreads, workingExperts } from './components/assistant/useThreads'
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
import { useEmployees } from './components/office/shared/useOffice'
import { AccountProvider, useAccount } from './lib/account'
import { AppearanceProvider } from './lib/appearance'
import { NavCtx } from './lib/nav'
import { WindowStateProvider } from './lib/window'
import { EASE } from './lib/motion'
import { notifyRouteQueryChanged } from './lib/route-query'
import { homeActions } from './lib/home-actions'
import type { ChatDraft } from './components/assistant/dispatch'

const PAGES: Record<Exclude<PageId, 'home' | 'chat'>, () => JSX.Element | null> = {
  image: ImagePage, video: VideoPage, editor: EditorPage, service: ServicePage, leads: LeadsPage, settings: SettingsPage,
  office: OfficePage,
}
/** 需要铺满一屏的页面（内部自行处理滚动） */
const FILL: Partial<Record<PageId, true>> = { home: true, chat: true, image: true, office: true }
const PAGE_IDS: PageId[] = ['home', 'chat', 'image', 'video', 'editor', 'service', 'leads', 'settings', 'office']

/** 页面路由同步到 location.hash（#/image），便于刷新保持页面、截图时直达指定页面 */
const pageFromHash = (): PageId => {
  const id = location.hash.replace(/^#\/?/, '').split('?')[0] as PageId
  return PAGE_IDS.includes(id) ? id : 'home'
}

/** #/float/*：悬浮小窗（抖音工作台旁的助手面板），透明窗口，不带侧栏与登录页 */
const FLOAT = /^#\/?float\//.test(location.hash)
if (FLOAT) document.documentElement.setAttribute('data-float', '')
// 旧截图与演示入口 ?experts 仍可用，但统一落到普通对话页。
if (!FLOAT && new URLSearchParams(location.search).has('experts')) {
  history.replaceState(null, '', `${location.pathname}${location.search}#/chat`)
}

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
    notifyRouteQueryChanged()
    setPage(p)
  }
  const [draft, setDraft] = useState<ChatDraft | null>(null)
  const { experts, reload } = useExperts()
  const host = hostOf(experts)
  const employees = useEmployees()
  // 员工 / 专家名单给 send 做 @ 路由：员工直达派活，专家走群聊点名
  const { threads, busy, send, forward, reset, conversations, active, busyAll, switchTo, append, linkTask, adoptTask } = useThreads(host, { employees, experts })
  const working = useMemo(() => workingExperts(threads), [threads])
  const anyBusy = Object.values(busyAll).some((map) => Object.values(map).some(Boolean))
  // 「最近」里的对话：有内容的才列；关联了办公室任务的带上任务 id，侧栏据此显示状态并去重
  const recentChats = useMemo(() => conversations
    .filter((c) => c.taskId || (c.threads.group ?? []).some((x) => x.kind === 'user'))
    .map((c) => ({ id: c.id, title: conversationTitle(c), taskId: c.taskId })), [conversations])
  const openChat = (id?: string) => { if (id) switchTo(id); go('chat') }
  /** 任务卡「回到对话」：有链接会话就切过去；没有就新开一条并把任务目标填进草稿 */
  const openTaskChat = (task: { id: string; goal?: string; title: string }) => {
    const c = recentChats.find((x) => x.taskId === task.id)
    if (c) { switchTo(c.id); go('chat'); return }
    reset()
    setDraft({ text: task.goal || task.title, files: [] })
    go('chat')
  }
  const homeActions_ = homeActions({ reset, go, send })
  const Page = page === 'home' || page === 'chat' ? null : PAGES[page]
  return (
    <NavCtx.Provider value={{ page, go }}>
      <motion.div className="glass-win relative z-[1] flex h-full" initial={false}>
        <Sidebar current={page} onChange={go} busy={anyBusy} recentChats={recentChats} activeChat={page === 'chat' ? active.id : undefined} onChat={openChat} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TitleBar />
          <main className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-3" data-testid="page-scroll">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={page} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.15, ease: EASE }} className={FILL[page] ? 'h-full min-h-[640px]' : 'min-h-full pb-1'}>
                <PresenceContext.Provider value={null}>
                  {page === 'home' ? (
                    <HomePage busy={anyBusy} onExperts={homeActions_.onExperts} onSend={homeActions_.onSend} />
                  ) : page === 'chat' ? (
                    <ExpertHall experts={experts} employees={employees} reload={reload} host={experts.find((e) => e.id === host)}
                      threads={threads} busy={busy} working={working} send={send} forward={forward} reset={reset}
                      draft={draft ?? undefined} onDraftConsumed={() => setDraft(null)} links={{ conversation: active, append, linkTask, adoptTask }} />
                  ) : page === 'office' ? (
                    <OfficePage chats={recentChats} openChat={openChat} openTaskChat={openTaskChat} />
                  ) : Page && <Page />}
                </PresenceContext.Provider>
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </motion.div>
    </NavCtx.Provider>
  )
}
