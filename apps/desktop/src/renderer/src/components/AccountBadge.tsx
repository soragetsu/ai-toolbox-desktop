import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Crown, LogOut, Ticket, WifiOff, X } from 'lucide-react'
import type { LedgerItem } from '../../../preload/auth'
import { Button, inputCls } from './ui'
import { errMsg, useAccount } from '../lib/account'

/** 弹窗渲染到 body：侧边栏的 backdrop-filter 会让 fixed 定位相对侧边栏，导致弹窗被裁切 */
const Portal = ({ children }: { children: ReactNode }) => createPortal(children, document.body)

const KIND: Record<string, string> = { charge: '消费', refund: '退还', redeem: '卡密兑换', admin: '人工调整', bonus: '赠送' }

/** 侧边栏底部：真实积分余额；点击打开卡密兑换 / 流水 / 退出 */
export function AccountBadge() {
  const { user, logout, localMode } = useAccount()
  const [open, setOpen] = useState(false)
  if (!user) return null
  if (localMode) return (
    <>
      <button onClick={() => setOpen(true)} className="mt-1 rounded-xl border border-line p-3 text-left text-xs text-zinc-400 transition hover:bg-white/5" data-testid="offline-badge">
        <div className="flex items-center gap-1 text-amber-300"><WifiOff size={12} />离线体验模式</div>
        <div className="mt-1 text-[11px] text-zinc-500">未连接云端 · 积分与 AI 助手不可用</div>
      </button>
      <Portal><AnimatePresence>{open && <OfflineDialog onClose={() => setOpen(false)} onLogout={logout} />}</AnimatePresence></Portal>
    </>
  )
  return (
    <>
      <button onClick={() => setOpen(true)} className="mt-1 rounded-xl border border-line p-3 text-left text-xs text-zinc-400 transition hover:bg-white/5">
        <div className="flex items-center justify-between">
          <span>剩余积分</span>
          {user.vip && <span className="flex items-center gap-1 text-amber-300"><Crown size={12} />会员</span>}
        </div>
        <span className="grad-text text-base font-semibold">{user.credits.toLocaleString()}</span>
        <div className="mt-1 truncate text-[11px] text-zinc-500">{user.phone ?? user.email}</div>
      </button>
      <Portal><AnimatePresence>{open && <AccountDialog onClose={() => setOpen(false)} onLogout={logout} />}</AnimatePresence></Portal>
    </>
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
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 grid place-items-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <motion.div initial={{ scale: 0.96, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }} onClick={(e) => e.stopPropagation()}
        className="glass w-[440px] rounded-xl2 bg-bg/80 p-6">
        <div className="flex items-start justify-between">
          <div>
            <div className="text-lg font-semibold">{user?.phone ?? user?.email}</div>
            <div className="mt-1 text-xs text-zinc-400">
              积分 <span className="grad-text font-semibold">{user?.credits.toLocaleString()}</span>
              {user?.vip && <> · 会员至 {new Date(user.vipUntil).toLocaleDateString()}</>}
            </div>
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-zinc-400 hover:bg-white/10"><X size={16} /></button>
        </div>

        <div className="mt-5 text-sm font-medium">卡密兑换</div>
        <div className="mt-2 flex gap-2">
          <input className={inputCls + ' uppercase'} placeholder="XXXX-XXXX-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && code && redeem()} />
          <Button onClick={redeem} disabled={busy || !code}><Ticket size={14} />兑换</Button>
        </div>
        {msg && <div className={`mt-2 text-xs ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{msg.text}</div>}

        <div className="mt-5 text-sm font-medium">最近流水</div>
        <div className="mt-2 max-h-48 space-y-1 overflow-y-auto pr-1 text-xs">
          {items.length === 0 && <div className="text-zinc-500">暂无记录</div>}
          {items.map((i) => (
            <div key={i.id} className="flex items-center justify-between rounded-lg bg-white/[0.03] px-3 py-2">
              <span className="text-zinc-300">{KIND[i.kind] ?? i.kind}{i.sku ? ` · ${i.sku}` : ''}<span className="ml-2 text-zinc-500">{new Date(i.created_at).toLocaleString()}</span></span>
              <span className={i.delta > 0 ? 'text-emerald-400' : 'text-zinc-300'}>{i.delta > 0 ? '+' : ''}{i.delta}</span>
            </div>
          ))}
        </div>

        <Button variant="ghost" className="mt-5 w-full" onClick={async () => { await onLogout(); onClose() }}><LogOut size={14} />退出登录（解绑本设备）</Button>
      </motion.div>
    </motion.div>
  )
}

/** 离线体验模式的账号菜单：说明不可用的功能，提供退出离线体验（回到登录页） */
function OfflineDialog({ onClose, onLogout }: { onClose: () => void; onLogout: () => Promise<void> }) {
  const { forced } = useAccount()
  const [err, setErr] = useState('')
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 grid place-items-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <motion.div initial={{ scale: 0.96, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }} onClick={(e) => e.stopPropagation()}
        className="glass w-[440px] rounded-xl2 bg-bg/80 p-6">
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 text-lg font-semibold"><WifiOff size={16} className="text-amber-300" />离线体验模式</div>
            <div className="mt-1 text-xs text-zinc-400">本地假账号，未连接云端服务</div>
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-zinc-400 hover:bg-white/10"><X size={16} /></button>
        </div>
        <div className="mt-5 space-y-2 text-xs leading-5 text-zinc-300">
          <div><span className="text-emerald-400">可用：</span>AI 生图 / 生视频（本地 ComfyUI）、信息流剪辑（FFmpeg）、客服知识库与本地测试（回答使用资料原文摘录）、素材库、设置</div>
          <div><span className="text-red-400">需要云端：</span>AI 助手对话、积分与卡密、云端生图 / 生视频、抖音获客授权与同步、客服的 AI 生成回答</div>
        </div>
        {forced
          ? <div className="mt-5 text-xs text-zinc-500">已通过 TOOLBOX_OFFLINE=1 或 --offline 强制离线，去掉后重启应用即可登录。</div>
          : <Button variant="ghost" className="mt-5 w-full" onClick={async () => { try { await onLogout(); onClose() } catch (e) { setErr(errMsg(e)) } }}><LogOut size={14} />退出离线体验（去登录）</Button>}
        {err && <div className="mt-2 text-xs text-red-400">{err}</div>}
      </motion.div>
    </motion.div>
  )
}
