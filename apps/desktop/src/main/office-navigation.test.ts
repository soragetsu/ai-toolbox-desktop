import { test } from 'node:test'
import assert from 'node:assert/strict'
import { legacyOfficeTaskId, officeTaskQuery } from '../renderer/src/lib/office-navigation'
import { notifyRouteQueryChanged, routeQuery, subscribeRouteQuery } from '../renderer/src/lib/route-query'

test('办公室最近任务使用 task= 深链并转义任务 id', () => {
  assert.equal(officeTaskQuery('task_123'), 'task=task_123')
  assert.equal(officeTaskQuery('task/a ?'), 'task=task%2Fa%20%3F')
})

test('旧 open=<taskId> 仅在任务存在时兼容为任务聚焦', () => {
  const tasks = { task_123: {} }
  assert.equal(legacyOfficeTaskId('task_123', tasks), 'task_123')
  assert.equal(legacyOfficeTaskId('missing', tasks), null)
  assert.equal(legacyOfficeTaskId(null, tasks), null)
})

test('既有 open 行为不会被当成旧任务深链', () => {
  for (const open of ['board', 'chalk', 'inbox', 'dispatch', 'brief', 'approval', 'ops:writer']) {
    assert.equal(legacyOfficeTaskId(open, {}), null)
  }
})

test('路由查询同时读 location.search 与当前 hash，hash 参数优先', () => {
  const query = routeQuery({ search: '?open=board&task=search', hash: '#/office?task=hash&rail=open' })
  assert.equal(query.get('open'), 'board')
  assert.equal(query.get('task'), 'hash')
  assert.equal(query.get('rail'), 'open')
})

test('路由订阅覆盖初次 home→office 与同页 task=A→task=B', () => {
  const location = { search: '', hash: '#/home' }
  const target = new EventTarget()
  const seen: (string | null)[] = [routeQuery(location).get('task')]
  const unsubscribe = subscribeRouteQuery(target, () => seen.push(routeQuery(location).get('task')))

  location.hash = '#/office?task=task_A'
  notifyRouteQueryChanged(target)
  location.hash = '#/office?task=task_B'
  notifyRouteQueryChanged(target)
  assert.deepEqual(seen, [null, 'task_A', 'task_B'])

  location.hash = '#/office?task=task_C'
  target.dispatchEvent(new Event('hashchange'))
  assert.deepEqual(seen, [null, 'task_A', 'task_B', 'task_C'], '外部 hash 深链仍会更新')
  unsubscribe()
  location.hash = '#/office?task=task_D'
  notifyRouteQueryChanged(target)
  assert.equal(seen.length, 4)
})
