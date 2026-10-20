import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, register, adminCredits } from './helpers'

const sse = (frames: object[]) => new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })

test('LLM 流式：SSE 透传，按最后的 usage 帧结算', async () => {
  let sent: any
  const fetch = (async (_u: any, init: any) => {
    sent = JSON.parse(init.body)
    return sse([{ choices: [{ delta: { content: '你' } }] }, { choices: [{ delta: { content: '好' } }] }, { choices: [], usage: { total_tokens: 2500 } }])
  }) as typeof globalThis.fetch
  const { app } = makeApp(undefined, { fetch })
  const u = await register(app)
  await adminCredits(app, u.user.id, 100)
  const r = await app.inject({ method: 'POST', url: '/v1/llm/chat', headers: u.auth, payload: { stream: true, max_tokens: 4000, messages: [{ role: 'user', content: '你好' }] } })
  assert.equal(r.statusCode, 200)
  assert.match(String(r.headers['content-type']), /text\/event-stream/)
  assert.ok(r.body.includes('"你"') && r.body.includes('[DONE]'))
  assert.equal(sent.stream, true)
  assert.equal(sent.stream_options.include_usage, true)
  // 预扣 5，实际 2500 tokens → 3，退还 2
  const l = (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })).json()
  assert.equal(l.balance, 97)
  await app.close()
})

test('LLM 流式：无 usage 帧时按输出估算；云端 ComfyUI 按张扣费、失败退还', async () => {
  const fetch = (async (u: any, init: any) => {
    const url = String(u)
    if (url.includes('/chat/completions')) return sse([{ choices: [{ delta: { content: 'hello world' } }] }])
    if (url.endsWith('/prompt')) {
      const bad = JSON.parse(init.body).prompt['1'].inputs.batch_size === 99
      return new Response(JSON.stringify(bad ? { error: 'invalid' } : { prompt_id: 'p1' }), { status: bad ? 400 : 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/view')) return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } })
    return new Response('{}', { status: 404 })
  }) as typeof globalThis.fetch
  const { app } = makeApp(undefined, { fetch, comfyCloudUrl: 'http://comfy.local' })
  const u = await register(app)
  await adminCredits(app, u.user.id, 100)
  await app.inject({ method: 'POST', url: '/v1/llm/chat', headers: u.auth, payload: { stream: true, messages: [{ role: 'user', content: 'hi' }] } })
  let l = (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })).json()
  assert.equal(l.balance, 99) // 估算用量 < 1k tokens → 最低 1 积分
  assert.ok(l.items.some((i: any) => i.kind === 'refund' && /估算/.test(i.note)))

  const ok = await app.inject({ method: 'POST', url: '/v1/comfy/prompt', headers: u.auth, payload: { prompt: { '1': { class_type: 'EmptyLatentImage', inputs: { batch_size: 3 } } } } })
  assert.equal(ok.json().prompt_id, 'p1')
  assert.equal(ok.headers['x-credits-balance'], '93') // 3 张 × 2
  const bad = await app.inject({ method: 'POST', url: '/v1/comfy/prompt', headers: u.auth, payload: { prompt: { '1': { class_type: 'EmptyLatentImage', inputs: { batch_size: 99 } } } } })
  assert.equal(bad.statusCode, 400)
  const view = await app.inject({ method: 'GET', url: '/v1/comfy/view?filename=a.png', headers: u.auth })
  assert.equal(view.headers['content-type'], 'image/png')
  assert.equal(view.rawPayload.length, 4)
  assert.equal((await app.inject({ method: 'GET', url: '/v1/comfy/manager/reboot', headers: u.auth })).statusCode, 404)
  l = (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })).json()
  assert.equal(l.balance, 93) // 失败的提交已全额退还
  await app.close()
})
