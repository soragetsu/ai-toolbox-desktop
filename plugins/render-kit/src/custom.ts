/**
 * 自定义层（docs/AGENT-DRIVEN-CREATION.md §3）：智能体在任务工作区里写一个目录（layer.json + main.js [+ style.css / index.html / assets/]），
 * main.js 定义 window.__frame(f, ctx)，render-kit 在独立离屏窗口里按帧 seek 截图，编成一条透明层再按 z 叠进成片。
 *
 * 这里是 Node 侧：路径围栏（复用 plugin-sdk 的 outsideWorkspace / workspaceTampered）、读目录（拒绝链接 / 硬链接 / 越界）、
 * 清单校验、体积上限、静态 lint、结构化报告。页面运行时见 custom-page.ts，渲染见 custom-render.ts。
 */
import { assertCustomLayerEnabled } from './custom-gate'
import { lintCustomScript, prelintReport } from './custom-prelint'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { outsideWorkspace, workspaceTampered } from '@toolbox/plugin-sdk'

export const CUSTOM_KIND = 'render-kit.custom'

/** 全部由宿主强制执行（§3.3） */
export const CUSTOM_LIMITS = {
  /** js + css + html 合计 */
  sourceBytes: 200 * 1024,
  assetBytes: 4 * 1024 * 1024,
  assetsTotalBytes: 20 * 1024 * 1024,
  assetFiles: 64,
  maxFrames: 900,
  /** 一次渲染（一段复刻）最多几个自定义层 */
  maxLayers: 6,
  paramsBytes: 8 * 1024,
  frameMs: 2000,
  setupMs: 5000,
  domNodes: 5000,
  /** 整层渲染预算：帧数 × 0.5 秒，至少 60 秒 */
  perFrameBudgetMs: 500,
  minBudgetMs: 60_000,
  /** 预览一次最多几帧 */
  previewFrames: 12,
  /** 确定性自检（两遍）总预算：首 / 中 / 尾三帧总会比；其余抽样帧超出预算就不再加 */
  checkBudgetMs: 30_000,
  /** canvas 单边 / 面积上限（静态检查 + 页面运行时 + 宿主内存看门狗） */
  canvasSide: 8192,
  canvasPixels: 4096 * 4096,
  /** 渲染进程内存上限（working set，宿主每 500ms 查一次，超了直接杀进程） */
  rendererMemoryMB: 1536,
  /** 同时存在的自定义层离屏窗口上限 */
  maxWindows: 3,
} as const

/** 自定义层实例 id：只允许 [A-Za-z0-9_-]，1–40 个字符（会拼进渲染目录名），且不能是 Windows 保留设备名 */
export const CUSTOM_ID_RE = /^[\w-]{1,40}$/
const WIN_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)$/i
export const validCustomId = (id: unknown): id is string => typeof id === 'string' && CUSTOM_ID_RE.test(id) && !WIN_RESERVED.test(id)

/** target 必须严格在 parent 里面（resolve 之后比较；不认 ..、其他盘符、UNC） */
export function assertInside(target: string, parent: string, what = '路径'): string {
  const p = resolve(parent)
  const t = resolve(target)
  const rel = relative(p, t)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || /^[\\/]{2}/.test(t)) throw new Error(`${what}不在预期目录里，拒绝读写`)
  return t
}

/** parent 下以实例 id 命名的子目录：id 不合法或解析后越界都抛错（在任何 rm / 写入之前调用） */
export function customChildPath(parent: string, id: unknown, prefix = ''): string {
  if (!validCustomId(id)) throw new Error(`自定义层 id「${String(id).slice(0, 60)}」不合法：只能用字母、数字、_、-（1–40 个字符）`)
  const t = assertInside(join(parent, `${prefix}${id}`), parent, `自定义层 ${id} 的目录`)
  if (relative(resolve(parent), t).includes(sep)) throw new Error(`自定义层 ${id} 的目录不在预期目录里`)
  return t
}

/** 递归删除前的围栏：必须在 parent 里，且自身不是链接 / junction（链接只能删链接本身，这里直接拒绝） */
export async function safeRmDir(target: string, parent: string): Promise<void> {
  const t = assertInside(target, parent, '要清理的目录')
  let st
  try { st = lstatSync(t) } catch (e: any) { if (e?.code === 'ENOENT') return; throw e }
  if (st.isSymbolicLink()) throw new Error('要清理的目录是链接 / junction，拒绝删除')
  const { rm } = await import('node:fs/promises')
  await rm(t, { recursive: true, force: true })
}

/**
 * 给智能体看的报错里去掉本机绝对路径：数据目录 / 工作区等前缀换成占位（<data> / <workspace>），
 * 同时处理 \ 与 /、大小写（Windows）和 file:/// 形式。
 */
export function scrubPaths(text: string, roots: [string | undefined, string][]): string {
  let out = text
  const list = roots.filter((r): r is [string, string] => !!r[0] && r[0].length > 3).sort((a, b) => b[0].length - a[0].length)
  for (const [root, label] of list) {
    const variants = new Set<string>()
    const r = root.replace(/[\\/]+$/, '')
    for (const v of [r, r.replace(/\\/g, '/'), r.replace(/\//g, '\\')]) {
      variants.add(v)
      variants.add(`file:///${v.replace(/\\/g, '/').replace(/^\//, '')}`)
      variants.add(encodeURI(`file:///${v.replace(/\\/g, '/').replace(/^\//, '')}`))
    }
    for (const v of [...variants].sort((a, b) => b.length - a.length)) {
      const re = new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), process.platform === 'win32' ? 'gi' : 'g')
      out = out.replace(re, label)
    }
  }
  return out
}

export function scrubReport(r: CustomReport, roots: [string | undefined, string][]): CustomReport {
  const s = (x: string) => scrubPaths(x, roots)
  return {
    ...r, layer: s(r.layer), message: s(r.message), hint: s(r.hint), ...(r.where ? { where: s(r.where) } : {}),
    ...(r.console ? { console: r.console.map(s) } : {}), ...(r.blocked ? { blocked: r.blocked.map(s) } : {}),
  }
}

/** 工具边界：把任何错误里的本机路径去掉（CustomLayerError 保留结构） */
export function scrubError(e: unknown, roots: [string | undefined, string][]): Error {
  if (e instanceof CustomLayerError) return new CustomLayerError(scrubReport(e.report, roots))
  if (e instanceof Error) {
    try {
      e.message = scrubPaths(e.message, roots)
      if (e.stack) e.stack = scrubPaths(e.stack, roots)
      return e
    } catch {}
  }
  return new Error(scrubPaths(String((e as any)?.message ?? e), roots))
}

const ASSET_EXT = /\.(png|jpe?g|webp|svg|gif)$/i
const SOURCE_FILES = ['main.js', 'style.css', 'index.html'] as const
type SourceName = (typeof SOURCE_FILES)[number]

export interface CustomManifest {
  kind: typeof CUSTOM_KIND
  version: 1
  name?: string
  fps?: number
  durationFrames: number
  params?: Record<string, unknown>
  seekCss?: boolean
  /** false = 关掉出片前的静态预检（跨帧状态 / 时钟 / 随机 / 定时器）；逐帧比对仍会兜底 */
  prelint?: false
}

export interface LoadedCustom {
  /** 智能体写的路径（报告里用这个） */
  label: string
  /** 绝对路径 */
  dir: string
  manifest: CustomManifest
  sources: Partial<Record<SourceName, string>> & { 'main.js': string }
  assets: { name: string; data: Buffer }[]
  /** 源码 + 资源 + 清单的 sha256（params 覆盖另算） */
  hash: string
  warnings: string[]
}

export type CustomStage =
  | 'path' | 'load' | 'lint' | 'setup' | 'setup-timeout' | 'frame' | 'timeout' | 'dom-limit' | 'blank' | 'nondeterministic' | 'budget' | 'blocked' | 'host' | 'memory' | 'crashed'

/** 一帧不一致的证据：像素差异、差异框、两次截图路径，以及「同一窗口连着重渲」的结果（区分累积状态 / 依赖渲染顺序） */
export interface FrameDiffEvidence {
  frame: number
  /** 差异像素比例（0–1）；PNG 无法解码时没有 */
  ratio?: number
  changedPixels?: number
  totalPixels?: number
  maxDelta?: number
  box?: { x: number; y: number; w: number; h: number }
  region?: string
  /** 窗口 A（顺序渲）与窗口 B（新窗口倒序渲）的截图 */
  a: string
  b: string
  /** 窗口 B 里紧接着把这一帧再渲一次：和第一次 B 相同 = 'stable'，不同 = 'changed'（路径见 b2） */
  repeat?: 'stable' | 'changed'
  b2?: string
}

export interface CustomReport {
  layer: string
  stage: CustomStage
  frame?: number
  /** nondeterministic：不一致的帧号 */
  frames?: number[]
  /** nondeterministic：每帧的像素差异与两次截图路径（路径是结果，报错去路径时保留） */
  diffs?: FrameDiffEvidence[]
  message: string
  where?: string
  console?: string[]
  blocked?: string[]
  hint: string
  snapshot?: string
}

export class CustomLayerError extends Error {
  constructor(readonly report: CustomReport) {
    super(reportText(report))
  }
}

const STAGE_LABEL: Record<CustomStage, string> = {
  path: '路径', load: '加载', lint: '静态检查', setup: '__setup', 'setup-timeout': '__setup 超时', frame: '逐帧渲染', timeout: '单帧超时',
  'dom-limit': 'DOM 节点超限', blank: '画面全透明', nondeterministic: '不确定（同一帧两次渲染不一致）', budget: '整层渲染超时', blocked: '请求被拦截', host: '渲染宿主', memory: '内存超限', crashed: '渲染进程退出',
}

/** 一行中文摘要（正式 render.layer / clone.build 抛错时用） */
export function reportText(r: CustomReport): string {
  const at = r.frame !== undefined ? `第 ${r.frame} 帧` : r.frames?.length ? `第 ${r.frames.join('、')} 帧` : ''
  const parts = [`自定义层 ${r.layer} ${STAGE_LABEL[r.stage]}失败${at ? `（${at}）` : ''}：${r.message}`]
  if (r.where) parts.push(`位置 ${r.where}`)
  if (r.blocked?.length) parts.push(`被拦截的请求：${r.blocked.slice(0, 3).join('、')}`)
  parts.push(`建议：${r.hint}`)
  return parts.join('；')
}

const fail = (layer: string, stage: CustomStage, message: string, hint: string, extra: Partial<CustomReport> = {}): never => {
  throw new CustomLayerError({ layer, stage, message, hint, ...extra })
}

/**
 * 解析自定义层目录：必须在本任务工作区里（相对路径按工作区解析），工作区本身不能是链接 / junction，目录本身也不能是链接。
 */
export function resolveCustomDir(dir: unknown, workspace: string | undefined): string {
  const label = typeof dir === 'string' ? dir : String(dir)
  if (typeof dir !== 'string' || !dir.trim()) fail(label, 'path', 'dir 要是自定义层目录的路径（字符串）', '传工作区里的相对路径，如 "motion/price-burst"')
  if (!workspace) fail(label, 'path', '当前调用没有任务工作区', '自定义层只能读本任务工作区里的目录：请在办公室任务里由员工调用（先用写文件工具把 layer.json / main.js 写进工作区）')
  const ws = workspace!
  const tampered = workspaceTampered(ws)
  if (tampered) fail(label, 'path', tampered, '工作区被换成了链接，联系老板检查')
  const why = outsideWorkspace(dir as string, ws)
  if (why) fail(label, 'path', why, '只能用本任务工作区里的目录，写相对路径即可，不要用 .. 或其他盘符')
  const abs = resolve(ws, (dir as string).trim())
  const shown = relative(ws, abs).replace(/\\/g, '/') || '.'
  let st
  try {
    st = lstatSync(abs)
  } catch {
    return fail(label, 'path', `目录不存在：${shown}`, '先用写文件工具在工作区里建好目录和 layer.json / main.js；参考 render.templates 的示例')
  }
  if (st.isSymbolicLink()) fail(label, 'path', '自定义层目录是链接 / junction', '把文件直接写进工作区里的普通目录')
  if (!st.isDirectory()) fail(label, 'path', `${shown} 不是目录`, 'dir 指向自定义层所在的目录，而不是 main.js 文件本身')
  return abs
}

/** 读一个普通文件：拒绝链接、硬链接（可能指向工作区外的内容）、超限 */
function readPlain(label: string, path: string, name: string, max: number): Buffer {
  const st = lstatSync(path)
  if (st.isSymbolicLink()) fail(label, 'load', `${name} 是链接 / junction`, '直接写普通文件，不要建链接')
  if (!st.isFile()) fail(label, 'load', `${name} 不是普通文件`, '检查目录结构（见 render.templates 的契约说明）')
  if (st.nlink > 1) fail(label, 'load', `${name} 是硬链接`, '直接写普通文件，不要建硬链接')
  if (st.size > max) fail(label, 'load', `${name} 太大（${Math.round(st.size / 1024)} KB，上限 ${Math.round(max / 1024)} KB）`, '精简代码 / 压缩图片')
  return readFileSync(path)
}

/**
 * 源码文本必须是 UTF-8（可带 BOM）。智能体用命令行写文件时常见的坑：Windows PowerShell 5.1 的 `>` / Out-File 默认写 UTF-16LE（带 BOM），
 * Set-Content 默认写本地 ANSI（中文系统是 GBK）——这些按 UTF-8 读出来是乱码，之前只会得到「invalid UTF-8 text」或莫名其妙的 lint 报错。
 * 这里认出具体编码，报 load 错误并给出可执行的改法（不自动转码：工作区里的文件本身也要改对，别的读文件工具才读得了）。
 */
export function detectTextEncoding(buf: Buffer): { ok: true } | { ok: false; encoding: string; detail?: string } {
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xfe && buf[2] === 0 && buf[3] === 0) return { ok: false, encoding: 'UTF-32LE（带 BOM）' }
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 0xfe && buf[3] === 0xff) return { ok: false, encoding: 'UTF-32BE（带 BOM）' }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { ok: false, encoding: 'UTF-16LE（带 BOM）' }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { ok: false, encoding: 'UTF-16BE（带 BOM）' }
  // 没有 BOM 的 UTF-16：ASCII 为主的代码里，每两个字节就有一个 0
  const n = Math.min(buf.length, 4096)
  if (n >= 4) {
    let even = 0
    let odd = 0
    for (let i = 0; i < n; i++) if (buf[i] === 0) (i % 2 ? odd++ : even++)
    if (odd > n / 4 && even < n / 50) return { ok: false, encoding: 'UTF-16LE（无 BOM）' }
    if (even > n / 4 && odd < n / 50) return { ok: false, encoding: 'UTF-16BE（无 BOM）' }
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    // 找第一个非法字节的位置（行号），给智能体定位
    let bad = 0
    for (let lo = 0, hi = buf.length; lo < hi;) {
      const mid = (lo + hi) >> 1
      try { new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, mid)); lo = mid + 1; bad = mid } catch { hi = mid }
    }
    const line = buf.subarray(0, bad).toString('latin1').split('\n').length
    return { ok: false, encoding: '不是合法 UTF-8（多半是 GBK / ANSI 本地编码）', detail: `第 ${line} 行附近（第 ${bad} 字节）` }
  }
  return { ok: true }
}

const ENCODING_HINT = '用写文件工具（write / edit）重新写入这个文件——它们写 UTF-8；用命令行写时：PowerShell 5.1 不要用 > / Out-File / 不带参数的 Set-Content（分别写 UTF-16LE 和 GBK），改用 Set-Content -Encoding utf8 或 [IO.File]::WriteAllText(路径, 内容, (New-Object Text.UTF8Encoding $false))；已经写坏的文件可以 Get-Content 读出后用上面的方式按 UTF-8 另存'

/** 按 UTF-8 解码源码 / 清单；别的编码报 load 错误并说明是哪种编码、怎么改 */
export function decodeText(label: string, name: string, buf: Buffer): string {
  const enc = detectTextEncoding(buf)
  if (!enc.ok) fail(label, 'load', `${name} 的编码是 ${enc.encoding}${enc.detail ? `，${enc.detail}` : ''}，不是 UTF-8：请用 UTF-8 保存`, ENCODING_HINT, { where: name })
  return buf.toString('utf8').replace(/^﻿/, '')
}

export function parseManifest(label: string, text: string): CustomManifest {
  let m: any
  try {
    m = JSON.parse(text)
  } catch (e: any) {
    return fail(label, 'load', `layer.json 不是合法 JSON：${String(e?.message ?? e).slice(0, 160)}`, '照 render.templates 里的最小示例写 layer.json')
  }
  const example = '{"kind":"render-kit.custom","version":1,"name":"数字滚动","durationFrames":60,"params":{}}'
  if (!m || typeof m !== 'object' || Array.isArray(m)) fail(label, 'load', 'layer.json 要是对象', `例如 ${example}`)
  if (m.kind !== CUSTOM_KIND) fail(label, 'load', `layer.json 的 kind 要是 "${CUSTOM_KIND}"`, `例如 ${example}`)
  if (m.version !== 1) fail(label, 'load', 'layer.json 的 version 要是 1', `例如 ${example}`)
  if (!Number.isInteger(m.durationFrames) || m.durationFrames < 1 || m.durationFrames > CUSTOM_LIMITS.maxFrames)
    fail(label, 'load', `durationFrames 要是 1–${CUSTOM_LIMITS.maxFrames} 的整数（现在是 ${JSON.stringify(m.durationFrames)}）`, '30 fps 下 30 秒 = 900 帧；层太长就拆成几个')
  if (m.fps !== undefined && !(typeof m.fps === 'number' && m.fps > 0 && m.fps <= 120)) fail(label, 'load', 'fps 要是正数（不写就继承时间线）', '一般不写 fps')
  if (m.params !== undefined && (!m.params || typeof m.params !== 'object' || Array.isArray(m.params))) fail(label, 'load', 'params 要是对象', '例如 "params": {"price": "39.9"}')
  if (m.params && Buffer.byteLength(JSON.stringify(m.params)) > CUSTOM_LIMITS.paramsBytes) fail(label, 'load', `params 超过 ${CUSTOM_LIMITS.paramsBytes / 1024} KB`, '大数据请精简，或拆成几个层')
  if (m.seekCss !== undefined && typeof m.seekCss !== 'boolean') fail(label, 'load', 'seekCss 要是 true / false', '用 CSS @keyframes 时写 "seekCss": true')
  if (m.prelint !== undefined && typeof m.prelint !== 'boolean') fail(label, 'load', 'prelint 要是 true / false', '预检误报时写 "prelint": false；不写就是开')
  if (m.name !== undefined && typeof m.name !== 'string') fail(label, 'load', 'name 要是字符串', '写一个中文短名')
  return { kind: CUSTOM_KIND, version: 1, durationFrames: m.durationFrames, ...(m.name ? { name: String(m.name).slice(0, 40) } : {}), ...(m.fps ? { fps: m.fps } : {}), ...(m.params ? { params: m.params } : {}), ...(m.seekCss ? { seekCss: true } : {}), ...(m.prelint === false ? { prelint: false as const } : {}) }
}

export function checkParams(label: string, params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {}
  if (typeof params !== 'object' || Array.isArray(params)) fail(label, 'load', 'params 覆盖要是对象', '例如 {"price":"49.9"}')
  const text = JSON.stringify(params)
  if (Buffer.byteLength(text) > CUSTOM_LIMITS.paramsBytes) fail(label, 'load', `params 超过 ${CUSTOM_LIMITS.paramsBytes / 1024} KB`, '精简数据')
  return JSON.parse(text)
}

/** 读整个自定义层目录（内容全部读进内存：之后组装页面 / 快照都用这一份，不再回读工作区） */
export function loadCustomDir(abs: string, label: string, opts: { prelint?: boolean } = {}): LoadedCustom {
  const warnings: string[] = []
  const entries = readdirSync(abs, { withFileTypes: true })
  if (!entries.some((e) => e.name === 'layer.json')) fail(label, 'load', '缺少 layer.json', '每个自定义层目录都要有 layer.json（见 render.templates 的最小示例）')
  if (!entries.some((e) => e.name === 'main.js')) fail(label, 'load', '缺少 main.js', 'main.js 里定义 window.__frame = (f, ctx) => { ... }')
  const manifest = parseManifest(label, decodeText(label, 'layer.json', readPlain(label, join(abs, 'layer.json'), 'layer.json', 64 * 1024)))
  const sources: Partial<Record<SourceName, string>> = {}
  let sourceBytes = 0
  const assets: { name: string; data: Buffer }[] = []
  let assetBytes = 0
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === 'layer.json') continue
    if ((SOURCE_FILES as readonly string[]).includes(e.name)) {
      const buf = readPlain(label, join(abs, e.name), e.name, CUSTOM_LIMITS.sourceBytes)
      sourceBytes += buf.length
      sources[e.name as SourceName] = decodeText(label, e.name, buf)
      continue
    }
    if (e.name === 'assets') {
      const st = lstatSync(join(abs, 'assets'))
      if (st.isSymbolicLink() || !st.isDirectory()) fail(label, 'load', 'assets 必须是普通目录', '图片直接放进 assets/，不要建链接')
      for (const a of readdirSync(join(abs, 'assets'), { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
        if (!ASSET_EXT.test(a.name) || !/^[\w.-]{1,80}$/.test(a.name)) fail(label, 'load', `assets/${a.name} 不支持（只能是 png / jpg / webp / svg / gif，文件名用字母数字 - _ .）`, '换成支持的图片格式，子目录不支持')
        const data = readPlain(label, join(abs, 'assets', a.name), `assets/${a.name}`, CUSTOM_LIMITS.assetBytes)
        assetBytes += data.length
        if (assetBytes > CUSTOM_LIMITS.assetsTotalBytes) fail(label, 'load', `图片合计超过 ${CUSTOM_LIMITS.assetsTotalBytes / 1024 / 1024} MB`, '压缩图片或减少张数')
        assets.push({ name: a.name, data })
        if (assets.length > CUSTOM_LIMITS.assetFiles) fail(label, 'load', `图片超过 ${CUSTOM_LIMITS.assetFiles} 张`, '减少图片数量')
      }
      continue
    }
    warnings.push(`${label}/${e.name} 不是自定义层的文件，已忽略（只认 layer.json / main.js / style.css / index.html / assets/）`)
  }
  if (sourceBytes > CUSTOM_LIMITS.sourceBytes) fail(label, 'load', `源码合计 ${Math.round(sourceBytes / 1024)} KB，超过 ${CUSTOM_LIMITS.sourceBytes / 1024} KB`, '精简代码；大段数据放 params')
  const lint = lintCustom(sources as LoadedCustom['sources'])
  if (lint) fail(label, 'lint', lint.message, lint.hint, { where: lint.where })
  if (opts.prelint !== false && manifest.prelint !== false) {
    const issues = lintCustomScript(sources['main.js'] ?? '')
    if (issues.length) { const r = prelintReport(issues); fail(label, 'lint', r.message, r.hint, { where: r.where }) }
  }
  const h = createHash('sha256').update(JSON.stringify(manifest))
  for (const n of SOURCE_FILES) h.update(`\0${n}\0${sources[n] ?? ''}`)
  for (const a of assets) h.update(`\0asset\0${a.name}\0`).update(a.data)
  return { label, dir: abs, manifest, sources: sources as LoadedCustom['sources'], assets, hash: h.digest('hex'), warnings }
}

/** 解析 + 读：工具入口统一走这里 */
export function loadCustomLayer(dir: unknown, workspace: string | undefined, opts: { prelint?: boolean } = {}): LoadedCustom {
  assertCustomLayerEnabled('自定义层不可用')
  return loadCustomDir(resolveCustomDir(dir, workspace), typeof dir === 'string' ? dir.trim() : String(dir), opts)
}

/** 把加载好的层原样写成快照目录（clone.build 的 input/custom/<id>/：之后改工作区不影响这次构建，重跑哈希一致） */
export async function writeCustomSnapshot(c: LoadedCustom, parent: string, id: string): Promise<string> {
  const { mkdir, writeFile } = await import('node:fs/promises')
  const dir = customChildPath(parent, id)
  await safeRmDir(dir, parent)
  await mkdir(c.assets.length ? join(dir, 'assets') : dir, { recursive: true })
  await writeFile(join(dir, 'layer.json'), JSON.stringify(c.manifest, null, 2), 'utf8')
  for (const n of SOURCE_FILES) if (c.sources[n] !== undefined) await writeFile(join(dir, n), c.sources[n]!, 'utf8')
  for (const a of c.assets) await writeFile(assertInside(join(dir, 'assets', a.name), join(dir, 'assets'), `assets/${a.name}`), a.data)
  return dir
}

/** 层的最终 hash：源码 hash + 这次实际用的 params（覆盖后） */
export const customHash = (c: LoadedCustom, params: Record<string, unknown>) => createHash('sha256').update(c.hash).update(JSON.stringify(params)).digest('hex').slice(0, 16)

// ---------- 静态 lint（让错误更早、更好懂；真正挡住的是页面运行时 + CSP + 请求白名单） ----------

const JS_RULES: [RegExp, string, string][] = [
  [/\bMath\.random\s*\(/, '用了 Math.random()', '随机数用 __rk.random(种子) 得到确定的伪随机函数，例如 const rnd = __rk.random(42); rnd()'],
  [/\bDate\.now\s*\(|\bnew\s+Date\s*\(\s*\)|\bDate\s*\(\s*\)/, '读了当前时间（Date）', '画面只能由帧号决定：用 f 或 ctx.t（秒）'],
  [/\bperformance\.now\s*\(/, '用了 performance.now()', '画面只能由帧号决定：用 f 或 ctx.t（秒）'],
  [/\b(setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)\s*\(/, '用了定时器 / requestAnimationFrame', '不要自己驱动动画：在 window.__frame(f, ctx) 里按帧号把画面算出来'],
  [/\b(fetch|XMLHttpRequest|WebSocket|EventSource|importScripts)\b|\bsendBeacon\b/, '用了网络请求', '自定义层不能联网：数据写进 layer.json 的 params，图片放进 assets/'],
  [/\beval\s*\(|\bnew\s+Function\s*\(/, '用了 eval / new Function', '直接写代码，不要动态求值（页面禁止 eval）'],
  [/\bimport\s*\(|^\s*import\s+[\w{*]/m, '用了 import', '不能加载外部模块：所有代码写在 main.js 里'],
  [/\bnew\s+(Shared)?Worker\s*\(/, '用了 Worker', '不能开 Worker：在 __frame 里同步算'],
  [/\bcrypto\s*\.\s*(getRandomValues|randomUUID|subtle)\b/, '用了 crypto 随机数', '随机数用 __rk.random(种子)'],
  [/\b(RTCPeerConnection|webkitRTCPeerConnection|RTCDataChannel|WebTransport|WebSocketStream)\b/, '用了 WebRTC / WebTransport', '自定义层不能联网：数据写进 layer.json 的 params'],
  [/\bperformance\s*\.\s*(timeOrigin|timing|getEntries\w*|mark|measure)\b|\bPerformanceObserver\b/, '读了性能计时（performance）', '画面只能由帧号决定：用 f 或 ctx.t（秒）'],
  [/<\s*(iframe|frame|frameset|object|embed|portal|fencedframe)\b|\bcreateElement(NS)?\s*\([^)]*['"`](iframe|frame|frameset|object|embed|portal|fencedframe|script|link|meta|base)['"`]/i, '创建了 iframe / object / embed / script 等元素', '自定义层不能嵌套页面或加载外部资源：只用普通 DOM / SVG / canvas'],
  [/\bdocument\s*\.\s*(write|writeln|execCommand)\s*\(|\bdesignMode\b|\b(setHTMLUnsafe|parseHTMLUnsafe)\b/, '用了 document.write / execCommand / setHTMLUnsafe', '用 DOM 方法或 innerHTML 改 #stage'],
]
const HTML_RULES: [RegExp, string, string][] = [
  [/<script\b/i, 'index.html 里有 <script>', '脚本都写在 main.js 里（index.html 只放 DOM 结构）'],
  [/<(iframe|frame|frameset|object|embed|portal|fencedframe|link|base|meta)\b/i, 'index.html 里有 iframe / object / embed / link / base / meta', '只用普通 DOM / SVG；样式写进 style.css'],
  [/\b(src|href|xlink:href|action|poster|srcset)\s*=\s*["']?\s*(https?:|\/\/|file:|ftp:|[a-z]:|\\\\)/i, 'index.html 引用了外部地址', '图片放进 assets/，用相对路径 assets/xxx.png'],
  [/\b(src|href|xlink:href|poster|srcset)\s*=\s*["']?\s*(?!assets\/|data:image\/|#)[^\s"'>]/i, 'index.html 引用了本层 assets/ 之外的地址', '图片放进本层 assets/，用相对路径 assets/xxx.png（不要用 ../）'],
  [/\son[a-z]+\s*=/i, 'index.html 里有 onxxx= 事件属性', '不需要交互；脚本写在 main.js 里'],
]
const CSS_RULES: [RegExp, string, string][] = [
  [/@import\b/i, 'style.css 里有 @import', '样式全部写在 style.css 里'],
  [/url\(\s*["']?\s*(https?:|\/\/|file:|[a-z]:|\\\\)/i, 'style.css 引用了外部地址', '图片放进 assets/，用 url(assets/xxx.png)'],
  [/url\(\s*["']?\s*(?!assets\/|data:image\/|#)[^\s"')]/i, 'style.css 引用了本层 assets/ 之外的地址', '图片放进本层 assets/，用 url(assets/xxx.png)（不要用 ../）'],
  [/@font-face\b/i, 'style.css 里自定义了字体', '字体只能用内置得意黑（font-family: var(--rk-font)）'],
]

/** 去掉注释（行号不变），免得注释里的示例代码误报 */
function stripComments(code: string, css = false): string {
  const keepLines = (m: string) => m.replace(/[^\n]/g, ' ')
  let out = code.replace(/\/\*[\s\S]*?\*\//g, keepLines)
  if (!css) out = out.replace(/(^|[^:\\'"`])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length))
  return out.replace(/<!--[\s\S]*?-->/g, keepLines)
}

function lineOf(text: string, re: RegExp): number {
  const m = re.exec(text)
  return m ? text.slice(0, m.index).split('\n').length : 0
}

export function lintCustom(s: Partial<Record<SourceName, string>>): { message: string; hint: string; where: string } | undefined {
  const sets: [SourceName, [RegExp, string, string][], boolean][] = [['main.js', JS_RULES, false], ['index.html', HTML_RULES, false], ['style.css', CSS_RULES, true]]
  for (const [name, rules, css] of sets) {
    const src = s[name]
    if (!src) continue
    const code = stripComments(src, css)
    for (const [re, message, hint] of rules) if (re.test(code)) return { message, hint, where: `${name}:${lineOf(code, re)}` }
  }
  // canvas 尺寸：写死的数字超过上限直接拦（运行时还有一道）
  const side = CUSTOM_LIMITS.canvasSide
  const big = (code: string, re: RegExp) => { for (const m of code.matchAll(re)) if (m.slice(1).some((x) => x !== undefined && /^\d+$/.test(x) && Number(x) > side)) return m[0]; return undefined }
  const canvasHint = `canvas 单边最多 ${side}、面积最多 ${CUSTOM_LIMITS.canvasPixels} 像素：按 ctx.width / ctx.height 设尺寸`
  if (s['main.js']) {
    const code = stripComments(s['main.js'])
    const hit = big(code, /\.(?:width|height)\s*=\s*(\d+)/g) ?? big(code, /new\s+OffscreenCanvas\s*\(\s*(\d+)\s*,\s*(\d+)/g)
    if (hit) return { message: `canvas 尺寸太大（${hit.slice(0, 60)}）`, hint: canvasHint, where: `main.js:${lineOf(code, new RegExp(hit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))}` }
  }
  if (s['index.html']) {
    const code = stripComments(s['index.html'])
    const hit = [...code.matchAll(/<canvas\b[^>]*>/gi)].some((t) => big(t[0], /\b(?:width|height)\s*=\s*["']?(\d+)/gi))
    if (hit) return { message: 'index.html 里的 canvas 尺寸太大', hint: canvasHint, where: `index.html:${lineOf(code, /<canvas\b/i)}` }
  }
  if (s['main.js'] !== undefined && !/__frame/.test(s['main.js'])) return { message: 'main.js 没有定义 window.__frame', hint: '写 window.__frame = (f, ctx) => { /* 按帧号 f 改 DOM / SVG / canvas */ }', where: 'main.js:1' }
  return undefined
}
