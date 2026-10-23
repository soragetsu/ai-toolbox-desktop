/**
 * 高级模式组件按需下载（installDshRuntime），离线运行：
 *   pnpm --filter @toolbox/agent test
 * 本地 HTTP 服务提供清单和一个极小的假运行时 tar.gz，验证下载、进度、sha256 校验、解压、版本检查、原子替换，
 * 以及“当前平台没有组件”（如 macOS）时的友好提示。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installDshRuntime, type DshInstallProgress } from '../src/index'

const root = mkdtempSync(join(tmpdir(), 'dsh-install-'))
after(() => rmSync(root, { recursive: true, force: true }))

function makeTarball(version: string) {
  const src = join(root, `src-${version}`)
  const dsh = join(src, 'node_modules', '@deepseek-ai', 'dsh')
  mkdirSync(join(dsh, 'lib'), { recursive: true })
  writeFileSync(join(dsh, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  writeFileSync(join(dsh, 'lib', 'bin.js'), '// fake\n')
  writeFileSync(join(src, 'node'), 'fake-node')
  const file = join(root, `dsh-${version}.tar.gz`)
  execFileSync('tar', ['-czf', file, '-C', src, '.'])
  return readFileSync(file)
}

const good = makeTarball('9.9.9')
const wrong = makeTarball('1.0.0')
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
let manifest: any = {}
const server = createServer((req, res) => {
  if (req.url === '/m.json') {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify(manifest))
  }
  if (req.url === '/files/good.tar.gz' || req.url === '/files/wrong.tar.gz') {
    const body = req.url.includes('good') ? good : wrong
    res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': body.length })
    return res.end(body)
  }
  res.writeHead(404).end()
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
after(() => server.close())
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

test('下载 → 校验 → 解压 → 替换旧目录，并上报各阶段进度', async () => {
  manifest = { version: '9.9.9', assets: { 'linux-x64': { url: 'files/good.tar.gz', sha256: sha(good), size: good.length } } }
  const dest = join(root, 'c1', 'dsh')
  mkdirSync(dest, { recursive: true })
  writeFileSync(join(dest, 'stale.txt'), 'old')
  const phases: DshInstallProgress[] = []
  const r = await installDshRuntime({ manifestUrl: `${base}/m.json`, destDir: dest, expectedVersion: '9.9.9', platformKey: 'linux-x64', onProgress: (p) => phases.push(p) })
  assert.deepEqual(r, { ok: true, version: '9.9.9', dir: dest })
  assert.ok(existsSync(join(dest, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')))
  assert.ok(!existsSync(join(dest, 'stale.txt')), '旧目录被整体替换')
  assert.ok(!existsSync(`${dest}.staging`) && !existsSync(`${dest}.old`) && !existsSync(`${dest}.download.tar.gz`), '临时文件已清理')
  assert.deepEqual([...new Set(phases.map((p) => p.phase))], ['manifest', 'download', 'verify', 'extract', 'done'])
  const dl = phases.filter((p) => p.phase === 'download').at(-1)!
  assert.equal(dl.received, good.length)
  assert.equal(dl.total, good.length)
})

test('sha256 不一致时拒绝安装，不动已有目录', async () => {
  manifest = { version: '9.9.9', assets: { 'linux-x64': { url: `${base}/files/good.tar.gz`, sha256: '0'.repeat(64) } } }
  const dest = join(root, 'c2', 'dsh')
  mkdirSync(dest, { recursive: true })
  writeFileSync(join(dest, 'keep.txt'), 'keep')
  const r = await installDshRuntime({ manifestUrl: `${base}/m.json`, destDir: dest, expectedVersion: '9.9.9', platformKey: 'linux-x64' })
  assert.equal(r.ok, false)
  assert.match((r as any).error, /sha256/)
  assert.ok(existsSync(join(dest, 'keep.txt')))
})

test('当前平台没有组件（macOS）时返回 unsupported 和中文提示', async () => {
  manifest = { version: '9.9.9', assets: { 'win32-x64': { url: 'files/good.tar.gz', sha256: sha(good) } } }
  const r = await installDshRuntime({ manifestUrl: `${base}/m.json`, destDir: join(root, 'c3', 'dsh'), expectedVersion: '9.9.9', platformKey: 'darwin-arm64' })
  assert.equal(r.ok, false)
  assert.equal((r as any).unsupported, true)
  assert.match((r as any).error, /macOS（darwin-arm64）/)
})

test('清单版本或包内版本与应用不符时拒绝；清单 404 时提示暂未上架', async () => {
  manifest = { version: '1.0.0', assets: {} }
  let r = await installDshRuntime({ manifestUrl: `${base}/m.json`, destDir: join(root, 'c4', 'dsh'), expectedVersion: '9.9.9', platformKey: 'linux-x64' })
  assert.match((r as any).error, /版本不匹配/)
  manifest = { version: '9.9.9', assets: { 'linux-x64': { url: 'files/wrong.tar.gz', sha256: sha(wrong) } } }
  r = await installDshRuntime({ manifestUrl: `${base}/m.json`, destDir: join(root, 'c4', 'dsh'), expectedVersion: '9.9.9', platformKey: 'linux-x64' })
  assert.match((r as any).error, /包内为 1\.0\.0/)
  assert.ok(!existsSync(join(root, 'c4', 'dsh')))
  r = await installDshRuntime({ manifestUrl: `${base}/nope.json`, destDir: join(root, 'c4', 'dsh'), expectedVersion: '9.9.9', platformKey: 'linux-x64' })
  assert.match((r as any).error, /暂未上架/)
})
