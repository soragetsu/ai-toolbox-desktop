import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import type { ToolDefinition, ToolPlugin } from '@toolbox/plugin-sdk'
import bundledManifest from '../../resources/components/components.json'

/**
 * 第三方组件（目前只有 Hypit）的探测 / 引导 / 用户确认后安装。设计见 docs/adr/ADR-003-hypit-integration.md §4、
 * docs/TASK-COMPONENT-GATE.md。Hypit 是第三方开源项目，不是我们的引擎；界面与工具描述都要写明「第三方组件」。
 *
 * 红线（改这个文件之前先读一遍，components.test.ts 里有对应用例）：
 * ① 不代下载、不镜像：本文件不出现任何下载 / 解压 / 写二进制的代码路径，不调用 fetch / net；
 *    安装只执行清单里的**官方原话**命令（OFFICIAL_INSTALL_COMMANDS 白名单），字节全部由官方安装器从官方源取。
 *    resources/ 里只有 components/components.json 这份清单，没有 hypit 二进制。
 * ② 命令全文可见 + 用户确认：installOfficial 必须带 confirmToken，token 只由 componentStatuses() 在
 *    installed=false 时下发（一次性、10 分钟过期、绑定组件 id）；界面拿到 token 前先把命令全文与目标目录给用户看，
 *    用户点确认才把 token 传回来。伪造 / 过期 / 已用过的 token 一律拒绝，且不执行任何命令。没有静默安装。
 * ③ 可审计：每次安装把 installedBy、命令、目录、时间、退出码与 stdout/stderr 全量追加到
 *    <组件目录>/install-<id>.log；「复制安装命令」也记一条。
 * ④ 保留其署名：runHypit 的 stdout 原样回传（hypit.render 原样存 builds/<id>/hypit-build.log），
 *    界面与工具结果都带组件名与版本，不抹掉其名称 / 版权（许可条款 c）。
 */

export type ComponentId = 'hypit'
export type InstalledBy = 'user' | 'user-agent' | 'hela-confirmed'

export interface ComponentStatus {
  id: ComponentId
  /** 组件显示名（第三方项目原名，不改名） */
  name: string
  installed: boolean
  version?: string
  /** 探测到的可执行文件（PATH 里的 `hypit` 或组件目录里的绝对路径） */
  path?: string
  recommended: string // 从 resources/components/components.json 读
  sizeHint?: string
  source: 'official'
  officialUrl: string
  /** 所有安装步骤的官方原话命令，一行一条（展示 / 复制用） */
  installCommand: string
  installSteps: InstallStep[]
  /** 最近一次「让 Hela 安装」各步骤的结果；没跑过为空 */
  steps?: InstallStepResult[]
  /** required 步骤都成功、非 required 步骤失败（例如部分 agent 不支持全局安装） */
  partial?: boolean
  /** 让 Hela 安装时的工作目录（确认框里显示）；-g 全局安装的最终位置由官方安装器决定 */
  targetDir: string
  installedBy?: InstalledBy
  /** 仅在 installed=false 时下发，供 installOfficial 校验（防止绕过确认框直接调 IPC） */
  confirmToken?: string
}

/** 一步安装：命令必须非交互；required=false 的步骤失败不算安装失败（状态标 partial） */
export interface InstallStep { id: string; label: string; command: string; required: boolean }
export interface InstallStepResult { id: string; label: string; ok: boolean; exitCode: number | null; required: boolean; skipped?: boolean; timedOut?: boolean }

export interface ComponentManifestEntry {
  name: string
  recommended: string
  sizeHint?: string
  source: 'official'
  officialUrl: string
  installSteps: InstallStep[]
}
export type ComponentManifest = Record<ComponentId, ComponentManifestEntry>

/** 红线 ①：清单里的安装命令必须是官方原话之一；改清单换成镜像 / 自建源会在加载时直接报错 */
export const OFFICIAL_INSTALL_COMMANDS: Record<ComponentId, readonly string[]> = {
  hypit: ['npm i -g @hypit/hypit', `npx --yes skills add hypit-ai/hypit -g --agent '*' -y`],
}
const OFFICIAL_URL_PREFIX: Record<ComponentId, string> = { hypit: 'https://github.com/hypit-ai/' }
export const COMPONENT_IDS: readonly ComponentId[] = ['hypit']

/** 交互式命令在非 TTY 下会直接取消（实测 `skills add` 不带 -y / --agent 即如此），加载清单时就拒绝 */
export function assertNonInteractive(command: string): void {
  if (/\bskills\s+add\b/.test(command) && (!/(^|\s)(-y|--yes)(\s|$)/.test(command) || !/(^|\s)--agent(\s|=)/.test(command))) {
    throw new Error(`安装命令是交互式的，非 TTY 下会被取消：${command}。请加 -y 和 --agent '*'`)
  }
  if (/\bnpx\b/.test(command) && !/(^|\s)(-y|--yes)(\s|$)/.test(command)) {
    throw new Error(`npx 命令需要 --yes 才能非交互执行：${command}`)
  }
}

export function validateManifest(raw: unknown): ComponentManifest {
  const m = raw as Partial<Record<ComponentId, Partial<ComponentManifestEntry>>>
  const out = {} as ComponentManifest
  for (const id of COMPONENT_IDS) {
    const e = m?.[id]
    if (!e) throw new Error(`组件清单缺少 ${id}`)
    if (e.source !== 'official') throw new Error(`组件 ${id} 的 source 必须是 official`)
    const steps = e.installSteps
    if (!Array.isArray(steps) || !steps.length) throw new Error(`组件 ${id} 缺少 installSteps`)
    const seen = new Set<string>()
    for (const st of steps) {
      if (!st || !/^[\w-]{1,32}$/.test(String(st.id)) || seen.has(st.id)) throw new Error(`组件 ${id} 的安装步骤 id 为空、重复或含非法字符：${st?.id}`)
      seen.add(st.id)
      if (!st.command || typeof st.required !== 'boolean') throw new Error(`组件 ${id} 的安装步骤 ${st.id} 缺 command 或 required`)
      assertNonInteractive(st.command)
      if (!OFFICIAL_INSTALL_COMMANDS[id].includes(st.command)) throw new Error(`组件 ${id} 的安装命令不是官方原话：${st.command}`)
    }
    if (!steps.some((st) => st.required)) throw new Error(`组件 ${id} 至少要有一个 required 安装步骤`)
    if (!e.officialUrl?.startsWith(OFFICIAL_URL_PREFIX[id])) throw new Error(`组件 ${id} 的官方页面地址不对：${e.officialUrl}`)
    if (!e.recommended) throw new Error(`组件 ${id} 缺少 recommended 版本`)
    out[id] = { name: e.name || id, recommended: e.recommended, sizeHint: e.sizeHint, source: 'official', officialUrl: e.officialUrl, installSteps: steps.map((st) => ({ id: st.id, label: st.label || st.id, command: st.command, required: st.required })) }
  }
  return out
}

export interface ComponentsConfig {
  /** 用户级组件目录：%APPDATA%\Hela\components（不随包） */
  dir: string
  /** 只给测试注入：替换清单（跳过官方命令白名单，用本机 echo 脚本模拟安装） */
  manifest?: ComponentManifest
  /** 只给测试注入：替换探测候选（默认 PATH 里的 hypit → 组件目录） */
  candidates?: (id: ComponentId) => string[]
  writeClipboard?: (text: string) => void
  openExternal?: (url: string) => void
  /** 探测超时，默认 2s */
  probeTimeoutMs?: number
  /** 安装超时，默认 10 分钟 */
  installTimeoutMs?: number
  /** 状态变化（安装后重探）时通知，main/index.ts 用来推给界面 */
  onChange?: (s: ComponentStatus[]) => void
}

const TOKEN_TTL_MS = 10 * 60_000
const PROBE_TIMEOUT_MS = 2000
const INSTALL_TIMEOUT_MS = 10 * 60_000
const RUN_TIMEOUT_MS = 30 * 60_000
const LOG_CAP = 4 * 1024 * 1024
const IS_WIN = process.platform === 'win32'

let cfg: ComponentsConfig | undefined
let manifestCache: ComponentManifest | undefined
const tokens = new Map<ComponentId, { token: string; expires: number }>()
const lastStatus = new Map<ComponentId, ComponentStatus>()
const lastRun = new Map<ComponentId, InstallStepResult[]>()
const installing = new Map<ComponentId, Promise<InstallResult>>()

export function configureComponents(c: ComponentsConfig) {
  cfg = c
  manifestCache = c.manifest
  tokens.clear()
  lastStatus.clear()
  lastRun.clear()
  installing.clear()
}
function conf(): ComponentsConfig {
  if (!cfg) throw new Error('组件模块未初始化（configureComponents）')
  return cfg
}
function manifest(): ComponentManifest {
  return (manifestCache ??= validateManifest(bundledManifest))
}
function entry(id: string): ComponentManifestEntry & { id: ComponentId } {
  if (!COMPONENT_IDS.includes(id as ComponentId)) throw new Error(`未知组件：${id}`)
  return { id: id as ComponentId, ...manifest()[id as ComponentId] }
}
const componentDir = (id: ComponentId) => join(conf().dir, id)
export const installLogPath = (id: ComponentId) => join(conf().dir, `install-${id}.log`)

/** 探测候选：先 PATH 里的 `hypit`，再查组件目录（官方安装器可能放在 <dir>/hypit/、bin/ 下） */
function defaultCandidates(id: ComponentId): string[] {
  const base = componentDir(id)
  const names = IS_WIN ? [`${id}.exe`, `${id}.cmd`] : [id]
  const local = [base, join(base, 'bin'), join(base, 'node_modules', '.bin')].flatMap((d) => names.map((n) => join(d, n))).filter((p) => existsSync(p))
  return [onPath(id) ? id : '', ...local].filter(Boolean)
}
function onPath(cmd: string): boolean {
  const exts = IS_WIN ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : ['']
  return (process.env.PATH || '').split(delimiter).some((d) => d && exts.some((x) => existsSync(join(d, cmd + x.toLowerCase())) || existsSync(join(d, cmd + x))))
}

interface ExecResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }

/** 跑一个命令，不经 shell（Windows 的 .cmd 例外，需要 cmd 解析，参数已在 runHypit 里过滤元字符） */
function execFileCapped(file: string, args: string[], opts: { timeoutMs: number; cwd?: string }): Promise<ExecResult> {
  return new Promise((resolve) => {
    const shell = IS_WIN && !/\.exe$/i.test(file)
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let child
    try {
      child = spawn(file, args, { cwd: opts.cwd, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e: any) {
      return resolve({ code: null, stdout, stderr, timedOut, error: String(e?.message ?? e) })
    }
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); child.kill('SIGKILL') }, opts.timeoutMs)
    child.stdout?.on('data', (b: Buffer) => { if (stdout.length < LOG_CAP) stdout += b.toString() })
    child.stderr?.on('data', (b: Buffer) => { if (stderr.length < LOG_CAP) stderr += b.toString() })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, stdout, stderr, timedOut, error: e.message }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }) })
  })
}

/** 安装命令以非交互方式执行：Windows `cmd /d /s /c`，其它平台 `/bin/sh -c`；stdin 关掉，超时整棵进程树杀掉 */
function execInstallCommand(command: string, cwd: string, timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    // 非交互：npx 的「Ok to proceed?」由 npm_config_yes 应答；命令文本本身不改（必须是官方原话）
    const env = { ...process.env, CI: '1', npm_config_yes: 'true' }
    const child = IS_WIN
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], { cwd, env, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn('/bin/sh', ['-c', command], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child.pid, !IS_WIN)
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout?.on('data', (b: Buffer) => { if (stdout.length < LOG_CAP) stdout += b.toString() })
    child.stderr?.on('data', (b: Buffer) => { if (stderr.length < LOG_CAP) stderr += b.toString() })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, stdout, stderr, timedOut, error: e.message }) })
    // 用 exit 不用 close：超时杀掉后，残留的孙进程可能还握着管道，close 会一直等
    child.on('exit', (code) => { clearTimeout(timer); setTimeout(() => resolve({ code, stdout, stderr, timedOut }), 50) })
  })
}
function killTree(pid: number | undefined, group = false) {
  if (!pid) return
  try {
    if (IS_WIN) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    else if (group) process.kill(-pid, 'SIGKILL')
  } catch {}
}

/** `hypit version --json` → 版本号；解析不了 JSON 时退回从输出里找 x.y.z */
export function parseVersion(stdout: string): string | undefined {
  const t = stdout.trim()
  try {
    const j = JSON.parse(t)
    const v = typeof j === 'string' ? j : j?.version ?? j?.hypit?.version
    if (typeof v === 'string' && v) return v
  } catch {}
  return /(?<![\d.])(\d+\.\d+\.\d+(?:[-+][\w.]+)?)(?![\d.])/.exec(t)?.[1] // 允许 v0.3.1 这类前缀
}

async function probe(id: ComponentId): Promise<{ path: string; version: string } | undefined> {
  const c = conf()
  for (const bin of (c.candidates ?? defaultCandidates)(id)) {
    const r = await execFileCapped(bin, ['version', '--json'], { timeoutMs: c.probeTimeoutMs ?? PROBE_TIMEOUT_MS })
    if (r.code !== 0 || r.timedOut) continue
    const version = parseVersion(r.stdout)
    if (version) return { path: bin, version }
  }
  return undefined
}

/** 从 install-<id>.log 读出最近一次成功安装是谁装的；日志里没有成功记录 = 用户自己（或交给自己的 agent）在外面装的 */
export function installedByFromLog(id: ComponentId): InstalledBy {
  let text = ''
  try { text = readFileSync(installLogPath(id), 'utf8') } catch { return 'user' }
  const re = /^installedBy: (user|user-agent|hela-confirmed)[\s\S]*?^result: (\S+)/gm
  let who: InstalledBy = 'user'
  for (let m; (m = re.exec(text));) if (m[2] === 'ok') who = m[1] as InstalledBy
  return who
}

function issueToken(id: ComponentId): string {
  const token = randomBytes(24).toString('hex')
  tokens.set(id, { token, expires: Date.now() + TOKEN_TTL_MS })
  return token
}
/** 一次性校验：对上就作废，过期 / 不对都拒绝 */
function consumeToken(id: ComponentId, token: unknown): boolean {
  const t = tokens.get(id)
  if (!t || typeof token !== 'string' || token.length !== t.token.length) return false
  if (Date.now() > t.expires) { tokens.delete(id); return false }
  const ok = timingSafeEqual(Buffer.from(token), Buffer.from(t.token))
  if (ok) tokens.delete(id)
  return ok
}

const joinCommands = (steps: InstallStep[]) => steps.map((st) => st.command).join('\n')
const requiredOk = (run: InstallStepResult[]) => run.every((r) => !r.required || r.ok)

/** run：本次安装的步骤结果。installed = 检测通过 且（有本次安装时）所有 required 步骤成功；普通刷新只看检测 */
async function statusOf(id: ComponentId, run?: InstallStepResult[]): Promise<ComponentStatus> {
  const e = entry(id)
  const found = await probe(id)
  if (run) lastRun.set(id, run)
  else if (found && lastRun.get(id) && !requiredOk(lastRun.get(id)!)) lastRun.delete(id) // 用户自己装好了，旧的失败记录作废
  const steps = lastRun.get(id)
  const ok = Boolean(found) && (!run || requiredOk(run))
  const base: ComponentStatus = {
    id, name: e.name, installed: ok, recommended: e.recommended, sizeHint: e.sizeHint, source: 'official',
    officialUrl: e.officialUrl, installCommand: joinCommands(e.installSteps), installSteps: e.installSteps, targetDir: componentDir(id),
    ...(steps ? { steps, ...(requiredOk(steps) && steps.some((r) => !r.required && !r.ok) ? { partial: true } : {}) } : {}),
  }
  const s: ComponentStatus = ok && found
    ? { ...base, version: found.version, path: found.path, installedBy: installedByFromLog(id) }
    // 红线 ②：只有未安装时下发 confirmToken；已安装就作废旧 token
    : { ...base, confirmToken: issueToken(id) }
  if (ok) tokens.delete(id)
  lastStatus.set(id, s)
  return s
}

export async function componentStatuses(): Promise<ComponentStatus[]> {
  return Promise.all(COMPONENT_IDS.map((id) => statusOf(id)))
}

/** 最近一次探测的结果（不重新探测；工具注册判断用） */
export function cachedStatus(id: ComponentId): ComponentStatus | undefined {
  return lastStatus.get(id)
}

function audit(id: ComponentId, lines: string[]) {
  try {
    mkdirSync(conf().dir, { recursive: true })
    appendFileSync(installLogPath(id), lines.join('\n') + '\n')
  } catch {}
}

/** 返回被复制的命令（官方原话）；剪贴板由主进程写，审计日志记一条 */
export function copyInstallCommand(id: string): string {
  const e = entry(id)
  const command = joinCommands(e.installSteps)
  conf().writeClipboard?.(command)
  audit(e.id, [`=== ${new Date().toISOString()} copy`, `command: ${command}`, '说明：用户复制了官方安装命令（可能自己执行，或交给自己的 agent 执行）', ''])
  return command
}

/** 只开官方页面（不下载任何东西） */
export function openOfficialPage(id: string): void {
  const e = entry(id)
  conf().openExternal?.(e.officialUrl)
}

export interface InstallResult {
  ok: boolean
  log: string
  logPath?: string
  /** 失败时：哪一步失败 + 该步输出的最后 20 行 */
  error?: string
  steps?: InstallStepResult[]
  status?: ComponentStatus
  rejected?: boolean
  timedOut?: boolean
}

export const lastLines = (text: string, n = 20) => text.replace(/\r\n/g, '\n').trim().split('\n').slice(-n).join('\n')

/**
 * 用户在确认框看过命令全文与目标目录、点了确认之后执行**同一条官方命令**。
 * token 不对 → 拒绝，不执行任何命令；超时 → ok:false，日志保留，进程树杀掉；结束后重新探测。
 */
export function installOfficial(id: string, token: string): Promise<InstallResult> {
  let e: ReturnType<typeof entry>
  try { e = entry(id) } catch (err: any) { return Promise.resolve({ ok: false, rejected: true, log: String(err?.message ?? err) }) }
  // 同一组件已在装：直接复用那一次（token 不消耗也不用）
  const running = installing.get(e.id)
  if (running) return running
  if (!consumeToken(e.id, token)) {
    return Promise.resolve({ ok: false, rejected: true, log: '拒绝：确认凭据无效或已过期。请在引导卡里重新点「让 Hela 安装」，确认命令后再执行。' })
  }
  const p = (async (): Promise<InstallResult> => {
    const c = conf()
    const cwd = c.dir
    await mkdir(cwd, { recursive: true })
    const run: InstallStepResult[] = []
    let failure = ''
    let timedOut = false
    for (const step of e.installSteps) {
      // required 步骤失败后，后面的步骤不再跑（没有 CLI，装 skill 没意义）
      if (failure) { run.push({ id: step.id, label: step.label, ok: false, exitCode: null, required: step.required, skipped: true }); continue }
      assertNonInteractive(step.command)
      audit(e.id, [`=== ${new Date().toISOString()} install`, 'installedBy: hela-confirmed', `step: ${step.id}${step.required ? '' : '（可选）'} ${step.label}`, `command: ${step.command}`, `cwd: ${cwd}`, `source: ${e.source} ${e.officialUrl}`])
      const r = await execInstallCommand(step.command, cwd, c.installTimeoutMs ?? INSTALL_TIMEOUT_MS)
      const ok = r.code === 0 && !r.timedOut && !r.error
      // 非必需步骤失败只记 partial，不算安装失败
      const result = r.timedOut ? 'timeout' : ok ? 'ok' : step.required ? 'failed' : 'partial'
      audit(e.id, [`--- stdout ---`, r.stdout, `--- stderr ---`, r.stderr, ...(r.error ? [`error: ${r.error}`] : []), `exitCode: ${r.code}`, `finished: ${new Date().toISOString()}`, `result: ${result}`, ''])
      run.push({ id: step.id, label: step.label, ok, exitCode: r.code, required: step.required, ...(r.timedOut ? { timedOut: true } : {}) })
      if (!ok && step.required) {
        timedOut = r.timedOut
        failure = `步骤「${step.label}」${r.timedOut ? '超时' : `失败（exitCode ${r.code}）`}。最后 20 行输出：\n${lastLines([r.stdout, r.stderr, r.error ?? ''].filter(Boolean).join('\n'))}`
      }
    }
    const status = await statusOf(e.id, run)
    c.onChange?.([...lastStatus.values()])
    let log = ''
    try { log = readFileSync(installLogPath(e.id), 'utf8') } catch {}
    const ok = status.installed
    const error = failure || (ok ? '' : `安装步骤都执行完了，但检测不到 ${e.name}（version --json 没有返回版本）；请确认 npm 全局目录在 PATH 里后点「重新检测」`)
    return { ok, log, logPath: installLogPath(e.id), steps: run, status, ...(error ? { error } : {}), ...(timedOut ? { timedOut: true } : {}) }
  })().finally(() => installing.delete(e.id))
  installing.set(e.id, p)
  return p
}

const HYPIT_SUBCOMMANDS = new Set(['check', 'plan', 'build', 'get', 'version'])
export interface RunHypitResult { ok: boolean; code: number | null; stdout: string; stderr: string; timedOut?: boolean; component: { name: string; version?: string } }

/** 仅在已安装时调用其 CLI（check/plan/build/get/version），stdout/stderr 原样回传，不改写 */
export async function runHypit(args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<RunHypitResult> {
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) throw new Error('参数必须是字符串数组')
  if (!HYPIT_SUBCOMMANDS.has(args[0])) throw new Error(`只允许 ${[...HYPIT_SUBCOMMANDS].join(' / ')} 子命令`)
  // Windows 上 .cmd 要经 cmd 解析，含元字符的参数一律拒绝
  if (IS_WIN && args.some((a) => /[&|<>^"%!\r\n]/.test(a))) throw new Error('参数里含有不允许的字符')
  const s = lastStatus.get('hypit')?.installed ? lastStatus.get('hypit')! : await statusOf('hypit')
  if (!s.installed || !s.path) throw new Error('第三方组件 Hypit 未安装，请先在引导卡里安装；未安装时继续用自研管线')
  const r = await execFileCapped(s.path, args, { cwd: opts.cwd, timeoutMs: opts.timeoutMs ?? RUN_TIMEOUT_MS })
  return { ok: r.code === 0 && !r.timedOut, code: r.code, stdout: r.stdout, stderr: r.stderr + (r.error ? `\n${r.error}` : ''), ...(r.timedOut ? { timedOut: true } : {}), component: { name: s.name, version: s.version } }
}

/** 剪辑师工具：只在 Hypit 已安装时出现在工具列表里（未安装时不注册，避免误导模型） */
/**
 * 底层通用渲染：把现成的 .svml/.svrun 交给 hypit 渲染。与 plugins/clone 的 clone.buildViaHypit（从 template.json 生成 hypit 项目再出片）不是同一功能，
 * 名字刻意不同，避免两边都探测到 hypit 时工具列表出现重名。
 */
const hypitRender: ToolDefinition<{ projectDir: string; input: string; buildId?: string }> = {
  name: 'hypit.render',
  description: '用第三方开源渲染组件 Hypit（用户自行安装，非本应用自带）把 .svml/.svrun 渲染成成片：hypit build --follow → hypit get。Hypit 的运行报告原样存到 <projectDir>/builds/<buildId>/hypit-build.log。复刻爆款请用 clone.buildViaHypit（从模板生成项目），本工具只渲染已有文件。调用失败时请回退自研复刻管线（clone.*）。',
  parameters: {
    type: 'object',
    properties: {
      projectDir: { type: 'string', description: '项目根目录（绝对路径）' },
      input: { type: 'string', description: '.svml 或 .svrun 文件路径' },
      buildId: { type: 'string', description: '可选，构建编号；不给就按时间生成' },
    },
    required: ['projectDir', 'input'],
  },
  async run(input) {
    const projectDir = String(input?.projectDir ?? '')
    const src = String(input?.input ?? '')
    if (!isAbsolute(projectDir) || !existsSync(projectDir)) throw new Error('projectDir 必须是已存在的绝对路径')
    if (!/\.(svml|svrun)$/i.test(src)) throw new Error('input 必须是 .svml 或 .svrun 文件')
    const id = (input?.buildId && /^[\w-]{1,64}$/.test(input.buildId) ? input.buildId : '') || new Date().toISOString().replace(/[:.]/g, '-')
    const outDir = join(projectDir, 'builds', id)
    await mkdir(outDir, { recursive: true })
    const build = await runHypit(['build', src, '--follow'], { cwd: projectDir })
    const output = join(outDir, 'final.mp4')
    const got = build.ok ? await runHypit(['get', '--output', output], { cwd: projectDir }) : undefined
    const header = `# ${build.component.name} ${build.component.version ?? ''}（第三方组件，输出原样保存）\n`
    const raw = [header, '$ hypit build ' + src + ' --follow', build.stdout, build.stderr, ...(got ? ['$ hypit get --output ' + output, got.stdout, got.stderr] : [])].join('\n')
    const logFile = join(outDir, 'hypit-build.log')
    await writeFile(logFile, raw)
    const ok = build.ok && Boolean(got?.ok)
    return { ok, component: build.component, output: ok ? output : undefined, log: logFile, ...(ok ? {} : { error: '第三方组件 Hypit 渲染失败，详见日志；可改用自研复刻管线' }) }
  },
}

/** 注册进 AgentCore 的插件：tools 是 getter，按最近一次探测结果决定是否带 hypit.render（重新检测后即时生效） */
export const hypitComponentPlugin: ToolPlugin = {
  id: 'component-hypit',
  name: '第三方组件 · Hypit',
  version: '0.1.0',
  get tools() {
    return cachedStatus('hypit')?.installed ? [hypitRender] : []
  },
}
