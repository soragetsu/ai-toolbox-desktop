import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAppUrl } from './app-origin'

test('isAppUrl：开发时只认 dev server 的 origin', () => {
  const dev = 'http://localhost:5173'
  assert.equal(isAppUrl('http://localhost:5173/#/settings', dev), true)
  assert.equal(isAppUrl('http://localhost:5174/', dev), false)
  assert.equal(isAppUrl('https://localhost:5173/', dev), false)
  assert.equal(isAppUrl('https://evil.example/', dev), false)
  assert.equal(isAppUrl('file:///C:/app/index.html', dev), false)
  assert.equal(isAppUrl('', dev), false)
})

test('isAppUrl：打包后只认 file: 页面', () => {
  assert.equal(isAppUrl('file:///C:/app/renderer/index.html#/chat', undefined), true)
  assert.equal(isAppUrl('https://evil.example/', undefined), false)
  assert.equal(isAppUrl('http://localhost:5173/', undefined), false)
  assert.equal(isAppUrl('about:blank', undefined), false)
  assert.equal(isAppUrl('not a url', undefined), false)
})
