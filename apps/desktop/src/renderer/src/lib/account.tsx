import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { AccountUser } from '../../../preload/auth'

type Ctx = { ready: boolean; user: AccountUser | null; offline: boolean; refresh: () => Promise<void>; logout: () => Promise<void> }
const AccountCtx = createContext<Ctx>({ ready: false, user: null, offline: false, refresh: async () => {}, logout: async () => {} })

export function AccountProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [user, setUser] = useState<AccountUser | null>(null)
  const [offline, setOffline] = useState(false)

  useEffect(() => {
    const auth = window.toolbox.auth
    auth.state().then((s) => {
      setUser(s.loggedIn ? s.user ?? null : null)
      setOffline(!!s.offline)
      setReady(true)
    })
    const off1 = auth.onChange((s) => setUser(s.loggedIn ? s.user : null))
    const off2 = auth.onCredits((credits) => setUser((u) => (u ? { ...u, credits } : u)))
    // 每分钟兜底同步一次余额
    const t = setInterval(() => void auth.me().catch(() => {}), 60_000)
    return () => { off1(); off2(); clearInterval(t) }
  }, [])

  const value: Ctx = {
    ready, user, offline,
    refresh: async () => { setUser(await window.toolbox.auth.me()) },
    logout: async () => { await window.toolbox.auth.logout(); setUser(null) },
  }
  return <AccountCtx.Provider value={value}>{children}</AccountCtx.Provider>
}

export const useAccount = () => useContext(AccountCtx)

/** 渲染进程 IPC 抛错会带 "Error invoking remote method 'x': Error: " 前缀，去掉以便展示 */
export const errMsg = (e: unknown) => String((e as any)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
