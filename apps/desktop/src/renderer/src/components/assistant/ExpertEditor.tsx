import { useEffect, useState } from 'react'
import { ChevronLeft, Sparkles, X } from 'lucide-react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { EASE } from '../../lib/motion'
import { EXPERT_GLYPHS, EXPERT_LIMITS, EXPERT_PALETTE, EXPERT_TOOL_IDS } from '@toolbox/agent/src/experts'
import { Avatar } from './Avatar'
import type { Expert } from './types'

const TOOL_LABEL: Record<(typeof EXPERT_TOOL_IDS)[number], string> = { image: '生图 / 生视频', editor: '剪辑 / 字幕 / 配音', service: '客服回复', leads: '获客' }
const L = EXPERT_LIMITS
const splitList = (s: string) => s.split(/[\n,，、]+/).map((x) => x.trim()).filter(Boolean)

/**
 * 自建角色编辑器：盖在大厅主区上。draft 没有 id 时为新建（复制内置专家时也没有 id）。
 * 校验以主进程为准，这里只做长度提示；保存失败把主进程的错误原样显示。
 */
export function ExpertEditor({ draft, onCancel, onSaved }: { draft: Partial<Expert>; onCancel(): void; onSaved(e: Expert): void }) {
  const [f, setF] = useState(() => ({
    id: draft.id,
    name: draft.name ?? '',
    role: draft.role ?? '',
    color: draft.color ?? EXPERT_PALETTE[0][0],
    color2: draft.color2 ?? EXPERT_PALETTE[0][1],
    glyph: draft.glyph && EXPERT_GLYPHS.includes(draft.glyph) ? draft.glyph : EXPERT_GLYPHS[EXPERT_GLYPHS.length - 1],
    avatar: draft.avatar,
    prompt: draft.prompt ?? '',
    greeting: draft.greeting ?? '',
    suggestions: (draft.suggestions ?? []).join('\n'),
    keywords: (draft.keywords ?? []).join('、'),
    tools: draft.tools ?? [],
  }))
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)
  const [painting, setPainting] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onCancel() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  const preview: Expert = { ...f, name: f.name || '新角色', suggestions: [], keywords: [], greeting: '', builtin: false, id: f.id ?? 'draft' }

  async function save() {
    setSaving(true); setErr('')
    try {
      const saved = await window.toolbox.agent.saveExpert({
        ...f, suggestions: splitList(f.suggestions).slice(0, L.suggestions), keywords: splitList(f.keywords).slice(0, L.keywords),
      })
      onSaved(saved)
    } catch (e: any) {
      setErr(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally { setSaving(false) }
  }

  // 用生图工具画头像（按当前生图设置扣积分或走本地）
  async function paint() {
    setPainting(true); setErr('')
    try {
      const prompt = `扁平插画风格的圆形头像，${f.role || '助手'}，${f.name ? `名字叫${f.name}，` : ''}简洁，主色 ${f.color}，纯色背景，无文字`
      const res = await window.toolbox.tools.invoke('image.generate', { prompt, width: 512, height: 512, ratio: '1:1', count: 1 })
      const p = (res?.images as string[] | undefined)?.[0]
      if (!p) throw new Error('没有生成图片，请稍后再试')
      set('avatar', p)
    } catch (e: any) {
      setErr(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally { setPainting(false) }
  }

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.3, ease: EASE }}
      data-testid="expert-editor" className="absolute inset-0 z-30 grid grid-rows-[auto_minmax(0,1fr)_auto] bg-[rgb(var(--c-canvas))]">
      <div className="flex items-center gap-3 border-b border-line px-[18px] py-3.5">
        <button title="返回" aria-label="返回" onClick={onCancel} className="grid h-[34px] w-[34px] place-items-center rounded-full text-sub transition hover:bg-fg/[0.07] hover:text-ink"><ChevronLeft size={18} /></button>
        <b className="text-[15px] text-ink">{f.id ? '编辑角色' : '新角色'}</b>
        <span className="text-[12px] text-sub">偏好提示词只影响这位角色的说话方式和工作习惯，扣费和对外操作的确认规则不会被改变</span>
      </div>

      <div className="min-h-0 overflow-y-auto overscroll-contain">
        <div className="mx-auto grid max-w-[720px] gap-5 px-[22px] py-5">
          <div className="flex items-center gap-4">
            <Avatar expert={preview} size={64} />
            <div className="grid flex-1 grid-cols-2 gap-3">
              <Field htmlFor="xp-name" label="名字" hint={`${f.name.length}/${L.name}`}>
                <input id="xp-name" className="field" maxLength={L.name} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="如：小文" />
              </Field>
              <Field htmlFor="xp-role" label="角色" hint={`${f.role.length}/${L.role}`}>
                <input id="xp-role" className="field" maxLength={L.role} value={f.role} onChange={(e) => set('role', e.target.value)} placeholder="如：文案策划" />
              </Field>
            </div>
          </div>

          <Field label="头像颜色">
            <div className="flex flex-wrap gap-2">
              {EXPERT_PALETTE.map(([a, b]) => (
                <button key={a} aria-label={`颜色 ${a}`} onClick={() => setF((x) => ({ ...x, color: a, color2: b }))}
                  className={clsx('h-8 w-8 rounded-full transition', f.color === a ? 'ring-2 ring-ink ring-offset-2 ring-offset-[rgb(var(--c-canvas))]' : 'hover:scale-105')}
                  style={{ background: `linear-gradient(135deg, ${a}, ${b})` }} />
              ))}
            </div>
          </Field>

          <Field label="头像图形">
            <div className="flex flex-wrap items-center gap-2">
              {EXPERT_GLYPHS.map((g, i) => (
                <button key={i} aria-label={`图形 ${i + 1}`} onClick={() => setF((x) => ({ ...x, glyph: g, avatar: undefined }))}
                  className={clsx('rounded-full transition', !f.avatar && f.glyph === g ? 'ring-2 ring-ink ring-offset-2 ring-offset-[rgb(var(--c-canvas))]' : 'opacity-80 hover:opacity-100')}>
                  <Avatar expert={{ ...preview, glyph: g, avatar: undefined }} size={32} />
                </button>
              ))}
              <button onClick={() => void paint()} disabled={painting} className="pill !h-8 !px-3 !text-[12.5px]">
                <Sparkles size={13} />{painting ? '生成中…' : '用 AI 生成头像'}
              </button>
              {f.avatar && <button onClick={() => set('avatar', undefined)} className="pill pill-quiet !h-8 !px-2.5 !text-[12px]"><X size={12} />去掉图片</button>}
            </div>
            <span className="text-[11.5px] text-faint">AI 生成头像按当前生图设置计费（云端会扣积分）</span>
          </Field>

          <Field htmlFor="xp-prompt" label="偏好提示词" hint={`${f.prompt.length}/${L.prompt}`}>
            <textarea id="xp-prompt" className="field min-h-[120px] resize-y leading-relaxed" maxLength={L.prompt} value={f.prompt}
              onChange={(e) => set('prompt', e.target.value)} placeholder="TA 擅长什么、说话风格、工作习惯。例如：擅长短视频口播文案，句子短、有钩子；写之前先问清产品卖点和目标人群。" />
          </Field>

          <Field htmlFor="xp-greeting" label="开场白" hint={`${f.greeting.length}/${L.greeting}`}>
            <input id="xp-greeting" className="field" maxLength={L.greeting} value={f.greeting} onChange={(e) => set('greeting', e.target.value)} placeholder="私聊时 TA 的第一句话，不填自动生成" />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field htmlFor="xp-suggestions" label="推荐问题" hint={`每行一个，最多 ${L.suggestions} 个`}>
              <textarea id="xp-suggestions" className="field min-h-[84px] resize-y" value={f.suggestions} onChange={(e) => set('suggestions', e.target.value)} placeholder={'帮我写 3 条口播文案\n给新品起个名字'} />
            </Field>
            <Field htmlFor="xp-keywords" label="关键词" hint="用逗号或顿号分隔，两字以上">
              <textarea id="xp-keywords" className="field min-h-[84px] resize-y" value={f.keywords} onChange={(e) => set('keywords', e.target.value)} placeholder="文案、口播、标题" />
            </Field>
          </div>

          <Field label="可用工具" hint="不勾选则只能聊天，需要做事时会交给对应专家">
            <div className="flex flex-wrap gap-2">
              {EXPERT_TOOL_IDS.map((t) => {
                const on = f.tools.includes(t)
                return (
                  <button key={t} role="checkbox" aria-checked={on} onClick={() => set('tools', on ? f.tools.filter((x) => x !== t) : [...f.tools, t])}
                    className={clsx('pill !h-8 !px-3 !text-[12.5px]', on ? 'pill-dark' : 'pill-quiet ring-1 ring-inset ring-[var(--line)]')}>{TOOL_LABEL[t]}</button>
                )
              })}
            </div>
          </Field>
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-line px-[22px] py-3">
        {err && <span role="alert" className="text-[12.5px] text-danger">{err}</span>}
        <div className="flex-1" />
        <button onClick={onCancel} className="pill pill-quiet !h-9 !px-4">取消</button>
        <button onClick={() => void save()} disabled={saving} data-testid="expert-save" className="pill pill-dark !h-9 !px-4">{saving ? '保存中…' : '保存'}</button>
      </div>
    </motion.div>
  )
}

function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={htmlFor} className="flex items-baseline gap-2 text-[12.5px] font-semibold text-ink">{label}{hint && <span className="text-[11.5px] font-normal text-faint">{hint}</span>}</label>
      {children}
    </div>
  )
}
