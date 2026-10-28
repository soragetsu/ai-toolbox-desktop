import { useEffect, useRef, useState } from 'react'
import { Cpu, Cloud, PlugZap, Check, Loader2, Download, Wand2, UserRound, Palette, BrainCircuit, AudioLines, Users, SlidersHorizontal, Info, LogOut, RefreshCw, Terminal, Package, type LucideIcon } from 'lucide-react'
import clsx from 'clsx'
import { Button, ChoiceCard, Chip, Disclosure, Notice, StatusDot, Switch, TestLine, inputCls } from '../components/ui'
import { THEMES, useAppearance, type ThemeSetting } from '../lib/appearance'
import { ModelSettings } from '../components/ModelSettings'
import type { Settings, AgentStatusInfo } from '../../../preload'
import { SpeechSettingsCard } from '../components/SpeechSettings'
import { useAccount } from '../lib/account'
import { useNav } from '../lib/nav'
import { GrsaiSettingsCard } from '../components/GrsaiSettings'
import { AccountSheet } from '../components/AccountBadge'
import { EmptyState } from '../components/ui/EmptyState'
import { BrandMark } from '../components/BrandMark'
import { SettingRow, SettingsGroup, SettingsSection } from '../components/settings/layout'
import { BRAND } from '../../../shared/brand'
import { ShellSettingsSection } from '../components/settings/ShellSettings'
import { CustomLayerSettingsSection } from '../components/settings/CustomLayerSettings'
import { FullAccessSettingsSection } from '../components/settings/FullAccessSettings'
import { ComponentsSettingsSection } from '../components/settings/ComponentsSection'

type TestState = { state: 'idle' | 'busy' | 'ok' | 'error'; text?: string }

/** 高级选项：ComfyUI 工作流（本地显卡 / 云端集群），默认不使用 */
const COMFY_MODES = [
  { value: 'local' as const, icon: Cpu, title: '本地 ComfyUI', desc: '使用本机显卡生成，免费、数据不出本机。需要先启动 ComfyUI。' },
  { value: 'cloud' as const, icon: Cloud, title: '云端 ComfyUI', desc: '无需显卡，由云端 ComfyUI 集群生成，按张扣除积分。' },
]

/** 左侧分区导航（UI-REVAMP-PLAN §4.5）。路由 #/settings?s=<id>；旧链接 ?section=grsai / speech 仍可用 */
type SectionId = 'account' | 'appearance' | 'model' | 'media' | 'speech' | 'team' | 'advanced' | 'about' | 'shell' | 'components'
const SECTIONS: { id: SectionId; label: string; icon: LucideIcon }[] = [
  { id: 'account', label: '账号与积分', icon: UserRound },
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'model', label: '模型', icon: BrainCircuit },
  { id: 'media', label: '生图与生视频', icon: Wand2 },
  { id: 'speech', label: '语音', icon: AudioLines },
  { id: 'team', label: '团队与办公室', icon: Users },
  { id: 'advanced', label: '高级', icon: SlidersHorizontal },
  { id: 'shell', label: '命令行与动效层', icon: Terminal },
  { id: 'components', label: '组件', icon: Package },
  { id: 'about', label: '关于', icon: Info },
]
const LEGACY: Record<string, SectionId> = { grsai: 'media', speech: 'speech', model: 'model', appearance: 'appearance' }
function sectionFromHash(): SectionId {
  const q = new URLSearchParams(location.hash.split('?')[1] ?? '')
  const s = q.get('s') ?? ''
  if (SECTIONS.some((x) => x.id === s)) return s as SectionId
  return LEGACY[q.get('section') ?? ''] ?? 'account'
}

export function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null)
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [comfyTest, setComfyTest] = useState<TestState>({ state: 'idle' })
  const [cloudTest, setCloudTest] = useState<TestState>({ state: 'idle' })
  const [advanced, setAdvanced] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const [section, setSection] = useState<SectionId>(sectionFromHash)

  const [agent, setAgent] = useState<AgentStatusInfo | null>(null)
  const [installMsg, setInstallMsg] = useState<string>()
  const { localMode } = useAccount()

  useEffect(() => { window.toolbox.settings.get().then((x) => { setS(x); if (x.imageMode !== 'grsai') setAdvanced(true) }) }, [])
  useEffect(() => { window.toolbox.agentStatus.get().then(setAgent); return window.toolbox.agentStatus.onChange(setAgent) }, [])
  // 其他页面「去设置」（如 #/settings?section=speech）在设置页已打开时也要切到对应分区
  useEffect(() => {
    const on = () => setSection(sectionFromHash())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const choose = (id: SectionId) => {
    history.replaceState(null, '', `${location.pathname}${location.search}#/settings?s=${id}`)
    setSection(id)
    document.querySelector('[data-testid="page-scroll"]')?.scrollTo({ top: 0 })
  }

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

  const savedTag = (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-[var(--ink-3)]" aria-live="polite">
      {saved === 'saving' && <><Loader2 size={13} className="animate-spin" />保存中</>}
      {saved === 'saved' && <><Check size={13} />已保存</>}
    </span>
  )

  const body = () => {
    if (!s) return <EmptyState size="card" mascot="work" title="仓仓在读取设置…" className="py-16" />
    const comfyOn = s.imageMode === 'local' || s.imageMode === 'cloud'
    switch (section) {
      case 'account': return (
        <SettingsSection title="账号与积分" desc="账号、积分与云端服务地址" extra={savedTag} testId="settings-account">
          <AccountGroup />
          <SettingsGroup title="云端服务" desc="账号积分、AI 助手（DeepSeek 中转）、grsai 生图 / 生视频都通过该地址访问">
            <SettingRow title="云端服务地址" desc="默认 http://127.0.0.1:8787">
              <div className="flex gap-2">
                <input className={inputCls} value={s.cloudUrl} spellCheck={false} aria-label="云端服务地址" onChange={(e) => (patch({ cloudUrl: e.target.value }, true), setCloudTest({ state: 'idle' }))} onBlur={normalize} />
                <Button variant="ghost" className="w-32 shrink-0" disabled={cloudTest.state === 'busy'} onClick={testCloud}>
                  {cloudTest.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
                </Button>
              </div>
              <TestResult t={cloudTest} />
              {localMode && <Notice tone="warn" className="mt-3">当前为离线体验模式：地址测试通过后，点击侧边栏底部「离线体验模式」→ 退出离线体验，即可登录。</Notice>}
            </SettingRow>
          </SettingsGroup>
        </SettingsSection>
      )
      case 'appearance': return (
        <SettingsSection title="外观" desc="选择适合的界面明暗，设置会自动保存" testId="settings-appearance"><AppearancePicker /></SettingsSection>
      )
      case 'model': return (
        <SettingsSection title="模型" desc="AI 助手、客服等板块使用的大模型；默认官方云端，也可接入自己的模型" extra={savedTag} testId="settings-model">
          <ModelSettings s={s} patch={(p) => patch(p)} reload={async () => setS(await window.toolbox.settings.get())} />
        </SettingsSection>
      )
      case 'media': return (
        <SettingsSection title="生图与生视频" desc="AI 生图、AI 生视频页与 AI 助手调用时使用的生成方式" extra={savedTag} testId="settings-media">
          <SettingsGroup title="生成引擎">
            <div className="space-y-3 pt-3">
              <ChoiceCard on={s.imageMode === 'grsai'} onClick={() => patch({ imageMode: 'grsai' })} icon={<Wand2 size={16} />} title="grsai 云端模型" badge={<Chip tone="mid">推荐</Chip>}
                desc="无需显卡。生图：Nano Banana / GPT Image；生视频：Agnes Video / MiniMax H3（支持首帧图生视频）。经云端服务中转，按张 / 按条扣除积分。" />
              <Disclosure open={advanced} onToggle={() => setAdvanced((v) => !v)} bodyClassName="space-y-5"
                title={<><Cpu size={13} className="shrink-0" /><span className="truncate">高级：ComfyUI 工作流 <span className="text-faint">· 本地显卡或自建集群，一般无需设置</span></span></>}
                extra={comfyOn && <Chip tone="ok">使用中</Chip>}>
                <div className="grid grid-cols-2 gap-3">
                  {COMFY_MODES.map(({ value, icon: Icon, title, desc }) => (
                    <ChoiceCard key={value} on={s.imageMode === value} onClick={() => patch({ imageMode: value })} icon={<Icon size={16} />} title={title} desc={desc} className="!bg-[var(--bg-card)]" />
                  ))}
                </div>
                <div className={clsx('transition', s.imageMode !== 'local' && 'opacity-60')}>
                  <div className="mb-2 flex items-center justify-between gap-2 text-[13px]"><span className="text-[var(--ink-2)]">ComfyUI 地址</span><span className="text-[var(--ink-3)]">默认 http://127.0.0.1:8188</span></div>
                  <div className="flex gap-2">
                    <input className={inputCls} value={s.comfyUrl} spellCheck={false} aria-label="ComfyUI 地址" onChange={(e) => (patch({ comfyUrl: e.target.value }, true), setComfyTest({ state: 'idle' }))} onBlur={normalize} />
                    <Button variant="ghost" className="w-32 shrink-0" disabled={comfyTest.state === 'busy'} onClick={testComfy}>
                      {comfyTest.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
                    </Button>
                  </div>
                  <TestResult t={comfyTest} />
                </div>
              </Disclosure>
            </div>
          </SettingsGroup>
          <GrsaiSettingsCard />
        </SettingsSection>
      )
      case 'speech': return (
        <SettingsSection title="语音" desc="信息流剪辑的 AI 字幕识别与配音" testId="settings-speech"><SpeechSettingsCard /></SettingsSection>
      )
      case 'team': return <TeamSection />
      case 'advanced': return (
        <SettingsSection title="高级" desc="一般无需修改" extra={savedTag} testId="settings-advanced">
          <SettingsGroup>
            <SettingRow title="高级 Agent 模式（DeepSeek Harness）"
              desc="默认使用直连模式，稳定、无需额外组件。开启后改用 DeepSeek Harness 内核（多步规划更强，仍为预览版），出错时自动切回直连。重启应用后生效。"
              control={<Switch checked={Boolean(s.advancedAgent)} onChange={(v) => patch({ advancedAgent: v })} label="高级 Agent 模式" />}>
              {s.advancedAgent && agent && !agent.dshInstalled && (
                <Notice tone="warn" className="mb-3">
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
                <div className="flex min-w-0 items-center gap-2 text-[13px] text-[var(--ink-3)]">
                  <StatusDot tone={agent.mode === 'compat' ? 'error' : 'ok'} />
                  <span className="shrink-0">当前内核：{agent.adapter === 'dsh' ? 'DeepSeek Harness' : '直连'}{agent.mode === 'compat' && `（${agent.message ?? '已切换到兼容模式'}）`}</span>
                  {agent.model && <span className="truncate text-[var(--ink-4)]">· {agent.model.provider} / {agent.model.model}</span>}
                </div>
              )}
              {agent?.kernelNote && (
                <Notice tone="warn" icon={false} className="mt-2 text-[12px]">{agent.kernelNote}</Notice>
              )}
            </SettingRow>
          </SettingsGroup>
          <SettingsGroup>
            <SettingRow title="免费模式（试用期不扣积分）"
              desc="默认开启：不再弹「付费工具」审批，付费工具失败也按普通失败重试，任务不会卡在预算上。对外发送（抖音 / 客服回复）与命令行的审批照旧保留。关掉即恢复原来的积分审批与「一次失败就停步」策略。"
              control={<Switch checked={s.billingFree !== false} onChange={(v) => patch({ billingFree: v })} label="免费模式" />}>
              <Notice tone="info" icon={false} className="text-[12px]">
                服务端要一起关才真正不扣积分：服务器环境变量设 <code className="mx-1">BILLING_MODE=free</code>（见 docs/DEPLOY.md）。
                只关这里时云端调用仍会扣积分，但不会再弹审批、也不会停在预算上。
                恢复收费：这里关掉 + 去掉 <code className="mx-1">BILLING_MODE</code> 后重新启动 / 重新部署。
              </Notice>
              <Notice tone="warn" icon={false} className="mt-2 text-[12px]">
                免费模式只是不记积分：生图 / 生视频 / 语音 / 模型调用照旧消耗你自己的上游 Key 额度，失败自动重试也可能重复消耗。
              </Notice>
            </SettingRow>
          </SettingsGroup>
        </SettingsSection>
      )
      case 'about': return <AboutSection />
      case 'shell': return <div className="space-y-12"><ShellSettingsSection /><CustomLayerSettingsSection /><FullAccessSettingsSection /></div>
      case 'components': return <ComponentsSettingsSection />
    }
  }

  return (
    <div className="settings-page mx-auto flex w-full max-w-[944px] gap-10 px-5 pb-10 pt-6 text-ink" data-testid="settings-page">
      <nav aria-label="设置分区" className="sticky top-6 w-[160px] shrink-0 self-start">
        <div className="px-3 pb-3 text-[16px] font-semibold">设置</div>
        <div className="flex flex-col gap-0.5">
          {SECTIONS.map(({ id, label, icon: Icon }) => {
            const on = section === id
            return (
              <button key={id} type="button" onClick={() => choose(id)} aria-current={on ? 'page' : undefined} data-section={id}
                className={clsx('flex h-[34px] items-center gap-2.5 rounded-[10px] px-3 text-left text-[14px] transition-colors duration-150',
                  on ? 'bg-[var(--bg-hover)] font-semibold text-ink [box-shadow:var(--shadow-item)]' : 'text-[var(--ink-2)] hover:bg-[var(--bg-sunken)]')}>
                <Icon size={16} strokeWidth={1.6} className={on ? 'text-ink' : 'text-[var(--ink-3)]'} /><span className="truncate">{label}</span>
              </button>
            )
          })}
        </div>
        <p className="mt-4 px-3 text-[12px] leading-[1.6] text-[var(--ink-4)]">修改后自动保存，立即对 AI 助手和各模块生效</p>
      </nav>
      <div key={section} className="settings-body min-w-0 max-w-[720px] flex-1">{body()}</div>
    </div>
  )
}

/** 账号：头像、积分、兑换与流水（复用账号弹窗）、退出；离线体验模式显示说明 */
function AccountGroup() {
  const { user, localMode, forced, logout } = useAccount()
  const [open, setOpen] = useState(false)
  if (!user) return null
  const name = localMode ? '离线体验模式' : user.username ?? user.phone ?? user.email ?? '我的账号'
  return (
    <SettingsGroup title="账号">
      <div className="flex items-center gap-4 py-4" data-testid="settings-account-card">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[var(--ink)] text-[15px] font-semibold text-[var(--bg-app)]">
          {localMode ? '离' : (/^\d+$/.test(name) ? name.slice(-2) : name.slice(0, 1).toUpperCase())}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold text-ink">{name}</div>
          <div className="mt-0.5 truncate text-[13px] text-[var(--ink-3)]">
            {localMode ? '本地假账号，未连接云端 · 积分与 AI 助手不可用' : user.vip ? `会员至 ${new Date(user.vipUntil).toLocaleDateString()}` : '普通账号'}
          </div>
        </div>
        {!localMode && <div className="text-right">
          <div className="text-[28px] font-semibold leading-none tracking-[-.02em] tabular-nums text-ink">{user.credits.toLocaleString()}</div>
          <div className="mt-1 text-[12px] text-[var(--ink-3)]">积分</div>
        </div>}
      </div>
      {localMode ? (
        <SettingRow title="退出离线体验" desc={forced ? '已通过 TOOLBOX_OFFLINE=1 或 --offline 强制离线，去掉后重启应用即可登录' : '回到登录页，连接云端后使用积分与 AI 助手'}
          control={<Button variant="ghost" onClick={() => setOpen(true)}>查看说明</Button>} />
      ) : (
        <>
          <SettingRow title="卡密兑换与积分流水" desc="兑换积分卡 / 会员卡，查看最近的消费与到账" control={<Button variant="ghost" onClick={() => setOpen(true)} data-testid="settings-open-account">打开</Button>} />
          <SettingRow title="退出登录" desc="解绑本设备；每个账号可绑定的设备数有限" control={<Button variant="ghost" onClick={() => void logout()}><LogOut size={14} />退出登录</Button>} />
        </>
      )}
      <AccountSheet open={open} onClose={() => setOpen(false)} />
    </SettingsGroup>
  )
}

function AppearancePicker() {
  const { theme, resolved, update } = useAppearance()
  const options: { id: ThemeSetting; name: string; desc: string }[] = [
    { id: 'light', name: '浅色', desc: '清爽明亮' },
    { id: 'dark', name: '深色', desc: '柔和低亮度' },
    { id: 'system', name: '跟随系统', desc: '自动切换浅色或深色' },
  ]
  return (
    <SettingsGroup title="主题" desc={<>当前：{THEMES.find((t) => t.id === resolved)?.name}{theme === 'system' ? '（跟随系统）' : ''}</>}>
      <div className="grid grid-cols-3 gap-4 pt-4">
        {options.map((option) => {
          const on = theme === option.id
          // 跟随系统：左半浅色、右半深色
          const half = option.id === 'system'
          return (
            <button key={option.id} type="button" aria-pressed={on} onClick={() => update({ theme: option.id })} className="text-left" data-theme-option={option.id}>
              <div className={clsx('relative aspect-[4/3] overflow-hidden rounded-[var(--r-md)] transition-shadow duration-150', on ? 'shadow-[0_0_0_2px_var(--bg-app),0_0_0_4px_var(--ink)]' : '[box-shadow:var(--shadow-card)]')}>
                {half ? <>
                  <ThemePreview t={THEMES[0]} className="absolute inset-0 [clip-path:inset(0_50%_0_0)]" />
                  <ThemePreview t={THEMES[1]} className="absolute inset-0 [clip-path:inset(0_0_0_50%)]" />
                </> : <ThemePreview t={THEMES.find((t) => t.id === option.id)!} className="absolute inset-0" />}
                {on && <span className="absolute right-2 top-2 grid h-5 w-5 place-items-center rounded-full bg-[var(--ink)] text-[var(--bg-app)]"><Check size={12} /></span>}
              </div>
              <div className="mt-2.5 px-0.5">
                <div className={clsx('text-[14px] text-ink', on ? 'font-semibold' : 'font-medium')}>{option.name}</div>
                <div className="truncate text-[12px] text-[var(--ink-3)]">{option.desc}</div>
              </div>
            </button>
          )
        })}
      </div>
    </SettingsGroup>
  )
}

function ThemePreview({ t, className }: { t: (typeof THEMES)[number]; className?: string }) {
  return (
    <div className={className} style={{ background: t.wall }}>
      <div className="absolute inset-y-0 left-0 w-[30%]" style={{ background: t.side }}>
        {[0, 1, 2, 3].map((i) => <i key={i} className="mx-[16%] mt-[14%] block h-[5%] rounded-full" style={{ background: t.ink, opacity: i === 0 ? 0.75 : 0.22 }} />)}
      </div>
      <div className="absolute left-[40%] right-[10%] top-[16%] h-[8%] rounded-full" style={{ background: t.ink, opacity: 0.8 }} />
      <div className="absolute left-[40%] right-[10%] top-[32%] h-[26%] rounded-[6px]" style={{ background: t.card, boxShadow: t.dark ? '0 0 0 .5px rgba(255,255,255,.12)' : '0 0 0 .5px rgba(15,17,21,.1), 0 4px 10px -4px rgba(15,17,21,.12)' }} />
      <div className="absolute bottom-[12%] left-[40%] w-[22%] top-[66%] rounded-[6px]" style={{ background: t.card, boxShadow: t.dark ? '0 0 0 .5px rgba(255,255,255,.12)' : '0 0 0 .5px rgba(15,17,21,.1)' }} />
      <div className="absolute bottom-[12%] right-[10%] w-[22%] top-[66%] rounded-[6px]" style={{ background: t.card, boxShadow: t.dark ? '0 0 0 .5px rgba(255,255,255,.12)' : '0 0 0 .5px rgba(15,17,21,.1)' }} />
    </div>
  )
}

/** 团队与办公室：成员与自建角色在办公室「成员」页签管理（本分区不新增设置项） */
function TeamSection() {
  const { go } = useNav()
  return (
    <SettingsSection title="团队与办公室" desc="仓仓带着小雅、阿剪、暖暖、阿拓一起干活" testId="settings-team">
      <SettingsGroup>
        <SettingRow title="成员与自建角色" desc="查看成员、新建或修改自建角色；在对话里 @ 成员就能派活"
          control={<Button variant="ghost" onClick={() => go('office', 'tab=team')}>打开成员</Button>} />
        <SettingRow title="办公室" desc="看大家在做什么、审批待确认的操作、查看今日花费"
          control={<Button variant="ghost" onClick={() => go('office')}>去办公室</Button>} />
      </SettingsGroup>
    </SettingsSection>
  )
}

type UpdateStatus =
  | { state: 'disabled'; reason: string } | { state: 'idle'; version?: string } | { state: 'checking' }
  | { state: 'available'; version: string } | { state: 'not-available'; version: string }
  | { state: 'downloading'; percent: number } | { state: 'downloaded'; version: string } | { state: 'error'; message: string }

/** 关于：品牌、版本与更新（沿用 update:* IPC） */
function AboutSection() {
  const [u, setU] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    window.toolbox.update.status().then(setU).catch(() => setU(null))
    const off = window.toolbox.update.onStatus(setU)
    return () => { off() }
  }, [])
  const text = !u ? '' : u.state === 'disabled' ? u.reason
    : u.state === 'checking' ? '正在检查更新…'
    : u.state === 'available' ? `发现新版本 ${u.version}`
    : u.state === 'not-available' ? `已是最新版本（${u.version}）`
    : u.state === 'downloading' ? `正在下载 ${Math.round(u.percent)}%`
    : u.state === 'downloaded' ? `新版本 ${u.version} 已下载，重启后安装`
    : u.state === 'error' ? `检查失败：${u.message}` : '尚未检查'
  const action = !u || u.state === 'disabled' ? null
    : u.state === 'available' ? <Button onClick={async () => setU(await window.toolbox.update.download())}><Download size={14} />下载更新</Button>
    : u.state === 'downloaded' ? <Button onClick={() => void window.toolbox.update.install()}>重启并安装</Button>
    : <Button variant="ghost" disabled={u.state === 'checking' || u.state === 'downloading'} onClick={async () => setU(await window.toolbox.update.check())}>
      <RefreshCw size={14} className={u.state === 'checking' ? 'animate-spin' : undefined} />检查更新</Button>
  return (
    <SettingsSection title="关于" testId="settings-about">
      <div className="flex items-center gap-4">
        <span className="logo-tile grid h-12 w-12 place-items-center rounded-[14px]"><BrandMark size={28} /></span>
        <div>
          <div className="text-[16px] font-semibold text-ink">{BRAND.name}</div>
          <div className="mt-0.5 text-[13px] text-[var(--ink-3)]">{BRAND.short} · 你的营销小同事</div>
        </div>
      </div>
      <SettingsGroup>
        <SettingRow title="版本与更新" desc={<span data-testid="update-status">{text}</span>} control={action} />
      </SettingsGroup>
    </SettingsSection>
  )
}

function TestResult({ t }: { t: TestState }) {
  if (t.state === 'idle' || t.state === 'busy') return null
  return <TestLine ok={t.state === 'ok'} className="mt-2">{t.text}</TestLine>
}
