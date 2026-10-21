import { useEffect, useRef, useState } from 'react'
import { Cpu, Cloud, PlugZap, Check, Loader2, Sparkles, Download, ChevronDown, Wand2 } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, PageHeader, Label, StatusDot, inputCls } from '../components/ui'
import { ModelSettings } from '../components/ModelSettings'
import type { Settings, AgentStatusInfo } from '../../../preload'
import { SpeechSettingsCard } from '../components/SpeechSettings'

type TestState = { state: 'idle' | 'busy' | 'ok' | 'error'; text?: string }

/** 高级选项：ComfyUI 工作流（本地显卡 / 云端集群），默认不使用 */
const COMFY_MODES = [
  { value: 'local' as const, icon: Cpu, title: '本地 ComfyUI', desc: '使用本机显卡生成，免费、数据不出本机。需要先启动 ComfyUI。' },
  { value: 'cloud' as const, icon: Cloud, title: '云端 ComfyUI', desc: '无需显卡，由云端 ComfyUI 集群生成，按张扣除积分。' },
]

export function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null)
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [comfyTest, setComfyTest] = useState<TestState>({ state: 'idle' })
  const [cloudTest, setCloudTest] = useState<TestState>({ state: 'idle' })
  const [advanced, setAdvanced] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()

  const [agent, setAgent] = useState<AgentStatusInfo | null>(null)
  const [installMsg, setInstallMsg] = useState<string>()

  useEffect(() => { window.toolbox.settings.get().then((x) => { setS(x); if (x.imageMode !== 'grsai') setAdvanced(true) }) }, [])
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
          <div className="text-sm font-medium">生图 / 生视频引擎</div>
          <p className="mt-1 text-xs text-zinc-500">AI 生图、AI 生视频页与 AI 助手调用时使用的生成方式</p>
          <button onClick={() => patch({ imageMode: 'grsai' })}
            className={clsx('relative mt-4 w-full rounded-xl border p-4 text-left transition', s.imageMode === 'grsai' ? 'border-brand/60 bg-gradient-to-br from-brand/20 to-brand-2/5 shadow-glow' : 'border-line hover:bg-white/[0.03]')}>
            <div className="flex items-center gap-2 text-sm font-medium"><Wand2 size={16} className={s.imageMode === 'grsai' ? 'text-brand-2' : 'text-zinc-400'} />grsai 云端模型<span className="rounded bg-brand/20 px-1.5 text-[10px] text-violet-200">推荐</span></div>
            <p className="mt-2 text-xs leading-relaxed text-zinc-400">无需显卡。生图：Nano Banana / GPT Image；生视频：Agnes Video / MiniMax H3（支持首帧图生视频）。经云端服务中转，按张 / 按条扣除积分。</p>
            {s.imageMode === 'grsai' && <span className="absolute right-3 top-3 grid h-5 w-5 place-items-center rounded-full bg-gradient-to-r from-brand to-brand-2"><Check size={12} /></span>}
          </button>
        </div>

        <div className="rounded-xl border border-line">
          <button onClick={() => setAdvanced((v) => !v)} className="flex w-full items-center justify-between px-4 py-3 text-xs text-zinc-400 hover:text-zinc-200">
            <span>高级：ComfyUI 工作流 <span className="text-zinc-600">· 本地显卡或自建集群，一般无需设置</span></span>
            <ChevronDown size={14} className={clsx('transition', advanced && 'rotate-180')} />
          </button>
          {advanced && (
            <div className="space-y-5 px-4 pb-4">
              <div className="grid grid-cols-2 gap-3">
                {COMFY_MODES.map(({ value, icon: Icon, title, desc }) => (
                  <button key={value} onClick={() => patch({ imageMode: value })}
                    className={clsx('relative rounded-xl border p-4 text-left transition', s.imageMode === value ? 'border-brand/60 bg-gradient-to-br from-brand/20 to-brand-2/5 shadow-glow' : 'border-line hover:bg-white/[0.03]')}>
                    <div className="flex items-center gap-2 text-sm font-medium"><Icon size={16} className={s.imageMode === value ? 'text-brand-2' : 'text-zinc-400'} />{title}</div>
                    <p className="mt-2 text-xs leading-relaxed text-zinc-400">{desc}</p>
                    {s.imageMode === value && <span className="absolute right-3 top-3 grid h-5 w-5 place-items-center rounded-full bg-gradient-to-r from-brand to-brand-2"><Check size={12} /></span>}
                  </button>
                ))}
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
            </div>
          )}
        </div>
      </Card>

      <Card className="mt-6 space-y-6">
        <div>
          <div className="text-sm font-medium">云端服务</div>
          <p className="mt-1 text-xs text-zinc-500">账号积分、AI 助手（DeepSeek 中转）、grsai 生图 / 生视频都通过该地址访问</p>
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
        </div>
      </Card>

      <ModelSettings s={s} patch={(p) => patch(p)} reload={async () => setS(await window.toolbox.settings.get())} />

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
            {agent.model && <span className="text-zinc-600">· {agent.model.provider} / {agent.model.model}</span>}
          </div>
        )}
      </Card>

      <SpeechSettingsCard />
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
