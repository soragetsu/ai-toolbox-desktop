import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { AudioLines, Check, Cloud, KeyRound, Loader2, PlugZap, X } from 'lucide-react'
import { Button, Card, Label, Segmented, StatusDot, inputCls } from './ui'
import { errMsg } from './media'
import type { SpeechSettingsView } from '../../../preload'

/** 设置页「剪辑 · 语音」分区：通过 #/settings?section=speech 定位 */
export const SPEECH_SECTION_HASH = '#/settings?section=speech'

export const DEFAULT_SPEECH_VIEW: SpeechSettingsView = {
  mode: 'cloud',
  vendor: 'volc',
  volc: { appId: '', accessToken: '' },
  openai: { baseUrl: 'https://api.openai.com/v1', apiKey: '' },
  defaultSpeed: 1,
}
export const speechView = (s: any): SpeechSettingsView => {
  const v = s?.['editor.speech'] ?? {}
  return { ...DEFAULT_SPEECH_VIEW, ...v, volc: { ...DEFAULT_SPEECH_VIEW.volc, ...v.volc }, openai: { ...DEFAULT_SPEECH_VIEW.openai, ...v.openai } }
}
/** 自有 Key 模式下是否缺少必填项（云端模式要调用后才知道 server 是否开通） */
export const speechMissing = (v: SpeechSettingsView) =>
  v.mode === 'own' && (v.vendor === 'volc' ? !v.volc.appId || !v.volc.accessToken : !v.openai.baseUrl || !v.openai.apiKey)

type Patch = { mode?: SpeechSettingsView['mode']; vendor?: SpeechSettingsView['vendor']; volc?: Partial<Record<keyof SpeechSettingsView['volc'], string | null>>; openai?: Partial<Record<keyof SpeechSettingsView['openai'], string | null>>; defaultVoice?: string; defaultSpeed?: number }
type TestState = { state: 'idle' | 'busy' | 'ok' | 'error'; text?: string }
interface Voice { id: string; name: string; gender?: 'male' | 'female'; tags?: string[] }

const MODES = [
  { value: 'cloud' as const, icon: Cloud, title: '云端中转 · 扣积分', desc: '无需申请 Key，经云端调用火山引擎·豆包语音。识别约 2 积分/分钟，配音约 5 积分/千字。' },
  { value: 'own' as const, icon: KeyRound, title: '使用自己的 Key', desc: '填写自己的火山引擎或 OpenAI 兼容 Key，本机直连服务商，不扣积分。Key 加密保存在本机。' },
]

export function SpeechSettingsCard() {
  const [v, setV] = useState<SpeechSettingsView | null>(null)
  const [draft, setDraft] = useState({ volc: '', openai: '' })
  const [test, setTest] = useState<TestState>({ state: 'idle' })
  const [voices, setVoices] = useState<Voice[]>([])
  const [flash, setFlash] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const pending = useRef<Patch>({})

  useEffect(() => { window.toolbox.settings.get().then((s) => setV(speechView(s))) }, [])
  // 剪辑页「去设置」跳转：滚动到本分区并高亮
  useEffect(() => {
    if (!v || !/section=speech/.test(location.hash)) return
    ref.current?.scrollIntoView({ block: 'start' })
    setFlash(true)
    const t = setTimeout(() => setFlash(false), 1600)
    return () => clearTimeout(t)
  }, [!v])
  const loadVoices = () => window.toolbox.tools.invoke('editor.voices', {}).then((r) => setVoices(r.voices ?? [])).catch(() => setVoices([]))
  useEffect(() => { if (v && !speechMissing(v)) void loadVoices() }, [v?.mode, v?.vendor])

  const merge = (a: Patch, b: Patch): Patch => ({ ...a, ...b, volc: { ...a.volc, ...b.volc }, openai: { ...a.openai, ...b.openai } })
  const flush = async () => {
    clearTimeout(timer.current)
    const p = pending.current
    pending.current = {}
    if (!Object.keys(p).length) return
    const s = await window.toolbox.settings.set({ 'editor.speech': p } as any)
    setV(speechView(s))
  }
  /** 修改即保存（输入框防抖 400ms） */
  function patch(p: Patch, debounce = false) {
    setV((x) => (x ? (speechView({ 'editor.speech': merge(x as Patch, p) }) as SpeechSettingsView) : x))
    setTest({ state: 'idle' })
    pending.current = merge(pending.current, p)
    clearTimeout(timer.current)
    if (debounce) timer.current = setTimeout(flush, 400)
    else void flush()
  }
  const saveKey = (k: 'volc' | 'openai', value: string | null) => {
    if (value === '') return
    // 不写入本地状态（避免明文出现在掩码位置），保存后用主进程返回的掩码回填
    pending.current = merge(pending.current, k === 'volc' ? { volc: { accessToken: value } } : { openai: { apiKey: value } })
    setTest({ state: 'idle' })
    void flush()
    setDraft((d) => ({ ...d, [k]: '' }))
  }

  async function runTest() {
    await flush()
    setTest({ state: 'busy' })
    try {
      if (v?.mode === 'cloud') {
        const r = await window.toolbox.tools.invoke('editor.voices', {})
        setVoices(r.voices ?? [])
        setTest({ state: 'ok', text: `云端语音服务正常 · ${r.voices?.length ?? 0} 个音色` })
      } else {
        const r = await window.toolbox.tools.invoke('editor.tts', { text: '测试连接', name: 'test', voice: v?.defaultVoice })
        setTest({ state: 'ok', text: `连接成功 · 已合成 ${Number(r.duration).toFixed(1)} 秒测试音频` })
        void loadVoices()
      }
    } catch (e) {
      setTest({ state: 'error', text: `连接失败：${errMsg(e)}` })
    }
  }

  if (!v) return null
  const missing = speechMissing(v)
  const field = (label: string, value: string | undefined, on: (x: string) => void, ph?: string, hint?: string) => (
    <div>
      <Label hint={hint}>{label}</Label>
      <input className={inputCls} value={value ?? ''} placeholder={ph} spellCheck={false} onChange={(e) => on(e.target.value)} onBlur={() => void flush()} />
    </div>
  )
  const keyField = (k: 'volc' | 'openai', label: string) => {
    const masked = k === 'volc' ? v.volc.accessToken : v.openai.apiKey
    return (
      <div>
        <Label hint={masked ? <span className="text-emerald-400">已保存 {masked}</span> : '未填写'}>{label}</Label>
        <div className="flex gap-2">
          <input type="password" autoComplete="off" className={inputCls} value={draft[k]} spellCheck={false}
            placeholder={masked ? '已加密保存，输入新值可替换' : '粘贴 Key，失焦后加密保存'}
            onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} onBlur={() => saveKey(k, draft[k].trim())}
            onKeyDown={(e) => e.key === 'Enter' && saveKey(k, draft[k].trim())} />
          {masked && <Button variant="ghost" className="shrink-0" onClick={() => saveKey(k, null)}><X size={14} />清除</Button>}
        </div>
      </div>
    )
  }

  return (
    <div ref={ref} id="speech" className="scroll-mt-6">
      <Card className={clsx('mt-6 space-y-6 transition', flash && 'ring-2 ring-brand/60')}>
        <div>
          <div className="flex items-center gap-2 text-sm font-medium"><AudioLines size={15} className="text-brand-2" />剪辑 · 语音</div>
          <p className="mt-1 text-xs text-zinc-500">信息流剪辑「AI 识别字幕」与「AI 配音」使用的语音服务（火山引擎·豆包语音 / OpenAI 兼容）</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {MODES.map(({ value, icon: Icon, title, desc }) => (
            <button key={value} onClick={() => patch({ mode: value })}
              className={clsx('relative rounded-xl border p-4 text-left transition', v.mode === value ? 'border-brand/60 bg-gradient-to-br from-brand/20 to-brand-2/5 shadow-glow' : 'border-line hover:bg-white/[0.03]')}>
              <div className="flex items-center gap-2 text-sm font-medium"><Icon size={16} className={v.mode === value ? 'text-brand-2' : 'text-zinc-400'} />{title}</div>
              <p className="mt-2 text-xs leading-relaxed text-zinc-400">{desc}</p>
              {v.mode === value && <span className="absolute right-3 top-3 grid h-5 w-5 place-items-center rounded-full bg-gradient-to-r from-brand to-brand-2"><Check size={12} /></span>}
            </button>
          ))}
        </div>

        {v.mode === 'own' && (
          <div className="space-y-4 rounded-xl border border-line bg-black/10 p-4">
            <div>
              <Label>服务商</Label>
              <Segmented value={v.vendor} onChange={(x) => patch({ vendor: x })} options={[{ value: 'volc', label: '火山引擎 · 豆包语音' }, { value: 'openai', label: 'OpenAI 兼容' }]} />
            </div>
            {v.vendor === 'volc' ? (
              <>
                <p className="text-[11px] leading-5 text-zinc-500">在火山引擎控制台 → 豆包语音 → 创建应用，开通「录音文件识别大模型（极速版）」和「语音合成」，获取 App ID 与 Access Token。</p>
                <div className="grid grid-cols-2 gap-3">
                  {field('App ID', v.volc.appId, (x) => patch({ volc: { appId: x } }, true))}
                  {keyField('volc', 'Access Token')}
                  {field('识别资源 ID', v.volc.asrResourceId, (x) => patch({ volc: { asrResourceId: x } }, true), 'volc.bigasr.auc_turbo', '可选')}
                  {field('合成集群', v.volc.ttsCluster, (x) => patch({ volc: { ttsCluster: x } }, true), 'volcano_tts', '可选')}
                </div>
                {field('接口地址', v.volc.apiBase, (x) => patch({ volc: { apiBase: x } }, true), 'https://openspeech.bytedance.com', '可选，联调 mock 时修改')}
              </>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {field('接口地址（Base URL）', v.openai.baseUrl, (x) => patch({ openai: { baseUrl: x } }, true), 'https://api.openai.com/v1')}
                {keyField('openai', 'API Key')}
                {field('识别模型', v.openai.asrModel, (x) => patch({ openai: { asrModel: x } }, true), 'whisper-1', '可选')}
                {field('配音模型', v.openai.ttsModel, (x) => patch({ openai: { ttsModel: x } }, true), 'tts-1', '可选')}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label hint="剪辑页可单独修改">默认音色</Label>
            {voices.length ? (
              <select className={inputCls} value={v.defaultVoice ?? ''} onChange={(e) => patch({ defaultVoice: e.target.value })}>
                <option value="">服务商默认</option>
                {voices.map((x) => <option key={x.id} value={x.id}>{x.name}{x.gender ? `（${x.gender === 'female' ? '女' : '男'}）` : ''}</option>)}
              </select>
            ) : (
              <input className={inputCls} value={v.defaultVoice ?? ''} placeholder="测试连接后可选择，或直接填写音色 ID" spellCheck={false} onChange={(e) => patch({ defaultVoice: e.target.value }, true)} onBlur={() => void flush()} />
            )}
          </div>
          <div>
            <Label hint={`${v.defaultSpeed.toFixed(1)}×`}>默认语速</Label>
            <input type="range" min={0.5} max={2} step={0.1} value={v.defaultSpeed} onChange={(e) => patch({ defaultSpeed: +e.target.value }, true)} className="mt-3 w-full accent-violet-500" />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <StatusDot tone={missing ? 'error' : 'ok'} />
            {missing ? `未配置：请填写${v.vendor === 'volc' ? ' App ID 与 Access Token' : '接口地址与 API Key'}` : v.mode === 'cloud' ? '使用云端中转（需登录，按用量扣积分）' : `使用自己的 Key · ${v.vendor === 'volc' ? '火山引擎' : 'OpenAI 兼容'}`}
          </div>
          <Button variant="ghost" className="w-32 shrink-0" disabled={test.state === 'busy' || missing} onClick={runTest}>
            {test.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
          </Button>
        </div>
        {(test.state === 'ok' || test.state === 'error') && (
          <div className={clsx('-mt-3 flex items-center gap-2 text-xs', test.state === 'ok' ? 'text-emerald-400' : 'text-red-400')}>
            <StatusDot tone={test.state === 'ok' ? 'ok' : 'error'} />{test.text}
          </div>
        )}
      </Card>
    </div>
  )
}
