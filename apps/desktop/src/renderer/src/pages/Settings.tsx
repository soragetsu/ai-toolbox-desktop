import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Cpu, Cloud, PlugZap, Check, Loader2, Sparkles, Download, Palette, Monitor, Server, Wand2 } from 'lucide-react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { Button, Card, CardTitle, ChoiceCard, Chip, Disclosure, Notice, PageHeader, Label, Stagger, StatusDot, Switch, TestLine, inputCls } from '../components/ui'
import { THEMES, useAppearance, type ThemeId } from '../lib/appearance'
import { SPRING } from '../lib/motion'
import { ModelSettings } from '../components/ModelSettings'
import type { Settings, AgentStatusInfo } from '../../../preload'
import { SpeechSettingsCard } from '../components/SpeechSettings'
import { useAccount } from '../lib/account'
import { GrsaiSettingsCard } from '../components/GrsaiSettings'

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
  const { localMode } = useAccount()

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
  const comfyOn = s.imageMode === 'local' || s.imageMode === 'cloud'
  return (
    <Stagger className="mx-auto max-w-[880px] space-y-4 pb-6">
      <PageHeader className="!mb-1" title="设置" desc="修改后自动保存，立即对 AI 助手和各模块生效" actions={
        <span className="inline-flex items-center gap-1.5 text-xs text-sub">
          {saved === 'saving' && <><Loader2 size={12} className="animate-spin" />保存中</>}
          {saved === 'saved' && <><Check size={12} className="text-success" />已保存</>}
        </span>
      } />

      <AppearanceCard />

      <Card hover={false} className="space-y-4">
        <div>
          <CardTitle><Wand2 size={15} />生图 / 生视频引擎</CardTitle>
          <p className="mt-1 text-xs text-sub">AI 生图、AI 生视频页与 AI 助手调用时使用的生成方式</p>
        </div>
        <ChoiceCard on={s.imageMode === 'grsai'} onClick={() => patch({ imageMode: 'grsai' })} icon={<Wand2 size={16} />} title="grsai 云端模型" badge={<Chip tone="accent">推荐</Chip>}
          desc="无需显卡。生图：Nano Banana / GPT Image；生视频：Agnes Video / MiniMax H3（支持首帧图生视频）。经云端服务中转，按张 / 按条扣除积分。" />

        <Disclosure open={advanced} onToggle={() => setAdvanced((v) => !v)} bodyClassName="space-y-5"
          title={<><Cpu size={13} className="shrink-0" /><span className="truncate">高级：ComfyUI 工作流 <span className="text-faint">· 本地显卡或自建集群，一般无需设置</span></span></>}
          extra={comfyOn && <Chip tone="ok">使用中</Chip>}>
          <div className="grid grid-cols-2 gap-3">
            {COMFY_MODES.map(({ value, icon: Icon, title, desc }) => (
              <ChoiceCard key={value} on={s.imageMode === value} onClick={() => patch({ imageMode: value })} icon={<Icon size={16} />} title={title} desc={desc} className="bg-canvas/50" />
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
        </Disclosure>
      </Card>

      <Card hover={false} className="space-y-5">
        <div>
          <CardTitle><Server size={15} />云端服务</CardTitle>
          <p className="mt-1 text-xs text-sub">账号积分、AI 助手（DeepSeek 中转）、grsai 生图 / 生视频都通过该地址访问</p>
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
          {localMode && <Notice tone="warn" className="mt-3">当前为离线体验模式：地址测试通过后，点击侧边栏底部「离线体验模式」→ 退出离线体验，即可登录。</Notice>}
        </div>
      </Card>

      <ModelSettings s={s} patch={(p) => patch(p)} reload={async () => setS(await window.toolbox.settings.get())} />

      <Card hover={false} className="space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <CardTitle><Sparkles size={15} />高级 Agent 模式（DeepSeek Harness）</CardTitle>
            <p className="mt-1 text-xs leading-5 text-sub">
              默认使用直连模式，稳定、无需额外组件。开启后改用 DeepSeek Harness 内核（多步规划更强，仍为预览版），出错时自动切回直连。重启应用后生效。
            </p>
          </div>
          <div className="mt-1"><Switch checked={Boolean(s.advancedAgent)} onChange={(v) => patch({ advancedAgent: v })} label="高级 Agent 模式" /></div>
        </div>
        {s.advancedAgent && agent && !agent.dshInstalled && (
          <Notice tone="warn">
            <div className="flex items-center justify-between gap-3">
              <span>需要下载高级模式组件（下载约 200–230 MB，解压后约 1 GB）。未安装前将自动使用直连模式。{installMsg && <span className="ml-1 opacity-80">{installMsg}</span>}</span>
              <Button variant="ghost" size="sm" className="shrink-0" onClick={async () => {
                const off = window.toolbox.agentStatus.onInstallProgress((p) => setInstallMsg(p.note))
                const r = await window.toolbox.agentStatus.installDsh().finally(off)
                setInstallMsg(r.ok ? '安装完成，重启后生效' : r.error)
              }}>
                <Download size={14} />下载组件
              </Button>
            </div>
          </Notice>
        )}
        {agent && (
          <div className="flex min-w-0 items-center gap-2 text-xs text-sub">
            <StatusDot tone={agent.mode === 'compat' ? 'error' : 'ok'} />
            <span className="shrink-0">当前内核：{agent.adapter === 'dsh' ? 'DeepSeek Harness' : '直连'}{agent.mode === 'compat' && `（${agent.message ?? '已切换到兼容模式'}）`}</span>
            {agent.model && <span className="truncate text-faint">· {agent.model.provider} / {agent.model.model}</span>}
          </div>
        )}
      </Card>

      <SpeechSettingsCard />

      <GrsaiSettingsCard />
    </Stagger>
  )
}

/** 外观：五套主题（缩略预览）+ 跟随系统 + 减少透明度 + 原生毛玻璃 */
function AppearanceCard() {
  const { theme, resolved, reduceTransparency, nativeGlass, material, update } = useAppearance()
  const follow = theme === 'system'
  const graphite = resolved === 'graphite'
  return (
    <Card hover={false} className="space-y-5">
      <div>
        <CardTitle extra={<span>当前：{THEMES.find((t) => t.id === resolved)?.name}{follow ? '（跟随系统）' : ''}</span>}><Palette size={15} />外观</CardTitle>
        <p className="mt-1 text-xs text-sub">选择主题后整个窗口会平滑过渡；也可以点标题栏右侧的色点快速切换</p>
      </div>
      <div className="grid grid-cols-5 gap-3">
        {THEMES.map((t) => <ThemeTile key={t.id} t={t} on={!follow && theme === t.id} dim={follow && resolved === t.id} onClick={() => update({ theme: t.id as ThemeId })} />)}
      </div>
      <div className="divide-y divide-line overflow-hidden rounded-[18px] bg-fill">
        <Row title="跟随系统" desc="系统浅色时用「晨雾」，深色时用「夜幕」">
          <Switch checked={follow} onChange={(v) => update({ theme: v ? 'system' : resolved })} label="跟随系统" />
        </Row>
        <Row title="减少透明度" desc="关闭毛玻璃模糊、提高面板不透明度，低配电脑更流畅、文字更清晰">
          <Switch checked={reduceTransparency} onChange={(v) => update({ reduceTransparency: v })} label="减少透明度" />
        </Row>
        <Row title={<span className="flex items-center gap-2"><Monitor size={13} />原生窗口毛玻璃<Chip tone={material?.supported ? 'ok' : 'mid'} round>{material?.supported ? (material.kind === 'acrylic' ? 'Windows 11 Acrylic' : material.kind === 'vibrancy' ? 'macOS Vibrancy' : '可用') : '不可用'}</Chip></span>}
          desc={<NativeGlassDesc graphite={graphite} reduce={reduceTransparency} on={nativeGlass} />}>
          <Switch checked={nativeGlass} disabled={!material?.supported || graphite} onChange={(v) => update({ nativeGlass: v })} label="原生窗口毛玻璃" />
        </Row>
      </div>
    </Card>
  )
}

/** 原生毛玻璃说明：切换即时生效；不可用时显示原因；少数机器未透出时提供「重启应用」 */
function NativeGlassDesc({ graphite, reduce, on }: { graphite: boolean; reduce: boolean; on: boolean }) {
  const { material } = useAppearance()
  if (!material?.supported) return <span>不可用：{material?.reason ?? '当前系统不支持'}。已回退为应用内背景色块。</span>
  if (graphite) return <span>石墨主题始终使用不透明窗口</span>
  if (on && reduce) return <span>已开启「减少透明度」，原生毛玻璃暂停</span>
  if (on && material.active) return (
    <span>已生效：窗口背后的桌面会模糊透出，切换即时生效。若未透出，可
      <button className="no-drag mx-1 font-medium text-info hover:underline" onClick={() => window.toolbox.win.relaunch()}>重启应用</button>
      再试；开启 Windows「节能模式」或关闭「透明效果」时系统会改为纯色。
    </span>
  )
  return <span>让窗口背后的桌面透出模糊效果（实验性，默认关闭），切换即时生效</span>
}

function Row({ title, desc, children }: { title: ReactNode; desc: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-ink">{title}</div>
        <div className="mt-0.5 text-[11.5px] leading-relaxed text-sub">{desc}</div>
      </div>
      {children}
    </div>
  )
}

/** 主题缩略图：迷你窗口（壁纸色块 + 侧栏 + 两张卡片） */
function ThemeTile({ t, on, dim, onClick }: { t: (typeof THEMES)[number]; on: boolean; dim: boolean; onClick: () => void }) {
  const [a, b, c, d] = t.blobs
  return (
    <motion.button whileHover={{ y: -3 }} whileTap={{ scale: 0.97 }} transition={SPRING} onClick={onClick} className="group text-left" aria-pressed={on}>
      <div className={clsx('relative aspect-[4/3] overflow-hidden rounded-[14px] transition-shadow duration-200',
        on ? 'shadow-[0_0_0_2px_rgb(var(--c-canvas)),0_0_0_4px_rgb(var(--c-accent))]' : dim ? 'shadow-[0_0_0_2px_rgb(var(--c-accent)/0.4)]' : 'shadow-[0_0_0_1px_var(--line)]')}
        style={{ background: t.id === 'graphite' ? t.wall : `radial-gradient(60% 70% at 15% 10%, ${a}, transparent 70%), radial-gradient(60% 70% at 90% 15%, ${b}, transparent 70%), radial-gradient(60% 60% at 70% 95%, ${c}, transparent 70%), radial-gradient(50% 50% at 20% 90%, ${d}, transparent 70%), ${t.wall}` }}>
        <div className="absolute inset-y-[10%] left-[7%] w-[24%] rounded-[6px]" style={{ background: t.side, border: `1px solid ${t.dark ? 'rgba(255,255,255,.08)' : 'rgba(255,255,255,.6)'}` }}>
          {[0, 1, 2].map((i) => <i key={i} className="mx-[14%] mt-[18%] block h-[5%] rounded-full" style={{ background: t.ink, opacity: i === 0 ? 0.7 : 0.25 }} />)}
        </div>
        <div className="absolute left-[36%] right-[7%] top-[10%] h-[36%] rounded-[6px]" style={{ background: t.card }}>
          <i className="absolute bottom-[18%] left-[10%] block h-[22%] w-[38%] rounded-[3px]" style={{ background: t.ink, opacity: 0.85 }} />
        </div>
        <div className="absolute bottom-[10%] left-[36%] right-[7%] top-[52%] rounded-[6px]" style={{ background: t.card }} />
        {on && <motion.span layoutId="theme-check" transition={SPRING} className="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-accent text-[#fff]"><Check size={12} /></motion.span>}
      </div>
      <div className="mt-2 px-0.5">
        <div className={clsx('text-[13px] font-semibold', on ? 'text-ink' : 'text-ink-2')}>{t.name}</div>
        <div className="truncate text-[11px] text-sub">{t.desc}</div>
      </div>
    </motion.button>
  )
}

function TestResult({ t }: { t: TestState }) {
  if (t.state === 'idle' || t.state === 'busy') return null
  return <TestLine ok={t.state === 'ok'} className="mt-2">{t.text}</TestLine>
}
