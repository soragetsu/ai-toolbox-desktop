import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApprovalGate, EMPLOYEES, TaskService, initialState, reduceAll, type OfficeEngine, type OfficeEvent, type Task } from '../src/index'
import { FileTaskStore } from '../src/node'

const idleEngine: OfficeEngine = {
  prompt: async () => ({ text: '' }),
  endSession: async () => {},
}

const until = async (fn: () => boolean) => {
  const deadline = Date.now() + 2000
  while (!fn()) {
    if (Date.now() > deadline) throw new Error('等待超时')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

test('完整 OutputRef 随任务落盘，重启快照与 listTasks 都恢复到 state.outputs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-outputs-'))
  try {
    let svc!: TaskService
    const engine: OfficeEngine = {
      prompt: async (req) => {
        if (req.employee.id === 'butler') return { text: '```json\n{"steps":[]}\n```' }
        await svc.addOutput(req.sessionId, { kind: 'video', name: 'final.mp4', ref: 'D:/outputs/final.mp4', preview: '成片' })
        return { text: '' }
      },
      endSession: async () => {},
    }
    svc = new TaskService({ engine, store: new FileTaskStore(dir), gate: new ApprovalGate(), employees: EMPLOYEES })
    const task = await svc.createTask({ goal: '生成成片', assignTo: 'editor' })
    await until(() => svc.gate.pending(task.id).length === 1)
    await svc.confirmQuote(task.id, true)
    await svc.settled(task.id)

    const done = svc.getTask(task.id)!
    assert.equal(done.status, 'done')
    assert.equal(done.outputRecords?.length, 1)
    const output = done.outputRecords![0]
    assert.deepEqual(done.outputs, [output.id])
    const raw = JSON.parse(await readFile(join(dir, 'office', 'tasks', `${task.id}.json`), 'utf8')) as Task
    assert.deepEqual(raw.outputs, [output.id])
    assert.deepEqual(raw.outputRecords, [output])

    const events: OfficeEvent[] = []
    const restarted = new TaskService({ engine: idleEngine, store: new FileTaskStore(dir), gate: new ApprovalGate(), employees: EMPLOYEES })
    restarted.onEvent((event) => events.push(event))
    await restarted.init()
    const restored = reduceAll(initialState(EMPLOYEES), events)
    assert.deepEqual(restored.outputs, [output])
    assert.deepEqual(reduceAll(initialState(EMPLOYEES), [...events, ...events]).outputs, [output], '重复快照不重复卡片')

    const listed = await restarted.listTasks()
    const snapshots: OfficeEvent[] = listed.map((task) => ({ type: 'task.snapshot', at: 0, task }))
    assert.deepEqual(reduceAll(initialState(EMPLOYEES), snapshots).outputs, [output], '渲染端重新装载也能恢复')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('旧存档只有产出 id 时保留任务并降级为空，不伪造 OutputRef', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-legacy-outputs-'))
  try {
    const legacy: Task = {
      id: 'task_legacy', title: '旧任务', goal: '旧任务', owner: 'butler', status: 'done', steps: [],
      spent: { credits: 0, ownCalls: 0, cloudCalls: 0 }, outputs: ['out_missing'], createdAt: 1, updatedAt: 1,
    }
    await new FileTaskStore(dir).save(legacy)
    const events: OfficeEvent[] = []
    const svc = new TaskService({ engine: idleEngine, store: new FileTaskStore(dir), gate: new ApprovalGate(), employees: EMPLOYEES })
    svc.onEvent((event) => events.push(event))
    await svc.init()
    const state = reduceAll(initialState(EMPLOYEES), events)
    assert.deepEqual(state.tasks.task_legacy.outputs, ['out_missing'])
    assert.deepEqual(state.outputs, [])
    assert.deepEqual(svc.getTask(legacy.id)?.outputRecords, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
