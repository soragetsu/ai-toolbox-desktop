import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, Reorder, useDragControls } from 'framer-motion'
import clsx from 'clsx'
import {
  AlertCircle, Clapperboard, Download, Film, FolderOpen, GripVertical, ImageIcon, Loader2, Mic, Music, Play, Plus, Scissors, Sparkles, Subtitles, Trash2, X,
} from 'lucide-react'
import { Button, Card, Chip, EmptyState, IconButton, Notice, inputCls } from '../components/ui'
import { ParamPanel, StepList, ToolPage } from '../components/ui/ToolPage'
import { editorHandoff } from '../lib/handoff'
import {
  baseName, DropZone, errMsg, extOf, Field, fmtDur, mediaUrl, ProgressBar, SectionTitle, Segmented, Toggle, useTaskProgress, VideoModal,
} from '../components/media'
import { estimateAsrCredits, offsetClipCues } from '@toolbox/plugin-editor/src/speech'
import { AUDIO_EXT, SUB_EXT, VIDEO_EXT } from '@toolbox/plugin-editor/src/ext'
import { CueList, DEFAULT_VOICEOVER, SpeechNotice, speechErr, useScriptVoiceovers, useSpeech, VoiceoverPanel, type Cue, type VoiceoverState } from '../components/editor-speech'
import { clipSeconds, FolderClipGrid, forgetThumbs, isUsable, Thumb, TrimInputs, type Clip, type MediaInfo } from '../components/editor-clip-grid'
import { activeScripts, clampVariants, mixVoiceovers, pendingScripts, scriptOfVoiceover } from '@toolbox/plugin-editor/src/voiceovers'

/** 字幕来源：clips=按片段识别（跟随混剪顺序）；track=整片字幕（导入 SRT / 识别指定文件 / 配音生成，可编辑）；file=ASS 原样使用 */
type SubSource = 'clips' | 'track' | 'file'
interface Style { id: string; name: string; desc: string; preview: { color: string; stroke?: string; bg?: string; position: 'bottom' | 'top'; bold?: boolean } }
interface MixResult { path: string; cover?: string; duration: number; order: number[]; clips?: number[]; style?: string; bgm?: string; voiceover?: string; warning?: string; /** 每个版本不同文案：用的是第几条（1 起） */ script?: number }
type Ratio = '9:16' | '16:9' | '1:1'
type Fit = 'blur' | 'crop' | 'pad'

interface ScanResult { dir: string; clips: string[]; intros: string[]; outros: string[]; bgms: string[]; subtitles: string[]; skipped: number; truncated: boolean }
/** 当前素材文件夹：片段 / 片头片尾以 Clip.folder 标记来源，重新扫描时只替换这些条目 */
interface FolderState { dir: string; clips: number; bgms: number; note: string }
const TASK = 'editor-page'
const FOLDER_KEY = 'editor.folder'
const PROBE_BATCH = 32
/** 探测结果先攒着，约每 300ms 刷新一次状态，避免几百个片段时整表反复重渲染 */
const PROBE_FLUSH_MS = 300
const dirName = (d: string) => baseName(d.replace(/[\\/]+$/, '')) || d
const uid = () => Math.random().toString(36).slice(2, 10)
const PICK_PRESETS = [15, 30, 60]
const STEPS = ['导入素材', '裁剪排序', '字幕 / BGM', '选择模板', '批量导出']

interface Params { ratio: Ratio; fit: Fit; styles: string[]; variants: number; bgmVolume: number; keepOriginalAudio: boolean; coverAt: number; imageSeconds: number; outDir: string | null; pick: 'all' | 'random'; pickSeconds: number; fitVoice: boolean }
const DEFAULTS: Params = { ratio: '9:16', fit: 'blur', styles: ['yellow'], variants: 3, bgmVolume: 0.35, keepOriginalAudio: true, coverAt: 1, imageSeconds: 3, outDir: null, pick: 'all', pickSeconds: 30, fitVoice: true }
const loadParams = (): Params => { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('editor.params') ?? '{}') } } catch { return DEFAULTS } }

const RatioIcon = ({ r }: { r: Ratio }) => {
  const [w, h] = r === '9:16' ? [8, 14] : r === '16:9' ? [14, 8] : [11, 11]
  return <span className="inline-block rounded-[3px] border border-current" style={{ width: w, height: h }} />
}

export function EditorPage() {
  const [step, setStep] = useState('0')
  const [clips, setClips] = useState<Clip[]>([])
  const [intro, setIntro] = useState<Clip>()
  const [outro, setOutro] = useState<Clip>()
  const [bgms, setBgms] = useState<string[]>([])
  const [subtitles, setSubtitles] = useState<string>()
  const [trackCues, setTrackCues] = useState<Cue[] | null>(null)
  const [trackLabel, setTrackLabel] = useState('')
  const [subSource, setSubSource] = useState<SubSource>('track')
  const [asrBusy, setAsrBusy] = useState(false)
  const [subMsg, setSubMsg] = useState('')
  const [vo, setVo] = useState<VoiceoverState>(DEFAULT_VOICEOVER)
  const scripts = useScriptVoiceovers()
  const speech = useSpeech()
  const [styles, setStyles] = useState<Style[]>([])
  const [params, setParamsRaw] = useState<Params>(loadParams)
  const [results, setResults] = useState<MixResult[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [notice, setNotice] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const [progress, setProgress] = useTaskProgress(TASK)
  const [folder, setFolder] = useState<FolderState | null>(null)
  const [folderBusy, setFolderBusy] = useState(false)
  const [lastFolder, setLastFolder] = useState<string | null>(() => { try { return localStorage.getItem(FOLDER_KEY) } catch { return null } })
  /** 每个文件夹扫描时新加入的 BGM，重新扫描时先移除 */
  const folderBgms = useRef<Record<string, string[]>>({})
  const clipsRef = useRef(clips)
  clipsRef.current = clips
  const probePending = useRef(new Map<string, MediaInfo | string>())
  const probeTimer = useRef<ReturnType<typeof setTimeout>>()
  const set = <K extends keyof Params>(k: K, v: Params[K]) => setParamsRaw((p) => { const n = { ...p, [k]: v }; localStorage.setItem('editor.params', JSON.stringify(n)); return n })

  useEffect(() => { window.toolbox.tools.invoke('editor.styles', {}).then((r) => setStyles(r.styles)).catch(() => {}) }, [])

  async function probeClip(path: string): Promise<Clip> {
    const c: Clip = { id: uid(), path, start: 0 }
    try { c.info = (await window.toolbox.tools.invoke('editor.probe', { paths: [path] })).items[0] } catch (e) { c.error = errMsg(e) }
    if (c.info && !c.info.hasVideo) c.error = '没有画面轨'
    return c
  }

  const flushProbes = useCallback(() => {
    clearTimeout(probeTimer.current)
    probeTimer.current = undefined
    const got = probePending.current
    if (!got.size) return
    probePending.current = new Map()
    setClips((x) => x.map((c) => {
      const r = got.get(c.id)
      if (r === undefined) return c
      return typeof r === 'string' ? { ...c, error: r } : { ...c, info: r, error: r.hasVideo ? undefined : '没有画面轨' }
    }))
  }, [])
  useEffect(() => () => clearTimeout(probeTimer.current), [])

  /** 片段先占位显示，再分批探测（每批一次 editor.probe，插件内并发上限 4），结果攒起来定时刷新，几百个文件也不卡 */
  async function probeInto(added: Clip[]) {
    for (let k = 0; k < added.length; k += PROBE_BATCH) {
      const chunk = added.slice(k, k + PROBE_BATCH)
      const infos: (MediaInfo | string)[] = await window.toolbox.tools.invoke('editor.probe', { paths: chunk.map((c) => c.path) }).then(
        (r) => r.items,
        // 整批失败时逐个重试，找出坏文件
        () => Promise.all(chunk.map((c) => window.toolbox.tools.invoke('editor.probe', { paths: [c.path] }).then((r) => r.items[0], errMsg))),
      )
      chunk.forEach((c, j) => probePending.current.set(c.id, infos[j]))
      probeTimer.current ??= setTimeout(flushProbes, PROBE_FLUSH_MS)
    }
    flushProbes()
  }

  async function importFiles(paths: string[]) {
    const vids = paths.filter((p) => VIDEO_EXT.includes(extOf(p)))
    const auds = paths.filter((p) => AUDIO_EXT.includes(extOf(p)))
    const subs = paths.filter((p) => SUB_EXT.includes(extOf(p)))
    const others = paths.filter((p) => !vids.includes(p) && !auds.includes(p) && !subs.includes(p))
    const isDir = await Promise.all(others.map((p) => window.toolbox.files.isDir(p).catch(() => false)))
    const dirs = others.filter((_, i) => isDir[i])
    if (auds.length) setBgms((b) => [...b, ...auds.filter((a) => !b.includes(a))])
    if (subs.length) void importSubtitle(subs[0])
    const added: Clip[] = vids.map((path) => ({ id: uid(), path, start: 0 }))
    setClips((c) => [...c, ...added])
    const skipped = others.length - dirs.length
    setErr(skipped > 0 ? `已忽略 ${skipped} 个不支持的文件` : '')
    if (dirs.length) void scanDir(dirs[0], dirs.length > 1 ? `一次只扫描一个文件夹，其余 ${dirs.length - 1} 个已忽略` : '')
    await probeInto(added)
  }

  async function pickFolder() {
    const d = await window.toolbox.files.pickDir()
    if (d) await scanDir(d)
  }

  /** 扫描素材文件夹：片段追加、片头 / 片尾为空时填入、BGM 去重追加、字幕为空时导入；再次扫描同一文件夹只替换上次来自它的条目 */
  async function scanDir(dir: string, extraNote = '') {
    setFolderBusy(true); setErr('')
    let r: ScanResult
    try {
      r = await window.toolbox.tools.invoke('editor.scanFolder', { dir, exclude: params.outDir ? [params.outDir] : undefined })
    } catch (e) { setErr(errMsg(e)); setFolderBusy(false); return }
    const notes = extraNote ? [extraNote] : []
    // 重新扫描同一文件夹：按路径保留排除状态、裁剪设置和已识别的字幕
    const prevByPath = new Map(clipsRef.current.filter((x) => x.folder === dir).map((x) => [x.path, x]))
    forgetThumbs(r.clips)
    const added: Clip[] = r.clips.map((path) => {
      const o = prevByPath.get(path)
      return { id: uid(), path, start: o?.start ?? 0, duration: o?.duration, excluded: o?.excluded || undefined, cues: o?.cues, folder: dir }
    })
    setClips((c) => [...c.filter((x) => x.folder !== dir), ...added])
    const prev = folderBgms.current[dir] ?? []
    const fresh = r.bgms.filter((b) => !bgms.includes(b) || prev.includes(b))
    folderBgms.current[dir] = fresh
    setBgms((b) => { const kept = b.filter((x) => !prev.includes(x)); return [...kept, ...fresh.filter((x) => !kept.includes(x))] })
    const slot = async (files: string[], cur: Clip | undefined, setter: (c: Clip | undefined) => void, label: string) => {
      if (cur && cur.folder !== dir) { if (files.length) notes.push(`已有${label}，文件夹里的${label}未使用`); return }
      if (!files.length) { if (cur) setter(undefined); return }
      if (files.length > 1) notes.push(`${label}有 ${files.length} 个，只用了第一个`)
      setter({ ...(await probeClip(files[0])), folder: dir })
    }
    await Promise.all([slot(r.intros, intro, setIntro, '片头'), slot(r.outros, outro, setOutro, '片尾')])
    if (r.subtitles.length && !hasSubs) {
      void importSubtitle(r.subtitles[0])
      if (r.subtitles.length > 1) notes.push(`字幕有 ${r.subtitles.length} 个，只用了第一个`)
    }
    if (r.truncated) notes.push(`文件太多，只导入了前 ${r.clips.length + r.intros.length + r.outros.length + r.bgms.length + r.subtitles.length} 个`)
    if (r.skipped) notes.push(`已忽略 ${r.skipped} 个不支持的文件`)
    if (!r.clips.length) notes.push('文件夹里没有视频或图片')
    setFolder({ dir, clips: r.clips.length, bgms: r.bgms.length, note: notes.join('；') })
    setLastFolder(dir)
    try { localStorage.setItem(FOLDER_KEY, dir) } catch {}
    setFolderBusy(false)
    await probeInto(added)
  }

  const used = (c?: Clip) => clipSeconds(c, params.imageSeconds)
  const valid = useMemo(() => clips.filter(isUsable), [clips])
  const total = useMemo(() => [intro, ...valid, outro].reduce((t, c) => t + used(c), 0), [clips, intro, outro, params.imageSeconds])
  const toInput = (c: Clip) => ({ path: c.path, start: c.start || undefined, duration: c.duration || undefined })

  // ---- 字幕：导入 / AI 识别 / 编辑 ----
  const clipCuesOn = valid.some((c) => c.cues?.length)
  // 每个版本不同文案 + 生成字幕：每条用自己的 cues，与按片段字幕互斥
  const multiVo = scripts.perVariant
  const multiMix = useMemo(() => mixVoiceovers(scripts.items, vo.toSubtitles), [scripts.items, vo.toSubtitles])
  const multiSubs = multiVo && vo.enabled && vo.toSubtitles
  const hasSubs = multiSubs ? multiMix.voiceovers.some((o) => o.cues?.length) : subSource === 'clips' ? (!multiVo && clipCuesOn) : subSource === 'track' ? !!trackCues?.length : !!subtitles
  const asrTargets = valid.filter((c) => c.info && !c.info.isImage && c.info.hasAudio)
  const asrCredits = asrTargets.reduce((t, c) => t + estimateAsrCredits(used(c)), 0)
  const updClip = useCallback((id: string, p: Partial<Clip>) => setClips((x) => x.map((y) => (y.id === id ? { ...y, ...p } : y))), [])
  const replaceClip = useCallback((n: Clip) => setClips((x) => x.map((y) => (y.id === n.id ? n : y))), [])
  const removeClip = useCallback((id: string) => setClips((x) => x.filter((y) => y.id !== id)), [])
  const manualClips = useMemo(() => clips.filter((c) => !c.folder), [clips])
  const folderGroups = useMemo(() => {
    const m = new Map<string, Clip[]>()
    for (const c of clips) if (c.folder) (m.get(c.folder) ?? m.set(c.folder, []).get(c.folder)!).push(c)
    return [...m]
  }, [clips])
  /** 手动添加的片段拖动排序：只在它们原来的位置之间重排，文件夹素材不动 */
  const reorderManual = useCallback((next: Clip[]) => setClips((x) => { let k = 0; return x.map((c) => (c.folder ? c : next[k++] ?? c)) }), [])
  const patchFolder = useCallback((dir: string, ids: string[] | null, patch: (c: Clip) => Partial<Clip>) => {
    const only = ids && new Set(ids)
    setClips((x) => x.map((c) => (c.folder === dir && (!only || only.has(c.id)) ? { ...c, ...patch(c) } : c)))
  }, [])
  function removeFolder(dir: string) {
    setClips((x) => x.filter((c) => c.folder !== dir))
    const mine = folderBgms.current[dir] ?? []
    setBgms((b) => b.filter((x) => !mine.includes(x)))
    delete folderBgms.current[dir]
    if (intro?.folder === dir) setIntro(undefined)
    if (outro?.folder === dir) setOutro(undefined)
    if (folder?.dir === dir) setFolder(null)
  }

  async function importSubtitle(path: string) {
    setSubMsg('')
    if (extOf(path) === 'ass') { setSubtitles(path); setSubSource('file'); return }
    try {
      const { cues } = await window.toolbox.tools.invoke('editor.readSrt', { path })
      setSubtitles(path); setTrackCues(cues); setTrackLabel(baseName(path)); setSubSource('track')
    } catch (e) { setSubMsg(speechErr(e)) }
  }
  /** 逐个片段识别：结果挂在片段上，导出时跟随每个版本的片段顺序 */
  async function asrClips() {
    setAsrBusy(true); setSubMsg('')
    let failed = 0
    for (const c of asrTargets) {
      updClip(c.id, { asr: 'busy' })
      try {
        const r = await window.toolbox.tools.invoke('editor.asr', { source: c.path, start: c.start || undefined, duration: c.duration || undefined })
        updClip(c.id, { cues: r.cues, asr: undefined })
      } catch (e) {
        updClip(c.id, { asr: 'error' })
        failed++
        if (speech.report(e)) { setSubMsg(speechErr(e)); break }
        setSubMsg(`${baseName(c.path)}：${speechErr(e)}`)
      }
    }
    if (failed < asrTargets.length) setSubSource('clips')
    setAsrBusy(false)
  }
  /** 识别指定文件（如整段口播音频）→ 整片字幕 */
  async function asrFile(path: string) {
    setAsrBusy(true); setSubMsg('')
    try {
      const r = await window.toolbox.tools.invoke('editor.asr', { source: path })
      setTrackCues(r.cues); setTrackLabel(`AI 识别 · ${baseName(path)}`); setSubSource('track')
    } catch (e) { speech.report(e); setSubMsg(speechErr(e)) } finally { setAsrBusy(false) }
  }
  const currentCues = (): Cue[] =>
    subSource === 'clips' ? offsetClipCues(valid.map((c) => c.cues ?? null), valid.map((c) => ({ start: c.start, duration: used(c) })), valid.map((_, i) => i)) : trackCues ?? []
  async function exportSrt() {
    try {
      const { path } = await window.toolbox.tools.invoke('editor.saveSrt', { cues: currentCues(), name: subSource === 'clips' ? '片段字幕' : '字幕' })
      setSubMsg(`已导出：${path}`)
      void window.toolbox.files.showInFolder(path)
    } catch (e) { setSubMsg(speechErr(e)) }
  }
  const clearSubs = () => { setSubtitles(undefined); setTrackCues(null); setClips((x) => x.map((c) => ({ ...c, cues: undefined, asr: undefined }))); setSubMsg('') }
  const onVoiceSubs = (c: Cue[] | null) => {
    if (c) { setTrackCues(c); setTrackLabel('配音文案'); setSubSource('track') }
    else if (trackLabel === '配音文案') setTrackCues(null)
  }
  const introDur = used(intro)
  const scriptCount = activeScripts(scripts.items).length
  const scriptPending = multiVo && vo.enabled ? pendingScripts(scripts.items) : 0
  const useVo = !!vo.enabled && (multiVo ? multiMix.voiceovers.length > 0 : !!vo.result)
  const voDurs = multiVo ? multiMix.voiceovers.map((o) => o.duration) : vo.result ? [vo.result.duration] : []
  const voDurLabel = voDurs.length > 1 ? `${fmtDur(Math.min(...voDurs))}–${fmtDur(Math.max(...voDurs))}` : voDurs.length ? fmtDur(voDurs[0]) : ''
  // 每个版本不同文案：版本数默认等于条数（可调大，文案轮换）
  const prevCount = useRef(scriptCount)
  useEffect(() => {
    if (multiVo && scriptCount && (scriptCount !== prevCount.current || params.variants < scriptCount)) set('variants', scriptCount)
    prevCount.current = scriptCount
  }, [multiVo, scriptCount])
  const variantMin = multiVo && scriptCount ? Math.min(scriptCount, 50) : 1
  const variants = multiVo ? clampVariants(params.variants, scriptCount) : params.variants
  const exportBlock = !valid.length ? '' : scriptPending ? `还有 ${scriptPending} 条配音未生成` : multiVo && vo.enabled && !scriptCount ? '还没有文案，请先添加或关闭「导出时使用配音」' : ''

  async function run() {
    setStep('4')
    setBusy(true); setErr(''); setNotice(''); setProgress({ value: 0, note: '准备中…' })
    try {
      const r = await window.toolbox.tools.invoke('editor.batchMix', {
        clips: valid.map(toInput), intro: intro && toInput(intro), outro: outro && toInput(outro),
        bgms, keepOriginalAudio: params.keepOriginalAudio,
        // 有配音且 BGM 音量为默认值时交给插件自动降到 0.2
        bgmVolume: useVo && params.bgmVolume === DEFAULTS.bgmVolume ? undefined : params.bgmVolume,
        subtitles: !multiSubs && subSource === 'file' ? subtitles : undefined,
        subtitleCues: !multiSubs && subSource === 'track' && trackCues?.length ? trackCues : undefined,
        clipCues: !multiVo && subSource === 'clips' && clipCuesOn ? valid.map((c) => c.cues ?? null) : undefined,
        voiceover: useVo && !multiVo ? vo.result!.path : undefined,
        voiceovers: useVo && multiVo ? multiMix.voiceovers : undefined,
        voiceoverMode: useVo ? vo.mode : undefined, voiceoverVolume: useVo ? vo.volume : undefined,
        subtitleStyles: params.styles, ratio: params.ratio, fit: params.fit, variants,
        coverAt: params.coverAt, imageSeconds: params.imageSeconds, outDir: params.outDir ?? undefined, taskId: TASK,
        pick: params.pick === 'random' ? { seconds: params.pickSeconds } : undefined,
        fitTo: useVo && params.fitVoice ? 'voiceover' : 'clips',
      })
      const items: MixResult[] = useVo && multiVo
        ? r.items.map((it: MixResult) => { const k = scriptOfVoiceover(it.voiceover, multiMix); return k < 0 ? it : { ...it, script: k + 1 } })
        : r.items
      setResults((x) => [...items, ...x])
      const warns = [...new Set((r.items as MixResult[]).map((i) => i.warning).filter(Boolean))]
      if (warns.length) setNotice(warns.join('\n'))
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false); setTimeout(() => setProgress(null), 1200) }
  }

  const toggleStyle = (id: string) => set('styles', params.styles.includes(id) ? (params.styles.length > 1 ? params.styles.filter((s) => s !== id) : params.styles) : [...params.styles, id])

  const stepItems = [
    { id: '0', label: STEPS[0], hint: valid.length ? `${valid.length} 段 · 预计成片 ${fmtDur(total)}` : '拖入视频 / 图片或选择文件夹', done: valid.length > 0 },
    { id: '1', label: STEPS[1], hint: '拖动调整顺序、设置截取', done: valid.length > 0 },
    { id: '2', label: STEPS[2], hint: hasSubs || useVo || bgms.length ? [hasSubs && '字幕', useVo && '配音', bgms.length > 0 && `${bgms.length} 首 BGM`].filter(Boolean).join(' · ') : '可选', done: hasSubs || useVo || bgms.length > 0 },
    { id: '3', label: STEPS[3], hint: `${params.ratio} · ${params.styles.length} 种字幕样式` },
    { id: '4', label: STEPS[4], hint: results.length ? `已导出 ${results.length} 个` : `${variants} 个版本`, done: results.length > 0 },
  ]
  const stepNo = +step

  return (
    <>
    <ToolPage title="信息流剪辑" desc="一组素材，批量混剪出多个版本，适配抖音 / 快手 / 视频号投放"
      handoff={editorHandoff({ clips: valid.length, variants, ratio: params.ratio, hasVoice: useVo })}
      left={
      <ParamPanel footer={<>
            <AnimatePresence>{busy && progress && <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}><ProgressBar value={progress.value} note={progress.note} /></motion.div>}</AnimatePresence>
            <Button className="w-full" disabled={!valid.length || busy || !!exportBlock} onClick={run} title={exportBlock || undefined}>
              <Scissors size={16} />{busy ? '导出中…' : exportBlock || `开始批量混剪 · ${variants} 个版本`}
            </Button>
            {notice && <p className="flex items-start gap-1.5 whitespace-pre-wrap text-xs text-amber-400"><AlertCircle size={13} className="mt-0.5 shrink-0" />{notice}</p>}
            {err && <p className="flex items-start gap-1.5 whitespace-pre-wrap break-all text-xs text-red-400"><AlertCircle size={13} className="mt-0.5 shrink-0" />{err.slice(0, 600)}</p>}
      </>}>
        <StepList steps={stepItems} current={step} onSelect={setStep} />
        {stepNo <= 2 && <p className="border-t border-[var(--line)] pt-4 text-[12px] leading-5 text-[var(--ink-3)]">{['先把素材导进来：视频片段 / 图片、BGM、字幕和整个文件夹都可以直接拖入。', '右侧可拖动片段调整顺序，展开片段设置截取区间。', '字幕、BGM、片头片尾和 AI 配音都是可选项，需要时再加。'][stepNo]}</p>}
        {stepNo === 3 && <div className="space-y-5 border-t border-[var(--line)] pt-5">
            <Field label="输出比例">
              <Segmented value={params.ratio} onChange={(v) => set('ratio', v)} options={(['9:16', '16:9', '1:1'] as Ratio[]).map((r) => ({ value: r, label: <><RatioIcon r={r} />{r}</> }))} />
            </Field>
            <Field label="画面适配" hint={{ blur: '完整画面 + 模糊背景', crop: '裁切铺满', pad: '黑边' }[params.fit]}>
              <Segmented value={params.fit} onChange={(v) => set('fit', v)} options={[{ value: 'blur', label: '模糊背景' }, { value: 'crop', label: '裁切' }, { value: 'pad', label: '留黑边' }]} />
            </Field>
            <Field label="字幕样式" hint={params.styles.length > 1 ? '多选：按版本轮换' : '可多选'}>
              <div className={clsx('grid grid-cols-3 gap-2', !hasSubs && 'opacity-60')}>
                {styles.map((s) => {
                  const on = params.styles.includes(s.id)
                  return (
                    <button key={s.id} onClick={() => toggleStyle(s.id)} title={s.desc}
                      className={clsx('relative flex h-16 flex-col overflow-hidden rounded-lg border bg-fill p-1.5 text-[10px] transition', on ? 'border-brand ring-2 ring-brand/30' : 'border-line hover:border-line')}>
                      <span className={clsx('flex flex-1 justify-center', s.preview.position === 'top' ? 'items-start' : 'items-end')}>
                        <span className="rounded px-1 text-[11px] leading-tight" style={{ color: s.preview.color, fontWeight: s.preview.bold ? 800 : 500, background: s.preview.bg, WebkitTextStroke: s.preview.stroke ? `0.6px ${s.preview.stroke}` : undefined, textShadow: s.preview.stroke ? `0 0 3px ${s.preview.stroke}` : undefined }}>字幕样式</span>
                      </span>
                      <span className="mt-1 text-zinc-300">{s.name}</span>
                    </button>
                  )
                })}
              </div>
              {!hasSubs && <p className="mt-1.5 text-[11px] text-zinc-500">导入或 AI 识别字幕后生效</p>}
            </Field>
        </div>}
        {stepNo === 4 && <div className="space-y-5 border-t border-[var(--line)] pt-5">
            <Field label="混剪版本数" hint={multiVo && scriptCount ? `${variants} 个 · ${variants > scriptCount ? `${scriptCount} 条文案轮换` : '每版一条文案'}` : `${params.variants} 个`}>
              <input type="range" min={variantMin} max={Math.max(20, variantMin)} value={variants} onChange={(e) => set('variants', +e.target.value)} className="w-full accent-[rgb(var(--c-accent))]" />
            </Field>
            <Field label="每个版本用多少素材" hint={useVo && params.fitVoice ? '跟随配音时长' : params.pick === 'all' ? '全部片段，打乱顺序' : `随机抽取约 ${params.pickSeconds} 秒`}>
              <div className={clsx('space-y-2', useVo && params.fitVoice && 'pointer-events-none opacity-50')}>
                <Segmented value={params.pick} onChange={(v) => set('pick', v)} options={[{ value: 'all', label: '全部' }, { value: 'random', label: '随机抽取' }]} />
                {params.pick === 'random' && (
                  <div className="flex items-center gap-1.5">
                    {PICK_PRESETS.map((s) => (
                      <button key={s} onClick={() => set('pickSeconds', s)}
                        className={clsx('rounded-lg border px-2 py-1 text-xs tabular-nums transition', params.pickSeconds === s ? 'border-brand bg-brand/15 text-ink' : 'border-line text-zinc-400 hover:text-ink')}>{s} 秒</button>
                    ))}
                    <input type="number" min={1} step={1} title="自定义目标时长（秒）" className={clsx(inputCls, 'w-20 tabular-nums')} value={params.pickSeconds}
                      onChange={(e) => set('pickSeconds', Math.max(1, Math.min(600, +e.target.value || 1)))} />
                  </div>
                )}
              </div>
            </Field>
            {useVo && <Toggle checked={params.fitVoice} onChange={(v) => set('fitVoice', v)} label={`画面长度跟随配音（${voDurLabel}）`} />}
            <div className="space-y-3 rounded-xl border border-line bg-black/10 p-3">
              <Toggle checked={params.keepOriginalAudio} onChange={(v) => set('keepOriginalAudio', v)} label="保留片段原声" />
              <Field label="BGM 音量" hint={`${Math.round(params.bgmVolume * 100)}%`}>
                <input type="range" min={0} max={1} step={0.05} value={params.bgmVolume} disabled={!bgms.length} onChange={(e) => set('bgmVolume', +e.target.value)} className="w-full accent-cyan-400 disabled:opacity-40" />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="封面截取(秒)"><input type="number" min={0} step={0.5} className={inputCls} value={params.coverAt} onChange={(e) => set('coverAt', Math.max(0, +e.target.value))} /></Field>
                <Field label="图片停留(秒)"><input type="number" min={0.5} step={0.5} className={inputCls} value={params.imageSeconds} onChange={(e) => set('imageSeconds', Math.max(0.5, +e.target.value))} /></Field>
              </div>
            </div>
            <Field label="导出目录">
              <button onClick={async () => { const d = await window.toolbox.files.pickDir(); if (d) set('outDir', d) }} className={clsx(inputCls, 'flex items-center gap-2 text-left')}>
                <FolderOpen size={14} className="shrink-0 text-zinc-500" /><span className="truncate">{params.outDir ?? '默认（数据目录 / exports）'}</span>
              </button>
            </Field>
        </div>}
      </ParamPanel>}
      right={
      <div className="min-h-0 min-w-0 space-y-4 overflow-y-auto pr-1">
        {stepNo <= 1 && <>
          <Card>
            <SectionTitle icon={<Film size={15} />} extra={clips.length > 0 && <button className="text-xs text-zinc-500 hover:text-red-400" onClick={() => { setClips([]); setFolder(null) }}>清空</button>}>
              视频片段 <span className="text-xs font-normal text-zinc-500">{valid.length} 段 · 预计成片 {fmtDur(total)}</span>
            </SectionTitle>
            {manualClips.length > 0 && (
              <Reorder.Group axis="y" values={manualClips} onReorder={reorderManual} className="mb-3 space-y-2">
                {manualClips.map((c, i) => (
                  <ClipRow key={c.id} clip={c} index={i} imageSeconds={params.imageSeconds} onChange={replaceClip} onRemove={removeClip} onPreview={setPreview} />
                ))}
              </Reorder.Group>
            )}
            {folderGroups.map(([d, list]) => (
              <FolderClipGrid key={d} dir={d} clips={list} imageSeconds={params.imageSeconds} busy={folderBusy}
                onRescan={() => scanDir(d)} onRemoveFolder={() => removeFolder(d)} onChange={replaceClip}
                onPatchMany={(ids, patch) => patchFolder(d, ids, patch)} onPreview={setPreview} />
            ))}
            <DropZone kind="video" onFiles={importFiles} title="选择视频片段 / 图片">
              <div className={clsx('grid place-items-center text-center', clips.length ? 'py-5' : 'py-14')}>
                <div className="grid h-12 w-12 place-items-center rounded-2xl bg-accent/15 text-accent"><Plus className="text-brand-2" /></div>
                <p className="mt-3 text-sm text-zinc-300">点击选择，或把视频片段 / 图片 / BGM / 字幕 / 整个文件夹一起拖进来</p>
                <p className="mt-1 text-xs text-zinc-500">自动识别：音频 → BGM，.srt/.ass → 字幕；横竖屏素材会自动适配输出比例</p>
              </div>
            </DropZone>
            <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
              <Button variant="quiet" size="sm" disabled={folderBusy} onClick={pickFolder} title="子目录 片头 / 片尾 / BGM / 字幕 会自动归类，其余视频 / 图片都当片段">
                {folderBusy ? <Loader2 size={14} className="animate-spin" /> : <FolderOpen size={14} />}选择素材文件夹
              </Button>
              {folder ? (
                <>
                  <span className="min-w-0 truncate text-xs text-sub" title={folder.dir}>来自：{dirName(folder.dir)} · {folder.clips} 个片段 · {folder.bgms} 首 BGM</span>
                </>
              ) : lastFolder && (
                <Button variant="quiet" size="sm" disabled={folderBusy} onClick={() => scanDir(lastFolder)} title={lastFolder}>
                  <span className="max-w-[220px] truncate">上次：{dirName(lastFolder)}</span>
                </Button>
              )}
            </div>
            {folder?.note && <p className="mt-1.5 px-1 text-[11px] text-sub">{folder.note}</p>}
          </Card>
        </>}
        {stepNo === 2 && <>
          <div className="grid grid-cols-2 gap-6">
            <Card>
              <SectionTitle icon={<Clapperboard size={15} />}>片头 / 片尾</SectionTitle>
              <div className="grid grid-cols-2 gap-3">
                <Slot label="片头" clip={intro} onPick={async (p) => setIntro(await probeClip(p))} onClear={() => setIntro(undefined)} onChange={setIntro} imageSeconds={params.imageSeconds} />
                <Slot label="片尾" clip={outro} onPick={async (p) => setOutro(await probeClip(p))} onClear={() => setOutro(undefined)} onChange={setOutro} imageSeconds={params.imageSeconds} />
              </div>
            </Card>
            <Card className="space-y-4">
              <div>
                <SectionTitle icon={<Music size={15} />}>BGM <span className="text-xs font-normal text-zinc-500">多首按版本轮换</span></SectionTitle>
                <div className="space-y-1.5">
                  {bgms.map((b) => (
                    <div key={b} className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-3 py-1.5 text-xs">
                      <Music size={12} className="shrink-0 text-brand" /><span className="truncate">{baseName(b)}</span>
                      <button className="ml-auto text-zinc-500 hover:text-red-400" onClick={() => setBgms((x) => x.filter((y) => y !== b))}><X size={13} /></button>
                    </div>
                  ))}
                  <DropZone kind="audio" onFiles={(p) => setBgms((b) => [...b, ...p.filter((x) => !b.includes(x))])} className="py-2 text-center text-xs text-zinc-400">+ 添加音乐</DropZone>
                </div>
              </div>
            </Card>
          </div>

          <Card hover={false} className="space-y-3">
            <SectionTitle icon={<Subtitles size={15} />} extra={hasSubs && !multiSubs && <Button variant="quiet" size="sm" className="hover:!text-danger" onClick={clearSubs}><Trash2 size={13} />清空字幕</Button>}>
              字幕 <span className="min-w-0 truncate text-xs font-normal text-sub">导入 SRT / ASS，或 AI 识别后逐条修改文字与时间</span>
            </SectionTitle>
            {speech.unconfigured && <SpeechNotice />}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" disabled={asrBusy || !asrTargets.length || speech.unconfigured} onClick={asrClips}
                title={asrTargets.length ? '逐个识别有音轨的片段，字幕跟随片段顺序' : '没有带音轨的片段'}>
                {asrBusy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}AI 识别字幕 · 逐个片段
                {speech.cloud && asrTargets.length > 0 && <span className="font-normal text-sub">（约 {asrCredits} 积分）</span>}
              </Button>
              <DropZone kind="video" multiple={false} onFiles={(p) => !asrBusy && !speech.unconfigured && asrFile(p[0])} title="选择要识别的视频 / 音频"
                className={clsx('!rounded-full px-3.5 py-2 text-xs font-semibold text-ink-2', (asrBusy || speech.unconfigured) && 'pointer-events-none opacity-45')}>
                <span className="flex items-center gap-1.5"><Mic size={14} />AI 识别 · 指定文件</span>
              </DropZone>
              <DropZone kind="subtitle" multiple={false} onFiles={(p) => importSubtitle(p[0])} className="!rounded-full px-3.5 py-2 text-xs font-semibold text-ink-2">
                <span className="flex items-center gap-1.5"><Plus size={14} />导入 SRT / ASS</span>
              </DropZone>
              {hasSubs && !multiSubs && subSource !== 'file' && <Button variant="quiet" className="ml-auto" onClick={exportSrt}><Download size={14} />导出 SRT</Button>}
            </div>
            {multiVo && (
              <Notice tone="info" className="!text-[11px]">
                {multiSubs
                  ? `每个版本不同文案：每个版本使用自己那条配音生成的字幕（${multiMix.voiceovers.filter((o) => o.cues?.length).length} / ${scriptCount} 条已就绪），下方导入 / 识别的字幕不参与导出；按片段字幕在此模式下不可用。`
                  : '每个版本不同文案：按片段字幕在此模式下不可用；已关闭「每条用自己的配音文案生成字幕」，导出使用下方的整片字幕。'}
              </Notice>
            )}
            {!multiVo && clipCuesOn && !!trackCues?.length && (
              <Segmented value={subSource === 'file' ? 'track' : subSource} onChange={setSubSource}
                options={[{ value: 'clips', label: '按片段字幕（跟随混剪顺序）' }, { value: 'track', label: <span className="max-w-[260px] truncate">整片字幕 · {trackLabel}</span> }]} />
            )}
            {subSource === 'file' && subtitles && (
              <div className="flex items-center gap-2 rounded-xl bg-fill px-3 py-2 text-xs">
                <Subtitles size={13} className="shrink-0 text-accent" /><span className="min-w-0 truncate font-medium text-ink-2">{baseName(subtitles)}</span>
                <span className="shrink-0 text-sub">ASS 字幕原样使用，不支持在此编辑</span>
                <IconButton size={24} title="移除" className="ml-auto hover:!text-danger" onClick={() => { setSubtitles(undefined); setSubSource('track') }}><X size={13} /></IconButton>
              </div>
            )}
            {subSource === 'track' && trackCues && (
              <div className="rounded-[18px] p-2" style={{ boxShadow: 'inset 0 0 0 1px var(--line)' }}>
                <div className="mb-2 flex items-center gap-2 px-1 text-[11px] text-sub">
                  <Chip tone="accent" className="max-w-[50%]"><span className="truncate">{trackLabel}</span></Chip>
                  <span className="truncate">{trackCues.length} 条 · 时间相对正片开头（片头之后）</span>
                </div>
                <CueList cues={trackCues} onChange={setTrackCues} />
              </div>
            )}
            {subSource === 'clips' && !multiVo && (clipCuesOn || asrBusy) && (
              <div className="space-y-2">
                {valid.filter((c) => c.cues || c.asr).map((c) => (
                  <div key={c.id} className="rounded-[18px] p-2" style={{ boxShadow: 'inset 0 0 0 1px var(--line)' }}>
                    <div className="mb-2 flex min-w-0 items-center gap-2 px-1 text-[11px] text-sub">
                      <Chip tone="mid" className="shrink-0 tabular-nums">片段 {valid.indexOf(c) + 1}</Chip><span className="min-w-0 truncate text-ink-2">{baseName(c.path)}</span>
                      {c.asr === 'busy' && <Loader2 size={12} className="shrink-0 animate-spin text-accent" />}
                      {c.asr === 'error' && <Chip tone="bad" className="shrink-0">识别失败</Chip>}
                      {c.cues && <span className="ml-auto shrink-0">{c.cues.length} 条 · 素材内时间</span>}
                    </div>
                    {c.cues && <CueList cues={c.cues} onChange={(cues) => updClip(c.id, { cues })} />}
                  </div>
                ))}
              </div>
            )}
            {!hasSubs && !asrBusy && !multiVo && <p className="rounded-xl bg-fill px-3 py-2.5 text-[11px] leading-5 text-sub">还没有字幕。AI 识别会把每个片段的字幕挂在片段上，打乱顺序混剪时字幕跟着片段走。</p>}
            {subMsg && <p className="select-text break-all px-1 text-[11px] text-sub-2">{subMsg}</p>}
          </Card>

          <Card hover={false}>
            <SectionTitle icon={<Mic size={15} />}>AI 配音 <span className="min-w-0 truncate text-xs font-normal text-sub">文案转语音，替换原声或与 BGM 混音</span></SectionTitle>
            <VoiceoverPanel speech={speech} vo={vo} onChange={setVo} available={useVo && params.fitVoice ? 0 : Math.max(0, total - introDur)} onSubtitles={onVoiceSubs} scripts={scripts}
              copyRefs={valid.map((c) => ({ name: baseName(c.path), text: c.cues?.map((x) => x.text).join(' ') }))} />
          </Card>
        </>}
        {stepNo === 3 && <Card hover={false}><EmptyState size="card" title="在左侧选好成片样式" desc="输出比例、画面适配和字幕样式都在左侧；选好后点「批量导出」" action={<Button variant="quiet" size="sm" onClick={() => setStep('4')}>下一步：批量导出</Button>} /></Card>}
        {stepNo === 4 && <>
          <AnimatePresence>
            {results.length > 0 && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
                <Card>
                  <SectionTitle icon={<Play size={15} />} extra={<button className="text-xs text-zinc-500 hover:text-zinc-300" onClick={() => setResults([])}>清空列表</button>}>导出结果</SectionTitle>
                  <div className={clsx('grid gap-4', params.ratio === '16:9' ? 'grid-cols-2' : 'grid-cols-4')}>
                    {results.map((r) => (
                      <motion.div layout key={r.path} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="group overflow-hidden rounded-xl border border-line bg-fill">
                        <button className="relative block w-full" onClick={() => setPreview(r.path)}>
                          {r.cover ? <img src={mediaUrl(r.cover)} className="aspect-[9/12] w-full object-cover" /> : <div className="grid aspect-[9/12] place-items-center text-zinc-600"><Film /></div>}
                          <span className="absolute inset-0 grid place-items-center bg-fill opacity-0 transition group-hover:opacity-100"><Play className="text-ink" /></span>
                          <span className="absolute bottom-2 right-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] tabular-nums">{fmtDur(r.duration)}</span>
                        </button>
                        <div className="space-y-1.5 p-2.5">
                          <p className="truncate text-xs" title={r.path}>{baseName(r.path)}</p>
                          <div className="flex flex-wrap gap-1 text-[10px] text-zinc-400">
                            <span className="rounded bg-fg/[0.05] px-1.5 py-0.5">顺序 {r.order.map((n) => n + 1).join('-')}</span>
                            {r.script && <span className="rounded bg-accent/15 px-1.5 py-0.5 text-accent">文案 {r.script}</span>}
                            {r.style && <span className="rounded bg-brand/15 px-1.5 py-0.5 text-violet-300">{styles.find((s) => s.id === r.style)?.name ?? r.style}</span>}
                            {r.bgm && <span className="max-w-[100px] truncate rounded bg-brand-2/10 px-1.5 py-0.5 text-cyan-300">♪ {baseName(r.bgm)}</span>}
                          </div>
                          <button className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-ink" onClick={() => window.toolbox.files.showInFolder(r.path)}><FolderOpen size={12} />在文件夹中显示</button>
                        </div>
                      </motion.div>
                    ))}
                  </div>
                </Card>
              </motion.div>
            )}
          </AnimatePresence>
        {results.length === 0 && <Card hover={false}><EmptyState size="card" mascot={busy ? 'work' : 'idle'} title={busy ? '正在混剪…' : '设好版本数，点开始批量混剪'} desc="导出的版本会出现在这里" /></Card>}
        </>}
      </div>} />
      <AnimatePresence>{preview && <VideoModal src={preview} onClose={() => setPreview(null)} />}</AnimatePresence>
    </>
  )
}

/** 手动添加的片段（条目少，保留拖动排序）；回调按 id / path 传，配合 memo 只重渲染变化的行 */
const ClipRow = memo(function ClipRow({ clip, index, onChange, onRemove, onPreview, imageSeconds }: { clip: Clip; index: number; onChange: (c: Clip) => void; onRemove: (id: string) => void; onPreview: (path: string) => void; imageSeconds: number }) {
  const ctl = useDragControls()
  const i = clip.info
  return (
    <Reorder.Item value={clip} dragListener={false} dragControls={ctl} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
      className="flex items-center gap-3 rounded-xl border border-line bg-white/[0.03] p-2 pr-3" whileDrag={{ scale: 1.01, boxShadow: '0 8px 30px -8px rgba(139,92,246,.5)' }}>
      <button onPointerDown={(e) => ctl.start(e)} className="cursor-grab touch-none text-zinc-600 hover:text-zinc-300 active:cursor-grabbing"><GripVertical size={16} /></button>
      <span className="w-5 text-center text-xs tabular-nums text-zinc-500">{index + 1}</span>
      <button onClick={() => onPreview(clip.path)} className="relative h-14 w-20 shrink-0 overflow-hidden rounded-lg bg-black">
        {!clip.error && <Thumb clip={clip} className="h-full w-full" />}
        {i?.isImage && <ImageIcon size={12} className="absolute left-1 top-1 text-white/80" />}
      </button>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm" title={clip.path}>{baseName(clip.path)}</p>
        {clip.error ? <p className="text-xs text-red-400">{clip.error}</p> : (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-[11px] tabular-nums text-zinc-500">{!i ? '读取中…' : <>{i.isImage ? '图片' : fmtDur(i.duration)} · {i.width}×{i.height}</>}{i && !i.isImage && !i.hasAudio && <span className="ml-1 text-amber-400/80">无音轨</span>}</span>
            <TrimInputs clip={clip} onChange={onChange} imageSeconds={imageSeconds} />
            {clip.cues && <Chip tone="accent"><Subtitles size={10} />字幕 {clip.cues.length} 条</Chip>}
          </div>
        )}
      </div>
      <button onClick={() => onRemove(clip.id)} className="text-zinc-500 transition hover:text-red-400"><Trash2 size={15} /></button>
    </Reorder.Item>
  )
})

function Slot({ label, clip, onPick, onClear, onChange, imageSeconds }: { label: string; clip?: Clip; onPick: (p: string) => void; onClear: () => void; onChange: (c: Clip) => void; imageSeconds: number }) {
  if (!clip) return <DropZone kind="video" multiple={false} onFiles={(p) => onPick(p[0])} className="grid h-28 place-items-center text-xs text-zinc-400">+ {label}（视频/图片）</DropZone>
  return (
    <div className="relative overflow-hidden rounded-xl border border-line">
      {!clip.error && <Thumb clip={clip} className="h-28 w-full" />}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-2">
        <p className="truncate text-[11px]">{label} · {baseName(clip.path)}</p>
        {clip.error ? <p className="text-[10px] text-red-400">{clip.error}</p> : <TrimInputs clip={clip} onChange={onChange} imageSeconds={imageSeconds} />}
      </div>
      <button onClick={onClear} className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1 text-zinc-300 hover:text-red-400"><X size={12} /></button>
    </div>
  )
}
