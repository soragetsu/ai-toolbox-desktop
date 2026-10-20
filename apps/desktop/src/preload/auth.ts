import { ipcRenderer } from 'electron'

export interface AccountUser { id: number; phone: string | null; email: string | null; credits: number; vipUntil: number; vip: boolean; maxDevices: number }
export interface LedgerItem { id: number; delta: number; balance: number; kind: string; sku: string | null; note: string | null; created_at: number }

/** 登录 / 注册 / 卡密兑换（令牌只保存在主进程，渲染进程拿不到） */
export const authApi = {
  state: (): Promise<{ loggedIn: boolean; user: AccountUser | null; offline?: boolean; error?: string }> => ipcRenderer.invoke('auth:state'),
  login: (account: string, password: string): Promise<AccountUser> => ipcRenderer.invoke('auth:login', account, password),
  register: (account: string, password: string, code?: string): Promise<AccountUser> => ipcRenderer.invoke('auth:register', account, password, code),
  logout: (): Promise<void> => ipcRenderer.invoke('auth:logout'),
  redeem: (code: string): Promise<{ kind: 'credits' | 'vip'; amount: number; user: AccountUser }> => ipcRenderer.invoke('auth:redeem', code),
  me: (): Promise<AccountUser | null> => ipcRenderer.invoke('auth:me'),
  ledger: (limit?: number): Promise<{ balance: number; items: LedgerItem[] }> => ipcRenderer.invoke('auth:ledger', limit),
  onChange(cb: (s: { loggedIn: boolean; user: AccountUser | null }) => void) {
    const l = (_: unknown, s: any) => cb(s)
    ipcRenderer.on('auth:changed', l)
    return () => ipcRenderer.removeListener('auth:changed', l)
  },
  onCredits(cb: (credits: number) => void) {
    const l = (_: unknown, c: number) => cb(c)
    ipcRenderer.on('account:credits', l)
    return () => ipcRenderer.removeListener('account:credits', l)
  },
}
