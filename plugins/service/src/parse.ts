import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { DocType } from './kb'

export const SUPPORTED_EXT = ['txt', 'md', 'markdown', 'docx', 'pdf'] as const
const MAX_BYTES = 50 * 1024 * 1024

export interface ParsedDoc { title: string; text: string; type: DocType; source: string }

/** 解码文本文件：去 BOM，UTF-8 解码失败时按 GBK（Windows 记事本常见）重试 */
export function decodeText(buf: Uint8Array): string {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) buf = buf.subarray(3)
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2))
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2))
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch {}
  try { return new TextDecoder('gbk').decode(buf) } catch { return new TextDecoder('utf-8').decode(buf) }
}

/** Markdown 转纯文本：保留文字，去掉标记，表格转成「a | b」行 */
export function stripMarkdown(md: string): string {
  return md
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, '')
    .replace(/^\|(.*)\|\s*$/gm, (_m, row: string) => row.split('|').map((c) => c.trim()).join(' | '))
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_\n]+)[*_](?=[^*\w]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*(-{3,}|\*{3,})\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 解析资料文件为纯文本：txt / md / docx（mammoth）/ pdf（unpdf） */
export async function parseFile(path: string): Promise<ParsedDoc> {
  const ext = extname(path).slice(1).toLowerCase()
  const title = basename(path, extname(path))
  if (!(SUPPORTED_EXT as readonly string[]).includes(ext)) throw new Error(`暂不支持 .${ext || '无扩展名'} 文件，请使用 ${SUPPORTED_EXT.join(' / ')}`)
  const st = await stat(path).catch(() => null)
  if (!st?.isFile()) throw new Error(`找不到文件：${path}`)
  if (st.size > MAX_BYTES) throw new Error(`文件过大（${(st.size / 1048576).toFixed(1)}MB），请拆分后导入`)
  const buf = await readFile(path)
  let text: string
  let type: DocType
  if (ext === 'txt') { text = decodeText(buf); type = 'txt' }
  else if (ext === 'md' || ext === 'markdown') { text = stripMarkdown(decodeText(buf)); type = 'md' }
  else if (ext === 'docx') {
    const mammoth: any = await import('mammoth')
    const res = await (mammoth.default ?? mammoth).extractRawText({ buffer: buf }).catch((e: unknown) => {
      throw new Error(`Word 文档解析失败（仅支持 .docx，旧版 .doc 请另存为 .docx）：${(e as Error)?.message ?? e}`)
    })
    text = String(res.value ?? '')
    type = 'docx'
  } else {
    const { getDocumentProxy, extractText } = await import('unpdf')
    try {
      const pdf = await getDocumentProxy(new Uint8Array(buf), { verbosity: 0 } as any)
      const res = await extractText(pdf, { mergePages: false })
      text = (res.text as string[]).map((p) => p.trim()).filter(Boolean).join('\n\n')
    } catch (e) {
      throw new Error(`PDF 解析失败：${(e as Error)?.message ?? e}`)
    }
    type = 'pdf'
    if (!text.trim()) throw new Error(`「${title}」没有可提取的文字：可能是扫描件（请先 OCR），或使用了未嵌入的中文字体（请用 Word / WPS 重新导出 PDF，或直接导入 .docx）`)
    if (looksGarbled(text)) throw new Error(`「${title}」使用了未嵌入的中文字体，无法正确提取文字，请用 Word / WPS 重新导出为 PDF（嵌入字体）或直接导入 .docx`)
  }
  text = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim()
  if (!text) throw new Error(`「${title}」内容为空`)
  return { title, text, type, source: path }
}

/** 未嵌入字体的 CJK PDF 在缺少 CMap 时会被提取成同一个字符的重复，检测这种情况 */
export function looksGarbled(text: string): boolean {
  const chars = [...text.replace(/\s+/g, '')]
  if (chars.length < 8) return false
  const freq = new Map<string, number>()
  for (const ch of chars) freq.set(ch, (freq.get(ch) ?? 0) + 1)
  const top = Math.max(...freq.values())
  return top / chars.length > 0.6 || (freq.size <= 3 && chars.length > 20)
}
