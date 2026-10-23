import { ipcRenderer } from 'electron'

export interface AccountUser { id: number; phone: string | null; email: string | null; username: string | null; credits: number; vipUntil: number; vip: boolean; maxDevices: number }
/** localMode：离线体验模式（本地假账号）；forced：由 TOOLBOX_OFFLINE=1 / --offline 强制；offline：已登录但云端暂时连不上 */
export interface AuthState { loggedIn: boolean; user: AccountUser | null; localMode?: boolean; forced?: boolean; offline?: boolean; error?: string }
export interface LedgerItem { id: number; delta: number; balance: number; kind: string; sku: string | null; note: string | null; created_at: number }

/** 登录 / 注册 / 卡密兑换（令牌只保存在主进程，渲染进程拿不到） */
export const authApi = {
  state: (): Promise<AuthState> => ipcRenderer.invoke('auth:state'),
  /** 进入离线体验模式（不连云端，使用本地假账号）；退出离线体验用 logout() */
  enterOffline: (): Promise<AuthState> => ipcRenderer.invoke('auth:enterOffline'),
  login: (account: string, password: string): Promise<AccountUser> => ipcRenderer.invoke('auth:login', account, password),
  register: (account: string, password: string, code?: string): Promise<AccountUser> => ipcRenderer.invoke('auth:register', account, password, code),
  /** 当前云端是否要求注册必须带卡密（读 /health，失败时为 false） */
  serverInfo: (): Promise<{ requireLicenseToRegister: boolean }> => ipcRenderer.invoke('auth:serverInfo'),
  logout: (): Promise<void> => ipcRenderer.invoke('auth:logout'),
  redeem: (code: string): Promise<{ kind: 'credits' | 'vip'; amount: number; user: AccountUser }> => ipcRenderer.invoke('auth:redeem', code),
  me: (): Promise<AccountUser | null> => ipcRenderer.invoke('auth:me'),
  ledger: (limit?: number): Promise<{ balance: number; items: LedgerItem[] }> => ipcRenderer.invoke('auth:ledger', limit),
  onChange(cb: (s: AuthState) => void) {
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
