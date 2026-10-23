import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Crown, LogOut, Ticket, WifiOff, X } from 'lucide-react'
import type { LedgerItem } from '../../../preload/auth'
import { Button, Chip, IconButton, inputCls } from './ui'
import { errMsg, useAccount } from '../lib/account'
import { fadeIn, popIn } from '../lib/motion'

/** 弹窗渲染到 body：侧边栏的 backdrop-filter 会让 fixed 定位相对侧边栏，导致弹窗被裁切 */
const Portal = ({ children }: { children: ReactNode }) => createPortal(children, document.body)

const KIND: Record<string, string> = { charge: '消费', refund: '退还', redeem: '卡密兑换', admin: '人工调整', bonus: '赠送' }

const initialOf = (s?: string | null) => (s ? (/^\d+$/.test(s) ? s.slice(-2) : s.slice(0, 1).toUpperCase()) : '我')

function Avatar({ text, offline }: { text: string; offline?: boolean }) {
  return (
    <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full text-[13px] font-semibold text-[#fff]"
      style={{ background: offline ? 'linear-gradient(135deg,#C7C7CC,#8E8E93)' : 'linear-gradient(135deg,#FFD3A5,#FD6585)' }}>
      {offline ? <WifiOff size={15} /> : text}
    </span>
  )
}

/** 侧边栏底部：头像 + 账号 + 积分；点击打开卡密兑换 / 流水 / 退出 */
export function AccountBadge() {
  const { user, logout, localMode } = useAccount()
  const [open, setOpen] = useState(false)
  if (!user) return null
  const btn = 'mt-1 flex w-full items-center gap-2.5 rounded-[14px] p-2.5 text-left transition hover:bg-fg/[0.05] active:scale-[.98]'
  if (localMode) return (
    <>
      <button onClick={() => setOpen(true)} className={btn} data-testid="offline-badge">
        <Avatar text="" offline />
        <span className="min-w-0">
          <b className="block truncate text-[13px] font-semibold text-ink">离线体验模式</b>
          <span className="block truncate text-[11px] text-warning">未连接云端 · 积分与助手不可用</span>
        </span>
      </button>
      <Portal><AnimatePresence>{open && <OfflineDialog onClose={() => setOpen(false)} onLogout={logout} />}</AnimatePresence></Portal>
    </>
  )
  const name = user.username ?? user.phone ?? user.email ?? '我的账号'
  return (
    <>
      <button onClick={() => setOpen(true)} className={btn} data-testid="account-badge">
        <Avatar text={initialOf(name)} />
        <span className="min-w-0 flex-1">
          <b className="flex items-center gap-1 truncate text-[13px] font-semibold text-ink">{name}{user.vip && <Crown size={12} className="shrink-0 text-warning" />}</b>
          <span className="block truncate text-[11px] text-sub">积分 <span className="font-semibold tabular-nums text-ink-2">{user.credits.toLocaleString()}</span>{user.vip ? ' · 会员' : ''}</span>
        </span>
      </button>
      <Portal><AnimatePresence>{open && <AccountDialog onClose={() => setOpen(false)} onLogout={logout} />}</AnimatePresence></Portal>
    </>
  )
}

/** 通用弹窗外壳：遮罩淡入 + 面板缩放模糊淡入 */
export function Dialog({ onClose, children, width = 440, testId }: { onClose: () => void; children: ReactNode; width?: number; testId?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <motion.div {...fadeIn} className="fixed inset-0 z-50 grid place-items-center p-6" style={{ background: 'var(--scrim)' }} onClick={onClose} data-testid={testId}>
      <motion.div {...popIn} onClick={(e) => e.stopPropagation()} style={{ width }} className="glass-pop max-h-[90vh] max-w-full overflow-y-auto rounded-card p-6 text-ink">
        {children}
      </motion.div>
    </motion.div>
  )
}

function AccountDialog({ onClose, onLogout }: { onClose: () => void; onLogout: () => Promise<void> }) {
  const { user } = useAccount()
  const [code, setCode] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [items, setItems] = useState<LedgerItem[]>([])
  const loadLedger = () => window.toolbox.auth.ledger(20).then((r) => setItems(r.items)).catch(() => {})
  useEffect(() => { void loadLedger() }, [])

  async function redeem() {
    setBusy(true); setMsg(null)
    try {
      const r = await window.toolbox.auth.redeem(code.trim())
      setMsg({ ok: true, text: r.kind === 'credits' ? `兑换成功，到账 ${r.amount} 积分` : `兑换成功，会员延长 ${r.amount} 天` })
      setCode('')
      void loadLedger()
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally { setBusy(false) }
  }

  return (
    <Dialog onClose={onClose}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-[17px] font-bold tracking-[-0.01em]">{user?.username ?? user?.phone ?? user?.email}</div>
          <div className="mt-1 text-xs text-sub">{user?.vip ? <>会员至 {new Date(user.vipUntil).toLocaleDateString()}</> : '普通账号'}</div>
        </div>
        <IconButton onClick={onClose} title="关闭"><X size={16} /></IconButton>
      </div>
      <div className="mt-5 rounded-[18px] p-4" style={{ background: 'var(--fill)' }}>
        <div className="text-xs text-sub-2">积分余额</div>
        <div className="big mt-1.5 text-[34px]">{(user?.credits ?? 0).toLocaleString()}<em>.00</em></div>
      </div>

      <div className="mt-5 text-[13px] font-semibold">卡密兑换</div>
      <div className="mt-2 flex gap-2">
        <input className={inputCls + ' uppercase'} placeholder="XXXX-XXXX-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && code && redeem()} />
        <Button onClick={redeem} disabled={busy || !code} className="h-[42px]"><Ticket size={14} />兑换</Button>
      </div>
      {msg && <div className={`mt-2 text-xs ${msg.ok ? 'text-success' : 'text-danger'}`}>{msg.text}</div>}

      <div className="mt-5 text-[13px] font-semibold">最近流水</div>
      <div className="mt-2 max-h-48 overflow-y-auto pr-1 text-xs">
        {items.length === 0 && <div className="py-3 text-sub">暂无记录</div>}
        {items.map((i) => (
          <div key={i.id} className="flex items-center justify-between gap-3 border-t border-line py-2.5 first:border-0">
            <span className="min-w-0 truncate text-ink-2">{KIND[i.kind] ?? i.kind}{i.sku ? ` · ${i.sku}` : ''}<span className="ml-2 text-sub">{new Date(i.created_at).toLocaleString()}</span></span>
            <Chip tone={i.delta > 0 ? 'ok' : 'mid'} className="tabular-nums">{i.delta > 0 ? '+' : ''}{i.delta}</Chip>
          </div>
        ))}
      </div>

      <Button variant="ghost" className="mt-5 w-full" onClick={async () => { await onLogout(); onClose() }}><LogOut size={14} />退出登录（解绑本设备）</Button>
    </Dialog>
  )
}

/** 离线体验模式的账号菜单：说明不可用的功能，提供退出离线体验（回到登录页） */
function OfflineDialog({ onClose, onLogout }: { onClose: () => void; onLogout: () => Promise<void> }) {
  const { forced } = useAccount()
  const [err, setErr] = useState('')
  return (
    <Dialog onClose={onClose} testId="offline-dialog">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[17px] font-bold"><WifiOff size={16} className="text-warning" />离线体验模式</div>
          <div className="mt-1 text-xs text-sub">本地假账号，未连接云端服务</div>
        </div>
        <IconButton onClick={onClose} title="关闭"><X size={16} /></IconButton>
      </div>
      <div className="mt-5 space-y-3 text-xs leading-5 text-ink-2">
        <div className="rounded-[14px] p-3" style={{ background: 'var(--fill)' }}><Chip tone="ok">可用</Chip><div className="mt-1.5">AI 生图 / 生视频（本地 ComfyUI）、信息流剪辑（FFmpeg）、客服知识库与本地测试（回答使用资料原文摘录）、素材库、设置</div></div>
        <div className="rounded-[14px] p-3" style={{ background: 'var(--fill)' }}><Chip tone="bad">需要云端</Chip><div className="mt-1.5">AI 助手对话、积分与卡密、云端生图 / 生视频、抖音获客授权与同步、客服的 AI 生成回答</div></div>
      </div>
      {forced
        ? <div className="mt-5 text-xs text-sub">已通过 TOOLBOX_OFFLINE=1 或 --offline 强制离线，去掉后重启应用即可登录。</div>
        : <Button variant="ghost" className="mt-5 w-full" onClick={async () => { try { await onLogout(); onClose() } catch (e) { setErr(errMsg(e)) } }}><LogOut size={14} />退出离线体验（去登录）</Button>}
      {err && <div className="mt-2 text-xs text-danger">{err}</div>}
    </Dialog>
  )
}

/** 在其他页面（如工作台积分卡）打开账号弹窗：离线体验模式显示离线说明 */
export function AccountSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, logout, localMode } = useAccount()
  return (
    <Portal><AnimatePresence>
      {open && user && (localMode ? <OfflineDialog onClose={onClose} onLogout={logout} /> : <AccountDialog onClose={onClose} onLogout={logout} />)}
    </AnimatePresence></Portal>
  )
}
