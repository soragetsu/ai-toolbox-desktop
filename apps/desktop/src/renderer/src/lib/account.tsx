import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { AccountUser, AuthState } from '../../../preload/auth'

/**
 * offline：已登录但云端暂时连不上；localMode：离线体验模式（本地假账号，不连云端）；
 * forced：离线模式由 TOOLBOX_OFFLINE=1 / --offline 强制，界面上不能退出
 */
type Ctx = {
  ready: boolean; user: AccountUser | null; offline: boolean; localMode: boolean; forced: boolean
  refresh: () => Promise<void>; logout: () => Promise<void>; enterOffline: () => Promise<void>
}
const noop = async () => {}
const AccountCtx = createContext<Ctx>({ ready: false, user: null, offline: false, localMode: false, forced: false, refresh: noop, logout: noop, enterOffline: noop })

export function AccountProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [user, setUser] = useState<AccountUser | null>(null)
  const [offline, setOffline] = useState(false)
  const [mode, setMode] = useState({ localMode: false, forced: false })
  const apply = (s: AuthState) => {
    setUser(s.loggedIn ? s.user ?? null : null)
    setMode({ localMode: !!s.localMode, forced: !!s.forced })
  }

  useEffect(() => {
    const auth = window.toolbox.auth
    auth.state().then((s) => {
      apply(s)
      setOffline(!!s.offline)
      setReady(true)
    })
    const off1 = auth.onChange(apply)
    const off2 = auth.onCredits((credits) => setUser((u) => (u ? { ...u, credits } : u)))
    // 每分钟兜底同步一次余额
    const t = setInterval(() => void auth.me().catch(() => {}), 60_000)
    return () => { off1(); off2(); clearInterval(t) }
  }, [])

  const value: Ctx = {
    ready, user, offline, ...mode,
    refresh: async () => { setUser(await window.toolbox.auth.me()) },
    logout: async () => { await window.toolbox.auth.logout(); apply({ loggedIn: false, user: null }) },
    enterOffline: async () => apply(await window.toolbox.auth.enterOffline()),
  }
  return <AccountCtx.Provider value={value}>{children}</AccountCtx.Provider>
}

export const useAccount = () => useContext(AccountCtx)

/** 渲染进程 IPC 抛错会带 "Error invoking remote method 'x': Error: " 前缀，去掉以便展示 */
export const errMsg = (e: unknown) => String((e as any)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
