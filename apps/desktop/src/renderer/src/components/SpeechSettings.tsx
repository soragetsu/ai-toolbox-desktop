import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { AudioLines, Cloud, KeyRound, Loader2, PlugZap, X } from 'lucide-react'
import { Button, Card, CardTitle, ChoiceCard, Chip, Label, Notice, Segmented, StatusDot, TestLine, inputCls } from './ui'
import { errMsg } from './media'
import type { SpeechSettingsInput, SpeechSettingsView } from '../../../preload'

/** 设置页「剪辑 · 语音」分区：通过 #/settings?section=speech 定位 */
export const SPEECH_SECTION_HASH = '#/settings?section=speech'

/** 自有 Key 模式下是否缺少必填项（云端模式要调用后才知道 server 是否开通） */
export const speechMissing = (v: SpeechSettingsView) =>
  v.mode === 'own' &&
  (v.vendor === 'volc'
    ? // 新版：一个 API Key 就够；旧版：App ID + Access Token
      !v.volc.hasApiKey && (!v.volc.appId || !v.volc.hasKey)
    : !v.openai.baseUrl || !v.openai.hasKey)

type TestState = { state: 'idle' | 'busy' | 'ok' | 'error'; text?: string }
interface Voice { id: string; name: string; gender?: 'male' | 'female'; tags?: string[] }
const merge = (a: SpeechSettingsInput, b: SpeechSettingsInput): SpeechSettingsInput => ({ ...a, ...b, volc: { ...a.volc, ...b.volc }, openai: { ...a.openai, ...b.openai } })

const MODES = [
  { value: 'cloud' as const, icon: Cloud, title: '云端中转 · 扣积分', desc: '无需申请 Key，经云端调用火山引擎·豆包语音。识别约 2 积分/分钟，配音约 5 积分/千字。' },
  { value: 'own' as const, icon: KeyRound, title: '使用自己的 Key', desc: '填写自己的火山引擎或 OpenAI 兼容 Key，本机直连服务商，不扣积分。Key 加密保存在本机。' },
]

/**
 * 设置页「剪辑 · 语音」分区。写法同「模型」分区：配置与 Key 走独立 IPC speech:get / speech:save，
 * Key 只写不读：输入框留空表示不修改，只显示主进程返回的掩码。
 */
export function SpeechSettingsCard() {
  const [v, setV] = useState<SpeechSettingsView | null>(null)
  const [encryption, setEncryption] = useState(true)
  const [draft, setDraft] = useState({ volc: '', volcApi: '', openai: '' })
  const [test, setTest] = useState<TestState>({ state: 'idle' })
  const [voices, setVoices] = useState<Voice[]>([])
  const [flash, setFlash] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const pending = useRef<SpeechSettingsInput>({})

  useEffect(() => { window.toolbox.speech.get().then((r) => { setV(r.settings); setEncryption(r.encryption) }) }, [])
  // 剪辑页「去设置」跳转：滚动到本分区并高亮
  useEffect(() => {
    if (!v || !/section=speech/.test(location.hash)) return
    ref.current?.scrollIntoView({ block: 'start' })
    setFlash(true)
    const t = setTimeout(() => setFlash(false), 1600)
    return () => clearTimeout(t)
  }, [!v])
  const loadVoices = () => window.toolbox.tools.invoke('editor.voices', {}).then((r) => setVoices(r.voices ?? [])).catch(() => setVoices([]))
  useEffect(() => { if (v && !speechMissing(v)) void loadVoices() }, [v?.mode, v?.vendor, v?.volc.hasKey, v?.openai.hasKey])

  const flush = async () => {
    clearTimeout(timer.current)
    const p = pending.current
    pending.current = {}
    if (!Object.keys(p).length) return
    setV(await window.toolbox.speech.save(p))
  }
  /** 修改即保存（输入框防抖 400ms） */
  function patch(p: SpeechSettingsInput, debounce = false) {
    setV((x) => (x ? ({ ...x, ...p, volc: { ...x.volc, ...p.volc }, openai: { ...x.openai, ...p.openai } } as SpeechSettingsView) : x))
    setTest({ state: 'idle' })
    pending.current = merge(pending.current, p)
    clearTimeout(timer.current)
    if (debounce) timer.current = setTimeout(flush, 400)
    else void flush()
  }
  /** Key 不写入本地状态，保存后用主进程返回的掩码回填；空串 = 清除 */
  const saveKey = (k: 'volc' | 'volcApi' | 'openai', value: string, clear = false) => {
    if (!value && !clear) return
    pending.current = merge(
      pending.current,
      k === 'volc' ? { volc: { accessToken: value } } : k === 'volcApi' ? { volc: { apiKey: value } } : { openai: { apiKey: value } },
    )
    setTest({ state: 'idle' })
    setDraft((d) => ({ ...d, [k]: '' }))
    void flush()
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
      setTest({ state: 'error', text: `连接失败：${errMsg(e).replace(/^(?:\w*Error:\s*)+/, '')}` })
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
  const keyField = (k: 'volc' | 'volcApi' | 'openai', label: string) => {
    const info = k === 'volc' ? v.volc : k === 'volcApi' ? { hasKey: v.volc.hasApiKey, keyMasked: v.volc.apiKeyMasked } : v.openai
    return (
      <div>
        <Label hint={<span className={clsx('inline-flex items-center gap-1', !info.hasKey && 'text-warning')}><KeyRound size={11} />{info.hasKey ? <span className="font-mono">{info.keyMasked}</span> : '未填写 Key'}</span>}>{label}</Label>
        <div className="flex gap-2">
          <input type="password" autoComplete="off" className={inputCls} value={draft[k]} spellCheck={false}
            placeholder={info.hasKey ? '留空表示不修改' : '粘贴 Key，失焦后加密保存'}
            onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} onBlur={() => saveKey(k, draft[k].trim())}
            onKeyDown={(e) => e.key === 'Enter' && saveKey(k, draft[k].trim())} />
          {info.hasKey && <Button variant="quiet" className="!h-auto shrink-0 hover:!text-danger" onClick={() => saveKey(k, '', true)}><X size={14} />清除</Button>}
        </div>
      </div>
    )
  }

  return (
    <div ref={ref} id="speech" className="scroll-mt-6">
      <Card hover={false} className={clsx('space-y-5 transition-shadow duration-500', flash && '!shadow-[inset_0_0_0_2px_rgb(var(--c-accent)),0_0_0_4px_rgb(var(--c-accent)/0.18)]')}>
        <div>
          <CardTitle extra={<Chip tone={missing ? 'warn' : 'ok'}>{missing ? '未配置' : v.mode === 'cloud' ? '云端中转' : '自有 Key'}</Chip>}><AudioLines size={15} />剪辑 · 语音</CardTitle>
          <p className="mt-1 text-xs text-sub">信息流剪辑「AI 识别字幕」与「AI 配音」使用的语音服务（火山引擎·豆包语音 / OpenAI 兼容）</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {MODES.map(({ value, icon: Icon, title, desc }) => (
            <ChoiceCard key={value} on={v.mode === value} onClick={() => patch({ mode: value })} icon={<Icon size={16} />} title={title} desc={desc} />
          ))}
        </div>

        {v.mode === 'own' && !encryption && (
          <Notice tone="warn">当前系统不支持安全加密存储，Key 只保存在内存中，重启应用后需要重新填写。</Notice>
        )}
        {v.mode === 'own' && (
          <div className="space-y-4 rounded-[18px] bg-fill p-4">
            <div>
              <Label>服务商</Label>
              <Segmented value={v.vendor} onChange={(x) => patch({ vendor: x })} options={[{ value: 'volc', label: '火山引擎 · 豆包语音' }, { value: 'openai', label: 'OpenAI 兼容' }]} />
            </div>
            {v.vendor === 'volc' ? (
              <>
                <p className="px-1 text-[11px] leading-5 text-sub">
                  新版控制台（豆包语音 2.0）：控制台 → API Key → 创建，填到下面「API Key」即可，只需一个 Key。
                  旧版控制台的 App ID + Access Token 仍然可用；两者都填时以 API Key 为准。
                </p>
                {keyField('volcApi', 'API Key（新版控制台）')}
                <div className="grid grid-cols-2 gap-3">
                  {field('App ID（旧版）', v.volc.appId, (x) => patch({ volc: { appId: x } }, true), '选填')}
                  {keyField('volc', 'Access Token（旧版）')}
                  {field('识别资源 ID', v.volc.asrResourceId, (x) => patch({ volc: { asrResourceId: x } }, true), 'volc.seedasr.sauc.duration', '可选')}
                  {field('合成资源 ID', v.volc.ttsResourceId, (x) => patch({ volc: { ttsResourceId: x } }, true), 'seed-tts-2.0', '可选')}
                  {field('合成集群（旧版）', v.volc.ttsCluster, (x) => patch({ volc: { ttsCluster: x } }, true), 'volcano_tts', '可选')}
                </div>
                {field('接口地址', v.volc.apiBase, (x) => patch({ volc: { apiBase: x } }, true), 'https://openspeech.bytedance.com', '可选，本地联调填 http://127.0.0.1:9704')}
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
                {voices.map((x) => {
                  const meta = [x.gender === 'female' ? '女' : x.gender === 'male' ? '男' : '', ...(x.tags ?? [])].filter(Boolean).join(' · ')
                  return <option key={x.id} value={x.id}>{x.name}{meta ? `（${meta}）` : ''}</option>
                })}
              </select>
            ) : (
              <input className={inputCls} value={v.defaultVoice ?? ''} placeholder="测试连接后可选择，或直接填写音色 ID" spellCheck={false} onChange={(e) => patch({ defaultVoice: e.target.value }, true)} onBlur={() => void flush()} />
            )}
          </div>
          <div>
            <Label hint={`${v.defaultSpeed.toFixed(1)}×`}>默认语速</Label>
            <input type="range" min={0.5} max={2} step={0.1} value={v.defaultSpeed} onChange={(e) => patch({ defaultSpeed: +e.target.value }, true)} className="mt-3 w-full accent-[rgb(var(--c-accent))]" />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
          <div className="flex min-w-0 items-center gap-2 text-xs text-sub">
            <StatusDot tone={missing ? 'warn' : 'ok'} />
            {missing ? `未配置：请填写${v.vendor === 'volc' ? ' API Key（或旧版 App ID + Access Token）' : '接口地址与 API Key'}` : v.mode === 'cloud' ? '使用云端中转（需登录，按用量扣积分）' : `使用自己的 Key · ${v.vendor === 'volc' ? '火山引擎' : 'OpenAI 兼容'}`}
          </div>
          <Button variant="ghost" className="w-32 shrink-0" disabled={test.state === 'busy' || missing} onClick={runTest}>
            {test.state === 'busy' ? <Loader2 size={15} className="animate-spin" /> : <PlugZap size={15} />}测试连接
          </Button>
        </div>
        {(test.state === 'ok' || test.state === 'error') && <TestLine ok={test.state === 'ok'} className="-mt-2">{test.text}</TestLine>}
      </Card>
    </div>
  )
}
