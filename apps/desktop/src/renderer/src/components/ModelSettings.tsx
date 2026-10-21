import { useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import clsx from 'clsx'
import { BrainCircuit, Check, ChevronDown, Download, KeyRound, Loader2, Pencil, Plus, PlugZap, ShieldAlert, Trash2, X } from 'lucide-react'
import { Button, Card, Label, StatusDot, inputCls } from './ui'
import { CLOUD_PROVIDER_ID, LLM_PRESETS, LLM_PROTOCOLS, type LlmPreset } from '@toolbox/agent/src/llm/presets'
import type { LlmProviderInput, LlmProviderView, LlmSelection, LlmTestResult, Settings } from '../../../preload'

const errMsg = (e: unknown) => String((e as any)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const protocolLabel = (p: string) => LLM_PROTOCOLS.find((x) => x.value === p)?.label ?? p
type Test = { state: 'idle' | 'busy' } | ({ state: 'done' } & LlmTestResult)

/**
 * 设置页「模型」分区：AI 助手 / 智能客服各选一个模型；管理自定义提供方（OpenAI 兼容 / Anthropic / Gemini）。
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

  const assistantCustom = s.llmAssistant?.providerId !== CLOUD_PROVIDER_ID

  return (
    <Card className="mt-6 space-y-5">
      <div>
        <div className="flex items-center gap-2 text-sm font-medium"><BrainCircuit size={15} className="text-brand-2" />模型</div>
        <p className="mt-1 text-xs leading-5 text-zinc-500">
          默认使用官方云端（经云端服务中转，按用量扣积分）。也可以接入自己的 API：填写 Base URL、API Key 和模型名，由本机直接请求服务商，不经云端、不扣积分。
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <ModelSelect label="AI 助手" value={s.llmAssistant} providers={providers} onChange={(v) => patch({ llmAssistant: v })} />
        <ModelSelect label="智能客服" value={s.llmService} providers={providers} onChange={(v) => patch({ llmService: v })} />
      </div>
      {s.advancedAgent && assistantCustom && (
        <Notice tone="info">高级 Agent 模式（DeepSeek Harness）仅支持官方云端。AI 助手选择自定义模型时将使用直连模式，工具调用照常可用。</Notice>
      )}
      {!encryption && (
        <Notice tone="warn"><ShieldAlert size={13} className="mr-1 inline" />当前系统不支持安全加密存储，API Key 只保存在内存中，重启应用后需要重新填写。</Notice>
      )}

      <div>
        <Label hint={providers.length ? `${providers.length} 个` : undefined}>我的模型提供方</Label>
        <div className="space-y-2">
          {providers.map((p) => {
            const t = tests[p.id]
            return (
              <div key={p.id} className="rounded-xl border border-line bg-black/20 p-3.5">
                <div className="flex items-center gap-3">
                  <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-brand/30 to-brand-2/20 text-sm font-semibold text-brand-2">{p.name.slice(0, 1)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="truncate">{p.name}</span>
                      <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">{protocolLabel(p.protocol)}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 truncate text-xs text-zinc-500">
                      <span className="truncate" title={p.baseUrl}>{p.baseUrl}</span>
                      <span className="inline-flex shrink-0 items-center gap-1"><KeyRound size={11} />{p.hasKey ? <span className="font-mono">{p.keyMasked}</span> : '未填写 Key'}</span>
                      <span className="shrink-0">· {p.models.length} 个模型</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <IconBtn title="测试连接" disabled={t?.state === 'busy'} onClick={() => test(p)}>{t?.state === 'busy' ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}</IconBtn>
                    <IconBtn title="编辑" onClick={() => (setPicking(false), setEditing(p))}><Pencil size={14} /></IconBtn>
                    {confirmDel === p.id
                      ? <button onClick={() => remove(p.id)} className="rounded-lg bg-red-500/15 px-2 py-1 text-xs text-red-300 hover:bg-red-500/25">确认删除</button>
                      : <IconBtn title="删除" onClick={() => setConfirmDel(p.id)}><Trash2 size={14} /></IconBtn>}
                  </div>
                </div>
                {t?.state === 'done' && <TestLine t={t} />}
              </div>
            )
          })}
          {!providers.length && !editing && !picking && (
            <div className="rounded-xl border border-dashed border-line px-4 py-5 text-center text-xs text-zinc-500">还没有自定义提供方，AI 助手与智能客服均使用官方云端</div>
          )}
        </div>
      </div>

      <AnimatePresence initial={false} mode="wait">
        {editing ? (
          <motion.div key="edit" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <ProviderEditor initial={editing} onCancel={() => setEditing(null)} onSaved={saved} />
          </motion.div>
        ) : picking ? (
          <motion.div key="pick" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-xl border border-line bg-black/20 p-4">
            <div className="mb-3 flex items-center justify-between text-xs text-zinc-400">
              <span>选择模板（预填 Base URL 与常用模型，只需填写 API Key）</span>
              <button className="text-zinc-500 hover:text-zinc-200" onClick={() => setPicking(false)}><X size={14} /></button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {LLM_PRESETS.map((p) => (
                <button key={p.id} onClick={() => (setPicking(false), setEditing(p))}
                  className="rounded-xl border border-line px-3 py-2.5 text-left transition hover:border-brand/50 hover:bg-white/[0.03]">
                  <div className="truncate text-sm">{p.name}</div>
                  <div className="mt-0.5 text-[11px] text-zinc-500">{protocolLabel(p.protocol)}{p.keyOptional ? ' · 无需 Key' : ''}</div>
                </button>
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

/** 功能的模型下拉：官方云端 + 每个提供方的模型 */
function ModelSelect({ label, value, providers, onChange }: { label: string; value?: LlmSelection; providers: LlmProviderView[]; onChange: (v: LlmSelection) => void }) {
  const sel = value ?? { providerId: CLOUD_PROVIDER_ID }
  const p = providers.find((x) => x.id === sel.providerId)
  const current = p ? `${p.id}::${sel.model || p.defaultModel || p.models[0] || ''}` : `${CLOUD_PROVIDER_ID}::`
  return (
    <div>
      <Label hint={p ? (p.hasKey ? '自带 Key · 不扣积分' : '未填写 Key') : '扣积分'}>{label}</Label>
      <div className="relative">
        <select className={clsx(inputCls, 'cursor-pointer appearance-none pr-9')} value={current}
          onChange={(e) => { const [providerId, model] = e.target.value.split('::'); onChange(providerId === CLOUD_PROVIDER_ID ? { providerId } : { providerId, model }) }}>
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
        <ChevronDown size={15} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500" />
      </div>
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
    <div className="space-y-4 rounded-xl border border-brand/30 bg-brand/[0.04] p-4">
      <div className="flex items-center justify-between text-sm font-medium">
        {existing ? `编辑「${existing.name}」` : `添加提供方${preset && preset.id !== 'custom' ? ` · ${preset.name}` : ''}`}
        <button className="text-zinc-500 hover:text-zinc-200" onClick={onCancel}><X size={15} /></button>
      </div>
      {preset?.note && <p className="text-xs text-zinc-500">{preset.note}</p>}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label>名称</Label>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：我的 DeepSeek" />
        </div>
        <div>
          <Label>接口类型</Label>
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-line bg-black/20 p-1">
            {LLM_PROTOCOLS.map((x) => (
              <button key={x.value} type="button" onClick={() => { setProtocol(x.value); if (!baseUrl || LLM_PROTOCOLS.some((y) => y.baseUrl === baseUrl)) setBaseUrl(x.baseUrl) }}
                className={clsx('rounded-lg px-2 py-1.5 text-xs transition', protocol === x.value ? 'bg-gradient-to-r from-brand/40 to-brand-2/20 text-white shadow-glow' : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200')}>
                {x.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div>
        <Label hint={proto?.desc}>Base URL</Label>
        <input className={inputCls} value={baseUrl} spellCheck={false} onChange={(e) => setBaseUrl(e.target.value)} placeholder={proto?.baseUrl} />
      </div>
      <div>
        <Label hint={preset?.keyUrl ? <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="text-brand-2 hover:underline">获取 API Key</a> : preset?.keyOptional ? '本地服务可留空' : undefined}>API Key</Label>
        <div className="flex items-center gap-2">
          <input className={inputCls} type="password" autoComplete="off" spellCheck={false} value={apiKey} disabled={clearKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={existing?.hasKey ? `已保存 ${existing.keyMasked}，留空则不修改` : preset?.keyOptional ? '可留空' : 'sk-...'} />
          {existing?.hasKey && (
            <button type="button" onClick={() => (setClearKey((v) => !v), setApiKey(''))}
              className={clsx('shrink-0 rounded-lg px-2 py-2 text-xs transition', clearKey ? 'bg-red-500/15 text-red-300' : 'text-zinc-500 hover:text-zinc-200')}>{clearKey ? '将清除' : '清除 Key'}</button>
          )}
        </div>
        <p className="mt-1.5 text-[11px] text-zinc-500">Key 经系统安全存储加密后保存在本机，只在本机直接发给该服务商。</p>
      </div>
      <div>
        <Label hint={
          <button type="button" disabled={fetching.busy} onClick={fetchModels} className="inline-flex items-center gap-1 text-brand-2 hover:underline disabled:opacity-50">
            {fetching.busy ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}拉取模型列表
          </button>
        }>模型（点击设为默认）</Label>
        <div className="flex max-h-36 flex-wrap items-center gap-1.5 overflow-y-auto rounded-xl border border-line bg-black/20 p-2">
          {models.map((m) => (
            <span key={m} className={clsx('flex items-center gap-1 rounded-lg px-2 py-1 text-xs', m === defaultModel ? 'bg-brand/25 text-white ring-1 ring-brand/50' : 'bg-white/[0.06] text-zinc-300')}>
              <button type="button" onClick={() => setDefaultModel(m)} title="设为默认模型">{m === defaultModel && <Check size={11} className="mr-0.5 inline" />}{m}</button>
              <button type="button" className="text-zinc-500 hover:text-zinc-200" onClick={() => { setModels((ms) => ms.filter((x) => x !== m)); if (m === defaultModel) setDefaultModel(models.find((x) => x !== m) ?? '') }}><X size={11} /></button>
            </span>
          ))}
          <input className="min-w-[160px] flex-1 bg-transparent px-1 py-1 text-xs outline-none placeholder:text-zinc-600" placeholder="手动输入模型名，回车添加"
            value={modelInput} onChange={(e) => setModelInput(e.target.value)} onBlur={() => modelInput.trim() && addModels(modelInput)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addModels(modelInput) } }} />
        </div>
        {fetching.text && <div className={clsx('mt-1.5 text-xs', fetching.ok ? 'text-emerald-400' : 'text-amber-300')}>{fetching.text}</div>}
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
      {error && <div className="text-xs text-red-400">{error}</div>}
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" disabled={test.state === 'busy'} onClick={runTest}>
          {test.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
        </Button>
        <Button variant="ghost" onClick={onCancel}>取消</Button>
        <Button disabled={saving} onClick={save}>{saving && <Loader2 size={15} className="animate-spin" />}保存</Button>
      </div>
    </div>
  )
}

function TestLine({ t }: { t: { state: 'done' } & LlmTestResult }) {
  return (
    <div className={clsx('mt-2 flex items-start gap-2 text-xs', t.ok ? 'text-emerald-400' : 'text-red-400')}>
      <span className="mt-1"><StatusDot tone={t.ok ? 'ok' : 'error'} /></span>
      <span className="min-w-0 break-all">
        {t.ok ? `连接成功 · ${t.latencyMs} ms${t.model ? ` · ${t.model}` : ''}${t.reply ? ` · 回复：${t.reply}` : ''}` : `连接失败：${t.error ?? '未知错误'}`}
      </span>
    </div>
  )
}

function IconBtn({ children, ...p }: { children: ReactNode; title: string; onClick: () => void; disabled?: boolean }) {
  return <button {...p} className="grid h-8 w-8 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100 disabled:opacity-50">{children}</button>
}

function Notice({ tone, children }: { tone: 'info' | 'warn'; children: ReactNode }) {
  return (
    <div className={clsx('rounded-xl border px-3 py-2 text-xs leading-5', tone === 'warn' ? 'border-amber-500/30 bg-amber-500/10 text-amber-200' : 'border-sky-500/25 bg-sky-500/10 text-sky-200')}>
      {children}
    </div>
  )
}
