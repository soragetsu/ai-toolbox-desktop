import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homeActions, submitHomeTask } from './home-actions'

function setup() {
  const calls: unknown[][] = []
  const actions = homeActions({
    reset: () => { calls.push(['reset']) },
    go: (page) => { calls.push(['go', page]) },
    send: (...args) => { calls.push(['send', ...args]) },
  })
  return { calls, actions }
}

test('点成员：先 reset 再导航到 chat，且不发送', () => {
  const { calls, actions } = setup()
  actions.onExperts()
  assert.deepEqual(calls, [['reset'], ['go', 'chat']])
})

test('输入后点发送：reset + 导航 + send 恰好一次', () => {
  const { calls, actions } = setup()
  assert.equal(submitHomeTask({ text: '  做一套主图  ', files: [], localMode: false }, actions.onSend), true)
  assert.deepEqual(calls, [['reset'], ['go', 'chat'], ['send', 'group', '做一套主图', [], [], undefined]])
  assert.equal(calls.filter((c) => c[0] === 'send').length, 1)
})

test('空输入或离线模式：不发送', () => {
  const { calls, actions } = setup()
  assert.equal(submitHomeTask({ text: '   ', files: [], localMode: false }, actions.onSend), false)
  assert.equal(submitHomeTask({ text: 'x', files: [], localMode: true }, actions.onSend), false)
  assert.deepEqual(calls, [])
})
