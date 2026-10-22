import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { Check, Copy, Loader2, Plus, Sparkles } from 'lucide-react'
import { COPY_STYLES, CONTEXT_LIMIT, type CopyScript, type CopyStyle, type CopywriteResult } from '@toolbox/plugin-editor/src/copywrite'
import { Button, Chip, Notice, inputCls } from './ui'
import { errMsg, Field, fmtDur, Segmented, Toggle } from './media'

/** 剪辑页「AI 写文案」：填产品信息 → 生成多条口播文案 → 选一条（或多条）用于配音 */
export type { CopyScript }
/** 参考素材：片段文件名 + 该片段已识别的字幕 */
export interface CopyRef { name: string; text?: string }

interface Profile { product: string; points: string; audience: string; style: CopyStyle; seconds: number; count: number; extra: string; useRefs: boolean }
const PROFILE_KEY = 'editor.copywrite.profile'
const DEFAULT_PROFILE: Profile = { product: '', points: '', audience: '', style: 'talk', seconds: 30, count: 3, extra: '', useRefs: false }
const loadProfile = (): Profile => { try { return { ...DEFAULT_PROFILE, ...JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '{}') } } catch { return DEFAULT_PROFILE } }

/** 参考素材拼成文本，截断到 2000 字 */
export const buildCopyContext = (refs: CopyRef[]) =>
  refs.map((r) => (r.text?.trim() ? `${r.name}：${r.text.trim()}` : r.name)).join('\n').slice(0, CONTEXT_LIMIT)

const SECONDS = [15, 30, 60]

/**
 * 「AI 写文案」面板。传 onPick 为单选（「用这条」）；传 onPickMany 为多选模式（勾选后「使用选中的 N 条」），供每版本不同文案使用。
 */
export function CopywritePanel({ refs = [], onPick, onPickMany, className }: {
  refs?: CopyRef[]; onPick?: (s: CopyScript) => void; onPickMany?: (s: CopyScript[]) => void; className?: string
}) {
  const [p, setP] = useState(loadProfile)
  const [scripts, setScripts] = useState<CopyScript[]>([])
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(-1)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const set = (x: Partial<Profile>) => setP((o) => ({ ...o, ...x }))
  useEffect(() => { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)) } catch {} }, [p])

  const refCues = refs.filter((r) => r.text?.trim()).length
  async function generate(more = false) {
    setBusy(true); setErr('')
    try {
      // 「再来几条」：带上已有标题，避免重复
      const avoid = more && scripts.length ? `换不同的角度和开头，不要与这些重复：${scripts.map((s) => s.title).join('；')}` : ''
      const r: CopywriteResult = await window.toolbox.tools.invoke('editor.copywrite', {
        product: p.product,
        sellingPoints: p.points.split('\n'),
        audience: p.audience || undefined,
        style: p.style,
        seconds: p.seconds,
        count: p.count,
        extra: [p.extra, avoid].filter(Boolean).join('\n') || undefined,
        context: p.useRefs && refs.length ? buildCopyContext(refs) : undefined,
      })
      setScripts((o) => (more ? [...o, ...r.scripts] : r.scripts))
      if (!more) setPicked(new Set())
      setModel(r.model)
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  async function copy(s: CopyScript, i: number) {
    try { await navigator.clipboard.writeText(s.text); setCopied(i); setTimeout(() => setCopied(-1), 1500) } catch {}
  }
  const toggle = (i: number) => setPicked((o) => { const n = new Set(o); if (n.has(i)) n.delete(i); else n.add(i); return n })

  return (
    <div className={clsx('space-y-3', className)}>
      <Field label="产品 / 服务">
        <input className={clsx(inputCls, '!py-2 !text-xs')} value={p.product} onChange={(e) => set({ product: e.target.value })} placeholder="例如：冻干速溶咖啡（20 条装）" />
      </Field>
      <Field label="卖点" hint="每行一个">
        <textarea className={clsx(inputCls, '!h-auto resize-none !py-2 !text-xs leading-5')} rows={3} value={p.points} onChange={(e) => set({ points: e.target.value })} placeholder={'三秒速溶，冷水也能冲\n一杯不到两块钱'} />
      </Field>
      <Field label="目标人群">
        <input className={clsx(inputCls, '!py-2 !text-xs')} value={p.audience} onChange={(e) => set({ audience: e.target.value })} placeholder="例如：上班族、学生党" />
      </Field>
      <Field label="风格">
        <Segmented value={p.style} onChange={(style) => set({ style })} options={(Object.keys(COPY_STYLES) as CopyStyle[]).map((k) => ({ value: k, label: COPY_STYLES[k].name }))} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="目标时长">
          <Segmented value={String(p.seconds)} onChange={(v) => set({ seconds: +v })} options={SECONDS.map((s) => ({ value: String(s), label: `${s} 秒` }))} />
        </Field>
        <Field label="条数">
          <Segmented value={String(p.count)} onChange={(v) => set({ count: +v })} options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n }))} />
        </Field>
      </div>
      <Field label="补充要求">
        <input className={clsx(inputCls, '!py-2 !text-xs')} value={p.extra} onChange={(e) => set({ extra: e.target.value })} placeholder="例如：提到双十一满减，语气活泼一点" />
      </Field>
      {refs.length > 0 && (
        <Toggle checked={p.useRefs} onChange={(useRefs) => set({ useRefs })}
          label={<span>参考素材 <span className="text-[11px] text-sub">{refs.length} 个片段{refCues ? ` · ${refCues} 个有字幕` : ''}，文案贴合画面</span></span>} />
      )}
      <Button className="w-full" variant={scripts.length ? 'ghost' : 'primary'} disabled={!p.product.trim() || busy} onClick={() => generate()}>
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}{busy ? '生成中…' : scripts.length ? '重新生成' : '生成文案'}
      </Button>
      {err && <Notice tone="error"><span className="select-text break-all">{err}</span></Notice>}

      {scripts.length > 0 && (
        <div className="space-y-2">
          {scripts.map((s, i) => (
            <div key={i} className={clsx('space-y-2 rounded-[16px] bg-fill p-3 transition-shadow', picked.has(i) && 'shadow-[0_0_0_2px_rgb(var(--c-accent))]')}>
              <div className="flex items-center gap-2">
                {onPickMany && (
                  <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} className="h-4 w-4 shrink-0 accent-[rgb(var(--c-accent))]" />
                )}
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{s.title}</span>
                <Chip tone={s.tooLong ? 'warn' : 'mid'} className="shrink-0 tabular-nums">{s.chars} 字 · 约 {fmtDur(s.estSeconds)}{s.tooLong ? ' · 偏长' : ''}</Chip>
              </div>
              <div className="select-text space-y-1 text-xs leading-5 text-ink-2">
                {s.hook && <p><span className="mr-1.5 text-[10px] font-semibold text-accent">钩子</span>{s.hook}</p>}
                {s.body && <p><span className="mr-1.5 text-[10px] font-semibold text-sub">正文</span>{s.body}</p>}
                {s.cta && <p><span className="mr-1.5 text-[10px] font-semibold text-sub">结尾</span>{s.cta}</p>}
              </div>
              <div className="flex justify-end gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => copy(s, i)}>{copied === i ? <Check size={13} /> : <Copy size={13} />}{copied === i ? '已复制' : '复制'}</Button>
                {onPick && <Button size="sm" onClick={() => onPick(s)}>用这条</Button>}
              </div>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" disabled={busy || !p.product.trim()} onClick={() => generate(true)}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}再来几条
            </Button>
            {model && <span className="min-w-0 truncate text-[11px] text-sub">模型：{model}</span>}
            {onPickMany && (
              <Button size="sm" className="ml-auto" disabled={!picked.size} onClick={() => onPickMany([...picked].sort((a, b) => a - b).map((i) => scripts[i]))}>
                使用选中的 {picked.size} 条
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
