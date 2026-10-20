import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, register, sign, type FetchHandler } from './helpers'

const ACC = 'acc-open-id-1'
const CUSTOMER = 'customer-open-id-1'

/** 模拟抖音开放平台官方接口 */
function douyinMock(state: { replyFailures?: number; expireOnce?: boolean; refreshed?: number } = {}): FetchHandler {
  return (url, init, body) => {
    if (url.hostname !== 'open.douyin.com') return { status: 404, json: {} }
    switch (url.pathname) {
      case '/oauth/access_token/':
        assert.equal(body.client_secret, 'dy-secret-for-test')
        return { json: { data: { access_token: 'act.1', refresh_token: 'rft.1', expires_in: 1296000, refresh_expires_in: 2592000, open_id: body.code === 'code-b' ? 'acc-open-id-2' : ACC, scope: 'item.comment,im.direct_message', error_code: 0 }, message: 'success' } }
      case '/oauth/userinfo/':
        return { json: { data: { nickname: '品牌官方号', avatar: 'https://a/1.png', error_code: 0 } } }
      case '/oauth/refresh_token/':
        state.refreshed = (state.refreshed ?? 0) + 1
        return { json: { data: { access_token: `act.r${state.refreshed}`, refresh_token: body.refresh_token, expires_in: 1296000, refresh_expires_in: 2592000, open_id: ACC, error_code: 0 } } }
      case '/item/comment/reply/':
      case '/im/send/msg/': {
        if (state.expireOnce && init.headers['access-token'] === 'act.1') {
          state.expireOnce = false
          return { json: { extra: { error_code: 2190008, description: 'access_token过期' }, data: { error_code: 2190008 } } }
        }
        if ((state.replyFailures ?? 0) > 0) {
          state.replyFailures!--
          return { json: { extra: { error_code: 28001005, description: '系统内部错误，请重试' }, data: { error_code: 28001005 } } }
        }
        return { json: { extra: { error_code: 0 }, data: { error_code: 0, comment_id: '@reply-1' }, msg_id: '@msg-1' } }
      }
    }
    return { status: 404, json: {} }
  }
}

async function authorize(app: any, auth: any, code = 'code-a') {
  const u = await app.inject({ method: 'GET', url: '/v1/douyin/oauth/url', headers: auth })
  assert.equal(u.statusCode, 200)
  const url = new URL(u.json().url)
  assert.equal(url.pathname, '/platform/oauth/connect/')
  assert.equal(url.searchParams.get('client_key'), 'ck_test')
  const cb = await app.inject({ method: 'GET', url: `/oauth/douyin/callback?code=${code}&state=${encodeURIComponent(url.searchParams.get('state')!)}` })
  return cb
}

function hook(app: any, body: unknown, { msgId, signature }: { msgId?: string; signature?: string } = {}) {
  const raw = JSON.stringify(body)
  return app.inject({ method: 'POST', url: '/webhook/douyin', headers: { 'content-type': 'application/json', 'x-douyin-signature': signature ?? sign(raw), ...(msgId ? { 'msg-id': msgId } : {}) }, payload: raw })
}

const commentEvent = (n = 1) => ({
  event: 'item_comment_reply', client_key: 'ck_test', from_user_id: CUSTOMER, to_user_id: ACC, log_id: `log-c${n}`,
  content: JSON.stringify({ comment_id: `@c${n}`, comment_user_id: CUSTOMER, content: '这个多少钱？怎么买', create_time: 1700000000, reply_to_item_id: '@item1', nick_name: '小王', avatar: 'https://a/2.png' }),
})
const messageEvent = (n = 1) => ({
  event: 'im_receive_msg', client_key: 'ck_test', from_user_id: CUSTOMER, to_user_id: ACC, log_id: `log-m${n}`,
  content: { conversation_short_id: '@conv1', server_message_id: `@m${n}`, conversation_type: 1, create_time: 1700000000123, message_type: 'text', text: '在吗，想咨询下报价', user_infos: [{ open_id: CUSTOMER, nick_name: '小李', avatar: '' }] },
})

test('OAuth 授权回调：换取 token 并绑定账号，按用户隔离', async () => {
  const { app } = makeApp(douyinMock())
  const a = await register(app)
  const cb = await authorize(app, a.auth)
  assert.equal(cb.statusCode, 200)
  assert.match(cb.body, /授权成功/)
  const list = (await app.inject({ method: 'GET', url: '/v1/douyin/accounts', headers: a.auth })).json().accounts
  assert.equal(list.length, 1)
  assert.equal(list[0].openId, ACC)
  assert.equal(list[0].nickname, '品牌官方号')
  assert.equal(list[0].access_token, undefined) // 不向客户端暴露 token

  // 其他用户看不到；同一抖音号不能被另一个用户绑定
  const b = await register(app, 'b@example.com', 'machine-0002')
  assert.equal((await app.inject({ method: 'GET', url: '/v1/douyin/accounts', headers: b.auth })).json().accounts.length, 0)
  assert.equal((await authorize(app, b.auth)).statusCode, 409)

  // 伪造 / 过期 state 被拒绝
  const bad = await app.inject({ method: 'GET', url: '/oauth/douyin/callback?code=x&state=forged' })
  assert.equal(bad.statusCode, 400)
  await app.close()
})

test('Webhook：校验签名、verify_webhook 回显 challenge、去重入库', async () => {
  const { app } = makeApp(douyinMock())
  const a = await register(app)
  await authorize(app, a.auth)

  const ch = await hook(app, { event: 'verify_webhook', client_key: '', content: { challenge: 12345 } })
  assert.equal(ch.statusCode, 200)
  assert.deepEqual(ch.json(), { challenge: 12345 })

  assert.equal((await hook(app, commentEvent(), { signature: 'deadbeef' })).statusCode, 401)
  assert.equal((await app.inject({ method: 'POST', url: '/webhook/douyin', payload: commentEvent() })).statusCode, 401)

  const r1 = await hook(app, commentEvent(), { msgId: 'mid-1' })
  assert.equal(r1.json().duplicate, false)
  const r2 = await hook(app, commentEvent(), { msgId: 'mid-1' }) // 抖音会重试推送
  assert.equal(r2.json().duplicate, true)
  await hook(app, messageEvent(), { msgId: 'mid-2' })
  // 自己账号发出的私信不作为线索
  await hook(app, { ...messageEvent(9), event: 'im_send_msg', from_user_id: ACC, to_user_id: CUSTOMER }, { msgId: 'mid-3' })

  const ev = (await app.inject({ method: 'POST', url: '/v1/douyin/events', headers: a.auth, payload: { cursor: 0 } })).json()
  assert.equal(ev.events.length, 2)
  const [c, m] = ev.events
  assert.equal(c.kind, 'comment')
  assert.equal(c.user, '小王')
  assert.equal(c.item_id, '@item1')
  assert.equal(c.time, 1700000000000)
  assert.equal(m.kind, 'message')
  assert.equal(m.user, '小李')
  assert.equal(m.text, '在吗，想咨询下报价')

  // 游标增量拉取
  const next = (await app.inject({ method: 'POST', url: '/v1/douyin/events', headers: a.auth, payload: { cursor: ev.cursor } })).json()
  assert.equal(next.events.length, 0)

  // 其他用户拉不到
  const b = await register(app, 'b@example.com', 'machine-0002')
  assert.equal((await app.inject({ method: 'POST', url: '/v1/douyin/events', headers: b.auth, payload: {} })).json().events.length, 0)
  await app.close()
})

test('回复评论 / 私信：调用官方接口，失败重试，token 过期自动刷新，越权拒绝', async () => {
  const state: any = { replyFailures: 2, expireOnce: true }
  const { app, calls } = makeApp(douyinMock(state))
  const a = await register(app)
  await authorize(app, a.auth)
  await hook(app, commentEvent(), { msgId: 'mid-1' })
  await hook(app, messageEvent(), { msgId: 'mid-2' })
  const [c, m] = (await app.inject({ method: 'POST', url: '/v1/douyin/events', headers: a.auth, payload: {} })).json().events

  const r = await app.inject({ method: 'POST', url: '/v1/douyin/reply', headers: a.auth, payload: { eventId: c.id, text: '您好，已私信您报价~' } })
  assert.equal(r.statusCode, 200, r.body)
  const replyCalls = calls.filter((x) => x.url.includes('/item/comment/reply/'))
  assert.equal(replyCalls.length, 4) // 过期 1 次 + 刷新后系统错误 2 次 + 成功 1 次
  const last = replyCalls.at(-1)!
  assert.equal(new URL(last.url).searchParams.get('open_id'), ACC)
  assert.equal(last.init.headers['access-token'], 'act.r1')
  assert.deepEqual(last.body, { item_id: '@item1', comment_id: '@c1', content: '您好，已私信您报价~' })
  assert.equal(state.refreshed, 1)

  const s = await app.inject({ method: 'POST', url: '/v1/douyin/reply', headers: a.auth, payload: { eventId: m.id, text: '在的，请问您想了解哪款？' } })
  assert.equal(s.statusCode, 200, s.body)
  const im = calls.filter((x) => x.url.includes('/im/send/msg/')).at(-1)!
  assert.deepEqual(im.body, { scene: 'im_reply_msg', to_user_id: CUSTOMER, msg_id: '@m1', conversation_id: '@conv1', content: { msg_type: 1, text: { text: '在的，请问您想了解哪款？' } } })

  const after = (await app.inject({ method: 'POST', url: '/v1/douyin/events', headers: a.auth, payload: {} })).json().events
  assert.equal(after[0].replied, true)

  // 其他用户不能回复不属于自己的互动
  const b = await register(app, 'b@example.com', 'machine-0002')
  assert.equal((await app.inject({ method: 'POST', url: '/v1/douyin/reply', headers: b.auth, payload: { eventId: c.id, text: 'hi' } })).statusCode, 404)
  await app.close()
})

test('发送频率控制：超过每分钟上限返回 429', async () => {
  const { app } = makeApp(douyinMock(), { douyin: { sendPerMinute: 2 } })
  const a = await register(app)
  await authorize(app, a.auth)
  for (let i = 1; i <= 3; i++) await hook(app, commentEvent(i), { msgId: `mid-${i}` })
  const evs = (await app.inject({ method: 'POST', url: '/v1/douyin/events', headers: a.auth, payload: {} })).json().events
  const send = (id: string) => app.inject({ method: 'POST', url: '/v1/douyin/reply', headers: a.auth, payload: { eventId: id, text: '感谢关注' } })
  assert.equal((await send(evs[0].id)).statusCode, 200)
  assert.equal((await send(evs[1].id)).statusCode, 200)
  assert.equal((await send(evs[2].id)).statusCode, 429)
  await app.close()
})

test('用户取消授权事件：账号标记为已撤销，发送被拒', async () => {
  const { app } = makeApp(douyinMock())
  const a = await register(app)
  await authorize(app, a.auth)
  await hook(app, commentEvent(), { msgId: 'mid-1' })
  await hook(app, { event: 'unauthorize', from_user_id: ACC, client_key: 'ck_test', content: { scopes: ['item.comment'] } }, { msgId: 'mid-x' })
  const acc = (await app.inject({ method: 'GET', url: '/v1/douyin/accounts', headers: a.auth })).json().accounts[0]
  assert.equal(acc.status, 'revoked')
  const [c] = (await app.inject({ method: 'POST', url: '/v1/douyin/events', headers: a.auth, payload: {} })).json().events
  assert.equal((await app.inject({ method: 'POST', url: '/v1/douyin/reply', headers: a.auth, payload: { eventId: c.id, text: 'hi' } })).statusCode, 409)
  await app.close()
})
