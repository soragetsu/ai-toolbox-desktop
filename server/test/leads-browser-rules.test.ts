import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, register } from './helpers'

test('浏览器识别规则需登录、带版本和完整选择器分组', async () => {
  const { app } = makeApp()
  assert.equal((await app.inject({ method: 'GET', url: '/v1/leads/browser-rules' })).statusCode, 401)
  const { auth } = await register(app)
  const response = await app.inject({ method: 'GET', url: '/v1/leads/browser-rules', headers: auth })
  assert.equal(response.statusCode, 200, response.body)
  assert.match(response.headers['cache-control'] ?? '', /max-age=300/)
  const rules = response.json()
  assert.match(rules.version, /^\d{4}-\d{2}-\d{2}/)
  for (const key of ['page', 'video', 'comments', 'inbox', 'actions']) assert.equal(typeof rules[key], 'object')
  assert.ok(rules.comments.input.length)
  assert.ok(rules.actions.next.length)
  assert.ok(rules.comments.replyButton.length && rules.comments.replyInput.length && rules.comments.replySubmit.length)
  assert.ok(rules.search.videoLink.length)
  assert.ok(rules.actions.dmConversation.length && rules.actions.dmActivePeer.length)
  await app.close()
})