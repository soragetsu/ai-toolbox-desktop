/**
 * 交付审阅评论（TASK-REVIEW-MIN §2.1）：
 * - addComment → 存档 → 重新 init()，评论仍在且按时间升序；
 * - 删除一条，只剩其它条，任务其它字段不变；
 * - atMs 超出视频时长时拒绝，并给可读错误。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApprovalGate, EMPLOYEES, TaskService, emptySpend, initialState, reduceAll, type OfficeEngine, type OfficeEvent, type OutputRef, type Task } from '../src/index'
import { FileTaskStore } from '../src/node'

const idleEngine: OfficeEngine = {
  prompt: async () => ({ text: '' }),
  endSession: async () => {},
}

const now = Date.parse('2026-10-28T10:00:00.000Z')

/** 一条已经交付完成的任务（带一条成片产出），直接从存档恢复 */
function finishedTask(): Task {
  const output: OutputRef = {
    id: 'out_final', kind: 'video', name: 'final.mp4', taskId: 'task_review', stepId: 's1', employeeId: 'editor',
    ref: 'D:/outputs/final.mp4', preview: '成片', at: now - 60_000,
  }
  return {
    id: 'task_review', title: '客户审片', goal: '交付成片', owner: 'butler', status: 'done', steps: [],
    spent: emptySpend(), outputs: [output.id], outputRecords: [output], createdAt: now - 120_000, updatedAt: now - 60_000,
  }
}

const makeService = (dir: string) =>
  new TaskService({ engine: idleEngine, store: new FileTaskStore(dir), gate: new ApprovalGate(), employees: EMPLOYEES, now: () => now })

test('addComment → 存档 → 重新 init()：评论仍在，且按 atMs 升序', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-comments-'))
  try {
    await new FileTaskStore(dir).save(finishedTask())
    const events: OfficeEvent[] = []
    const svc = makeService(dir)
    svc.onEvent((event) => events.push(event))
    await svc.init()

    // 先留晚的、再留早的：存档里必须按时间升序
    const late = await svc.addComment('task_review', { atMs: 12_400, text: '这里字幕太快', outputId: 'out_final', durationMs: 39_000 })
    const early = await svc.addComment('task_review', { atMs: 3_200, text: '开头这句话听不清', outputId: 'out_final', durationMs: 39_000 })
    assert.equal(late.atMs, 12_400)
    assert.equal(late.by, 'boss')
    assert.match(late.createdAt, /^2026-10-28T10:00:00\.000Z$/)
    assert.deepEqual(svc.getTask('task_review')!.comments!.map((c) => [c.atMs, c.text]), [
      [3_200, '开头这句话听不清'],
      [12_400, '这里字幕太快'],
    ])
    // 界面通过 task.snapshot 拿到新评论
    const live = reduceAll(initialState(EMPLOYEES), events)
    assert.equal(live.tasks.task_review.comments?.length, 2)

    // 真正落盘的 JSON 里也有
    const raw = JSON.parse(await readFile(join(dir, 'office', 'tasks', 'task_review.json'), 'utf8')) as Task
    assert.deepEqual(raw.comments?.map((c) => c.atMs), [3_200, 12_400])

    // 重开：另一份 TaskService 从同一目录恢复
    const restarted = makeService(dir)
    await restarted.init()
    const restored = restarted.getTask('task_review')!
    assert.deepEqual(restored.comments?.map((c) => [c.atMs, c.text, c.outputId]), [
      [3_200, '开头这句话听不清', 'out_final'],
      [12_400, '这里字幕太快', 'out_final'],
    ])
    assert.equal(restored.status, 'done', '评论不改任务状态')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('删除评论：只剩其它条，任务其它字段不变', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-comments-del-'))
  try {
    await new FileTaskStore(dir).save(finishedTask())
    const svc = makeService(dir)
    await svc.init()
    const a = await svc.addComment('task_review', { atMs: 1_000, text: '第一条', durationMs: 39_000 })
    await svc.addComment('task_review', { atMs: 2_000, text: '第二条', durationMs: 39_000 })

    const before = svc.getTask('task_review')!
    await svc.removeComment('task_review', a.id)
    const after = svc.getTask('task_review')!
    assert.deepEqual(after.comments?.map((c) => c.text), ['第二条'])
    const { comments: _before, ...beforeRest } = before
    const { comments: _after, ...afterRest } = after
    assert.deepEqual(afterRest, beforeRest, '除评论外字段不变（含 updatedAt）')

    await assert.rejects(() => svc.removeComment('task_review', a.id), /评论不存在/)

    const restarted = makeService(dir)
    await restarted.init()
    assert.deepEqual(restarted.getTask('task_review')!.comments?.map((c) => c.text), ['第二条'], '删除也随存档生效')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('atMs 超出视频时长：拒绝并给可读错误，不写入存档', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-comments-oob-'))
  try {
    await new FileTaskStore(dir).save(finishedTask())
    const svc = makeService(dir)
    await svc.init()

    await assert.rejects(
      () => svc.addComment('task_review', { atMs: 39_500, text: '越界', durationMs: 39_000 }),
      (error: Error) => {
        assert.match(error.message, /超出视频时长/)
        assert.match(error.message, /39\.5 秒/)
        assert.match(error.message, /39\.0 秒/)
        return true
      },
    )
    assert.equal(svc.getTask('task_review')!.comments, undefined)
    const raw = JSON.parse(await readFile(join(dir, 'office', 'tasks', 'task_review.json'), 'utf8')) as Task
    assert.equal(raw.comments, undefined, '被拒绝的评论不能落盘')

    // 没传 durationMs（未知时长）时只校验非负，不误杀
    const ok = await svc.addComment('task_review', { atMs: 39_001, text: '没有时长也能留' })
    assert.equal(ok.atMs, 39_001)
    // 片尾整点允许
    const atEnd = await svc.addComment('task_review', { atMs: 39_000, text: '片尾', durationMs: 39_000 })
    assert.equal(atEnd.atMs, 39_000)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
