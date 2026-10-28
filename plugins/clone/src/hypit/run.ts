/**
 * clone.buildViaHypit 执行器（TASK-HYPIT-BUILD §2.2）：写 hypit 项目 → check → plan → build --follow → get final.video。
 * hypit 由用户自行安装（ADR-003 红线：不打包、不代下载）；探测不到返回 ok:false「组件未安装」，由调用方回退 clone.build（render-kit）。
 * 不抛错：任何失败都折成 { ok:false, error, log }，全量 stdout/stderr 落 <workDir>/hypit/build.log。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, copyFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveFont } from '@toolbox/plugin-analyze'
import { HYPIT_FONT_FILE, buildProjectPackage, buildRuntimeProfile, buildSvml, buildSvrun, buildSvs, type HypitProjectInput } from './svml'

const IS_WIN = process.platform === 'win32'
const PROBE_TIMEOUT_MS = 5_000
const STEP_TIMEOUT_MS = 20 * 60_000
const LOG_CAP = 4 * 1024 * 1024

export interface HypitExec { code: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }

/** 不经 shell 跑命令（Windows 的 .cmd 例外：要 cmd 解析，参数加引号） */
export function execHypit(bin: string, args: string[], o: { cwd?: string; timeoutMs: number }): Promise<HypitExec> {
  return new Promise((resolve) => {
    const shell = IS_WIN && !/\.exe$/i.test(bin)
    const argv = shell ? args.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '')}"` : a)) : args
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(shell && /\s/.test(bin) ? `"${bin}"` : bin, argv, { cwd: o.cwd, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e: any) {
      return resolve({ code: null, stdout, stderr, timedOut, error: String(e?.message ?? e) })
    }
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, o.timeoutMs)
    child.stdout?.on('data', (b: Buffer) => { if (stdout.length < LOG_CAP) stdout += b.toString() })
    child.stderr?.on('data', (b: Buffer) => { if (stderr.length < LOG_CAP) stderr += b.toString() })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, stdout, stderr, timedOut, error: e.message }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }) })
  })
}

/** 候选：显式 bin → 环境变量 HYPIT_BIN → PATH 里的 hypit */
export function hypitCandidates(bin?: string): string[] {
  if (bin) return [bin]
  return [process.env.HYPIT_BIN, 'hypit'].filter((x): x is string => typeof x === 'string' && Boolean(x))
}

/** `hypit version --json` 探测；失败 = 未安装 */
export async function detectHypit(bin?: string): Promise<{ path: string; version: string } | undefined> {
  for (const b of hypitCandidates(bin)) {
    const r = await execHypit(b, ['version', '--json'], { timeoutMs: PROBE_TIMEOUT_MS })
    if (r.code !== 0 || r.timedOut) continue
    let version: string | undefined
    try {
      const j = JSON.parse(r.stdout.trim())
      version = typeof j === 'string' ? j : j?.version ?? j?.hypit?.version
    } catch {}
    version ??= /(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/.exec(r.stdout)?.[1]
    if (version) return { path: b, version }
  }
  return undefined
}

/** 从 build 的输出里找构建 id（JSON 优先，再正则） */
export function parseBuildId(stdout: string): string | undefined {
  const t = stdout.trim()
  const fromJson = (j: any): string | undefined => {
    if (!j || typeof j !== 'object') return undefined
    for (const k of ['buildId', 'build_id']) if (typeof j[k] === 'string' && j[k]) return j[k]
    if (j.build && typeof j.build === 'object' && typeof j.build.id === 'string') return j.build.id
    if (typeof j.build === 'string' && j.build) return j.build
    if (typeof j.id === 'string' && /build/i.test(String(j.format ?? ''))) return j.id
    return undefined
  }
  try { const id = fromJson(JSON.parse(t)); if (id) return id } catch {}
  for (const line of t.split(/\r?\n/).reverse()) {
    try { const id = fromJson(JSON.parse(line)); if (id) return id } catch {}
  }
  return /\bbuild(?:\s*id)?[\s:=]+([A-Za-z0-9][\w-]{5,})/i.exec(t)?.[1]
}

export type BuildViaHypitResult =
  | { ok: true; mp4: string; buildId: string; version: string; dir: string; warnings: string[] }
  | { ok: false; error: string; log: string; warnings?: string[] }

export interface BuildViaHypitOptions {
  workDir: string
  input: HypitProjectInput
  onLog?: (line: string) => void
  /** hypit 可执行文件（测试 / 非 PATH 安装用） */
  bin?: string
  /** 字体文件（默认内置得意黑） */
  fontPath?: string
  settings?: Record<string, any>
  timeoutMs?: number
}

export async function buildViaHypit(opts: BuildViaHypitOptions): Promise<BuildViaHypitResult> {
  const dir = join(opts.workDir, 'hypit')
  const logPath = join(dir, 'build.log')
  let log = ''
  const note = async (s: string) => {
    log += s.endsWith('\n') ? s : s + '\n'
    opts.onLog?.(s)
    try { await appendFile(logPath, s.endsWith('\n') ? s : s + '\n') } catch {}
  }
  try {
    const found = await detectHypit(opts.bin)
    if (!found) return { ok: false, error: '组件未安装', log: '`hypit version --json` 探测失败：PATH / HYPIT_BIN 里都没有可用的 hypit' }
    const font = opts.fontPath ?? resolveFont(opts.settings)
    if (!font || !existsSync(font)) return { ok: false, error: '找不到内置字体得意黑（resources/fonts）', log: '' }

    const { svml, warnings } = buildSvml(opts.input)
    await mkdir(join(dir, dirname(HYPIT_FONT_FILE)), { recursive: true })
    await Promise.all([
      writeFile(join(dir, 'package.json'), buildProjectPackage()),
      writeFile(join(dir, 'hypit.runtime.json'), buildRuntimeProfile()),
      writeFile(join(dir, 'look.svs'), buildSvs()),
      writeFile(join(dir, 'film.svml'), svml),
      writeFile(join(dir, 'film.svrun'), buildSvrun()),
      writeFile(logPath, `# hypit ${found.version}（第三方组件，用户自行安装；以下输出原样保存）\n`),
    ])
    await copyFile(font, join(dir, HYPIT_FONT_FILE))
    for (const w of warnings) await note(`! ${w}`)

    const timeoutMs = opts.timeoutMs ?? STEP_TIMEOUT_MS
    const step = async (args: string[]) => {
      await note(`$ hypit ${args.join(' ')}`)
      const r = await execHypit(found.path, args, { cwd: dir, timeoutMs })
      await note(r.stdout)
      if (r.stderr) await note(r.stderr)
      if (r.error) await note(`! ${r.error}`)
      if (r.timedOut) await note('! 超时')
      return r
    }
    const fail = (what: string, r: HypitExec) => ({ ok: false as const, error: `hypit ${what} 失败（退出码 ${r.code ?? '—'}${r.timedOut ? '，超时' : ''}），详见 ${logPath}`, log, warnings })

    const project = ['--project', dir]
    const runtime = ['--runtime', join(dir, 'hypit.runtime.json')]
    const check = await step(['check', join(dir, 'film.svml'), ...project])
    if (check.code !== 0) return fail('check', check)
    const plan = await step(['plan', join(dir, 'film.svrun'), ...project, ...runtime])
    if (plan.code !== 0) return fail('plan', plan)
    const build = await step(['build', join(dir, 'film.svrun'), ...project, ...runtime, '--follow', '--json'])
    if (build.code !== 0) return fail('build', build)
    let buildId = parseBuildId(build.stdout)
    if (!buildId) {
      const list = await step(['builds', ...project, '--json', '--limit', '1'])
      try { buildId = JSON.parse(list.stdout.trim())?.builds?.[0]?.id } catch {}
    }
    if (!buildId) return { ok: false, error: `hypit build 完成但读不到构建 id，详见 ${logPath}`, log, warnings }
    const mp4 = join(dir, 'final.mp4')
    const got = await step(['get', buildId, '--output', 'final.video', '--to', mp4, ...project])
    if (got.code !== 0 || !existsSync(mp4)) return fail('get', got)
    await writeFile(join(dir, 'build.json'), JSON.stringify({ buildId, mp4, hypit: found.version, warnings }, null, 2) + '\n')
    return { ok: true, mp4, buildId, version: found.version, dir, warnings }
  } catch (e: any) {
    const error = String(e?.message ?? e)
    await note(`! ${error}`)
    return { ok: false, error, log }
  }
}
