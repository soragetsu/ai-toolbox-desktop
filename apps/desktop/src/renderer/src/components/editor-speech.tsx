import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { Combine, Loader2, Mic, Settings2, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import type { Cue } from '@toolbox/plugin-editor/src/styles'
import { estimateTtsCredits, splitSegments } from '@toolbox/plugin-editor/src/speech'
import { Button, IconButton, Notice, inputCls } from './ui'
import { errMsg, Field, fmtDur, mediaUrl, Segmented, Toggle } from './media'
import { SPEECH_SECTION_HASH, speechMissing } from './SpeechSettings'
import type { SpeechSettingsView } from '../../../preload'
import { CopywritePanel, type CopyRef } from './editor-copywrite'

/** 剪辑页的 ASR 字幕 / TTS 配音组件 */
export type { Cue }
export interface Voice { id: string; name: string; gender?: 'male' | 'female'; tags?: string[] }

export const isSpeechUnconfigured = (e: unknown) => /未配置语音服务/.test(errMsg(e))
/** 去掉 IPC 包装与错误类名前缀 */
export const speechErr = (e: unknown) => errMsg(e).replace(/^(?:\w*Error:\s*)+/, '')
export const goSpeechSettings = () => { location.hash = SPEECH_SECTION_HASH }

/** 读取语音设置与音色；未配置（自有 Key 缺项 / 云端未开通）时 unconfigured=true */
export function useSpeech() {
  const [view, setView] = useState<SpeechSettingsView>()
  const [voices, setVoices] = useState<Voice[]>([])
  const [unconfigured, setUnconfigured] = useState(false)
  useEffect(() => {
    window.toolbox.speech.get().then(({ settings: v }) => {
      setView(v)
      if (speechMissing(v)) return setUnconfigured(true)
      window.toolbox.tools.invoke('editor.voices', {}).then((r) => setVoices(r.voices ?? [])).catch((e) => isSpeechUnconfigured(e) && setUnconfigured(true))
    })
  }, [])
  return { view, voices, unconfigured, cloud: view?.mode !== 'own', report: (e: unknown) => isSpeechUnconfigured(e) && setUnconfigured(true) }
}
export type SpeechState = ReturnType<typeof useSpeech>

export function SpeechNotice({ className }: { className?: string }) {
  return (
    <Notice tone="warn" className={className}>
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0">未配置语音服务：AI 识别字幕和 AI 配音需要先在设置中选择接入方式（云端中转或自己的 Key）</span>
        <Button size="sm" className="shrink-0" onClick={goSpeechSettings}><Settings2 size={13} />去设置</Button>
      </div>
    </Notice>
  )
}

const num = 'field !w-[64px] !rounded-lg !px-1.5 !py-1 !text-[11px] tabular-nums'
const r2 = (x: number) => Math.round(x * 100) / 100

/** 可编辑字幕列表：改文字、起止时间、删除、与下一条合并 */
export function CueList({ cues, onChange, className }: { cues: Cue[]; onChange: (c: Cue[]) => void; className?: string }) {
  const upd = (i: number, p: Partial<Cue>) => onChange(cues.map((c, k) => (k === i ? { ...c, ...p } : c)))
  const merge = (i: number) => onChange([...cues.slice(0, i), { start: cues[i].start, end: cues[i + 1].end, text: `${cues[i].text}${/[a-z0-9]$/i.test(cues[i].text) ? ' ' : ''}${cues[i + 1].text}` }, ...cues.slice(i + 2)])
  if (!cues.length) return <p className="rounded-xl bg-fill py-3 text-center text-[11px] text-sub">没有字幕</p>
  return (
    <div className={clsx('max-h-72 space-y-1.5 overflow-y-auto pr-1', className)}>
      {cues.map((c, i) => {
        const bad = !(c.end > c.start)
        return (
          <div key={i} className={clsx('group rounded-xl p-2 transition-colors', bad ? 'bg-danger/[0.08]' : 'bg-fill hover:bg-fg/[0.07]')}>
            <div className="flex items-center gap-1.5">
              <span className="w-5 shrink-0 text-right text-[10px] font-semibold tabular-nums text-faint">{i + 1}</span>
              <input type="number" step={0.1} min={0} value={r2(c.start)} title="开始（秒）" onChange={(e) => upd(i, { start: Math.max(0, +e.target.value) })} className={clsx(num, bad && '!text-danger')} />
              <span className="text-[10px] text-faint">→</span>
              <input type="number" step={0.1} min={0} value={r2(c.end)} title="结束（秒）" onChange={(e) => upd(i, { end: Math.max(0, +e.target.value) })} className={clsx(num, bad && '!text-danger')} />
              <span className="ml-auto flex items-center gap-0.5">
                <IconButton size={24} title="与下一条合并" disabled={i === cues.length - 1} onClick={() => merge(i)} className="disabled:invisible"><Combine size={13} /></IconButton>
                <IconButton size={24} title="删除" onClick={() => onChange(cues.filter((_, k) => k !== i))} className="hover:!text-danger"><Trash2 size={13} /></IconButton>
              </span>
            </div>
            <input value={c.text} onChange={(e) => upd(i, { text: e.target.value })} className="field mt-1.5 !rounded-lg !px-2 !py-1.5 !text-xs" />
          </div>
        )
      })}
    </div>
  )
}

export interface VoiceoverResult { path: string; duration: number; sentences: { text: string; start: number; end: number }[] }
export interface VoiceoverState { text: string; voice: string; speed: number; mode: 'replace' | 'mix'; volume: number; toSubtitles: boolean; enabled: boolean; result?: VoiceoverResult }
export const DEFAULT_VOICEOVER: VoiceoverState = { text: '', voice: '', speed: 1, mode: 'replace', volume: 1, toSubtitles: true, enabled: true }

/** 配音每句时间 → 字幕（长句再按字数拆行） */
export const voiceoverCues = (r: VoiceoverResult) => splitSegments(r.sentences, 16)

/** AI 配音卡片：文案（可 AI 写文案）、音色、语速、试听、替换原声 / 混音、可选生成字幕、超长提示 */
export function VoiceoverPanel({ speech, vo, onChange, available, onSubtitles, copyRefs }: {
  speech: SpeechState; vo: VoiceoverState; onChange: (v: VoiceoverState) => void; available: number; onSubtitles: (c: Cue[] | null) => void
  /** AI 写文案的「参考素材」 */
  copyRefs?: CopyRef[]
}) {
  const [busy, setBusy] = useState(false)
  const [writing, setWriting] = useState(false)
  const [err, setErr] = useState('')
  const set = (p: Partial<VoiceoverState>) => onChange({ ...vo, ...p })
  const voice = vo.voice || speech.view?.defaultVoice || ''
  const speed = vo.speed
  async function synth() {
    setBusy(true); setErr('')
    try {
      const r: VoiceoverResult = await window.toolbox.tools.invoke('editor.tts', { text: vo.text, voice: voice || undefined, speed, name: 'voiceover' })
      onChange({ ...vo, result: r, enabled: true })
      if (vo.toSubtitles) onSubtitles(voiceoverCues(r))
    } catch (e) { speech.report(e); setErr(speechErr(e)) } finally { setBusy(false) }
  }
  const over = vo.result && available > 0 && vo.result.duration > available + 0.05
  const chars = vo.text.trim().length
  return (
    <div className="space-y-4">
      {speech.unconfigured && <SpeechNotice />}
      <div className="space-y-3">
        {writing ? (
          <div className="rounded-[18px] bg-fill p-3.5">
            <div className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-ink">
              <Sparkles size={14} className="text-accent" />AI 写文案
              <IconButton size={24} title="收起" className="ml-auto" onClick={() => setWriting(false)}><X size={14} /></IconButton>
            </div>
            <CopywritePanel refs={copyRefs} onPick={(s) => { set({ text: s.text }); setWriting(false) }} />
          </div>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setWriting(true)}><Sparkles size={13} />AI 写文案</Button>
        )}
        <div>
          <textarea value={vo.text} onChange={(e) => set({ text: e.target.value })} maxLength={5000} rows={6}
            placeholder="输入配音文案，例如：今天给大家推荐一款好物，限时五折！点击左下角链接，马上抢购。"
            className={clsx(inputCls, '!h-auto resize-none !rounded-2xl leading-6')} />
          <div className="mt-1.5 flex justify-between gap-2 px-1 text-[11px] text-sub">
            <span>{chars} / 5000 字{chars > 0 && ` · 约 ${fmtDur(chars / (4.2 * speed))}`}</span>
            {speech.cloud && chars > 0 && <span>预计消耗 {estimateTtsCredits(chars)} 积分</span>}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="音色">
            {speech.voices.length ? (
              <select className={clsx(inputCls, '!py-2 !text-xs')} value={voice} onChange={(e) => set({ voice: e.target.value })}>
                <option value="">默认音色</option>
                {speech.voices.map((x) => <option key={x.id} value={x.id}>{x.name}{x.gender ? `（${x.gender === 'female' ? '女' : '男'}）` : ''}</option>)}
              </select>
            ) : <input className={clsx(inputCls, '!py-2 !text-xs')} value={vo.voice} placeholder="默认音色" onChange={(e) => set({ voice: e.target.value })} />}
          </Field>
          <Field label="语速" hint={`${speed.toFixed(1)}×`}>
            <input type="range" min={0.5} max={2} step={0.1} value={speed} onChange={(e) => set({ speed: +e.target.value })} className="mt-2 w-full accent-[rgb(var(--c-accent))]" />
          </Field>
        </div>
        <Button className="w-full" variant={vo.result ? 'ghost' : 'primary'} disabled={!chars || busy || speech.unconfigured} onClick={synth}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Wand2 size={15} />}{busy ? '合成中…' : vo.result ? '重新生成配音' : '生成配音'}
        </Button>
      </div>
      {err && <Notice tone="error"><span className="select-text break-all">{err}</span></Notice>}
      {vo.result && (
        <div className="space-y-3 rounded-[18px] bg-fill p-3.5">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent/15 text-accent"><Mic size={14} /></span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold text-ink">配音已生成</div>
              <div className="text-[11px] tabular-nums text-sub">{fmtDur(vo.result.duration)} · {vo.result.sentences.length} 句</div>
            </div>
          </div>
          <audio controls src={mediaUrl(vo.result.path)} className="h-9 w-full" />
          {over && (
            <Notice tone="warn" className="!text-[11px]">配音 {fmtDur(vo.result.duration)} 超过成片可用时长 {fmtDur(available)}（片头之后），超出部分会被截断。可加快语速、精简文案或增加片段。</Notice>
          )}
          <div className="space-y-3">
            <div className="space-y-3">
              <Toggle checked={vo.enabled} onChange={(v) => set({ enabled: v })} label="导出时使用配音" />
              <Toggle checked={vo.toSubtitles} onChange={(v) => { set({ toSubtitles: v }); onSubtitles(v && vo.result ? voiceoverCues(vo.result) : null) }} label="用配音文案生成字幕" />
            </div>
            <div className={clsx('space-y-3', !vo.enabled && 'pointer-events-none opacity-50')}>
              <Segmented value={vo.mode} onChange={(m) => set({ mode: m })} options={[{ value: 'replace', label: '替换原声' }, { value: 'mix', label: '与原声 / BGM 混音' }]} />
              <Field label="配音音量" hint={`${Math.round(vo.volume * 100)}%`}>
                <input type="range" min={0.2} max={2} step={0.05} value={vo.volume} onChange={(e) => set({ volume: +e.target.value })} className="mt-2 w-full accent-[rgb(var(--c-accent))]" />
              </Field>
            </div>
          </div>
          <p className="px-0.5 text-[11px] leading-4 text-sub">配音从片头结束处开始；{vo.mode === 'replace' ? '正片原声静音' : '正片原声降到约 30%'}；BGM 音量保持默认 35% 时自动降到 20%。</p>
        </div>
      )}
    </div>
  )
}
