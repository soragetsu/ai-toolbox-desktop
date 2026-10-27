/**
 * 自定义层（docs/AGENT-DRIVEN-CREATION.md §3）：智能体在任务工作区里写一个目录（layer.json + main.js [+ style.css / index.html / assets/]），
 * main.js 定义 window.__frame(f, ctx)，render-kit 在独立离屏窗口里按帧 seek 截图，编成一条透明层再按 z 叠进成片。
 *
 * 这里是 Node 侧：路径围栏（复用 plugin-sdk 的 outsideWorkspace / workspaceTampered）、读目录（拒绝链接 / 硬链接 / 越界）、
 * 清单校验、体积上限、静态 lint、结构化报告。页面运行时见 custom-page.ts，渲染见 custom-render.ts。
 */
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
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
} as const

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
  | 'path' | 'load' | 'lint' | 'setup' | 'setup-timeout' | 'frame' | 'timeout' | 'dom-limit' | 'blank' | 'nondeterministic' | 'budget' | 'blocked' | 'host'

export interface CustomReport {
  layer: string
  stage: CustomStage
  frame?: number
  /** nondeterministic：不一致的帧号 */
  frames?: number[]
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
  'dom-limit': 'DOM 节点超限', blank: '画面全透明', nondeterministic: '不确定（同一帧两次渲染不一致）', budget: '整层渲染超时', blocked: '请求被拦截', host: '渲染宿主',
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
  if (why) fail(label, 'path', why, `只能用本任务工作区（${ws}）里的目录，写相对路径即可，不要用 .. 或其他盘符`)
  const abs = resolve(ws, (dir as string).trim())
  let st
  try {
    st = lstatSync(abs)
  } catch {
    return fail(label, 'path', `目录不存在：${abs}`, '先用写文件工具在工作区里建好目录和 layer.json / main.js；参考 render.templates 的示例')
  }
  if (st.isSymbolicLink()) fail(label, 'path', '自定义层目录是链接 / junction', '把文件直接写进工作区里的普通目录')
  if (!st.isDirectory()) fail(label, 'path', `${abs} 不是目录`, 'dir 指向自定义层所在的目录，而不是 main.js 文件本身')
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
  if (m.name !== undefined && typeof m.name !== 'string') fail(label, 'load', 'name 要是字符串', '写一个中文短名')
  return { kind: CUSTOM_KIND, version: 1, durationFrames: m.durationFrames, ...(m.name ? { name: String(m.name).slice(0, 40) } : {}), ...(m.fps ? { fps: m.fps } : {}), ...(m.params ? { params: m.params } : {}), ...(m.seekCss ? { seekCss: true } : {}) }
}

export function checkParams(label: string, params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {}
  if (typeof params !== 'object' || Array.isArray(params)) fail(label, 'load', 'params 覆盖要是对象', '例如 {"price":"49.9"}')
  const text = JSON.stringify(params)
  if (Buffer.byteLength(text) > CUSTOM_LIMITS.paramsBytes) fail(label, 'load', `params 超过 ${CUSTOM_LIMITS.paramsBytes / 1024} KB`, '精简数据')
  return JSON.parse(text)
}

/** 读整个自定义层目录（内容全部读进内存：之后组装页面 / 快照都用这一份，不再回读工作区） */
export function loadCustomDir(abs: string, label: string): LoadedCustom {
  const warnings: string[] = []
  const entries = readdirSync(abs, { withFileTypes: true })
  if (!entries.some((e) => e.name === 'layer.json')) fail(label, 'load', '缺少 layer.json', '每个自定义层目录都要有 layer.json（见 render.templates 的最小示例）')
  if (!entries.some((e) => e.name === 'main.js')) fail(label, 'load', '缺少 main.js', 'main.js 里定义 window.__frame = (f, ctx) => { ... }')
  const manifest = parseManifest(label, readPlain(label, join(abs, 'layer.json'), 'layer.json', 64 * 1024).toString('utf8'))
  const sources: Partial<Record<SourceName, string>> = {}
  let sourceBytes = 0
  const assets: { name: string; data: Buffer }[] = []
  let assetBytes = 0
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === 'layer.json') continue
    if ((SOURCE_FILES as readonly string[]).includes(e.name)) {
      const buf = readPlain(label, join(abs, e.name), e.name, CUSTOM_LIMITS.sourceBytes)
      sourceBytes += buf.length
      sources[e.name as SourceName] = buf.toString('utf8').replace(/^﻿/, '')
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
  const h = createHash('sha256').update(JSON.stringify(manifest))
  for (const n of SOURCE_FILES) h.update(`\0${n}\0${sources[n] ?? ''}`)
  for (const a of assets) h.update(`\0asset\0${a.name}\0`).update(a.data)
  return { label, dir: abs, manifest, sources: sources as LoadedCustom['sources'], assets, hash: h.digest('hex'), warnings }
}

/** 解析 + 读：工具入口统一走这里 */
export function loadCustomLayer(dir: unknown, workspace: string | undefined): LoadedCustom {
  return loadCustomDir(resolveCustomDir(dir, workspace), typeof dir === 'string' ? dir.trim() : String(dir))
}

/** 把加载好的层原样写成快照目录（clone.build 的 input/custom/<id>/：之后改工作区不影响这次构建，重跑哈希一致） */
export async function writeCustomSnapshot(c: LoadedCustom, dir: string): Promise<void> {
  const { mkdir, rm, writeFile } = await import('node:fs/promises')
  await rm(dir, { recursive: true, force: true })
  await mkdir(c.assets.length ? join(dir, 'assets') : dir, { recursive: true })
  await writeFile(join(dir, 'layer.json'), JSON.stringify(c.manifest, null, 2), 'utf8')
  for (const n of SOURCE_FILES) if (c.sources[n] !== undefined) await writeFile(join(dir, n), c.sources[n]!, 'utf8')
  for (const a of c.assets) await writeFile(join(dir, 'assets', a.name), a.data)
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
]
const HTML_RULES: [RegExp, string, string][] = [
  [/<script\b/i, 'index.html 里有 <script>', '脚本都写在 main.js 里（index.html 只放 DOM 结构）'],
  [/<(iframe|object|embed|link|base)\b/i, 'index.html 里有 iframe / object / embed / link / base', '只用普通 DOM / SVG；样式写进 style.css'],
  [/\b(src|href|xlink:href|action|poster)\s*=\s*["']?\s*(https?:|\/\/|file:|ftp:)/i, 'index.html 引用了外部地址', '图片放进 assets/，用相对路径 assets/xxx.png'],
  [/\son[a-z]+\s*=/i, 'index.html 里有 onxxx= 事件属性', '不需要交互；脚本写在 main.js 里'],
]
const CSS_RULES: [RegExp, string, string][] = [
  [/@import\b/i, 'style.css 里有 @import', '样式全部写在 style.css 里'],
  [/url\(\s*["']?\s*(https?:|\/\/|file:)/i, 'style.css 引用了外部地址', '图片放进 assets/，用 url(assets/xxx.png)'],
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
  if (s['main.js'] !== undefined && !/__frame/.test(s['main.js'])) return { message: 'main.js 没有定义 window.__frame', hint: '写 window.__frame = (f, ctx) => { /* 按帧号 f 改 DOM / SVG / canvas */ }', where: 'main.js:1' }
  return undefined
}
