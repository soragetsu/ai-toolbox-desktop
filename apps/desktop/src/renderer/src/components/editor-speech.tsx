import { useEffect, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { Check, Combine, FilePlus2, Loader2, Mic, Pencil, RotateCw, Settings2, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import type { Cue } from '@toolbox/plugin-editor/src/styles'
import { estimateTtsCredits } from '@toolbox/plugin-editor/src/speech'
import {
  activeScripts, pendingScripts, restoreScripts, scriptChars, scriptSummary, sentenceCues, verifyScripts, voiceSeconds, type ScriptItem,
} from '@toolbox/plugin-editor/src/voiceovers'
import { Button, Chip, IconButton, Notice, inputCls } from './ui'
import { errMsg, Field, fmtDur, mediaUrl, Segmented, Toggle } from './media'
import { SPEECH_SECTION_HASH, speechMissing } from './SpeechSettings'
import type { SpeechSettingsView } from '../../../preload'
import { CopywritePanel, type CopyRef, type CopyScript } from './editor-copywrite'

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
export const voiceoverCues = (r: VoiceoverResult) => sentenceCues(r)

// ---- 每个版本不同文案 ----
export type { ScriptItem }
const SCRIPTS_KEY = 'editor.voiceovers'
const sid = () => Math.random().toString(36).slice(2, 10)
/** 配音文件是否还在：本地文件用 editor.probe；blob:（浏览器预览）试加载一次 */
const voiceFileExists = (p: string): Promise<boolean> =>
  /^blob:/.test(p)
    ? new Promise((ok) => { const a = new Audio(); a.onloadedmetadata = () => ok(true); a.onerror = () => ok(false); a.src = p })
    : window.toolbox.tools.invoke('editor.probe', { paths: [p] }).then((r) => !!r.items?.[0]?.duration, () => false)

/** 「每个版本不同文案」的条目与模式，存 localStorage（editor.voiceovers）；重新打开时配音文件还在就直接用 */
export function useScriptVoiceovers() {
  const [init] = useState(() => { try { return JSON.parse(localStorage.getItem(SCRIPTS_KEY) ?? '{}') } catch { return {} } })
  const [perVariant, setPerVariant] = useState<boolean>(!!init.perVariant)
  const [items, setItems] = useState<ScriptItem[]>(() => restoreScripts(init.items))
  const [note, setNote] = useState('')
  useEffect(() => {
    if (!items.some((s) => s.status === 'done')) return
    void verifyScripts(items, voiceFileExists).then(({ items: checked, lost }) => {
      if (!lost) return
      const gone = new Set(checked.filter((s) => s.status === 'idle').map((s) => s.id))
      setItems((cur) => cur.map((s) => (gone.has(s.id) && s.status === 'done' ? { id: s.id, text: s.text, title: s.title, status: 'idle' } : s)))
      setNote(`${lost} 条配音文件已不在，需要重新生成`)
    })
  }, [])
  useEffect(() => {
    try { localStorage.setItem(SCRIPTS_KEY, JSON.stringify({ perVariant, items: items.map(({ error: _e, ...s }) => (s.status === 'busy' ? { ...s, status: 'idle' } : s)) })) } catch {}
  }, [perVariant, items])
  return { perVariant, setPerVariant, items, setItems, note, setNote }
}
export type ScriptVoiceovers = ReturnType<typeof useScriptVoiceovers>

const STATUS: Record<ScriptItem['status'], { label: string; tone: 'ok' | 'mid' | 'bad' | 'accent' }> = {
  idle: { label: '未生成', tone: 'mid' }, busy: { label: '生成中', tone: 'accent' }, done: { label: '完成', tone: 'ok' }, error: { label: '失败', tone: 'bad' },
}

/** 每个版本不同文案：AI 多选 / 手动添加 → 逐条配音（失败可单独重试） */
function ScriptList({ speech, list, voice, speed, available, copyRefs, settings }: {
  speech: SpeechState; list: ScriptVoiceovers; voice: string; speed: number; available: number; copyRefs?: CopyRef[]
  /** 音色 / 语速（与单条模式共用） */
  settings: ReactNode
}) {
  const { items, setItems } = list
  const [writing, setWriting] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [run, setRun] = useState<{ done: number; total: number } | null>(null)
  const upd = (id: string, p: Partial<ScriptItem>) => setItems((x) => x.map((s) => (s.id === id ? { ...s, ...p } : s)))
  const add = (xs: { text: string; title?: string }[]) => setItems((x) => [...x, ...xs.map((s) => ({ id: sid(), text: s.text, title: s.title, status: 'idle' as const }))])
  const pick = (xs: CopyScript[]) => { add(xs.map((s) => ({ text: s.text, title: s.title }))); setWriting(false); list.setNote('') }
  const addBlank = () => { const id = sid(); setItems((x) => [...x, { id, text: '', status: 'idle' }]); setEditing(id) }
  /** 改了文字：旧配音作废 */
  const edit = (s: ScriptItem, text: string) => upd(s.id, { text, title: undefined, status: s.status === 'busy' ? 'busy' : 'idle', result: undefined, cues: undefined, error: undefined })

  async function synthOne(s: ScriptItem, k: number) {
    upd(s.id, { status: 'busy', error: undefined })
    try {
      const r: VoiceoverResult = await window.toolbox.tools.invoke('editor.tts', { text: s.text, voice: voice || undefined, speed, name: `voiceover-${k + 1}-${s.id}` })
      // 生成期间文字被改过就丢弃结果
      setItems((x) => x.map((y) => (y.id !== s.id ? y : y.text !== s.text ? { ...y, status: 'idle' } : { ...y, status: 'done', result: r, cues: sentenceCues(r) })))
      return true
    } catch (e) {
      upd(s.id, { status: 'error', error: speechErr(e) })
      return !speech.report(e)
    }
  }
  async function synthAll() {
    const todo = activeScripts(items).filter((s) => s.status !== 'done' && s.status !== 'busy')
    setRun({ done: 0, total: todo.length })
    for (const s of todo) {
      // 语音服务未配置时后面的也不会成功，停下
      if (!(await synthOne(s, items.indexOf(s)))) break
      setRun((r) => r && { ...r, done: r.done + 1 })
    }
    setRun(null)
  }
  const active = activeScripts(items)
  const pending = pendingScripts(items)
  const credits = active.filter((s) => s.status !== 'done').reduce((t, s) => t + estimateTtsCredits(scriptChars(s.text)), 0)
  const busy = !!run || items.some((s) => s.status === 'busy')
  return (
    <div className="space-y-3">
      {writing ? (
        <div className="rounded-[18px] bg-fill p-3.5">
          <div className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-ink">
            <Sparkles size={14} className="text-accent" />AI 写文案 <span className="text-[11px] font-normal text-sub">勾选多条，每条配一个版本</span>
            <IconButton size={24} title="收起" className="ml-auto" onClick={() => setWriting(false)}><X size={14} /></IconButton>
          </div>
          <CopywritePanel refs={copyRefs} onPickMany={pick} />
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => setWriting(true)}><Sparkles size={13} />AI 写文案（多选）</Button>
          <Button size="sm" variant="ghost" onClick={addBlank}><FilePlus2 size={13} />手动添加</Button>
        </div>
      )}
      {list.note && <Notice tone="warn" className="!text-[11px]">{list.note}</Notice>}
      {items.length === 0 ? (
        <p className="rounded-xl bg-fill px-3 py-2.5 text-[11px] leading-5 text-sub">还没有文案。用 AI 写文案勾选几条，或手动添加；每条生成一段配音，导出时第 1 个版本用第 1 条、第 2 个版本用第 2 条……</p>
      ) : (
        <div className="space-y-1.5">
          {items.map((s, k) => {
            const n = scriptChars(s.text)
            const st = STATUS[s.status]
            const over = s.result && available > 0 && s.result.duration > available + 0.05
            return (
              <div key={s.id} className="rounded-[16px] bg-fill p-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <Chip tone="accent" className="shrink-0 tabular-nums">文案 {k + 1}</Chip>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink-2" title={s.text}>{scriptSummary(s)}</span>
                  <IconButton size={24} title={editing === s.id ? '完成编辑' : '编辑'} onClick={() => setEditing(editing === s.id ? null : s.id)}>{editing === s.id ? <Check size={13} /> : <Pencil size={13} />}</IconButton>
                  <IconButton size={24} title="删除" disabled={s.status === 'busy'} onClick={() => setItems((x) => x.filter((y) => y.id !== s.id))} className="hover:!text-danger"><Trash2 size={13} /></IconButton>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-0.5 text-[11px] tabular-nums text-sub">
                  <span>{n} 字</span>
                  <span>· {s.result ? fmtDur(s.result.duration) : n ? `约 ${fmtDur(voiceSeconds(n, speed))}` : '—'}</span>
                  <Chip tone={st.tone} className="ml-auto shrink-0">{s.status === 'busy' && <Loader2 size={11} className="mr-1 inline animate-spin" />}{st.label}</Chip>
                  {(s.status === 'error' || s.status === 'idle') && n > 0 && (
                    <Button size="sm" variant="quiet" className="!h-6 !px-2 !text-[11px]" disabled={busy || speech.unconfigured} onClick={() => synthOne(s, k)}>
                      {s.status === 'error' ? <><RotateCw size={11} />重试</> : <><Wand2 size={11} />生成</>}
                    </Button>
                  )}
                </div>
                {s.error && <p className="mt-1 select-text break-all pl-0.5 text-[11px] text-danger">{s.error}</p>}
                {editing === s.id && (
                  <textarea autoFocus value={s.text} onChange={(e) => edit(s, e.target.value)} maxLength={5000} rows={4} placeholder="输入这一条的配音文案"
                    className={clsx(inputCls, 'mt-2 !h-auto resize-none !rounded-xl !text-xs leading-5')} />
                )}
                {s.result && editing !== s.id && <audio controls src={mediaUrl(s.result.path)} className="mt-2 h-8 w-full" />}
                {over && <p className="mt-1 pl-0.5 text-[11px] text-warning">配音超过成片可用时长 {fmtDur(available)}，超出部分会被截断</p>}
              </div>
            )
          })}
        </div>
      )}
      {settings}
      {active.length > 0 && (
        <div className="space-y-1.5">
          <Button className="w-full" variant={pending ? 'primary' : 'ghost'} disabled={!pending || busy || speech.unconfigured} onClick={synthAll}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Wand2 size={15} />}
            {run ? `生成中 ${Math.min(run.done + 1, run.total)} / ${run.total}…` : pending ? `全部生成配音 · ${pending} 条` : `${active.length} 条配音已全部生成`}
          </Button>
          {run && <div className="h-1 overflow-hidden rounded-full bg-fill"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${(run.done / Math.max(1, run.total)) * 100}%` }} /></div>}
          {speech.cloud && credits > 0 && <p className="px-1 text-right text-[11px] text-sub">预计消耗 {credits} 积分</p>}
        </div>
      )}
    </div>
  )
}

/** AI 配音卡片：文案（可 AI 写文案）、音色、语速、试听、替换原声 / 混音、可选生成字幕、超长提示 */
export function VoiceoverPanel({ speech, vo, onChange, available, onSubtitles, copyRefs, scripts }: {
  speech: SpeechState; vo: VoiceoverState; onChange: (v: VoiceoverState) => void; available: number; onSubtitles: (c: Cue[] | null) => void
  /** AI 写文案的「参考素材」 */
  copyRefs?: CopyRef[]
  /** 传入时显示「同一条文案 / 每个版本不同文案」切换 */
  scripts?: ScriptVoiceovers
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
  const multi = !!scripts?.perVariant
  const doneCount = scripts ? scripts.items.filter((x) => x.status === 'done' && x.text.trim()).length : 0
  const settings = (
    <div className="grid grid-cols-2 gap-3">
      <Field label="音色">
        {speech.voices.length ? (
          <select className={clsx(inputCls, '!py-2 !text-xs')} value={voice} onChange={(e) => set({ voice: e.target.value })}>
            <option value="">默认音色</option>
            {speech.voices.map((x) => {
              const meta = [x.gender === 'female' ? '女' : x.gender === 'male' ? '男' : '', ...(x.tags ?? [])].filter(Boolean).join(' · ')
              return <option key={x.id} value={x.id}>{x.name}{meta ? `（${meta}）` : ''}</option>
            })}
          </select>
        ) : <input className={clsx(inputCls, '!py-2 !text-xs')} value={vo.voice} placeholder="默认音色" onChange={(e) => set({ voice: e.target.value })} />}
      </Field>
      <Field label="语速" hint={`${speed.toFixed(1)}×`}>
        <input type="range" min={0.5} max={2} step={0.1} value={speed} onChange={(e) => set({ speed: +e.target.value })} className="mt-2 w-full accent-[rgb(var(--c-accent))]" />
      </Field>
    </div>
  )
  const mixSettings = (subsLabel: string, onSubs: (v: boolean) => void) => (
    <div className="space-y-3">
      <div className="space-y-3">
        <Toggle checked={vo.enabled} onChange={(v) => set({ enabled: v })} label="导出时使用配音" />
        <Toggle checked={vo.toSubtitles} onChange={onSubs} label={subsLabel} />
      </div>
      <div className={clsx('space-y-3', !vo.enabled && 'pointer-events-none opacity-50')}>
        <Segmented value={vo.mode} onChange={(m) => set({ mode: m })} options={[{ value: 'replace', label: '替换原声' }, { value: 'mix', label: '与原声 / BGM 混音' }]} />
        <Field label="配音音量" hint={`${Math.round(vo.volume * 100)}%`}>
          <input type="range" min={0.2} max={2} step={0.05} value={vo.volume} onChange={(e) => set({ volume: +e.target.value })} className="mt-2 w-full accent-[rgb(var(--c-accent))]" />
        </Field>
      </div>
    </div>
  )
  const mixNote = <p className="px-0.5 text-[11px] leading-4 text-sub">配音从片头结束处开始；{vo.mode === 'replace' ? '正片原声静音' : '正片原声降到约 30%'}；BGM 音量保持默认 35% 时自动降到 20%。</p>
  return (
    <div className="space-y-4">
      {speech.unconfigured && <SpeechNotice />}
      {scripts && (
        <Segmented value={multi ? 'multi' : 'single'} onChange={(v) => scripts.setPerVariant(v === 'multi')}
          options={[{ value: 'single', label: '同一条文案' }, { value: 'multi', label: '每个版本不同文案' }]} />
      )}
      {multi && scripts ? (
        <>
          <ScriptList speech={speech} list={scripts} voice={voice} speed={speed} available={available} copyRefs={copyRefs} settings={settings} />
          {doneCount > 0 && (
            <div className="space-y-3 rounded-[18px] bg-fill p-3.5">
              {mixSettings('每条用自己的配音文案生成字幕', (v) => set({ toSubtitles: v }))}
              {mixNote}
            </div>
          )}
        </>
      ) : (
        <>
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
        {settings}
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
          {mixSettings('用配音文案生成字幕', (v) => { set({ toSubtitles: v }); onSubtitles(v && vo.result ? voiceoverCues(vo.result) : null) })}
          {mixNote}
        </div>
      )}
        </>
      )}
    </div>
  )
}
