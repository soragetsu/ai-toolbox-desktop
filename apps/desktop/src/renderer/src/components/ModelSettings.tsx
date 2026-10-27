import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import clsx from 'clsx'
import { BrainCircuit, Check, ChevronDown, Download, KeyRound, Loader2, Pencil, Plus, PlugZap, ShieldAlert, Trash2, X } from 'lucide-react'
import { Button, Card, CardTitle, Chip, EmptyState, IconButton, Label, Notice, Segmented, TestLine as TestRow, inputCls } from './ui'
import { rowIn, stagger } from '../lib/motion'
import { CLOUD_PROVIDER_ID, CLOUD_VISION_MODEL, LLM_FEATURES, LLM_PRESETS, LLM_PROTOCOLS, followsDefault, resolveLlmSelection, type LlmFeature, type LlmPreset } from '@toolbox/agent/src/llm/presets'
import type { LlmProviderInput, LlmProviderView, LlmSelection, LlmTestResult, Settings } from '../../../preload'

const errMsg = (e: unknown) => String((e as any)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const protocolLabel = (p: string) => LLM_PROTOCOLS.find((x) => x.value === p)?.label ?? p
type Test = { state: 'idle' | 'busy' } | ({ state: 'done' } & LlmTestResult)

/**
 * 设置页「模型」分区：统一模型 + 按板块细分（没细分的板块跟随统一）；管理自定义提供方（OpenAI 兼容 / Anthropic / Gemini）。
 * API Key 只写不读：输入框留空表示不修改，列表里只显示主进程返回的掩码。
 */
export function ModelSettings({ s, patch, reload }: { s: Settings; patch: (p: Partial<Settings>) => void; reload: () => Promise<void> }) {
  const [providers, setProviders] = useState<LlmProviderView[]>([])
  const [encryption, setEncryption] = useState(true)
  const [editing, setEditing] = useState<LlmProviderView | LlmPreset | null>(null)
  const [picking, setPicking] = useState(false)
  const [tests, setTests] = useState<Record<string, Test>>({})
  const [confirmDel, setConfirmDel] = useState<string | null>(null)

  const load = async () => {
    const r = await window.toolbox.llm.list()
    setProviders(r.providers)
    setEncryption(r.encryption)
  }
  useEffect(() => { void load() }, [])

  async function test(p: LlmProviderView) {
    setTests((t) => ({ ...t, [p.id]: { state: 'busy' } }))
    const r = await window.toolbox.llm.test({ id: p.id, protocol: p.protocol, baseUrl: p.baseUrl, models: p.models, defaultModel: p.defaultModel })
    setTests((t) => ({ ...t, [p.id]: { state: 'done', ...r } }))
  }
  async function remove(id: string) {
    await window.toolbox.llm.remove(id)
    setConfirmDel(null)
    await Promise.all([load(), reload()])
  }
  async function saved() {
    setEditing(null)
    await Promise.all([load(), reload()])
  }

  const assistantSel = resolveLlmSelection(s, 'assistant', providers).selection
  const assistantProvider = providers.find((p) => p.id === assistantSel.providerId)
  // 高级模式（dsh）的模型适配器说 OpenAI 兼容协议；Anthropic / Gemini 原生协议接不上，才会退回直连
  const assistantUnsupported = Boolean(assistantProvider && assistantProvider.protocol !== 'openai')
  const protocolLabel = (p: string) => ({ openai: 'OpenAI 兼容', anthropic: 'Anthropic', gemini: 'Google Gemini' } as Record<string, string>)[p] ?? p

  return (
    <Card hover={false} className="space-y-5">
      <div>
        <CardTitle extra={providers.length ? <span>{providers.length} 个自定义提供方</span> : undefined}><BrainCircuit size={15} />模型</CardTitle>
        <p className="mt-1 text-xs leading-5 text-sub">
          默认使用官方云端（经云端服务中转，按用量扣积分）。也可以接入自己的 API：填写 Base URL、API Key 和模型名，由本机直接请求服务商，不经云端、不扣积分。
        </p>
      </div>

      <div>
        <ModelSelect label="统一模型" value={s.llmDefault} providers={providers} onChange={(v) => v && patch({ llmDefault: v })} />
        <p className="mt-1.5 px-1 text-[11px] text-sub">所有板块默认使用；需要时可在下方给个别板块单独指定。</p>
      </div>
      <FeatureOverrides s={s} providers={providers} patch={patch} />
      {s.advancedAgent && assistantUnsupported && (
        <Notice tone="info">高级 Agent 模式（DeepSeek Harness）用的是 OpenAI 兼容接口。AI 助手当前选的「{assistantProvider?.name}」是 {protocolLabel(assistantProvider!.protocol)} 协议，接不上，将使用直连模式；换成 OpenAI 兼容的提供方（DeepSeek / OpenAI / 通义 / Kimi / 硅基流动 / OpenRouter / Ollama 等）或官方云端即可走高级模式。</Notice>
      )}
      {!encryption && (
        <Notice tone="warn" icon={false}><ShieldAlert size={13} className="mr-1 inline -translate-y-px" />当前系统不支持安全加密存储，API Key 只保存在内存中，重启应用后需要重新填写。</Notice>
      )}

      <div>
        <Label hint={providers.length ? `${providers.length} 个` : undefined}>我的模型提供方</Label>
        <motion.div variants={stagger(0, 0.05)} initial="hidden" animate="show" className="divide-y divide-line overflow-hidden rounded-[18px] bg-fill empty:hidden">
          {providers.map((p) => {
            const t = tests[p.id]
            const editingThis = editing && 'id' in editing && editing.id === p.id
            return (
              <motion.div variants={rowIn} key={p.id} className={clsx('px-4 py-3 transition-colors', editingThis && 'bg-accent/[0.06]')}>
                <div className="flex items-center gap-3">
                  <div className="logo-tile grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-sm font-bold">{p.name.slice(0, 1)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-ink">
                      <span className="truncate">{p.name}</span>
                      <Chip tone="mid" className="shrink-0">{protocolLabel(p.protocol)}</Chip>
                    </div>
                    <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-sub">
                      <span className="min-w-0 truncate" title={p.baseUrl}>{p.baseUrl}</span>
                      <span className={clsx('inline-flex shrink-0 items-center gap-1', !p.hasKey && 'text-warning')}><KeyRound size={11} />{p.hasKey ? <span className="font-mono">{p.keyMasked}</span> : '未填写 Key'}</span>
                      <span className="shrink-0">· {p.models.length} 个模型</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <IconButton title="测试连接" disabled={t?.state === 'busy'} onClick={() => test(p)}>{t?.state === 'busy' ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}</IconButton>
                    <IconButton title="编辑" active={!!editingThis} onClick={() => (setPicking(false), setEditing(p))}><Pencil size={14} /></IconButton>
                    {confirmDel === p.id
                      ? <Button size="sm" variant="danger" onClick={() => remove(p.id)}>确认删除</Button>
                      : <IconButton title="删除" className="hover:!text-danger" onClick={() => setConfirmDel(p.id)}><Trash2 size={14} /></IconButton>}
                  </div>
                </div>
                {t?.state === 'done' && <TestLine t={t} />}
              </motion.div>
            )
          })}
        </motion.div>
        {!providers.length && !editing && !picking && (
          <EmptyState className="!py-6" icon={<BrainCircuit size={18} />} title="还没有自定义提供方" desc="所有板块均使用官方云端；添加后可切换统一模型，或按板块单独指定" />
        )}
      </div>

      <AnimatePresence initial={false} mode="wait">
        {editing ? (
          <motion.div key="edit" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <ProviderEditor initial={editing} onCancel={() => setEditing(null)} onSaved={saved} />
          </motion.div>
        ) : picking ? (
          <motion.div key="pick" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-[18px] bg-fill p-4">
            <div className="mb-3 flex items-center justify-between gap-3 text-xs text-sub">
              <span className="min-w-0 truncate"><span className="font-semibold text-ink-2">选择模板</span> · 预填 Base URL 与常用模型，只需填写 API Key</span>
              <IconButton size={28} title="关闭" onClick={() => setPicking(false)}><X size={14} /></IconButton>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {LLM_PRESETS.map((p) => (
                <motion.button key={p.id} whileTap={{ scale: 0.97 }} onClick={() => (setPicking(false), setEditing(p))}
                  className="min-w-0 rounded-[14px] px-3 py-2.5 text-left transition-shadow duration-200 hover:shadow-[0_0_0_2px_rgb(var(--c-accent)/0.5)]" style={{ background: 'var(--input-bg)', boxShadow: 'inset 0 0 0 1px var(--input-ring)' }}>
                  <div className="truncate text-[13px] font-semibold text-ink">{p.name}</div>
                  <div className="mt-0.5 truncate text-[11px] text-sub">{protocolLabel(p.protocol)}{p.keyOptional ? ' · 无需 Key' : ''}</div>
                </motion.button>
              ))}
            </div>
          </motion.div>
        ) : (
          <motion.div key="add" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <Button variant="ghost" onClick={() => setPicking(true)}><Plus size={15} />添加提供方</Button>
          </motion.div>
        )}
      </AnimatePresence>
    </Card>
  )
}

/** 选择的显示名：官方云端 / 提供方 / 模型 */
function selectionLabel(sel: LlmSelection, providers: LlmProviderView[]) {
  const p = providers.find((x) => x.id === sel.providerId)
  return p ? `${p.name} / ${sel.model || p.defaultModel || p.models[0] || '未配置模型'}` : '官方云端'
}

/** 按板块细分：可折叠；每个板块默认跟随统一模型 */
function FeatureOverrides({ s, providers, patch }: { s: Settings; providers: LlmProviderView[]; patch: (p: Partial<Settings>) => void }) {
  const features = s.llmFeatures ?? {}
  const overridden = LLM_FEATURES.filter((f) => features[f.id])
  const [open, setOpen] = useState(overridden.length > 0)
  const followLabel = selectionLabel(resolveLlmSelection(s, '', providers).selection, providers)
  const set = (id: LlmFeature, v?: LlmSelection) => {
    const next = { ...features }
    if (v) next[id] = v
    else delete next[id]
    patch({ llmFeatures: next })
  }
  return (
    <div className="rounded-[18px] bg-fill">
      <div className="flex items-center gap-2 px-4 py-3">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen((v) => !v)}>
          <ChevronDown size={14} className={clsx('shrink-0 text-sub transition', !open && '-rotate-90')} />
          <span className="text-[13px] font-semibold text-ink">按板块细分</span>
          <span className="min-w-0 truncate text-xs text-sub">{overridden.length ? `${overridden.length} 个板块已单独指定` : '全部跟随统一模型'}</span>
        </button>
        {overridden.length > 0 && <Button size="sm" variant="quiet" className="shrink-0" onClick={() => patch({ llmFeatures: {} })}>全部恢复跟随</Button>}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="divide-y divide-line border-t border-line">
              {LLM_FEATURES.map((f) => (
                <div key={f.id} className="flex items-center gap-4 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                      <span className="truncate">{f.name}</span>
                      {features[f.id] && <Chip tone="accent" className="shrink-0">已细分</Chip>}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-sub" title={f.desc}>{f.desc}</div>
                    {f.id === 'clone.vision' && <VisionExtras s={s} patch={patch} />}
                  </div>
                  <div className="w-[52%] shrink-0">
                    <ModelSelect value={features[f.id]} follow={followsDefault(f.id) ? followLabel : `官方云端 · ${CLOUD_VISION_MODEL}（读图）`} followOption={followsDefault(f.id) ? undefined : `默认：官方云端 · ${CLOUD_VISION_MODEL}（读图，不跟随统一模型）`} providers={providers} onChange={(v) => set(f.id, v)} />
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** 「拆片 · 读图」行的补充：选模型提示 + 本机每日读图上限（settings['clone.vision'].dailyLimit） */
function VisionExtras({ s, patch }: { s: Settings; patch: (p: Partial<Settings>) => void }) {
  const limit = s['clone.vision']?.dailyLimit ?? 50
  return (
    <div className="mt-1 space-y-1 text-xs text-sub">
      <div>需选支持图片输入的模型，如 deepseek-flash、qwen-vl、GPT-4o；不跟随统一模型</div>
      <label className="flex items-center gap-2">
        <span className="shrink-0">每日读图上限</span>
        <input type="number" min={0} max={1000} step={1} className={clsx(inputCls, 'h-7 w-20 py-0')} value={limit}
          onChange={(e) => patch({ 'clone.vision': { dailyLimit: Math.max(0, Math.min(1000, Math.floor(Number(e.target.value) || 0))) } })} />
        <span className="shrink-0">次（0 = 不限）</span>
      </label>
    </div>
  )
}

/**
 * 模型下拉：官方云端 + 每个提供方的模型。
 * 给了 follow 时第一项是「跟随统一设置」，value 为空即跟随，选中它时 onChange(undefined)。
 */
function ModelSelect({ label, value, follow, followOption, providers, onChange }: { label?: string; value?: LlmSelection; follow?: string; followOption?: string; providers: LlmProviderView[]; onChange: (v: LlmSelection | undefined) => void }) {
  const following = follow !== undefined && !value
  const sel = value ?? { providerId: CLOUD_PROVIDER_ID }
  const p = following ? undefined : providers.find((x) => x.id === sel.providerId)
  const current = following ? '' : p ? `${p.id}::${sel.model || p.defaultModel || p.models[0] || ''}` : `${CLOUD_PROVIDER_ID}::`
  const select = (
    <select className={inputCls} value={current}
      onChange={(e) => { if (!e.target.value) return onChange(undefined); const [providerId, model] = e.target.value.split('::'); onChange(providerId === CLOUD_PROVIDER_ID ? { providerId } : { providerId, model }) }}>
      {follow !== undefined && <option value="">{followOption ?? `跟随统一设置（当前：${follow}）`}</option>}
      <option value={`${CLOUD_PROVIDER_ID}::`}>官方云端（DeepSeek，扣积分）</option>
      {providers.map((x) => {
        const models = [...x.models]
        if (x.id === p?.id && sel.model && !models.includes(sel.model)) models.unshift(sel.model)
        return (
          <optgroup key={x.id} label={`${x.name} · ${protocolLabel(x.protocol)}`}>
            {models.length ? models.map((m) => <option key={m} value={`${x.id}::${m}`}>{x.name} / {m}</option>) : <option disabled value={`${x.id}::`}>（未配置模型）</option>}
          </optgroup>
        )
      })}
    </select>
  )
  if (!label) return select
  return (
    <div>
      <Label hint={p ? (p.hasKey ? <Chip tone="ok">自带 Key · 不扣积分</Chip> : <Chip tone="warn">未填写 Key</Chip>) : <Chip tone="mid">官方云端 · 扣积分</Chip>}>{label}</Label>
      {select}
    </div>
  )
}

/** 新增 / 编辑提供方；initial 为预设模板（新增）或已有提供方（编辑） */
function ProviderEditor({ initial, onCancel, onSaved }: { initial: LlmProviderView | LlmPreset; onCancel: () => void; onSaved: () => void }) {
  const existing = 'hasKey' in initial ? initial : null
  const preset = existing ? LLM_PRESETS.find((x) => x.id === existing.preset) : (initial as LlmPreset)
  const [name, setName] = useState(initial.name)
  const [protocol, setProtocol] = useState(initial.protocol)
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl)
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [models, setModels] = useState<string[]>(initial.models)
  const [defaultModel, setDefaultModel] = useState(existing?.defaultModel ?? initial.models[0] ?? '')
  const [modelInput, setModelInput] = useState('')
  const [temperature, setTemperature] = useState(existing?.temperature?.toString() ?? '')
  const [maxTokens, setMaxTokens] = useState(existing?.maxTokens?.toString() ?? '')
  const [test, setTest] = useState<Test>({ state: 'idle' })
  const [fetching, setFetching] = useState<{ busy: boolean; text?: string; ok?: boolean }>({ busy: false })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const addModels = (text: string) => {
    const parts = text.split(/[,，\s]+/).map((m) => m.trim()).filter((m) => m && !models.includes(m))
    if (parts.length) { setModels((ms) => [...ms, ...parts]); if (!defaultModel) setDefaultModel(parts[0]) }
    setModelInput('')
  }
  const draft = (): LlmProviderInput => ({
    id: existing?.id, preset: preset?.id, name, protocol, baseUrl, models: modelInput.trim() ? [...models, modelInput.trim()] : models, defaultModel,
    temperature: temperature.trim() === '' ? null : Number(temperature),
    maxTokens: maxTokens.trim() === '' ? null : Number(maxTokens),
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : clearKey ? { apiKey: '' } : {}),
  })

  async function runTest() {
    setTest({ state: 'busy' })
    try { setTest({ state: 'done', ...(await window.toolbox.llm.test({ ...draft(), model: defaultModel })) }) } catch (e) { setTest({ state: 'done', ok: false, error: errMsg(e) }) }
  }
  async function fetchModels() {
    setFetching({ busy: true })
    try {
      const r = await window.toolbox.llm.models(draft())
      if (r.ok && r.models?.length) {
        setModels((ms) => [...new Set([...ms, ...r.models!])])
        if (!defaultModel) setDefaultModel(r.models[0])
        setFetching({ busy: false, ok: true, text: `已获取 ${r.models.length} 个模型` })
      } else setFetching({ busy: false, ok: false, text: r.error ?? '没有获取到模型，请手动填写' })
    } catch (e) { setFetching({ busy: false, ok: false, text: errMsg(e) }) }
  }
  async function save() {
    setSaving(true)
    setError('')
    try { await window.toolbox.llm.save(draft()); onSaved() } catch (e) { setError(errMsg(e)) } finally { setSaving(false) }
  }

  const proto = LLM_PROTOCOLS.find((x) => x.value === protocol)
  return (
    <div className="space-y-4 rounded-[18px] bg-fill p-4 shadow-[inset_0_0_0_1.5px_rgb(var(--c-accent)/0.45)]">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-[13px] font-semibold text-ink">{existing ? `编辑「${existing.name}」` : `添加提供方${preset && preset.id !== 'custom' ? ` · ${preset.name}` : ''}`}</span>
        <IconButton size={28} title="取消" onClick={onCancel}><X size={15} /></IconButton>
      </div>
      {preset?.note && <Notice tone="info">{preset.note}</Notice>}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label>名称</Label>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：我的 DeepSeek" />
        </div>
        <div>
          <Label>接口类型</Label>
          <Segmented className="!p-1" value={protocol} options={LLM_PROTOCOLS.map((x) => ({ value: x.value, label: x.label }))}
            onChange={(v) => { const x = LLM_PROTOCOLS.find((y) => y.value === v)!; setProtocol(x.value); if (!baseUrl || LLM_PROTOCOLS.some((y) => y.baseUrl === baseUrl)) setBaseUrl(x.baseUrl) }} />
        </div>
      </div>
      <div>
        <Label hint={proto?.desc}>Base URL</Label>
        <input className={inputCls} value={baseUrl} spellCheck={false} onChange={(e) => setBaseUrl(e.target.value)} placeholder={proto?.baseUrl} />
      </div>
      <div>
        <Label hint={preset?.keyUrl ? <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="font-medium text-info hover:underline">获取 API Key</a> : preset?.keyOptional ? '本地服务可留空' : undefined}>API Key</Label>
        <div className="flex items-center gap-2">
          <input className={inputCls} type="password" autoComplete="off" spellCheck={false} value={apiKey} disabled={clearKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={existing?.hasKey ? `已保存 ${existing.keyMasked}，留空则不修改` : preset?.keyOptional ? '可留空' : 'sk-...'} />
          {existing?.hasKey && (
            <Button type="button" variant={clearKey ? 'danger' : 'quiet'} size="sm" className="shrink-0" onClick={() => (setClearKey((v) => !v), setApiKey(''))}>{clearKey ? '将清除 · 撤销' : '清除 Key'}</Button>
          )}
        </div>
        <p className="mt-1.5 px-1 text-[11px] text-sub">Key 经系统安全存储加密后保存在本机，只在本机直接发给该服务商。</p>
      </div>
      <div>
        <Label hint={
          <button type="button" disabled={fetching.busy} onClick={fetchModels} className="inline-flex items-center gap-1 font-medium text-info hover:underline disabled:opacity-50">
            {fetching.busy ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}拉取模型列表
          </button>
        }>模型（点击设为默认）</Label>
        <div className="flex max-h-36 flex-wrap items-center gap-1.5 overflow-y-auto rounded-xl p-2" style={{ background: 'var(--input-bg)', boxShadow: 'inset 0 0 0 1px var(--input-ring)' }}>
          {models.map((m) => (
            <span key={m} className={clsx('flex h-[26px] max-w-full items-center gap-1 rounded-full pl-2.5 pr-1.5 text-xs transition', m === defaultModel ? 'bg-primary text-on-primary' : 'text-ink-2')} style={m === defaultModel ? undefined : { background: 'var(--fill-strong)' }}>
              <button type="button" className="min-w-0 truncate" onClick={() => setDefaultModel(m)} title="设为默认模型">{m === defaultModel && <Check size={11} className="mr-1 inline -translate-y-px" />}{m}</button>
              <button type="button" title="移除" className="shrink-0 opacity-60 hover:opacity-100" onClick={() => { setModels((ms) => ms.filter((x) => x !== m)); if (m === defaultModel) setDefaultModel(models.find((x) => x !== m) ?? '') }}><X size={11} /></button>
            </span>
          ))}
          <input className="min-w-[160px] flex-1 bg-transparent px-1 py-1 text-xs text-ink outline-none" placeholder="手动输入模型名，回车添加"
            value={modelInput} onChange={(e) => setModelInput(e.target.value)} onBlur={() => modelInput.trim() && addModels(modelInput)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addModels(modelInput) } }} />
        </div>
        {fetching.text && <div className={clsx('mt-1.5 px-1 text-xs', fetching.ok ? 'text-success' : 'text-warning')}>{fetching.text}</div>}
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label hint="0 ~ 2，留空用服务商默认">temperature（可选）</Label>
          <input className={inputCls} inputMode="decimal" value={temperature} onChange={(e) => setTemperature(e.target.value)} placeholder="默认" />
        </div>
        <div>
          <Label hint={protocol === 'anthropic' ? '留空默认 8192' : '留空用服务商默认'}>max_tokens（可选）</Label>
          <input className={inputCls} inputMode="numeric" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} placeholder="默认" />
        </div>
      </div>
      {test.state === 'done' && <TestLine t={test} />}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" disabled={test.state === 'busy'} onClick={runTest}>
          {test.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
        </Button>
        <Button variant="quiet" onClick={onCancel}>取消</Button>
        <Button disabled={saving} onClick={save}>{saving && <Loader2 size={15} className="animate-spin" />}保存</Button>
      </div>
    </div>
  )
}

function TestLine({ t }: { t: { state: 'done' } & LlmTestResult }) {
  return (
    <TestRow ok={t.ok} className="mt-2">
      {t.ok ? `连接成功 · ${t.latencyMs} ms${t.model ? ` · ${t.model}` : ''}${t.reply ? ` · 回复：${t.reply}` : ''}` : `连接失败：${t.error ?? '未知错误'}`}
    </TestRow>
  )
}
