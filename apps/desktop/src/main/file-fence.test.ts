import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fencedFileOps, serveAsset, serveMedia, type Fence } from './file-fence'
import { ReadGrants } from './read-grants'
import { assertReadable, ACCESS_OUTSIDE_ERROR } from './read-guard'
import { isSameOrInside } from './asset-roots'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'ff-')))
const data = join(base, 'data'), ws = join(base, 'workspaces'), other = join(base, 'other'), evil = join(base, 'data-evil'), picked = join(base, 'picked')
for (const d of [data, ws, other, evil, picked, join(picked, 'sub')]) mkdirSync(d)
const BYTES = Buffer.from('0123456789abcdefghij') // 20 字节的假 mp4
writeFileSync(join(data, 'a.mp4'), BYTES)
writeFileSync(join(ws, 'b.mp4'), BYTES)
writeFileSync(join(other, 'secret.mp4'), BYTES)
writeFileSync(join(other, 'chosen.png'), BYTES)
writeFileSync(join(evil, 'x.mp4'), BYTES)
writeFileSync(join(picked, 'sub', 'clip.mp4'), BYTES)
mkdirSync(join(data, 'folder'))
const roots = [data, ws]
let grantList: string[] = []
const fence: Fence = { roots: () => roots, grants: () => grantList }

/** 尽量建一个指向根外的 junction（Windows 不需要管理员），失败退回目录符号连结；都不行返回 false */
function linkOut(link: string, target: string) {
  try { symlinkSync(target, link, 'junction'); return true } catch {}
  try { symlinkSync(target, link, 'dir'); return true } catch { return false }
}
const junction = join(data, 'jn')
const hasJunction = linkOut(junction, other)

const media = (p: string, range?: string) =>
  serveMedia(new Request(`toolbox-media://local/?path=${encodeURIComponent(p)}`, range ? { headers: { range } } : undefined), fence)

test('toolbox-media：data/ 与 workspaces/ 内的 mp4 可播，Range 返回 206', async () => {
  for (const p of [join(data, 'a.mp4'), join(ws, 'b.mp4')]) {
    const full = await media(p)
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('accept-ranges'), 'bytes')
    assert.equal(full.headers.get('content-type'), 'video/mp4')
    assert.equal(Buffer.from(await full.arrayBuffer()).toString(), BYTES.toString())
    const part = await media(p, 'bytes=5-9')
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-range'), 'bytes 5-9/20')
    assert.equal(Buffer.from(await part.arrayBuffer()).toString(), '56789')
    const tail = await media(p, 'bytes=-4')
    assert.equal(tail.status, 206)
    assert.equal(Buffer.from(await tail.arrayBuffer()).toString(), 'ghij')
    assert.equal((await media(p, 'bytes=30-40')).status, 416)
  }
})
test('toolbox-media：根外 / 穿越 / 前缀伪装 / 不存在一律 403', async () => {
  grantList = []
  for (const p of [join(other, 'secret.mp4'), join(data, '..', 'other', 'secret.mp4'), join(evil, 'x.mp4'), join(data, 'nope.mp4'), join(other, 'nope.mp4'), 'secret.mp4']) {
    assert.equal((await media(p)).status, 403, p)
  }
  assert.equal((await media(join(data, 'a.txt'))).status, 403) // 扩展名白名单照旧
})
test('toolbox-media（Windows）：大小写不同仍放行，UNC / \\\\?\\ 长路径前缀 / 其它盘一律 403', { skip: process.platform !== 'win32' }, async () => {
  assert.equal((await media(join(data, 'a.mp4').toUpperCase())).status, 200)
  for (const p of ['\\\\127.0.0.1\\c$\\Windows\\win.ini.mp4', `\\\\?\\${join(other, 'secret.mp4')}`, 'Z:\\secret.mp4']) {
    assert.equal((await media(p)).status, 403, p)
  }
})
test('toolbox-media：junction / 符号连结逃逸 403', async (t) => {
  if (!hasJunction) return t.skip('无法创建 junction / 符号连结')
  assert.equal((await media(join(junction, 'secret.mp4'))).status, 403)
})
test('toolbox-media：用户亲自选择过的根外文件 / 文件夹放行，其兄弟文件仍 403', async () => {
  grantList = [join(other, 'chosen.png'), picked]
  assert.equal((await media(join(other, 'chosen.png'))).status, 200)
  assert.equal((await media(join(picked, 'sub', 'clip.mp4'))).status, 200)
  assert.equal((await media(join(other, 'secret.mp4'))).status, 403)
  assert.equal((await media(join(picked, '..', 'other', 'secret.mp4'))).status, 403)
  grantList = []
})

test('toolbox-asset：根内放行（realpath 后交给 fetch），根外 / junction / 前缀伪装 404', async () => {
  const fetched: string[] = []
  const fetchFile = async (url: string) => { fetched.push(url); return new Response('ok') }
  const asset = (p: string) => serveAsset(new Request(`toolbox-asset://local/${encodeURIComponent(p)}`), roots, fetchFile)
  assert.equal((await asset(join(data, 'a.mp4'))).status, 200)
  assert.equal((await asset(join(ws, 'b.mp4'))).status, 200)
  assert.deepEqual(fetched, [pathToFileURL(join(data, 'a.mp4')).toString(), pathToFileURL(join(ws, 'b.mp4')).toString()])
  for (const p of [join(other, 'secret.mp4'), join(evil, 'x.mp4'), join(data, '..', 'other', 'secret.mp4'), join(data, 'nope.mp4')]) {
    assert.equal((await asset(p)).status, 404, p)
  }
  if (hasJunction) assert.equal((await asset(join(junction, 'secret.mp4'))).status, 404)
  assert.equal(fetched.length, 2)
})

test('files:showInFolder / openPath / openDir：根内放行（传真实路径），根外与不存在同样拒绝', async () => {
  const calls: string[] = []
  const ops = fencedFileOps(fence, { showItemInFolder: (p) => void calls.push(`show:${p}`), openPath: async (p) => (calls.push(`open:${p}`), '') })
  await ops.showInFolder(join(data, 'a.mp4'))
  await ops.openPath(join(ws, 'b.mp4'))
  await ops.openDir(join(ws, 'b.mp4'))
  assert.deepEqual(calls, [`show:${join(data, 'a.mp4')}`, `open:${join(ws, 'b.mp4')}`, `open:${ws}`])
  for (const p of [join(other, 'secret.mp4'), join(other, 'nope.exe'), join(evil, 'x.mp4'), join(data, '..', 'other', 'secret.mp4'), data, 42, undefined]) {
    await assert.rejects(ops.showInFolder(p), { message: ACCESS_OUTSIDE_ERROR })
    await assert.rejects(ops.openPath(p), { message: ACCESS_OUTSIDE_ERROR })
    await assert.rejects(ops.openDir(p), { message: ACCESS_OUTSIDE_ERROR })
  }
  if (hasJunction) await assert.rejects(ops.openPath(join(junction, 'secret.mp4')), { message: ACCESS_OUTSIDE_ERROR })
  assert.equal(calls.length, 3)
})
test('files:isDir：根内 / 授权文件夹如实返回；根外存在的目录与不存在一样是 false', async () => {
  const ops = fencedFileOps(fence, { showItemInFolder: () => {}, openPath: async () => '' })
  assert.equal(await ops.isDir(join(data, 'folder')), true)
  assert.equal(await ops.isDir(join(data, 'a.mp4')), false)
  assert.equal(await ops.isDir(other), false)
  assert.equal(await ops.isDir(join(other, 'nope')), false)
  assert.equal(await ops.isDir(evil), false)
  assert.equal(await ops.isDir(base), false)
  if (hasJunction) assert.equal(await ops.isDir(junction), false)
  grantList = [picked]
  assert.equal(await ops.isDir(picked), true) // 拖入的文件夹本身
  assert.equal(await ops.isDir(join(picked, 'sub')), true)
  assert.equal(await ops.isDir(other), false)
  grantList = []
})

test('assertReadable：授权里的文件只放行自己，授权文件夹放行自身与其内；junction 指出授权外被拒', async (t) => {
  const granted = [join(other, 'chosen.png'), picked]
  assert.equal(await assertReadable(roots, join(other, 'chosen.png'), { granted }), join(other, 'chosen.png'))
  assert.equal(await assertReadable(roots, picked, { granted }), picked)
  await assert.rejects(assertReadable(roots, join(other, 'secret.mp4'), { granted }))
  await assert.rejects(assertReadable(roots, join(base, 'picked-evil'), { granted }))
  const link = join(picked, 'out')
  if (!linkOut(link, other)) return t.skip('无法创建 junction / 符号连结')
  await assert.rejects(assertReadable(roots, join(link, 'secret.mp4'), { granted }))
})

test('isSameOrInside：自身 / 其内为 true，兄弟前缀与上级为 false', () => {
  assert.equal(isSameOrInside(picked, picked), true)
  assert.equal(isSameOrInside(picked, join(picked, 'sub', 'x')), true)
  assert.equal(isSameOrInside(picked, `${picked}-evil`), false)
  assert.equal(isSameOrInside(picked, base), false)
  assert.equal(isSameOrInside(picked, 1 as any), false)
})

test('ReadGrants：去重、持久化、拒收相对路径与文件系统根、超上限丢最旧', () => {
  const file = join(base, 'read-grants.json')
  const g = new ReadGrants(file, 3)
  const fsRoot = parse(base).root
  g.add([join(other, 'chosen.png'), 'relative.mp4', fsRoot, 1, '', `${other}\0x`])
  g.add([join(other, 'chosen.png'), picked])
  assert.deepEqual(g.list(), [join(other, 'chosen.png'), picked])
  assert.deepEqual(new ReadGrants(file, 3).list(), [join(other, 'chosen.png'), picked]) // 重启后仍在
  g.add([join(base, 'a'), join(base, 'b')])
  assert.deepEqual(g.list(), [picked, join(base, 'a'), join(base, 'b')])
  writeFileSync(file, '{坏 json')
  assert.deepEqual(new ReadGrants(file).list(), [])
})
