import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadChat, saveChat } from './chat-store'

const dir = () => mkdtemp(join(tmpdir(), 'chat-store-'))

test('存 → 读 往返：对话 id、标题、消息、taskId、files 全等', async () => {
  const file = join(await dir(), 'chat', 'threads.json')
  const conversations = [{
    id: 'c-1',
    taskId: 't-9',
    createdAt: 1,
    threads: { group: [
      { kind: 'user', id: 'u1', text: '做个视频', mentions: [], files: [{ kind: 'video', name: 'a.mp4', path: 'C:\a.mp4' }], workDir: 'C:\proj' },
      { kind: 'expert', id: 'e1', expert: 'host', parts: [{ kind: 'text', text: '好的' }], done: true },
      { kind: 'office', id: 'o1', taskId: 't-9' },
    ] },
  }]
  await saveChat(file, { active: 'c-1', conversations })
  const back = await loadChat(file)
  assert.deepEqual(back, { version: 1, active: 'c-1', conversations })
  assert.deepEqual((await readdir(join(file, '..'))).filter((f) => f.endsWith('.tmp')), [])
})

test('文件不存在返回 null；坏 JSON / 不认识的版本不崩，坏文件被改名', async () => {
  const d = await dir()
  const file = join(d, 'threads.json')
  assert.equal(await loadChat(file), null)

  await writeFile(file, '{ not json', 'utf8')
  assert.equal(await loadChat(file), null)
  let names = await readdir(d)
  assert.ok(!names.includes('threads.json'))
  assert.equal(names.filter((n) => n.startsWith('threads.json.bad-')).length, 1)

  await writeFile(file, JSON.stringify({ version: 99, conversations: [] }), 'utf8')
  assert.equal(await loadChat(file), null)
  names = await readdir(d)
  assert.equal(names.filter((n) => n.startsWith('threads.json.bad-')).length, 2)

  await saveChat(file, { conversations: [] })
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 1)
})
