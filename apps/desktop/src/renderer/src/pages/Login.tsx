import { useState, type FormEvent } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Lock, User, Ticket, Loader2, ImageIcon, Scissors, MessageCircle, Magnet } from 'lucide-react'
import clsx from 'clsx'
import { Button, Segmented, inputCls } from '../components/ui'
import { EASE, popIn } from '../lib/motion'
import { errMsg } from '../lib/account'
import { ServerConnect } from '../components/ServerConnect'
import { BrandMark } from '../components/BrandMark'
import { BRAND } from '../../../shared/brand'

const FEATURES = [
  { icon: ImageIcon, t: 'AI 生图 · 生视频', d: '本地显卡出图不扣积分' },
  { icon: Scissors, t: '信息流批量剪辑', d: '一键混剪、批量导出' },
  { icon: MessageCircle, t: 'AI 自动客服', d: '导入资料即可自动回复' },
  { icon: Magnet, t: '抖音获客线索看板', d: '高意向评论私信不漏接' },
]

/** 首次启动的全屏登录 / 注册页（毛玻璃卡片） */
export function LoginPage() {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 云端是否要求注册必填卡密：切到「注册」时查一次 /health */
  const [licenseRequired, setLicenseRequired] = useState(false)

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

  const field = (icon: JSX.Element, input: JSX.Element) => (
    <label className="relative block">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint">{icon}</span>
      {input}
    </label>
  )

  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pb-10">
      <motion.div {...popIn}
        className="glass-pop grid w-full max-w-[880px] grid-cols-[1fr_1.05fr] overflow-hidden rounded-[28px]">
        {/* 左侧品牌区 */}
        <div className="relative flex flex-col justify-between overflow-hidden border-r border-line p-10">
          <div aria-hidden className="orb pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full opacity-50 blur-sm" />
          <div className="relative">
            <motion.div initial={{ scale: 0.6, rotate: -12, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 16, delay: 0.1 }}
              className="logo-tile grid h-12 w-12 place-items-center rounded-[15px]"><BrandMark size={28} /></motion.div>
            <h1 className="mt-6 text-[30px] font-bold tracking-[-0.03em]">{BRAND.name}</h1>
            <p className="mt-1.5 text-[13px] text-sub">一站式 AI 营销工作台</p>
          </div>
          <ul className="relative mt-10 space-y-3.5">
            {FEATURES.map((f, i) => (
              <motion.li key={f.t} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.5, delay: 0.25 + i * 0.07, ease: EASE }}
                className="flex items-center gap-3">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-fill text-ink-2"><f.icon size={15} /></span>
                <span><b className="block text-[13px] font-semibold">{f.t}</b><span className="block text-[11.5px] text-sub">{f.d}</span></span>
              </motion.li>
            ))}
          </ul>
        </div>

        {/* 右侧表单 */}
        <form onSubmit={submit} className="flex flex-col p-10">
          <h2 className="text-[20px] font-bold tracking-tight">{mode === 'login' ? '欢迎回来' : '创建账号'}</h2>
          <p className="mb-5 mt-1 text-xs text-sub">{mode === 'login' ? '登录后同步积分、云端生图与 AI 助手' : licenseRequired ? '凭卡密注册，卡内积分 / 会员即时到账' : '注册即可领取体验积分'}</p>
          <Segmented className="mb-5" value={mode} onChange={switchMode}
            options={[{ value: 'login', label: '登录' }, { value: 'register', label: '注册' }]} />

          <div className="space-y-3">
            {field(<User size={16} />, <input className={clsx(inputCls, 'pl-9')} placeholder="手机号或邮箱" value={account} onChange={(e) => setAccount(e.target.value)} autoFocus required />)}
            {field(<Lock size={16} />, <input className={clsx(inputCls, 'pl-9')} type="password" placeholder={mode === 'register' ? '设置密码（至少 8 位）' : '密码'} value={password} onChange={(e) => setPassword(e.target.value)} required />)}
            <AnimatePresence initial={false}>
              {mode === 'register' && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="space-y-3 overflow-hidden">
                  {field(<Lock size={16} />, <input className={clsx(inputCls, 'pl-9')} type="password" placeholder="确认密码" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />)}
                  {field(<Ticket size={16} />, <input className={clsx(inputCls, 'pl-9 uppercase')} placeholder={licenseRequired ? '卡密（注册必填）' : '卡密（选填，注册后自动兑换）'} value={code} onChange={(e) => setCode(e.target.value)} />)}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="mt-3 min-h-5 text-xs text-danger">{error}</div>

          <Button type="submit" disabled={busy || !account || !password} size="lg" className="mt-1 w-full">
            {busy && <Loader2 size={16} className="animate-spin" />}{mode === 'login' ? '登录' : '注册并登录'}
          </Button>
          {/* 云端地址 / 连接状态 / 离线体验入口（没有部署服务器时也能进入主界面测试） */}
          <ServerConnect recheck={error} />
          <p className="mt-auto pt-6 text-center text-[11px] leading-relaxed text-faint">登录即绑定本设备；每个账号可绑定的设备数有限，可在账号菜单中退出以释放。</p>
        </form>
      </motion.div>
    </div>
  )
}
