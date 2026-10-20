import { useEffect, useRef, useState } from 'react'
import { Cpu, Cloud, PlugZap, Check, Loader2, Sparkles, Download } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, PageHeader, Label, StatusDot, inputCls } from '../components/ui'
import type { Settings, AgentStatusInfo } from '../../../preload'
import { useAccount } from '../lib/account'

type TestState = { state: 'idle' | 'busy' | 'ok' | 'error'; text?: string }

const MODES = [
  { value: 'local' as const, icon: Cpu, title: '本地 ComfyUI', desc: '使用本机显卡生成，免费、数据不出本机。需要先启动 ComfyUI。' },
  { value: 'cloud' as const, icon: Cloud, title: '云端算力', desc: '无需显卡，由云端 ComfyUI 集群生成，按张扣除积分。' },
]

export function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null)
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [comfyTest, setComfyTest] = useState<TestState>({ state: 'idle' })
  const [cloudTest, setCloudTest] = useState<TestState>({ state: 'idle' })
  const timer = useRef<ReturnType<typeof setTimeout>>()

  const [agent, setAgent] = useState<AgentStatusInfo | null>(null)
  const [installMsg, setInstallMsg] = useState<string>()
  const { localMode } = useAccount()

  useEffect(() => { window.toolbox.settings.get().then(setS) }, [])
  useEffect(() => { window.toolbox.agentStatus.get().then(setAgent); return window.toolbox.agentStatus.onChange(setAgent) }, [])

  /** 修改即保存（输入框防抖 400ms），主进程写入 userData/settings.json 并同步到插件 ctx.settings */
  function patch(p: Partial<Settings>, debounce = false) {
    setS((x) => (x ? { ...x, ...p } : x))
    setSaved('saving')
    clearTimeout(timer.current)
    const commit = async () => { await window.toolbox.settings.set(p); setSaved('saved') }
    if (debounce) timer.current = setTimeout(commit, 400)
    else void commit()
  }
  // 输入框失焦时用主进程规整后的值回填（去掉末尾斜杠、空值恢复默认）
  const normalize = async () => { clearTimeout(timer.current); if (s) { setS(await window.toolbox.settings.set({ comfyUrl: s.comfyUrl, cloudUrl: s.cloudUrl })); setSaved('saved') } }

  async function testComfy() {
    setComfyTest({ state: 'busy' })
    const r = await window.toolbox.settings.testComfy(s?.comfyUrl)
    setComfyTest(r.ok
      ? { state: 'ok', text: ['连接成功', r.device && `· ${r.device.replace(/^cuda:\d+\s*/, '')}`, r.vramTotal && `· ${(r.vramTotal / 1024 ** 3).toFixed(0)} GB 显存`].filter(Boolean).join(' ') }
      : { state: 'error', text: `连接失败：${r.error ?? '未知错误'}` })
  }
  async function testCloud() {
    setCloudTest({ state: 'busy' })
    const r = await window.toolbox.settings.testCloud(s?.cloudUrl)
    setCloudTest(r.ok ? { state: 'ok', text: '云端服务正常' } : { state: 'error', text: `连接失败：${r.error ?? '未知错误'}` })
  }

  if (!s) return null
  return (
    <div className="max-w-3xl">
      <div className="flex items-start justify-between">
        <PageHeader title="设置" desc="修改后自动保存，立即对 AI 助手和各模块生效" />
        <span className="mt-2 inline-flex items-center gap-1.5 text-xs text-zinc-500">
          {saved === 'saving' && <><Loader2 size={12} className="animate-spin" />保存中</>}
          {saved === 'saved' && <><Check size={12} className="text-emerald-400" />已保存</>}
        </span>
      </div>

      <Card className="space-y-6">
        <div>
          <div className="text-sm font-medium">生图模式</div>
          <p className="mt-1 text-xs text-zinc-500">AI 生图页与 AI 助手调用生图时使用的算力来源</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            {MODES.map(({ value, icon: Icon, title, desc }) => (
              <button key={value} onClick={() => patch({ imageMode: value })}
                className={clsx('relative rounded-xl border p-4 text-left transition', s.imageMode === value ? 'border-brand/60 bg-gradient-to-br from-brand/20 to-brand-2/5 shadow-glow' : 'border-line hover:bg-white/[0.03]')}>
                <div className="flex items-center gap-2 text-sm font-medium"><Icon size={16} className={s.imageMode === value ? 'text-brand-2' : 'text-zinc-400'} />{title}</div>
                <p className="mt-2 text-xs leading-relaxed text-zinc-400">{desc}</p>
                {s.imageMode === value && <span className="absolute right-3 top-3 grid h-5 w-5 place-items-center rounded-full bg-gradient-to-r from-brand to-brand-2"><Check size={12} /></span>}
              </button>
            ))}
          </div>
        </div>

        <div className={clsx('transition', s.imageMode !== 'local' && 'opacity-60')}>
          <Label hint="默认 http://127.0.0.1:8188">ComfyUI 地址</Label>
          <div className="flex gap-2">
            <input className={inputCls} value={s.comfyUrl} spellCheck={false} onChange={(e) => (patch({ comfyUrl: e.target.value }, true), setComfyTest({ state: 'idle' }))} onBlur={normalize} />
            <Button variant="ghost" className="w-32 shrink-0" disabled={comfyTest.state === 'busy'} onClick={testComfy}>
              {comfyTest.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
            </Button>
          </div>
          <TestResult t={comfyTest} />
        </div>
      </Card>

      <Card className="mt-6 space-y-6">
        <div>
          <div className="text-sm font-medium">云端服务</div>
          <p className="mt-1 text-xs text-zinc-500">账号积分、AI 助手（DeepSeek 中转）与云端生图都通过该地址访问</p>
        </div>
        <div>
          <Label hint="默认 http://127.0.0.1:8787">云端服务地址</Label>
          <div className="flex gap-2">
            <input className={inputCls} value={s.cloudUrl} spellCheck={false} onChange={(e) => (patch({ cloudUrl: e.target.value }, true), setCloudTest({ state: 'idle' }))} onBlur={normalize} />
            <Button variant="ghost" className="w-32 shrink-0" disabled={cloudTest.state === 'busy'} onClick={testCloud}>
              {cloudTest.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
            </Button>
          </div>
          <TestResult t={cloudTest} />
          {localMode && <p className="mt-2 text-xs text-amber-300/90">当前为离线体验模式：地址测试通过后，点击侧边栏底部「离线体验模式」→ 退出离线体验，即可登录。</p>}
        </div>
      </Card>

      <Card className="mt-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-sm font-medium"><Sparkles size={15} className="text-brand-2" />高级 Agent 模式（DeepSeek Harness）</div>
            <p className="mt-1 text-xs leading-5 text-zinc-500">
              默认使用直连模式，稳定、无需额外组件。开启后改用 DeepSeek Harness 内核（多步规划更强，仍为预览版），出错时自动切回直连。重启应用后生效。
            </p>
          </div>
          <button role="switch" aria-checked={Boolean(s.advancedAgent)} onClick={() => patch({ advancedAgent: !s.advancedAgent })}
            className={clsx('relative mt-1 h-6 w-11 shrink-0 rounded-full transition', s.advancedAgent ? 'bg-gradient-to-r from-brand to-brand-2' : 'bg-white/10')}>
            <span className={clsx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', s.advancedAgent ? 'left-[22px]' : 'left-0.5')} />
          </button>
        </div>
        {s.advancedAgent && agent && !agent.dshInstalled && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <span>需要下载高级模式组件（目前体积较大，约 1 GB）。未安装前将自动使用直连模式。{installMsg && <span className="ml-1 text-amber-300/80">{installMsg}</span>}</span>
            <Button variant="ghost" className="shrink-0" onClick={async () => { const r = await window.toolbox.agentStatus.installDsh(); setInstallMsg(r.ok ? '安装完成，重启后生效' : r.error) }}>
              <Download size={14} />下载组件
            </Button>
          </div>
        )}
        {agent && (
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <StatusDot tone={agent.mode === 'compat' ? 'error' : 'ok'} />
            当前内核：{agent.adapter === 'dsh' ? 'DeepSeek Harness' : '直连'}{agent.mode === 'compat' && `（${agent.message ?? '已切换到兼容模式'}）`}
          </div>
        )}
      </Card>
    </div>
  )
}

function TestResult({ t }: { t: TestState }) {
  if (t.state === 'idle' || t.state === 'busy') return null
  return (
    <div className={clsx('mt-2 flex items-center gap-2 text-xs', t.state === 'ok' ? 'text-emerald-400' : 'text-red-400')}>
      <StatusDot tone={t.state === 'ok' ? 'ok' : 'error'} />{t.text}
    </div>
  )
}
