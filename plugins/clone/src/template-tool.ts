/**
 * clone.template 工具：读 L1 产物生成 template.json；已有 template.json（可能被老板手改过）时只校验并沿用，force 才重生成（旧的备份为 template.bak.json）。
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { PluginContext } from '@toolbox/plugin-sdk'
import type { Structure } from '@toolbox/plugin-analyze'
import { templateFromAnalysis, templateFromFormat } from './generate'
import { TEMPLATE_FILE, loadTemplate, marksForScript, validateTemplate, type Template } from './template'
import type { Analysis, Timeline } from './types'

export interface TemplateInput {
  /** analyze.video / clone.read 用的 taskId */
  taskId?: string
  /** 或任务目录（含 structure.json / analysis.json / timeline.json） */
  dir?: string
  /** 覆盖读片判断的格式；不给 taskId / dir 时按这个格式出默认模板 */
  format?: string
  /** 忽略已有 template.json 重新生成（旧的备份为 template.bak.json） */
  force?: boolean
}

export interface TemplateResult {
  path: string
  /** 沿用了已有的 template.json（没重新生成） */
  reused: boolean
  summary: {
    format: string
    slots: { id: string; name: string; chars: [number, number] }[]
    marks: ReturnType<typeof marksForScript>
    events: number
    estimateMs: number
  }
  warnings: string[]
}

/** clone.template 遇到快速粗读（analysis.meta.depth === 'quick'）的读片结果：不自动重读（重读要审批、可能扣费），给出下一步 */
export class QuickReadError extends Error {
  constructor(task: string) {
    super(`读片结果是快速粗读（depth: quick），只够「看个大概」，不能用来复刻（没有分段细读和画面读字，timeline 往往 0 个事件）。请先用 clone.read 传 taskId: "${task}"、depth: "full"、force: true 完整读片，再跑 clone.template`)
  }
}

async function readDepth(dir: string): Promise<string | undefined> {
  try {
    const a = JSON.parse(await readFile(join(dir, 'analysis.json'), 'utf8')) as Partial<Analysis>
    return a?.meta?.depth
  } catch {
    return undefined
  }
}

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')

function summarize(t: Template, path: string, reused: boolean, warnings: string[]): TemplateResult {
  return {
    path, reused,
    summary: {
      format: t.format.id,
      slots: t.slots.map((x) => ({ id: x.id, name: x.name, chars: x.chars })),
      marks: marksForScript(t),
      events: t.events.length,
      estimateMs: t.slots.reduce((n, x) => n + (x.estimateMs ?? 0), 0),
    },
    warnings: [...new Set(warnings)],
  }
}

export async function runTemplate(i: TemplateInput, ctx: PluginContext): Promise<TemplateResult> {
  const id = safeId(i?.taskId)
  const dirIn = typeof i?.dir === 'string' && i.dir.trim() ? resolve(i.dir.trim()) : ''
  if (!id && !dirIn) {
    const f = String(i?.format ?? '').trim()
    if (!f) throw new Error('请提供 taskId（先 analyze.video + clone.read），或只给 format 出一份格式库默认模板')
    const t = templateFromFormat(f)
    const out = join(ctx.dataDir, 'clone', 'templates', `${t.format.id}.json`)
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, JSON.stringify(t, null, 2), 'utf8')
    return summarize(t, out, false, ['还没读片：这是格式库的默认模板，槽位字数按常见爆款估'])
  }
  const dir = id ? join(ctx.dataDir, 'assets', id) : dirIn
  const out = join(dir, TEMPLATE_FILE)
  // 复刻一律要完整读片：快速粗读不做分段细读 / 读字，timeline 往往一个事件都没有
  const depth = await readDepth(dir)
  if (depth === 'quick') throw new QuickReadError(id || basename(dir))

  if (existsSync(out) && !i?.force) {
    const r = validateTemplate(await readFile(out, 'utf8'))
    if (r.errors.length) throw new Error(`已有的 ${TEMPLATE_FILE} 校验不过（手改后请按提示修，或传 force: true 重新生成）：${r.errors.slice(0, 6).join('；')}`)
    if (!r.template.events.length) throw new Error(`已有的 ${TEMPLATE_FILE} 没有任何事件（0 个），出片只会有字幕没有动效：请传 force: true 按完整读片结果重新生成，或在 events 里补上事件`)
    return summarize(r.template, out, true, ['沿用已有的 template.json（可能已手改）；要按读片结果重新生成请传 force: true', ...r.notes])
  }

  const read = async <T>(name: string, hint: string): Promise<T> => {
    try {
      return JSON.parse(await readFile(join(dir, name), 'utf8')) as T
    } catch {
      throw new Error(`找不到 ${basename(dir)}/${name}：${hint}`)
    }
  }
  const structure = await read<Structure>('structure.json', '请先用 analyze.video 拆片')
  const analysis = await read<Analysis>('analysis.json', '请先用 clone.read 读片')
  const timeline = await read<Timeline>('timeline.json', '请先用 clone.read 读片')
  const { template, warnings } = templateFromAnalysis({
    structure, analysis, timeline, ...(i?.format ? { formatId: String(i.format) } : {}),
    files: { structure: 'structure.json', analysis: 'analysis.json', timeline: 'timeline.json' },
  })
  loadTemplate(template) // 自检：生成的模板必须能直接跑
  if (existsSync(out)) await copyFile(out, join(dir, 'template.bak.json'))
  await writeFile(out, JSON.stringify(template, null, 2), 'utf8')
  ctx.progress(`clone-template-${id || basename(dir)}`, 1, `模板：${template.slots.length} 个槽位 · ${template.marks.length} 个标记 · ${template.events.length} 个事件`)
  return summarize(template, out, false, warnings)
}
