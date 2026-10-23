import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 高级模式组件（dsh 运行时）按需下载安装：清单 → 下载（带进度、边下边算 sha256）→ 校验 → 解压到临时目录
 * → 检查入口与版本 → 原子替换 `<destDir>`。
 *
 * 清单（`scripts/prepare-dsh-runtime.mjs --pack` 生成，放 CDN）：
 * ```json
 * { "version": "0.2.1-rc.3",
 *   "assets": { "win32-x64": { "url": "dsh-0.2.1-rc.3-win32-x64.tar.gz", "sha256": "…", "size": 222392473 } } }
 * ```
 * `url` 可以是相对清单地址的相对路径。产物是 tar.gz，解压用系统自带的 `tar`
 * （Windows 10 1803+ 自带 tar.exe，macOS / Linux 都有），不引入解压依赖。
 */
export interface DshManifestAsset {
  url: string
  sha256: string
  size?: number
}
export interface DshManifest {
  version: string
  assets: Record<string, DshManifestAsset>
}

export type DshInstallPhase = 'manifest' | 'download' | 'verify' | 'extract' | 'done'
export interface DshInstallProgress {
  phase: DshInstallPhase
  /** 已下载字节（download 阶段） */
  received?: number
  /** 总字节（清单里的 size 或响应头 content-length） */
  total?: number
  /** 中文说明，可直接显示 */
  note: string
}

export interface DshInstallOptions {
  manifestUrl: string
  /** 安装目标，通常是 `<userData>/components/dsh` */
  destDir: string
  /** 必须与 DSH_VERSION 一致，否则拒绝安装 */
  expectedVersion: string
  /** 默认 `${process.platform}-${process.arch}` */
  platformKey?: string
  /** Electron 里传 net.fetch（走系统代理）；默认全局 fetch */
  fetch?: typeof fetch
  onProgress?: (p: DshInstallProgress) => void
  signal?: AbortSignal
  /** 解压命令，默认系统 tar；测试可替换 */
  tar?: string
}

export type DshInstallResult = { ok: true; version: string; dir: string } | { ok: false; error: string; unsupported?: boolean }

const PLATFORM_LABEL: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`

export async function installDshRuntime(o: DshInstallOptions): Promise<DshInstallResult> {
  const doFetch = o.fetch ?? fetch
  const key = o.platformKey ?? `${process.platform}-${process.arch}`
  const emit = (p: DshInstallProgress) => o.onProgress?.(p)
  const staging = `${o.destDir}.staging`
  const part = `${o.destDir}.download.tar.gz`
  try {
    emit({ phase: 'manifest', note: '正在获取组件清单…' })
    const mr = await doFetch(o.manifestUrl, { signal: o.signal })
    if (!mr.ok) return { ok: false, error: mr.status === 404 ? '高级模式组件暂未上架（清单不存在）' : `获取组件清单失败：HTTP ${mr.status}` }
    const manifest = (await mr.json()) as DshManifest
    if (manifest?.version !== o.expectedVersion) {
      return { ok: false, error: `组件版本不匹配：当前应用需要 ${o.expectedVersion}，清单提供 ${manifest?.version ?? '未知'}，请先更新应用` }
    }
    const asset = manifest.assets?.[key]
    if (!asset?.url || !/^[0-9a-f]{64}$/i.test(asset.sha256 ?? '')) {
      const os = PLATFORM_LABEL[key.split('-')[0]] ?? key
      return { ok: false, unsupported: true, error: `暂未提供 ${os}（${key}）版高级模式组件，仍可使用默认的直连模式` }
    }

    const url = new URL(asset.url, o.manifestUrl).href
    mkdirSync(dirname(o.destDir), { recursive: true })
    rmSync(part, { force: true })
    const r = await doFetch(url, { signal: o.signal })
    if (!r.ok || !r.body) return { ok: false, error: `下载组件失败：HTTP ${r.status}` }
    const total = asset.size ?? (Number(r.headers.get('content-length')) || undefined)
    const hash = createHash('sha256')
    const out = createWriteStream(part)
    let received = 0
    let lastEmit = 0
    try {
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk)
        received += chunk.length
        if (!out.write(chunk)) await new Promise<void>((res) => out.once('drain', () => res()))
        const now = Date.now()
        if (now - lastEmit > 200) {
          lastEmit = now
          emit({ phase: 'download', received, total, note: `正在下载 ${mb(received)}${total ? ` / ${mb(total)}` : ''}` })
        }
      }
    } finally {
      await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())))
    }
    emit({ phase: 'download', received, total, note: `已下载 ${mb(received)}` })

    emit({ phase: 'verify', note: '正在校验文件…' })
    if (asset.size && received !== asset.size) return { ok: false, error: `下载不完整：应为 ${asset.size} 字节，实际 ${received} 字节` }
    const digest = hash.digest('hex')
    if (digest.toLowerCase() !== asset.sha256.toLowerCase()) return { ok: false, error: '组件校验失败（sha256 不一致），请重试' }

    emit({ phase: 'extract', note: '正在解压（文件较多，约需 1–3 分钟）…' })
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })
    await run(o.tar ?? 'tar', ['-xzf', part, '-C', staging], o.signal)
    const pkg = join(staging, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    if (!existsSync(join(staging, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')) || !existsSync(pkg)) {
      return { ok: false, error: '组件包内容不完整（缺少 dsh 入口）' }
    }
    const v = JSON.parse(readFileSync(pkg, 'utf8')).version
    if (v !== o.expectedVersion) return { ok: false, error: `组件包版本不符：需要 ${o.expectedVersion}，包内为 ${v}` }

    // 原子替换：旧目录先挪开，新目录就位后再删旧的
    const old = `${o.destDir}.old`
    rmSync(old, { recursive: true, force: true })
    if (existsSync(o.destDir)) renameSync(o.destDir, old)
    renameSync(staging, o.destDir)
    rmSync(old, { recursive: true, force: true })
    emit({ phase: 'done', note: '安装完成，重启后生效' })
    return { ok: true, version: v, dir: o.destDir }
  } catch (e: any) {
    if (o.signal?.aborted) return { ok: false, error: '已取消下载' }
    return { ok: false, error: `安装组件失败：${String(e?.message ?? e)}` }
  } finally {
    rmSync(part, { force: true })
    rmSync(staging, { recursive: true, force: true })
  }
}

function run(cmd: string, args: string[], signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, signal })
    let err = ''
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err = (err + c).slice(-2000)))
    child.once('error', (e) => reject(new Error(`无法运行 ${cmd}：${e.message}`)))
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} 退出码 ${code}：${err.trim()}`))))
  })
}
