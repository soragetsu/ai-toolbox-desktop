/**
 * FallbackOfficeEngine.prefer：运行中新招 / 工具变了的员工会话固定走兜底（TALENT-MARKET-PLAN §6.3），其余会话照旧走首选。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { OfficeEngine } from '@toolbox/office'
import { EMPLOYEES } from '@toolbox/office'
import { FallbackOfficeEngine } from '../src/index'

const fake = (id: string, calls: string[]): OfficeEngine => ({
  prompt: async (req) => { calls.push(`${id}:${req.sessionId}`); return { text: id } },
  endSession: async () => {},
})

test('prefer 的会话走兜底，其余走首选；首选不可用时都走兜底', async () => {
  const calls: string[] = []
  let usable = true
  const engine = new FallbackOfficeEngine(fake('dsh', calls), fake('direct', calls), { usable: () => usable })
  const req = (sessionId: string) => ({ sessionId, employee: EMPLOYEES[1], text: 'hi', taskId: 't1' })
  await engine.prompt(req('office-writer'))
  engine.prefer('office-xhs-writer')
  assert.equal(engine.prefers('office-xhs-writer'), true)
  await engine.prompt(req('office-xhs-writer'))
  await engine.prompt(req('office-writer'))
  usable = false
  await engine.prompt(req('office-writer'))
  assert.deepEqual(calls, ['dsh:office-writer', 'direct:office-xhs-writer', 'dsh:office-writer', 'direct:office-writer'])
})
