import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { artifactReadRoots, resolveInWorkspace } from '@toolbox/plugin-sdk'
import { ArtifactReadGate } from '../src/dsh/artifact-read'
import { BuiltinPolicy } from '../src/dsh/builtin-policy'
import { workspaceNote } from '../src/office/engines'

// P2-10：read / read_image 可以只读 data/ 下的工具产物（assets / clone / render），写仍只准本任务工作区
const WIN = process.platform === 'win32'
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'artifact-read-')))
const data = join(root, 'data')
const ws = join(root, 'workspaces', 'task-1')
const outside = join(root, 'outside')
for (const d of [join(data, 'assets', 'ref1'), join(data, 'clone', 'p'), join(data, 'render', 'preview-1'), join(data, 'assets-evil'), join(root, 'data-evil', 'assets'), ws, outside]) mkdirSync(d, { recursive: true })
const structure = join(data, 'assets', 'ref1', 'structure.json')
writeFileSync(structure, '{"v":2}')
writeFileSync(join(data, 'render', 'preview-1', 'f000050.png'), 'png')
writeFileSync(join(data, 'clone', 'p', 'report.md'), '# r')
writeFileSync(join(data, 'service-config.json'), '{"secret":"x"}')
writeFileSync(join(data, 'assets-evil', 'x.json'), '{}')
writeFileSync(join(root, 'data-evil', 'assets', 'x.json'), '{}')
writeFileSync(join(outside, 'secret.txt'), 'secret')

const SID = 'office-editor'
function gate(o: { allowed?: string[]; dataDir?: string; workspace?: string | undefined } = {}) {
  const allowed = o.allowed ?? ['read', 'write', 'edit', 'read_image']
  const wsOf = (sid: string) => (sid === SID ? ('workspace' in o ? o.workspace : ws) : undefined)
  const inner = new BuiltinPolicy({ allowed: (sid) => (sid === SID ? allowed : []), workspaceOf: wsOf, shellSwitch: () => ({ ok: true }) })
  return new ArtifactReadGate(inner, { workspaceOf: wsOf, dataDir: o.dataDir ?? data })
}
const verdict = (g: ArtifactReadGate, name: string, file_path: string, extra: Record<string, unknown> = {}) => g.check({ name, args: { file_path, ...extra }, sessionId: SID })
const ok = async (g: ArtifactReadGate, name: string, p: string, extra?: Record<string, unknown>) => (await verdict(g, name, p, extra)).ok

test('只读产物：data/assets/<id>/structure.json、render 帧、clone 报告可 read / read_image', async () => {
  const g = gate()
  assert.equal(await ok(g, 'read', structure), true)
  assert.equal(await ok(g, 'read', join(data, 'clone', 'p', 'report.md')), true)
  assert.equal(await ok(g, 'read_image', join(data, 'render', 'preview-1', 'f000050.png')), true)
  // path 参数名同样认
  assert.equal((await g.check({ name: 'read', args: { path: structure }, sessionId: SID })).ok, true)
  // 工作区内照旧
  assert.equal(await ok(g, 'read', 'notes.md'), true)
  assert.equal(await ok(g, 'write', 'notes.md'), true)
})

test('写 data/ 仍拒：write / edit 指向产物目录一律拒绝', async () => {
  const g = gate()
  for (const name of ['write', 'edit']) {
    const v = await verdict(g, name, structure)
    assert.equal(v.ok, false, name)
    assert.match((v as { error: string }).error, /路径不在工作区里/)
    assert.equal(await ok(g, name, join(data, 'render', 'new.png')), false, name)
  }
})

test('工作区外任意路径仍拒，并提示产物可只读', async () => {
  const g = gate()
  const v = await verdict(g, 'read', join(outside, 'secret.txt'))
  assert.equal(v.ok, false)
  assert.match((v as { error: string }).error, /路径不在工作区里/)
  assert.match((v as { error: string }).error, /只读查看/)
  assert.equal(await ok(g, 'read_image', join(outside, 'x.png')), false)
  // data/ 根下、但不是产物目录（客服配置等）
  assert.equal(await ok(g, 'read', join(data, 'service-config.json')), false)
  assert.equal(await ok(g, 'read', data), false)
  // 别的任务工作区
  assert.equal(await ok(g, 'read', join(root, 'workspaces', 'task-2', 'a.txt')), false)
})

test('前缀伪装：data-evil / assets-evil 不算产物目录', async () => {
  const g = gate()
  assert.equal(await ok(g, 'read', join(root, 'data-evil', 'assets', 'x.json')), false)
  assert.equal(await ok(g, 'read', join(data, 'assets-evil', 'x.json')), false)
  assert.equal(await ok(g, 'read', join(data, 'assetsx')), false)
})

test('路径穿越：.. 回退、相对路径绕到 data、产物目录里跳出去都拒', async () => {
  const g = gate()
  assert.equal(await ok(g, 'read', join(data, 'assets', '..', 'service-config.json')), false)
  assert.equal(await ok(g, 'read', `${join(data, 'assets', 'ref1')}${WIN ? '\\' : '/'}..${WIN ? '\\' : '/'}..${WIN ? '\\' : '/'}service-config.json`), false)
  assert.equal(await ok(g, 'read', `${join(data, 'assets')}/../../outside/secret.txt`), false)
  // 只读根不接受 ..（即使最终落在产物目录里）：要用工具回传的绝对路径
  const v = await verdict(g, 'read', '../../data/assets/ref1/structure.json')
  assert.equal(v.ok, false)
  assert.match((v as { error: string }).error, /不要带 \.\./)
  assert.equal(await ok(g, 'read', `${join(data, 'assets', 'ref1')}/../ref1/structure.json`), false)
})

test('Windows：大小写 / 斜杠差异放行，盘符差异、UNC、\\\\?\\、备用数据流、设备名拒绝', { skip: !WIN }, async () => {
  const g = gate()
  assert.equal(await ok(g, 'read', structure.toUpperCase()), true)
  assert.equal(await ok(g, 'read', structure.replace(/\\/g, '/')), true)
  // 选一个本机不存在的盘符（映射的网络盘会让 realpath 很慢）
  const letter = [...'QRSTUVWXYB'].find((l) => l !== structure[0].toUpperCase() && !existsSync(`${l}:\\`)) ?? 'Q'
  const otherDrive = letter + structure.slice(1)
  assert.equal(await ok(g, 'read', otherDrive), false)
  const drive = structure[0]
  assert.equal(await ok(g, 'read', `\\\\localhost\\${drive}$${structure.slice(2)}`), false)
  assert.equal(await ok(g, 'read', `\\\\?\\${structure}`), false)
  assert.equal(await ok(g, 'read', `//?/${structure}`), false)
  assert.equal(await ok(g, 'read', `${structure}:hidden`), false)
  assert.equal(await ok(g, 'read', join(data, 'assets', 'ref1', 'CON')), false)
  // 段尾的点 / 空格（Windows 会去掉）组成的 ..
  assert.equal(await ok(g, 'read', `${join(data, 'assets')}\\.. \\service-config.json`), false)
  assert.equal(await ok(g, 'read', `${join(data, 'assets')}\\...\\service-config.json`), false)
})

test('符号链接 / junction：产物目录里指向外面的链接拒绝；产物目录本身被换成链接时整个根作废', async () => {
  const link = (target: string, at: string) => {
    try {
      symlinkSync(target, at, WIN ? 'junction' : 'dir')
      return true
    } catch (e: any) {
      if (e?.code === 'EPERM') return false
      throw e
    }
  }
  const g = gate()
  if (link(outside, join(data, 'assets', 'escape'))) assert.equal(await ok(g, 'read', join(data, 'assets', 'escape', 'secret.txt')), false)
  // 工作区里放指向产物目录的链接：读放行（真实路径在产物目录），写拒绝（不在工作区）
  if (link(join(data, 'assets'), join(ws, 'peek'))) {
    assert.equal(await ok(g, 'read', 'peek/ref1/structure.json'), true)
    assert.equal(await ok(g, 'write', 'peek/ref1/structure.json'), false)
    assert.equal(await ok(g, 'edit', join(ws, 'peek', 'ref1', 'structure.json')), false)
  }
  // data2/assets 是指向 outside 的 junction → 不再是只读根
  const data2 = join(root, 'data2')
  mkdirSync(data2, { recursive: true })
  if (link(outside, join(data2, 'assets'))) {
    assert.equal(artifactReadRoots(data2).some((r) => r.toLowerCase().includes('outside')), false)
    assert.equal(await ok(gate({ dataDir: data2 }), 'read', join(data2, 'assets', 'secret.txt')), false)
  }
})

test('前置检查照旧：没授予 read、申请提权、没有任务工作区、file_path 与 path 不一致都拒', async () => {
  assert.equal(await ok(gate({ allowed: ['write'] }), 'read', structure), false)
  assert.equal(await ok(gate({ allowed: ['read'] }), 'read_image', structure), false)
  assert.equal(await ok(gate(), 'read', structure, { sandbox_permissions: 'danger-full-access' }), false)
  assert.equal(await ok(gate({ workspace: undefined }), 'read', structure), false)
  assert.equal((await gate().check({ name: 'read', args: { file_path: structure }, sessionId: 'toolbox-x' })).ok, false)
  assert.equal(await ok(gate(), 'read', structure, { path: join(outside, 'secret.txt') }), false)
  // dataDir 缺失 / 非绝对路径：没有只读根
  assert.equal(await ok(gate({ dataDir: '' }), 'read', structure), false)
  assert.equal(await ok(gate({ dataDir: 'data' }), 'read', structure), false)
})

test('resolveInWorkspace：默认（写）模式不认只读根；artifactReadRoots 只给 assets / clone / render', () => {
  const roots = artifactReadRoots(data)
  assert.equal(roots.length, 3)
  assert.equal(resolveInWorkspace(structure, { workspace: ws, readRoots: roots }).ok, false)
  assert.equal(resolveInWorkspace(structure, { workspace: ws, mode: 'write', readRoots: roots }).ok, false)
  const r = resolveInWorkspace(structure, { workspace: ws, mode: 'read', readRoots: roots })
  assert.equal(r.ok && r.root, 'read')
  const w = resolveInWorkspace('a/b.txt', { workspace: ws })
  assert.equal(w.ok && w.root, 'workspace')
  assert.equal(resolveInWorkspace('', { workspace: ws, mode: 'read', readRoots: roots }).ok, false)
  assert.equal(resolveInWorkspace(structure, { workspace: ws, mode: 'read', readRoots: ['relative/assets'] }).ok, false)
})

test('workspaceNote：有读写能力时告诉员工产物可只读查看', () => {
  assert.match(workspaceNote({ capabilities: ['writeFiles'] }, '/w', 'linux'), /只读查看/)
  assert.doesNotMatch(workspaceNote({ capabilities: [] }, '/w', 'linux'), /只读查看/)
})

// 剪辑师只读 hypit skill 目录（docs/DSH.md）：只放行这一个目录、只读，其他员工 / 工作区外路径 / 写一律照旧拒绝
test('hypit skill：剪辑师可只读 ~/.agents/skills/hypit，别的员工、别的路径、写都拒', async () => {
  const { hypitSkillReadRootsFor } = await import('@toolbox/office')
  const skill = join(root, 'home', '.agents', 'skills', 'hypit')
  const sibling = join(root, 'home', '.agents', 'skills', 'other')
  mkdirSync(join(skill, 'references', 'production'), { recursive: true })
  mkdirSync(sibling, { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), '# hypit')
  writeFileSync(join(skill, 'references', 'production', 'a.md'), 'a')
  writeFileSync(join(sibling, 'SKILL.md'), '# other')
  writeFileSync(join(root, 'home', 'secret.txt'), 'secret')
  const sids = ['office-editor', 'office-editor@task-1', 'office-writer', 'office-writer@task-1', 'toolbox-x']
  const g = new ArtifactReadGate(
    new BuiltinPolicy({ allowed: (sid) => (sids.includes(sid) ? ['read', 'write', 'edit', 'read_image'] : []), workspaceOf: (sid) => (sids.includes(sid) ? ws : undefined), shellSwitch: () => ({ ok: true }) }),
    { workspaceOf: (sid) => (sids.includes(sid) ? ws : undefined), dataDir: data, extraReadRoots: (sid) => hypitSkillReadRootsFor(sid, [skill]) },
  )
  const check = async (sid: string, name: string, file_path: string) => (await g.check({ name, args: { file_path }, sessionId: sid })).ok
  for (const sid of ['office-editor', 'office-editor@task-1']) {
    // 放行目录可读（含子目录）
    assert.equal(await check(sid, 'read', join(skill, 'SKILL.md')), true, sid)
    assert.equal(await check(sid, 'read', join(skill, 'references', 'production', 'a.md')), true, sid)
    assert.equal(await check(sid, 'read_image', join(skill, 'x.png')), true, sid)
    // 写 / 编辑仍拒
    assert.equal(await check(sid, 'write', join(skill, 'SKILL.md')), false, sid)
    assert.equal(await check(sid, 'edit', join(skill, 'SKILL.md')), false, sid)
    assert.equal(await check(sid, 'write', join(skill, 'new.md')), false, sid)
    // 其他工作区外路径仍拒：相邻 skill、上级目录、家目录文件、.. 跳出、前缀伪装
    assert.equal(await check(sid, 'read', join(sibling, 'SKILL.md')), false, sid)
    assert.equal(await check(sid, 'read', join(root, 'home', '.agents', 'skills')), false, sid)
    assert.equal(await check(sid, 'read', join(root, 'home', 'secret.txt')), false, sid)
    assert.equal(await check(sid, 'read', `${skill}/../other/SKILL.md`), false, sid)
    assert.equal(await check(sid, 'read', `${skill}-evil/SKILL.md`), false, sid)
    assert.equal(await check(sid, 'read', join(outside, 'secret.txt')), false, sid)
  }
  // 别的员工 / 非办公室会话读不到
  for (const sid of ['office-writer', 'office-writer@task-1', 'toolbox-x']) assert.equal(await check(sid, 'read', join(skill, 'SKILL.md')), false, sid)
  // 拒绝时给剪辑师提示绝对路径
  const v = await g.check({ name: 'read', args: { file_path: join(root, 'home', 'secret.txt') }, sessionId: 'office-editor' })
  assert.match((v as { error: string }).error, /hypit/)
})

test('hypit skill：放行根被换成指向家目录 / 数据目录的链接时整根作废', async () => {
  const { confinedReadRoots } = await import('../src/dsh/artifact-read')
  const home = join(root, 'home2')
  mkdirSync(join(home, '.agents', 'skills'), { recursive: true })
  writeFileSync(join(home, 'secret.txt'), 'secret')
  const skill = join(home, '.agents', 'skills', 'hypit')
  try {
    symlinkSync(home, skill, WIN ? 'junction' : 'dir')
  } catch (e: any) {
    if (e?.code === 'EPERM') return
    throw e
  }
  assert.deepEqual(confinedReadRoots([skill], [home]), [])
  assert.deepEqual(confinedReadRoots([join(root, 'nope')], [home]), [], '不存在的目录不算')
  assert.deepEqual(confinedReadRoots(['relative/hypit'], [home]), [], '相对路径不算')
  assert.deepEqual(confinedReadRoots([data], [data]), [], '数据目录本身不算')
  assert.deepEqual(confinedReadRoots([root], [ws]), [], '工作区上级不算')
})
