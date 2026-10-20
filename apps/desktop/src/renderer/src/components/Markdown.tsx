import { Fragment, type ReactNode } from 'react'

/**
 * 轻量 Markdown 渲染（无依赖、不使用 innerHTML）：
 * 标题、段落、粗体、斜体、行内代码、代码块、有序 / 无序列表、引用、分割线、链接。
 * 对流式输出中途截断的语法（如未闭合的 ``` ）也能安全渲染。
 */
export function Markdown({ text }: { text: string }) {
  return <div className="md space-y-2 break-words text-sm leading-relaxed">{renderBlocks(text)}</div>
}

function renderBlocks(src: string): ReactNode[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n')
  const out: ReactNode[] = []
  let i = 0
  let k = 0
  while (i < lines.length) {
    const line = lines[i]
    // 代码块
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w+-]*)/)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++])
      i++
      out.push(
        <pre key={k++} className="overflow-x-auto rounded-lg border border-line bg-black/40 p-3 font-mono text-xs text-zinc-200">
          {fence[2] && <div className="mb-1 text-[10px] uppercase tracking-wider text-zinc-500">{fence[2]}</div>}
          <code>{body.join('\n')}</code>
        </pre>,
      )
      continue
    }
    if (!line.trim()) { i++; continue }
    const h = line.match(/^(#{1,4})\s+(.*)$/)
    if (h) {
      const size = ['text-base', 'text-[15px]', 'text-sm', 'text-sm'][h[1].length - 1]
      out.push(<div key={k++} className={`${size} pt-1 font-semibold text-white`}>{inline(h[2])}</div>)
      i++
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push(<hr key={k++} className="border-line" />)
      i++
      continue
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      out.push(<blockquote key={k++} className="border-l-2 border-brand/60 pl-3 text-zinc-400">{renderBlocks(body.join('\n'))}</blockquote>)
      continue
    }
    const listRe = /^\s*([-*+]|\d+[.)])\s+(.*)$/
    if (listRe.test(line)) {
      const ordered = /^\s*\d/.test(line)
      const items: string[] = []
      while (i < lines.length && listRe.test(lines[i])) {
        items.push(lines[i].match(listRe)![2])
        i++
        // 列表项的续行
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !listRe.test(lines[i])) items[items.length - 1] += '\n' + lines[i++].trim()
      }
      const Tag = ordered ? 'ol' : 'ul'
      out.push(
        <Tag key={k++} className={`${ordered ? 'list-decimal' : 'list-disc'} space-y-1 pl-5 marker:text-zinc-500`}>
          {items.map((t, j) => <li key={j}>{inline(t)}</li>)}
        </Tag>,
      )
      continue
    }
    // 段落：连续非空、非块级行
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,4}\s|>|([-*+]|\d+[.)])\s)/.test(lines[i])) para.push(lines[i++])
    if (!para.length) para.push(lines[i++])
    out.push(<p key={k++}>{para.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l)}</Fragment>)}</p>)
  }
  return out
}

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))|(https?:\/\/[^\s)）]+)/g

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let k = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(text.slice(last, m.index))
    const s = m[0]
    if (m[1]) out.push(<code key={k++} className="rounded bg-white/10 px-1 py-0.5 font-mono text-[12px] text-brand-2">{s.slice(1, -1)}</code>)
    else if (m[2]) out.push(<strong key={k++} className="font-semibold text-white">{inline(s.slice(2, -2))}</strong>)
    else if (m[3]) out.push(<em key={k++}>{inline(s.slice(1, -1))}</em>)
    else if (m[4]) {
      const [, label, href] = s.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/)!
      out.push(<Link key={k++} href={href}>{label}</Link>)
    } else if (m[5]) out.push(<Link key={k++} href={s}>{s}</Link>)
    last = m.index! + s.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function Link({ href, children }: { href: string; children: ReactNode }) {
  const safe = /^https?:\/\//.test(href)
  return safe
    ? <a href={href} target="_blank" rel="noreferrer" className="text-brand-2 underline decoration-brand-2/40 underline-offset-2 hover:decoration-brand-2">{children}</a>
    : <span className="text-brand-2">{children}</span>
}
