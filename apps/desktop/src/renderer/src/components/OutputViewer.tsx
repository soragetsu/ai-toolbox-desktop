import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { FolderOpen, ExternalLink, X, TriangleAlert, FileText } from 'lucide-react'
import type { OutputRef } from '@toolbox/office'
import { EASE } from '../lib/motion'
import { MEDIA_FAIL_HINT, OTHER_HINT, extOf, outputPreviewKind, type OutputPreviewKind } from '../lib/output-preview'

/**
 * 产出预览（对话任务卡 / 执行栏 / 办公室成果墙共用）：
 * - .json：内置只读预览，格式化缩进 + 滚动时按需多渲（长文件不卡）
 * - .md / 文本：内置只读预览（标题 / 段落 / 列表 / 表格，手写解析，不引第三方库），仍可「用默认应用打开」
 * - 图片 / 视频：窗内 <img>/<video>，加载失败给可见提示（kind=file 但后缀是图片 / 视频的同样按图片 / 视频）
 * - 其它文件：开窗说明暂不支持窗内预览，并给「用默认应用打开 / 在文件夹中显示」
 * 按钮一律走现有的 files:openPath / files:showInFolder / files:readText。
 */

export { extOf, outputPreviewKind, type OutputPreviewKind }

/** 拆片报告：优先「…报告.md」，其次任意 Markdown 产出 */
export function findReportOutput(outputs: OutputRef[]): OutputRef | undefined {
  const md = outputs.filter((o) => {
    const kind = outputPreviewKind(o)
    return kind === 'markdown' || (kind === 'text' && /报告/.test(o.name) && !extOf(o.ref))
  })
  return md.find((o) => /报告/.test(o.name)) ?? md[0]
}

export const openInFolder = (o: OutputRef) => { if (o.ref) void window.toolbox.files.showInFolder(o.ref) }
export const openWithSystem = (o: OutputRef) => { if (o.ref) void window.toolbox.files.openPath(o.ref) }
/** 图片 / 视频取址：产出可能在项目文件夹（不在素材库），统一走 toolbox-media */
export const outputSrc = (p: string) => (/^(data:|blob:|https?:)/.test(p) ? p : window.toolbox.files.mediaUrl(p))

/** 关键产出（拆片报告）的显眼入口：有报告才渲染，点开走同一个内置预览 */
export function ReportButton({ outputs, className }: { outputs: OutputRef[]; className?: string }) {
  const report = findReportOutput(outputs)
  const [open, setOpen] = useState(false)
  if (!report) return null
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="view-report" title={`查看 ${report.name}`}
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] bg-[var(--ink)] px-2.5 text-[12px] font-medium text-[var(--bg-app)] transition hover:opacity-90 ${className ?? ''}`}>
        <FileText size={13} />查看报告
      </button>
      <OutputViewer output={open ? report : null} onClose={() => setOpen(false)} />
    </>
  )
}

const KIND_TXT: Record<OutputPreviewKind, string> = { json: 'JSON', markdown: 'Markdown', text: '文本', image: '图片', video: '视频', other: '文件' }
const LONG = 400

export function OutputViewer({ output, onClose }: { output: OutputRef | null; onClose(): void }) {
  const kind = output ? outputPreviewKind(output) : null
  const [text, setText] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState('')
  const [shown, setShown] = useState(LONG)
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setText(null); setError(''); setTruncated(false); setShown(LONG)
    if (!output) return
    if (!output.ref) { setText(output.preview ?? ''); return }
    if (kind !== 'json' && kind !== 'markdown' && kind !== 'text') return
    let live = true
    void window.toolbox.files.readText(output.ref)
      .then((r) => { if (!live) return; setText(r.text); setTruncated(r.truncated) })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [output?.id, kind, output?.ref, output?.preview])

  useEffect(() => {
    if (!output) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [output, onClose])

  const pretty = useMemo(() => {
    if (kind !== 'json' || text == null) return null
    try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text }
  }, [kind, text])

  if (!output) return null
  if ((kind === 'image' || kind === 'video') && output.ref) {
    return <MediaViewer output={output} kind={kind} onClose={onClose} />
  }

  const lines = pretty?.split('\n') ?? []
  const more = lines.length > shown
  const onScroll = () => {
    const el = body.current
    if (!el || !more) return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) setShown((n) => Math.min(lines.length, n + 600))
  }

  return createPortal(
    <motion.div key="output-viewer" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6 backdrop-blur-sm" data-testid="output-viewer"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.16, ease: EASE }} onClick={onClose}>
      <motion.div initial={{ opacity: 0, y: 8, scale: 0.99 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.18, ease: EASE }}
        className="flex h-[min(640px,calc(100vh-96px))] w-[min(780px,calc(100vw-72px))] flex-col overflow-hidden rounded-[var(--r-xl)] bg-[var(--bg-card)] shadow-[var(--shadow-window)]"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex min-h-[52px] items-center gap-2.5 border-b border-[var(--divider)] px-5 py-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold text-ink" title={output.name}>{output.name}</div>
            <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-[var(--ink-3)]">
              <span className="rounded-full bg-[var(--bg-sunken)] px-1.5 py-px">{KIND_TXT[kind!]}</span>
              {output.ref && <span className="truncate" title={output.ref}>{output.ref}</span>}
              {truncated && <span className="shrink-0 text-[var(--ink-4)]">（内容较大，只显示前 512KB）</span>}
            </div>
          </div>
          <button onClick={onClose} aria-label="关闭" className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink"><X size={16} /></button>
        </div>
        <div ref={body} onScroll={onScroll} className="min-h-0 flex-1 overflow-auto px-5 py-4" data-testid="output-viewer-body">
          {kind === 'other' && !error
            ? <div className="flex items-start gap-2 rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3 text-[12.5px] leading-relaxed text-[var(--ink-2)]" data-testid="output-unsupported"><TriangleAlert size={15} className="mt-px shrink-0 text-[var(--dot-wait)]" /><span>{OTHER_HINT}</span></div>
            : error
            ? <div className="flex items-start gap-2 rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3 text-[12.5px] leading-relaxed text-[var(--ink-2)]"><TriangleAlert size={15} className="mt-px shrink-0 text-[var(--dot-wait)]" /><span>读不出这个文件：{error}<br />可以点下面的「用默认应用打开」，或「在文件夹中显示」。</span></div>
            : text == null
              ? <div className="py-10 text-center text-[12.5px] text-[var(--ink-3)]">读取中…</div>
              : kind === 'json'
                ? <pre className="select-text whitespace-pre font-mono text-[12px] leading-[1.6] text-[var(--ink-2)]">{lines.slice(0, shown).join('\n')}{more ? '\n…' : ''}</pre>
                : kind === 'markdown'
                  ? <SimpleMarkdown text={text} />
                  : <pre className="select-text whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.7] text-[var(--ink-2)]">{text}</pre>}
          {more && <button onClick={() => setShown((n) => Math.min(lines.length, n + 600))} className="mt-3 h-8 rounded-[9px] bg-[var(--bg-sunken)] px-3 text-[12px] text-[var(--ink-2)] transition hover:bg-[var(--bg-hover)]">继续显示（{shown} / {lines.length} 行）</button>}
        </div>
        <div className="flex min-h-[56px] flex-wrap items-center gap-2 border-t border-[var(--divider)] bg-[var(--bg-sunken)] px-5 py-2.5">
          {output.ref && <button onClick={() => openWithSystem(output)} className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-[var(--ink)] px-3 text-[12px] font-medium text-[var(--bg-app)] transition hover:opacity-90" data-testid="output-open-system"><ExternalLink size={13} />用默认应用打开</button>}
          {output.ref && <button onClick={() => openInFolder(output)} className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-[var(--bg-card)] px-3 text-[12px] font-medium text-ink shadow-[var(--shadow-item)] transition hover:bg-[var(--bg-hover)]" data-testid="output-reveal"><FolderOpen size={13} />在文件夹中显示</button>}
          {!output.ref && <span className="text-[12px] text-[var(--ink-3)]">这条产出没有保存成本机文件（只有文字摘要）。</span>}
        </div>
      </motion.div>
    </motion.div>,
    document.body,
  )
}

/** 图片 / 视频窗内预览：加载失败给可见提示（不再空白） */
function MediaViewer({ output, kind, onClose }: { output: OutputRef; kind: 'image' | 'video'; onClose(): void }) {
  const [failed, setFailed] = useState(false)
  const ref = output.ref!
  useEffect(() => setFailed(false), [ref])
  const src = outputSrc(ref)
  return createPortal(
    <motion.div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-xl" data-testid="output-viewer" data-kind={kind}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.16, ease: EASE }} onClick={onClose}>
      <div className="flex max-h-full w-[min(900px,calc(100vw-72px))] flex-col gap-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 text-[13px] text-white">
          <span className="min-w-0 flex-1 truncate" title={output.name}>{output.name}</span>
          <button onClick={onClose} aria-label="关闭" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/15 text-white hover:bg-white/25"><X size={16} /></button>
        </div>
        {failed
          ? <div className="flex items-start gap-2 rounded-[var(--r-md)] bg-[var(--bg-card)] p-4 text-[12.5px] leading-relaxed text-[var(--ink-2)]" data-testid="output-media-error"><TriangleAlert size={15} className="mt-px shrink-0 text-[var(--dot-wait)]" /><span>{MEDIA_FAIL_HINT}<br /><span className="break-all text-[var(--ink-3)]">{ref}</span></span></div>
          : kind === 'video'
            ? <video key={src} src={src} controls autoPlay onError={() => setFailed(true)} className="max-h-[calc(100vh-200px)] w-full rounded-[18px] bg-black" />
            : <img key={src} src={src} alt={output.name} onError={() => setFailed(true)} className="max-h-[calc(100vh-200px)] w-full rounded-[18px] object-contain" />}
        <div className="flex flex-wrap gap-2">
          <button onClick={() => openWithSystem(output)} className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-[var(--ink)] px-3 text-[12px] font-medium text-[var(--bg-app)] hover:opacity-90" data-testid="output-open-system"><ExternalLink size={13} />用默认应用打开</button>
          <button onClick={() => openInFolder(output)} className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-[var(--bg-card)] px-3 text-[12px] font-medium text-ink hover:bg-[var(--bg-hover)]" data-testid="output-reveal"><FolderOpen size={13} />在文件夹中显示</button>
        </div>
      </div>
    </motion.div>,
    document.body,
  )
}

// ───── 简单 Markdown（标题 / 段落 / 列表 / 引用 / 表格 / 代码，无第三方依赖） ─────

function SimpleMarkdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseBlocks(text.replace(/\r\n/g, '\n').split('\n')), [text])
  return <div className="select-text space-y-2.5 text-[13px] leading-[1.75] text-[var(--ink-2)]" data-testid="output-markdown">{blocks}</div>
}

function parseBlocks(lines: string[]): ReactNode[] {
  const out: ReactNode[] = []
  let i = 0
  let k = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const fence = line.match(/^\s*(```+|~~~+)/)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++])
      i++
      out.push(<pre key={k++} className="overflow-x-auto rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3 font-mono text-[11.5px] leading-[1.6] text-[var(--ink-2)]"><code>{body.join('\n')}</code></pre>)
      continue
    }
    // 表格：| a | b | + | --- | --- |
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '')) {
      const rows: string[][] = []
      const cells = (s: string) => s.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
      const head = cells(line)
      i += 2
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]))
      out.push(
        <div key={k++} className="overflow-x-auto rounded-[var(--r-md)] border border-[var(--divider)]">
          <table className="w-full border-collapse text-[12px] leading-[1.6]">
            <thead><tr>{head.map((c, j) => <th key={j} className="whitespace-nowrap border-b border-[var(--divider)] bg-[var(--bg-sunken)] px-2.5 py-1.5 text-left font-medium text-ink">{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri} className="border-b border-[var(--divider)] last:border-0">{r.map((c, ci) => <td key={ci} className="px-2.5 py-1.5 align-top text-[var(--ink-2)]">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      )
      continue
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) {
      const lv = h[1].length
      const cls = lv === 1 ? 'text-[16px] font-semibold text-ink pt-1' : lv === 2 ? 'text-[14px] font-semibold text-ink pt-1' : 'text-[13px] font-semibold text-ink'
      out.push(<div key={k++} className={cls}>{inline(h[2])}</div>)
      i++
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={k++} className="border-[var(--divider)]" />); i++; continue }
    if (/^\s*>/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      out.push(<blockquote key={k++} className="border-l-2 border-[var(--ink-4)] pl-3 text-[var(--ink-3)]">{body.map((b, j) => <p key={j} className={j ? 'mt-1' : ''}>{inline(b)}</p>)}</blockquote>)
      continue
    }
    const listRe = /^\s*([-*+]|\d+[.)])\s+(.*)$/
    if (listRe.test(line)) {
      const ordered = /^\s*\d/.test(line)
      const items: string[] = []
      while (i < lines.length && listRe.test(lines[i])) items.push(lines[i++].match(listRe)![2])
      const Tag = ordered ? 'ol' : 'ul'
      out.push(<Tag key={k++} className={`${ordered ? 'list-decimal' : 'list-disc'} space-y-1 pl-5 marker:text-[var(--ink-4)]`}>{items.map((t, j) => <li key={j}>{inline(t)}</li>)}</Tag>)
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>|\||([-*+]|\d+[.)])\s)/.test(lines[i])) para.push(lines[i++])
    if (!para.length) para.push(lines[i++])
    out.push(<p key={k++}>{para.map((l, j) => <span key={j}>{j > 0 && <br />}{inline(l)}</span>)}</p>)
  }
  return out
}

const INLINE = /(!\[[^\]]*\]\([^)]*\))|(\[[^\]]*\]\([^)]*\))|(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(https?:\/\/[^\s)）]+)/g

/** 行内：图片占位 / 链接文字 / 行内代码 / 粗体 / 裸链接（不发起跳转，避免弹窗） */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let k = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(text.slice(last, m.index!))
    const s = m[0]
    if (m[1]) {
      const alt = /!\[([^\]]*)\]/.exec(s)?.[1] ?? ''
      out.push(<span key={k++} className="rounded bg-[var(--bg-sunken)] px-1 py-px text-[11px] text-[var(--ink-3)]">［图］{alt}</span>)
    } else if (m[2]) {
      out.push(<span key={k++} className="text-[var(--ink)] underline decoration-[var(--ink-4)] underline-offset-2">{m[2].replace(/^\[([^\]]*)\].*$/, '$1')}</span>)
    } else if (m[3]) {
      out.push(<code key={k++} className="rounded bg-[var(--bg-sunken)] px-1 py-px font-mono text-[11.5px] text-[var(--ink)]">{s.slice(1, -1)}</code>)
    } else if (m[4]) {
      out.push(<strong key={k++} className="font-semibold text-ink">{s.slice(2, -2)}</strong>)
    } else if (m[5]) {
      out.push(<span key={k++} className="break-all text-[var(--ink-3)] underline decoration-[var(--ink-4)] underline-offset-2">{s}</span>)
    }
    last = m.index! + s.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
