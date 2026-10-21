import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { ArrowRight, Cloud, KeyRound, Loader2, PlugZap, Wand2, X } from 'lucide-react'
import { Button, Card, CardTitle, ChoiceCard, Chip, Label, Notice, Segmented, StatusDot, TestLine, inputCls } from './ui'
import type { GrsaiSettingsInput, GrsaiSettingsView } from '../../../preload'
import { useAccount } from '../lib/account'

/** 设置页「生图 / 生视频 · grsai」分区：通过 #/settings?section=grsai 定位 */
export const GRSAI_SECTION_HASH = '#/settings?section=grsai'
export const goGrsaiSettings = () => { location.hash = GRSAI_SECTION_HASH }

/** 页面用：当前 grsai 设置；ownActive=已选自己的 Key 且已填写（直连、不扣积分） */
export function useGrsaiSettings() {
  const [v, setV] = useState<GrsaiSettingsView | null>(null)
  useEffect(() => { window.toolbox.grsai?.get().then((r) => setV(r.settings)).catch(() => {}) }, [])
  return { grsai: v, ownActive: Boolean(v && v.mode === 'own' && v.hasKey), ownMissing: Boolean(v && v.mode === 'own' && !v.hasKey) }
}

/**
 * 生图 / 生视频页的 grsai 通道提示：自有 Key 生效时显示「不扣积分」；
 * 选了自有 Key 但没填、或离线体验模式下仍是官方云端时，提示去设置（不拦截生成，错误照常显示）。
 */
export function GrsaiHint({ s, className }: { s: ReturnType<typeof useGrsaiSettings>; className?: string }) {
  const { localMode } = useAccount()
  const go = <button className="ml-1 inline-flex items-center gap-0.5 font-medium underline-offset-2 hover:underline" onClick={goGrsaiSettings}>去设置<ArrowRight size={11} /></button>
  if (s.ownActive) return <p className={clsx('flex items-center gap-1.5 text-[11.5px] text-success', className)}><KeyRound size={12} />使用自己的 grsai Key · 不扣积分</p>
  if (s.ownMissing) return <Notice tone="warn" className={className}>已选择使用自己的 grsai Key，但还没有填写 API Key。{go}</Notice>
  if (localMode && s.grsai) return <Notice tone="warn" className={className}>离线体验模式下官方云端不可用（需要登录）。可在「设置 → 生图 / 生视频 · grsai」改用自己的 grsai Key：直连、不扣积分。{go}</Notice>
  return null
}

type TestState = { state: 'idle' | 'busy' | 'ok' | 'error'; text?: string }

const MODES = [
  { value: 'cloud' as const, icon: Cloud, title: '官方云端 · 扣积分', desc: '无需申请 Key，经云端服务调用 grsai，图片按张、视频按条扣积分。需要登录。' },
  { value: 'own' as const, icon: KeyRound, title: '使用自己的 grsai Key', desc: '本机直连 grsai，费用由你的 grsai 账户承担，不扣积分；离线体验模式也能用。Key 加密保存在本机。' },
]
const NODES = [
  { value: 'global' as const, label: '全球 · grsaiapi.com' },
  { value: 'cn' as const, label: '国内 · grsai.dakka.com.cn' },
  { value: 'custom' as const, label: '自定义' },
]

/**
 * 设置页「生图 / 生视频 · grsai」分区。写法同「剪辑 · 语音」：配置与 Key 走独立 IPC grsai:get / grsai:save，
 * Key 只写不读：输入框留空表示不修改，只显示主进程返回的掩码。
 */
export function GrsaiSettingsCard() {
  const [v, setV] = useState<GrsaiSettingsView | null>(null)
  const [encryption, setEncryption] = useState(true)
  const [draft, setDraft] = useState('')
  const [test, setTest] = useState<TestState>({ state: 'idle' })
  const [flash, setFlash] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const pending = useRef<GrsaiSettingsInput>({})

  useEffect(() => { window.toolbox.grsai.get().then((r) => { setV(r.settings); setEncryption(r.encryption) }) }, [])
  // 生图 / 生视频页「去设置」跳转：滚动到本分区并高亮
  useEffect(() => {
    if (!v || !/section=grsai/.test(location.hash)) return
    ref.current?.scrollIntoView({ block: 'start' })
    setFlash(true)
    const t = setTimeout(() => setFlash(false), 1600)
    return () => clearTimeout(t)
  }, [!v])

  const flush = async () => {
    clearTimeout(timer.current)
    const p = pending.current
    pending.current = {}
    if (!Object.keys(p).length) return
    setV(await window.toolbox.grsai.save(p))
  }
  /** 修改即保存（输入框防抖 400ms） */
  function patch(p: GrsaiSettingsInput, debounce = false) {
    setV((x) => (x ? { ...x, ...p } : x))
    setTest({ state: 'idle' })
    pending.current = { ...pending.current, ...p }
    clearTimeout(timer.current)
    if (debounce) timer.current = setTimeout(flush, 400)
    else void flush()
  }
  /** Key 不写入本地状态，保存后用主进程返回的掩码回填；空串 = 清除 */
  const saveKey = (value: string, clear = false) => {
    if (!value && !clear) return
    pending.current = { ...pending.current, apiKey: value }
    setTest({ state: 'idle' })
    setDraft('')
    void flush()
  }

  async function runTest() {
    await flush()
    setTest({ state: 'busy' })
    try {
      const r = await window.toolbox.grsai.test()
      setTest(r.ok ? { state: 'ok', text: `连接成功 · 节点可达，Key 未被拒绝（余额以实际生成为准）${r.base ? ` · ${r.base}` : ''}` } : { state: 'error', text: `连接失败：${r.error ?? '未知错误'}` })
    } catch (e: any) {
      setTest({ state: 'error', text: `连接失败：${String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}` })
    }
  }

  if (!v) return null
  const own = v.mode === 'own'
  const missing = own && (!v.hasKey || (v.node === 'custom' && !v.baseUrl))
  return (
    <div ref={ref} id="grsai" className="scroll-mt-6">
      <Card hover={false} className={clsx('space-y-5 transition-shadow duration-500', flash && '!shadow-[inset_0_0_0_2px_rgb(var(--c-accent)),0_0_0_4px_rgb(var(--c-accent)/0.18)]')}>
        <div>
          <CardTitle extra={<Chip tone={missing ? 'warn' : 'ok'}>{missing ? '未配置' : own ? '自有 Key' : '官方云端'}</Chip>}><Wand2 size={15} />生图 / 生视频 · grsai</CardTitle>
          <p className="mt-1 text-xs text-sub">AI 生图、AI 生视频（grsai 云端模型）使用官方云端，还是用你自己的 grsai API Key 直连</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {MODES.map(({ value, icon: Icon, title, desc }) => (
            <ChoiceCard key={value} on={v.mode === value} onClick={() => patch({ mode: value })} icon={<Icon size={16} />} title={title} desc={desc} />
          ))}
        </div>

        {own && !encryption && <Notice tone="warn">当前系统不支持安全加密存储，Key 只保存在内存中，重启应用后需要重新填写。</Notice>}
        {own && (
          <div className="space-y-4 rounded-[18px] bg-fill p-4">
            <p className="px-1 text-[11px] leading-5 text-sub">在 grsai 控制台 → API Keys 创建 Key（grsai.ai/zh/dashboard/api-keys），模型、参数与官方云端一致。</p>
            <div>
              <Label hint={<span className={clsx('inline-flex items-center gap-1', !v.hasKey && 'text-warning')}><KeyRound size={11} />{v.hasKey ? <span className="font-mono">{v.keyMasked}</span> : '未填写 Key'}</span>}>API Key</Label>
              <div className="flex gap-2">
                <input type="password" autoComplete="off" className={inputCls} value={draft} spellCheck={false}
                  placeholder={v.hasKey ? '留空表示不修改' : '粘贴 grsai API Key，失焦后加密保存'}
                  onChange={(e) => setDraft(e.target.value)} onBlur={() => saveKey(draft.trim())}
                  onKeyDown={(e) => e.key === 'Enter' && saveKey(draft.trim())} />
                {v.hasKey && <Button variant="quiet" className="!h-auto shrink-0 hover:!text-danger" onClick={() => saveKey('', true)}><X size={14} />清除</Button>}
              </div>
            </div>
            <div>
              <Label hint="国内网络建议选国内节点">节点</Label>
              <Segmented value={v.node} onChange={(x) => patch({ node: x })} options={NODES} />
            </div>
            {v.node === 'custom' && (
              <div>
                <Label hint="如 https://grsaiapi.com，本地联调填 http://127.0.0.1:9703">Base URL</Label>
                <input className={inputCls} value={v.baseUrl ?? ''} placeholder="https://" spellCheck={false} onChange={(e) => patch({ baseUrl: e.target.value }, true)} onBlur={() => void flush()} />
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
          <div className="flex min-w-0 items-center gap-2 text-xs text-sub">
            <StatusDot tone={missing ? 'warn' : 'ok'} />
            {missing ? `未配置：请填写${!v.hasKey ? ' API Key' : ' Base URL'}` : own ? '使用自己的 grsai Key · 直连、不扣积分' : '使用官方云端（需登录，按张 / 按条扣积分）'}
          </div>
          {own && (
            <Button variant="ghost" className="w-32 shrink-0" disabled={test.state === 'busy' || missing} onClick={runTest}>
              {test.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
            </Button>
          )}
        </div>
        {own && (test.state === 'ok' || test.state === 'error') && <TestLine ok={test.state === 'ok'} className="-mt-2">{test.text}</TestLine>}
      </Card>
    </div>
  )
}
