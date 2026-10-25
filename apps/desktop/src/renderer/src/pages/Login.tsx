import { useState, type FormEvent, type ReactNode } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Lock, User, Ticket, Loader2 } from 'lucide-react'
import clsx from 'clsx'
import { EASE } from '../lib/motion'
import { errMsg, useAccount } from '../lib/account'
import { ServerConnect } from '../components/ServerConnect'
import { Cangcang } from '../components/ui/Cangcang'
import { BRAND } from '../../../shared/brand'

/** 首次启动的全屏登录 / 注册页（UI-REVAMP-PLAN §4.6）：仓仓 + 一句话 + 表单，其余留白 */
export function LoginPage() {
  const { enterOffline } = useAccount()
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 云端是否要求注册必填卡密：切到「注册」时查一次 /health */
  const [licenseRequired, setLicenseRequired] = useState(false)
  const [server, setServer] = useState<'busy' | 'ok' | 'error'>('busy')
  const [entering, setEntering] = useState(false)
  const [offlineErr, setOfflineErr] = useState('')

  function switchMode(m: 'login' | 'register') {
    setMode(m)
    setError('')
    if (m === 'register') window.toolbox.auth.serverInfo().then((i) => setLicenseRequired(i.requireLicenseToRegister), () => setLicenseRequired(false))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (mode === 'register') {
      if (password.length < 8) return setError('密码至少 8 位')
      if (password !== confirm) return setError('两次输入的密码不一致')
      if (licenseRequired && !code.trim()) return setError('请输入卡密')
    }
    setBusy(true)
    try {
      if (mode === 'login') await window.toolbox.auth.login(account.trim(), password)
      else await window.toolbox.auth.register(account.trim(), password, code.trim() || undefined)
    } catch (err) {
      setError(errMsg(err))
    } finally {
      setBusy(false)
    }
  }

  /** 离线体验：没有部署服务器时也能进入主界面测试本地功能 */
  async function goOffline() {
    setEntering(true); setOfflineErr('')
    try { await enterOffline() } catch (e) { setOfflineErr(errMsg(e)) } finally { setEntering(false) }
  }

  const mascot = busy ? 'work' : error || server === 'error' ? 'think' : 'idle'
  const link = 'font-medium text-[var(--ink-2)] underline-offset-4 transition hover:text-ink hover:underline disabled:opacity-50'

  return (
    <div className="login-page relative flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-6" data-testid="login-page">
      <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18, ease: EASE }}
        className="my-auto flex w-full max-w-[400px] flex-col items-center pt-4">
        <div className="login-mascot relative"><Cangcang state={mascot} size={96} className="relative z-[1] h-24 w-24 object-contain" /></div>
        <h1 className="mt-4 text-[30px] font-semibold leading-[1.25] tracking-[-.02em] text-ink">{BRAND.name}</h1>
        <p className="mt-1.5 text-[15px] text-[var(--ink-3)]">你的营销小同事，已就位</p>

        <form onSubmit={submit} className="mt-8 w-full rounded-[var(--r-xl)] bg-[var(--bg-card)] p-6 [box-shadow:var(--shadow-raise)]" data-testid="login-form">
          {mode === 'register' && (
            <div className="mb-4">
              <div className="text-[16px] font-semibold text-ink">创建账号</div>
              <div className="mt-1 text-[13px] text-[var(--ink-3)]">{licenseRequired ? '凭卡密注册，卡内积分 / 会员即时到账' : '注册即可领取体验积分'}</div>
            </div>
          )}
          <div className="space-y-3">
            <Field icon={<User size={16} />}><input className={fieldCls} placeholder={mode === 'register' ? '账号（用户名、手机号或邮箱）' : '账号'} aria-label="账号" value={account} onChange={(e) => setAccount(e.target.value)} autoFocus required /></Field>
            <Field icon={<Lock size={16} />}><input className={fieldCls} type="password" placeholder={mode === 'register' ? '设置密码（至少 8 位）' : '密码'} aria-label="密码" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
            <AnimatePresence initial={false}>
              {mode === 'register' && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: EASE }} className="-mx-1 !mt-2 space-y-3 overflow-hidden p-1">
                  <Field icon={<Lock size={16} />}><input className={fieldCls} type="password" placeholder="确认密码" aria-label="确认密码" value={confirm} onChange={(e) => setConfirm(e.target.value)} required /></Field>
                  <Field icon={<Ticket size={16} />}><input className={clsx(fieldCls, 'uppercase placeholder:normal-case')} placeholder={licenseRequired ? '卡密（注册必填）' : '卡密（选填，注册后自动兑换）'} aria-label="卡密" value={code} onChange={(e) => setCode(e.target.value)} /></Field>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="min-h-[28px] pt-2 text-[13px] text-danger" role="alert">{error}</div>

          <button type="submit" disabled={busy || !account || !password} data-testid="login-submit"
            className="flex h-11 w-full items-center justify-center gap-2 rounded-[var(--r-sm)] bg-[var(--ink)] text-[14px] font-medium text-[var(--bg-app)] transition-[opacity,transform] duration-150 active:scale-[.99] disabled:opacity-40">
            {busy && <Loader2 size={16} className="animate-spin" />}{mode === 'login' ? '登录' : '注册并登录'}
          </button>

          <div className="mt-4 flex items-center justify-center gap-2 text-[13px] text-[var(--ink-4)]">
            <button type="button" className={link} onClick={() => switchMode(mode === 'login' ? 'register' : 'login')} data-testid="switch-mode">{mode === 'login' ? '注册' : '已有账号，去登录'}</button>
            <span aria-hidden>·</span>
            <button type="button" className={clsx(link, server === 'error' && '!text-ink')} disabled={entering} onClick={goOffline} data-testid="enter-offline">
              {entering && <Loader2 size={12} className="mr-1 inline animate-spin" />}离线体验
            </button>
          </div>
          {offlineErr && <div className="mt-2 text-center text-[13px] text-danger">{offlineErr}</div>}
        </form>

        <p className="mt-4 text-center text-[12px] leading-[1.6] text-[var(--ink-4)]">登录即绑定本设备；每个账号可绑定的设备数有限，可在账号菜单中退出以释放。</p>
      </motion.div>

      {/* 云端地址 / 连接状态：6px 状态点 + 灰字，替代琥珀色大块 */}
      <div className="mt-6 flex w-full shrink-0 justify-center"><ServerConnect recheck={error} onState={setServer} /></div>
    </div>
  )
}

const fieldCls = 'field h-11 !py-0 pl-10 !text-[14px]'

function Field({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <label className="relative block">
      <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--ink-4)]">{icon}</span>
      {children}
    </label>
  )
}
