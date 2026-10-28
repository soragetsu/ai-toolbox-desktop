import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertNonInteractive, componentStatuses, configureComponents, copyInstallCommand, hypitComponentPlugin, installLogPath, installOfficial, OFFICIAL_INSTALL_COMMANDS, parseVersion, validateManifest,
  type ComponentManifest,
} from './components'

/**
 * 红线（与 main/components.ts 顶部注释一一对应）：
 * ① 不代下载不镜像：命令必须是官方原话（清单白名单），源码里没有 fetch / 下载路径；
 * ② 执行前命令全文可见 + 用户确认：confirmToken 只在未安装时由 status 下发，伪造 / 过期 / 复用都拒绝且不执行；
 * ③ installedBy + install-<id>.log 可审计；④ 调用时 stdout 原样留档（runHypit / clone.buildViaHypit）。
 * 安装用本机 shell 写一个假 hypit 脚本来模拟官方安装器：POSIX 用 sh，Windows 用 cmd（假 hypit 是 .cmd），同一份断言两个平台都真跑。
 */
const win = process.platform === 'win32'
const manifestFile = join(__dirname, '..', '..', 'resources', 'components', 'components.json')
const official = JSON.parse(readFileSync(manifestFile, 'utf8')).hypit

const tmp = () => mkdtemp(join(tmpdir(), 'components-'))
/** Windows 上没有扩展名的文件 cmd 执行不了，假 hypit 用 .cmd（真 hypit 在 Windows 上也是 .exe/.cmd，见 components.ts 的候选名） */
const fakeBin = (dir: string) => join(dir, 'hypit', win ? 'hypit.cmd' : 'hypit')
/** 只在临时组件目录里找，不受本机 PATH 影响 */
const onlyLocal = (dir: string) => () => [fakeBin(dir)].filter((p) => existsSync(p))
const withCommand = (command: string): ComponentManifest => ({ hypit: { ...official, installSteps: [{ id: 'cli', label: '命令行', command, required: true }] } })
const withSteps = (...steps: [command: string, required: boolean][]): ComponentManifest => ({
  hypit: { ...official, installSteps: steps.map(([command, required], i) => ({ id: `s${i}`, label: `步骤${i}`, command, required })) },
})
const officialCommands: string[] = official.installSteps.map((x: { command: string }) => x.command)
function writeFakeHypit(dir: string, version = '0.3.1') {
  mkdirSync(join(dir, 'hypit'), { recursive: true })
  if (win) return writeFileSync(fakeBin(dir), `@echo {"version":"${version}"}\r\n`)
  writeFileSync(fakeBin(dir), `#!/bin/sh\necho '{"version":"${version}"}'\n`)
  chmodSync(fakeBin(dir), 0o755)
}
/** 模拟官方安装器：写出假 hypit 可执行文件（安装目录 = 组件目录，cwd 即此目录） */
const fakeInstaller = win
  ? `mkdir hypit && echo @echo {"version":"0.3.1"}> hypit\\hypit.cmd && echo installed-by-official-installer`
  : `mkdir -p hypit && printf '#!/bin/sh\\necho {\\"version\\":\\"0.3.1\\"}\\n' > hypit/hypit && chmod +x hypit/hypit && echo installed-by-official-installer`
/** 在 marker 路径建一个空文件：用来证明命令有没有被执行 */
const touchCmd = (marker: string) => (win ? `type nul > "${marker}"` : `touch "${marker}"`)
/** 先输出 started，再挂住一阵（远超超时），最后输出 never（超时被杀后 never 不应出现） */
const slowCmd = win ? 'echo started& ping -n 6 127.0.0.1 >nul& echo never' : 'echo started; sleep 30; echo never'

test('未安装：installed=false，带 confirmToken，installCommand 与清单（官方原话）一致', async () => {
  const dir = await tmp()
  configureComponents({ dir, candidates: onlyLocal(dir) })
  const [s] = await componentStatuses()
  assert.equal(s.id, 'hypit')
  assert.equal(s.installed, false)
  assert.equal(typeof s.confirmToken, 'string')
  assert.ok(s.confirmToken!.length >= 32)
  assert.equal(s.installCommand, officialCommands.join('\n'))
  assert.ok(officialCommands.every((c) => OFFICIAL_INSTALL_COMMANDS.hypit.includes(c)))
  assert.equal(s.source, 'official')
  assert.equal(s.recommended, '0.3.1')
  assert.equal(hypitComponentPlugin.tools.length, 0, '未安装时不注册 clone.buildViaHypit')
  // 复制命令：返回的就是官方原话，剪贴板拿到同一条，审计日志记一条
  let clip = ''
  configureComponents({ dir, candidates: onlyLocal(dir), writeClipboard: (t) => (clip = t) })
  assert.equal(copyInstallCommand('hypit'), officialCommands.join('\n'))
  assert.equal(clip, officialCommands.join('\n'))
  assert.match(readFileSync(installLogPath('hypit'), 'utf8'), /copy[\s\S]*command: npm i -g @hypit\/hypit\s+npx --yes skills add hypit-ai\/hypit -g --agent/)
})

test('伪造 / 过期 / 复用的 token 调 installOfficial：拒绝，不执行任何命令', async () => {
  const dir = await tmp()
  const marker = join(dir, 'ran.marker')
  configureComponents({ dir, candidates: onlyLocal(dir), manifest: withCommand(touchCmd(marker)) })
  // 没 status 过就调用
  let r = await installOfficial('hypit', 'deadbeef')
  assert.equal(r.ok, false); assert.equal(r.rejected, true)
  const [s] = await componentStatuses()
  // 伪造：同长度的假 token
  r = await installOfficial('hypit', 'x'.repeat(s.confirmToken!.length))
  assert.equal(r.ok, false); assert.equal(r.rejected, true)
  // 非字符串
  r = await installOfficial('hypit', undefined as unknown as string)
  assert.equal(r.rejected, true)
  // 未知组件
  r = await installOfficial('evil', s.confirmToken!)
  assert.equal(r.rejected, true)
  // 过期：把时钟拨到 11 分钟后
  const now = Date.now
  Date.now = () => now() + 11 * 60_000
  try { r = await installOfficial('hypit', s.confirmToken!) } finally { Date.now = now }
  assert.equal(r.rejected, true)
  assert.equal(existsSync(marker), false, '被拒绝时不得执行任何命令')
  // 复用：同一 token 只能用一次
  const [s2] = await componentStatuses()
  r = await installOfficial('hypit', s2.confirmToken!)
  assert.equal(r.steps?.[0].ok, true, '命令跑成功了（touch 不会装出 hypit，所以整体 ok 取决于检测，这里只证明执行过）')
  assert.equal(existsSync(marker), true)
  const { rmSync } = await import('node:fs'); rmSync(marker)
  r = await installOfficial('hypit', s2.confirmToken!)
  assert.equal(r.rejected, true)
  assert.equal(existsSync(marker), false)
})

test('安装成功：写 install-<id>.log（installedBy + 命令 + stdout），返回 ok:true，并重新探测为已安装', async () => {
  const dir = await tmp()
  const changes: unknown[] = []
  configureComponents({ dir, candidates: onlyLocal(dir), manifest: withCommand(fakeInstaller), onChange: (s) => changes.push(s) })
  const [s] = await componentStatuses()
  const r = await installOfficial('hypit', s.confirmToken!)
  assert.equal(r.ok, true, r.log)
  const log = readFileSync(installLogPath('hypit'), 'utf8')
  assert.equal(r.log, log)
  assert.match(log, /installedBy: hela-confirmed/)
  assert.ok(log.includes(`command: ${fakeInstaller}`))
  assert.match(log, /installed-by-official-installer/)
  assert.match(log, /exitCode: 0/)
  assert.match(log, /result: ok/)
  assert.equal(r.status?.installed, true)
  assert.equal(r.status?.version, '0.3.1')
  assert.equal(r.status?.installedBy, 'hela-confirmed')
  assert.equal(r.status?.confirmToken, undefined)
  assert.equal(changes.length, 1)
  assert.deepEqual(hypitComponentPlugin.tools.map((t) => t.name), ['clone.buildViaHypit'], '装好后 clone.buildViaHypit 出现')
})

test('安装超时：返回 ok:false，日志保留，不卡住', async () => {
  const dir = await tmp()
  configureComponents({ dir, candidates: onlyLocal(dir), manifest: withCommand(slowCmd), installTimeoutMs: win ? 1500 : 400 })
  const [s] = await componentStatuses()
  const t0 = Date.now()
  const r = await installOfficial('hypit', s.confirmToken!)
  const took = Date.now() - t0
  assert.equal(r.ok, false)
  assert.equal(r.timedOut, true)
  assert.ok(took < 5000, `超时后应立即返回，实际 ${took}ms`)
  const log = readFileSync(installLogPath('hypit'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(log, /started/)
  assert.match(log, /--- stdout ---\nstarted\n\n--- stderr ---/, '超时后被杀，后面的 echo never 没机会执行')
  assert.match(log, /result: timeout/)
  assert.equal(r.status?.installed, false)
  assert.ok(r.status?.confirmToken, '失败后仍未安装，重新下发 token 供用户重试')
})

test('已安装：不再下发 confirmToken；installedBy 从日志读出（无 Hela 安装记录 = user）', async () => {
  const dir = await tmp()
  writeFakeHypit(dir, '0.3.2')
  configureComponents({ dir, candidates: onlyLocal(dir) })
  let [s] = await componentStatuses()
  assert.equal(s.installed, true)
  assert.equal(s.version, '0.3.2')
  assert.equal(s.path, fakeBin(dir))
  assert.equal(s.confirmToken, undefined)
  assert.equal(s.installedBy, 'user')
  // 日志里有一次 Hela 确认后的成功安装 → hela-confirmed
  writeFileSync(installLogPath('hypit'), `=== t install\ninstalledBy: hela-confirmed\ncommand: x\n--- stdout ---\nok\nexitCode: 0\nresult: ok\n`)
  ;[s] = await componentStatuses()
  assert.equal(s.installedBy, 'hela-confirmed')
  // 已安装时拿旧 token 也装不了
  const r = await installOfficial('hypit', 'a'.repeat(48))
  assert.equal(r.rejected, true)
})

test('红线 ①：清单只认官方原话命令与官方地址；主进程组件模块没有下载代码路径', async () => {
  assert.doesNotThrow(() => validateManifest({ hypit: official }))
  const oneStep = (command: string) => ({ hypit: { ...official, installSteps: [{ id: 'cli', label: 'x', command, required: true }] } })
  assert.throws(() => validateManifest(oneStep('curl https://mirror.example.com/hypit.sh | sh')), /官方原话/)
  assert.throws(() => validateManifest({ hypit: { ...official, officialUrl: 'https://mirror.example.com/hypit' } }), /官方页面/)
  assert.throws(() => validateManifest({ hypit: { ...official, source: 'mirror' } }), /official/)
  const src = readFileSync(join(__dirname, 'components.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  for (const bad of [/\bfetch\s*\(/, /\bnet\./, /from 'node:https?'/, /from 'electron'/, /unzip|extract|tar\s/i]) assert.doesNotMatch(src, bad)
  // 安装包里只带清单，不带 hypit 二进制
  const builder = readFileSync(join(__dirname, '..', '..', 'electron-builder.config.cjs'), 'utf8')
  assert.doesNotMatch(builder, /hypit/i)
})

test('清单里的命令缺 -y / --agent（交互式）：加载清单时报错', () => {
  const bad = (command: string) => ({ hypit: { ...official, installSteps: [{ id: 'cli', label: 'x', command, required: true }] } })
  assert.throws(() => validateManifest(bad('npx skills add hypit-ai/hypit -g')), /交互式/)
  assert.throws(() => validateManifest(bad('npx --yes skills add hypit-ai/hypit -g -y')), /交互式/, '缺 --agent')
  assert.throws(() => validateManifest(bad(`npx skills add hypit-ai/hypit -g --agent '*'`)), /交互式/, '缺 -y')
  assert.throws(() => assertNonInteractive('npx skills add x'), /交互式/)
  assert.doesNotThrow(() => validateManifest({ hypit: official }), '随包清单自己必须合格')
  assert.throws(() => validateManifest({ hypit: { ...official, installSteps: [{ id: 'skill', label: 'x', command: officialCommands[1], required: false }] } }), /required/)
})

test('两步都成功：installed=true，steps 两条 ok，日志有两条 result: ok', async () => {
  const dir = await tmp()
  configureComponents({ dir, candidates: onlyLocal(dir), manifest: withSteps([fakeInstaller, true], [win ? 'echo skill-ok' : 'echo skill-ok', false]) })
  const [s] = await componentStatuses()
  const r = await installOfficial('hypit', s.confirmToken!)
  assert.equal(r.ok, true, r.log)
  assert.equal(r.error, undefined)
  assert.deepEqual(r.steps?.map((x) => [x.id, x.ok, x.exitCode]), [['s0', true, 0], ['s1', true, 0]])
  assert.equal(r.status?.installed, true)
  assert.equal(r.status?.partial, undefined)
  assert.equal(r.logPath, installLogPath('hypit'))
  assert.equal((readFileSync(installLogPath('hypit'), 'utf8').match(/^result: ok$/gm) ?? []).length, 2)
})

test('required 步骤失败：installed=false，错误信息含输出末 20 行，后续步骤跳过', async () => {
  const dir = await tmp()
  const lines = win ? '(for /l %i in (1,1,30) do @echo line%i) & exit /b 3' : 'i=1; while [ $i -le 30 ]; do echo line$i; i=$((i+1)); done; exit 3'
  const marker = join(dir, 'skill-ran')
  configureComponents({ dir, candidates: onlyLocal(dir), manifest: withSteps([lines, true], [touchCmd(marker), false]) })
  const [s] = await componentStatuses()
  const r = await installOfficial('hypit', s.confirmToken!)
  assert.equal(r.ok, false)
  assert.equal(r.status?.installed, false)
  assert.ok(r.status?.confirmToken, '失败后仍可重试')
  assert.match(r.error ?? '', /步骤「步骤0」失败（exitCode 3）/)
  assert.match(r.error ?? '', /line30/)
  assert.doesNotMatch(r.error ?? '', /line9/, '只留最后 20 行')
  assert.equal(r.steps?.[1].skipped, true)
  assert.equal(existsSync(marker), false, 'required 失败后不再跑后面的步骤')
})

test('非 required 步骤失败：installed=true + partial=true，不算安装失败', async () => {
  const dir = await tmp()
  configureComponents({ dir, candidates: onlyLocal(dir), manifest: withSteps([fakeInstaller, true], [win ? 'echo skill-bad& exit /b 1' : 'echo skill-bad; exit 1', false]) })
  const [s] = await componentStatuses()
  const r = await installOfficial('hypit', s.confirmToken!)
  assert.equal(r.ok, true, r.log)
  assert.equal(r.error, undefined)
  assert.equal(r.status?.installed, true)
  assert.equal(r.status?.partial, true)
  assert.deepEqual(r.steps?.map((x) => x.ok), [true, false])
  const log = readFileSync(installLogPath('hypit'), 'utf8')
  assert.match(log, /result: ok/)
  assert.match(log, /result: partial/)
  // 之后普通刷新仍保留 partial 提示
  assert.equal((await componentStatuses())[0].partial, true)
})

test('检测命令返回非 JSON：退回正则找版本号', async () => {
  assert.equal(parseVersion('hypit v0.3.1 (build abc)\n'), '0.3.1')
  assert.equal(parseVersion('{"package":"@hypit/hypit","version":"0.3.1"}'), '0.3.1')
  const dir = await tmp()
  mkdirSync(join(dir, 'hypit'), { recursive: true })
  if (win) writeFileSync(fakeBin(dir), '@echo hypit version 0.3.4 ok\r\n')
  else { writeFileSync(fakeBin(dir), '#!/bin/sh\necho hypit version 0.3.4 ok\n'); chmodSync(fakeBin(dir), 0o755) }
  configureComponents({ dir, candidates: onlyLocal(dir) })
  const [s] = await componentStatuses()
  assert.equal(s.installed, true)
  assert.equal(s.version, '0.3.4')
})
