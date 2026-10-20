import { useState, type FormEvent } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Sparkles, Lock, User, Ticket, Loader2 } from 'lucide-react'
import clsx from 'clsx'
import { Button, inputCls } from '../components/ui'
import { errMsg } from '../lib/account'
import { ServerConnect } from '../components/ServerConnect'

const FEATURES = ['AI 生图 · 生视频', '信息流批量剪辑', 'AI 自动客服', '抖音获客线索看板']

/** 首次启动的全屏登录 / 注册页（深色玻璃风格） */
export function LoginPage() {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (mode === 'register') {
      if (password.length < 8) return setError('密码至少 8 位')
      if (password !== confirm) return setError('两次输入的密码不一致')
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

  const field = (icon: JSX.Element, input: JSX.Element) => (
    <label className="relative block">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500">{icon}</span>
      {input}
    </label>
  )

  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center px-6 pb-10">
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}
        className="glass grid w-full max-w-4xl grid-cols-2 overflow-hidden rounded-xl2 shadow-2xl">
        {/* 左侧品牌区 */}
        <div className="relative flex flex-col justify-between bg-gradient-to-br from-brand/25 via-brand/5 to-brand-2/10 p-10">
          <div>
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-brand to-brand-2 shadow-glow"><Sparkles size={22} /></div>
            <h1 className="mt-6 text-3xl font-semibold tracking-tight">AI 工具箱</h1>
            <p className="mt-2 text-sm text-zinc-300">一站式 AI 营销工作台</p>
          </div>
          <ul className="space-y-3 text-sm text-zinc-300">
            {FEATURES.map((f) => (
              <li key={f} className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-brand-2" />{f}</li>
            ))}
          </ul>
        </div>

        {/* 右侧表单 */}
        <form onSubmit={submit} className="flex flex-col p-10">
          <div className="mb-6 flex gap-1 rounded-xl border border-line bg-black/20 p-1 text-sm">
            {(['login', 'register'] as const).map((m) => (
              <button type="button" key={m} onClick={() => { setMode(m); setError('') }}
                className={clsx('relative flex-1 rounded-lg py-2 transition', mode === m ? 'text-white' : 'text-zinc-400 hover:text-zinc-200')}>
                {mode === m && <motion.div layoutId="auth-tab" className="absolute inset-0 rounded-lg bg-white/10" />}
                <span className="relative">{m === 'login' ? '登录' : '注册'}</span>
              </button>
            ))}
          </div>

          <div className="space-y-3">
            {field(<User size={16} />, <input className={clsx(inputCls, 'pl-9')} placeholder="手机号或邮箱" value={account} onChange={(e) => setAccount(e.target.value)} autoFocus required />)}
            {field(<Lock size={16} />, <input className={clsx(inputCls, 'pl-9')} type="password" placeholder={mode === 'register' ? '设置密码（至少 8 位）' : '密码'} value={password} onChange={(e) => setPassword(e.target.value)} required />)}
            <AnimatePresence initial={false}>
              {mode === 'register' && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="space-y-3 overflow-hidden">
                  {field(<Lock size={16} />, <input className={clsx(inputCls, 'pl-9')} type="password" placeholder="确认密码" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />)}
                  {field(<Ticket size={16} />, <input className={clsx(inputCls, 'pl-9 uppercase')} placeholder="卡密（选填，注册后自动兑换）" value={code} onChange={(e) => setCode(e.target.value)} />)}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="mt-3 min-h-5 text-xs text-red-400">{error}</div>

          <Button type="submit" disabled={busy || !account || !password} className="mt-2 w-full">
            {busy && <Loader2 size={16} className="animate-spin" />}{mode === 'login' ? '登录' : '注册并登录'}
          </Button>
          {/* 云端地址 / 连接状态 / 离线体验入口（没有部署服务器时也能进入主界面测试） */}
          <ServerConnect recheck={error} />
          <p className="mt-auto pt-6 text-center text-xs text-zinc-500">登录即绑定本设备；每个账号可绑定的设备数有限，可在账号菜单中退出以释放。</p>
        </form>
      </motion.div>
    </div>
  )
}
