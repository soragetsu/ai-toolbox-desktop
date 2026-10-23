#!/usr/bin/env node
/**
 * 准备随安装包内置的 DeepSeek Harness 运行时（不依赖用户机器上的 npx / node）。
 *
 *   node scripts/prepare-dsh-runtime.mjs [--out <dir>] [--platform win32] [--arch x64] [--node] [--node-version 24.14.1] [--pack [--pack-dir <dir>]]
 *
 * --pack：再打成 dsh-<版本>-<平台>-<架构>.tar.gz，并更新同目录 manifest.json（agent:installDsh 按需下载用）。
 *
 * 产物（默认 apps/desktop/resources/bin/dsh/，electron-builder 的 extraResources 会把
 * resources/bin 整体拷到 安装目录/resources/bin）：
 *   dsh/node_modules/@deepseek-ai/dsh/lib/bin.js   —— 锁定版本的 dsh（扁平 npm 布局）
 *   dsh/node(.exe)                                 —— --node 时下载的独立 Node（Electron 33 内置 Node 20，不满足 dsh 要求）
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(here, '..')
const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def
}
const flag = (name) => args.includes(`--${name}`)

const adapterSrc = readFileSync(join(pkgRoot, 'src', 'dsh-adapter.ts'), 'utf8')
const DSH_VERSION = /export const DSH_VERSION = '([^']+)'/.exec(adapterSrc)?.[1]
if (!DSH_VERSION) throw new Error('无法从 src/dsh-adapter.ts 读取 DSH_VERSION')

const out = resolve(opt('out', join(pkgRoot, '..', '..', 'apps', 'desktop', 'resources', 'bin', 'dsh')))
const platform = opt('platform', process.platform)
const arch = opt('arch', process.arch)
const nodeVersion = opt('node-version', '24.14.1')

console.log(`[dsh] 准备 @deepseek-ai/dsh@${DSH_VERSION} → ${out}（${platform}-${arch}）`)
rmSync(join(out, 'node_modules'), { recursive: true, force: true })
mkdirSync(out, { recursive: true })
writeFileSync(
  join(out, 'package.json'),
  JSON.stringify({ name: 'toolbox-dsh-runtime', private: true, type: 'module', dependencies: { '@deepseek-ai/dsh': DSH_VERSION } }, null, 2),
)
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const npmArgs = ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock', '--install-links']
if (platform !== process.platform) npmArgs.push(`--os=${platform}`)
if (arch !== process.arch) npmArgs.push(`--cpu=${arch}`)
execFileSync(npm, npmArgs, { cwd: out, stdio: 'inherit', shell: process.platform === 'win32' })
const bin = join(out, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
if (!existsSync(bin)) throw new Error(`安装后找不到 ${bin}`)

if (flag('node')) {
  const exe = platform === 'win32' ? 'node.exe' : 'node'
  const target = join(out, exe)
  const base = `https://nodejs.org/dist/v${nodeVersion}`
  console.log(`[dsh] 下载 Node v${nodeVersion}（${platform}-${arch}）`)
  if (platform === 'win32') {
    const r = await fetch(`${base}/win-${arch}/node.exe`)
    if (!r.ok) throw new Error(`下载 node.exe 失败：HTTP ${r.status}`)
    writeFileSync(target, Buffer.from(await r.arrayBuffer()))
  } else {
    const name = `node-v${nodeVersion}-${platform}-${arch}`
    const r = await fetch(`${base}/${name}.tar.gz`)
    if (!r.ok) throw new Error(`下载 Node 失败：HTTP ${r.status}`)
    const tgz = join(out, `${name}.tar.gz`)
    writeFileSync(tgz, Buffer.from(await r.arrayBuffer()))
    execFileSync('tar', ['-xzf', tgz, '-C', out, '--strip-components=2', `${name}/bin/node`])
    rmSync(tgz)
    chmodSync(target, 0o755)
  }
}
if (flag('pack')) {
  // 打成按需下载用的 tar.gz，并把 sha256 / size 合并进同目录的 manifest.json（上传 CDN 时一起传）
  const packDir = resolve(opt('pack-dir', join(out, '..', 'dsh-dist')))
  mkdirSync(packDir, { recursive: true })
  const file = `dsh-${DSH_VERSION}-${platform}-${arch}.tar.gz`
  const tgz = join(packDir, file)
  console.log(`[dsh] 打包 → ${tgz}`)
  execFileSync('tar', ['-czf', tgz, '-C', out, '.'], { stdio: 'inherit' })
  const { createHash } = await import('node:crypto')
  const { createReadStream, statSync } = await import('node:fs')
  const hash = createHash('sha256')
  for await (const c of createReadStream(tgz)) hash.update(c)
  const manifestPath = join(packDir, 'manifest.json')
  let manifest = { version: DSH_VERSION, assets: {} }
  if (existsSync(manifestPath)) {
    const prev = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (prev.version === DSH_VERSION) manifest = prev
  }
  manifest.assets[`${platform}-${arch}`] = { url: file, sha256: hash.digest('hex'), size: statSync(tgz).size }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`[dsh] manifest：${manifestPath}`, manifest.assets[`${platform}-${arch}`])
}
console.log('[dsh] 完成')
