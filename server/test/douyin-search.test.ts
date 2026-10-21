import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, register, type FetchHandler } from './helpers'

const ACC = 'acc-open-id-1'

/** 模拟抖音开放平台：授权 + 关键词视频搜索 / 评论列表 / 评论回复 */
function searchMock(state: { replies?: any[] } = {}): FetchHandler {
  return (url, init, body) => {
    if (url.hostname !== 'open.douyin.com') return { status: 404, json: {} }
    switch (url.pathname) {
      case '/oauth/access_token/':
        return { json: { data: { access_token: 'act.1', refresh_token: 'rft.1', expires_in: 1296000, refresh_expires_in: 2592000, open_id: ACC, error_code: 0 } } }
      case '/oauth/userinfo/':
        return { json: { data: { nickname: '品牌官方号', error_code: 0 } } }
      case '/video/search/':
        assert.equal(init.method, 'GET')
        assert.equal(init.headers['access-token'], 'act.1')
        assert.equal(url.searchParams.get('open_id'), ACC)
        return { json: { data: { error_code: 0, cursor: 10, has_more: false, list: [
          { item_id: 'i1', sec_item_id: 'sec-1', title: `${url.searchParams.get('keyword')}测评`, share_url: 'https://v.douyin.com/x', nickname: '测评达人', create_time: 1700000000, statistics: { comment_count: 3, digg_count: 99 } },
        ] } } }
      case '/video/search/comment/list/':
        assert.equal(url.searchParams.get('sec_item_id'), 'sec-1')
        return { json: { data: { error_code: 0, cursor: 20, has_more: false, list: [
          { comment_id: 'c1', comment_user_id: 'u1', content: '这个多少钱？哪里买', create_time: 1700000100, digg_count: 2 },
          { comment_id: 'c2', comment_user_id: 'u1', content: '求链接', create_time: 1700000200 },
          { comment_id: 'c3', comment_user_id: 'u2', content: '好用吗', create_time: 1700000300 },
          { comment_id: 'c4', comment_user_id: ACC, content: '自己账号的评论', create_time: 1700000400 },
        ] } } }
      case '/video/search/comment/reply/':
        state.replies?.push(body)
        return { json: { data: { error_code: 0, comment_id: `@r${state.replies?.length ?? 0}` } } }
    }
    return { status: 404, json: {} }
  }
}

async function setup(state: any = {}, douyin: any = {}) {
  const { app, calls } = makeApp(searchMock(state), { douyin })
  const a = await register(app)
  const u = await app.inject({ method: 'GET', url: '/v1/douyin/oauth/url', headers: a.auth })
  const st = new URL(u.json().url).searchParams.get('state')!
  await app.inject({ method: 'GET', url: `/oauth/douyin/callback?code=x&state=${encodeURIComponent(st)}` })
  const post = (url: string, payload: unknown, auth = a.auth) => app.inject({ method: 'POST', url, headers: auth, payload: payload as any })
  return { app, calls, a, post }
}

test('关键词搜索视频 → 拉评论入库（去重、排除自己账号）', async () => {
  const { app, post } = await setup()
  const v = await post('/v1/douyin/search/videos', { keyword: '扫地机器人' })
  assert.equal(v.statusCode, 200, v.body)
  assert.equal(v.json().openId, ACC)
  assert.deepEqual(v.json().videos[0], { secItemId: 'sec-1', title: '扫地机器人测评', cover: null, url: 'https://v.douyin.com/x', author: '测评达人', comments: 3, likes: 99, time: 1700000000000 })

  const c1 = (await post('/v1/douyin/search/comments', { secItemId: 'sec-1', keyword: '扫地机器人', itemTitle: '扫地机器人测评' })).json()
  assert.equal(c1.comments.length, 3)
  assert.equal(c1.comments[0].text, '这个多少钱？哪里买')
  assert.equal(c1.comments[0].time, 1700000100000)
  const c2 = (await post('/v1/douyin/search/comments', { secItemId: 'sec-1' })).json()
  assert.deepEqual(c2.comments.map((c: any) => c.id), c1.comments.map((c: any) => c.id)) // 再次拉取 ID 不变

  // 未授权的用户
  const b = await register(app, 'b@example.com', 'machine-0002')
  assert.equal((await post('/v1/douyin/search/videos', { keyword: 'x' }, b.auth)).statusCode, 409)
  assert.equal((await post('/v1/douyin/search/videos', {})).statusCode, 400)
  await app.close()
})

test('回复关键词视频评论：同一评论 / 同一用户只回一次，越权拒绝', async () => {
  const state = { replies: [] as any[] }
  const { app, post } = await setup(state)
  const [c1, c2, c3] = (await post('/v1/douyin/search/comments', { secItemId: 'sec-1' })).json().comments

  const r = await post('/v1/douyin/search/reply', { id: c1.id, text: '有优惠，私信了解~' })
  assert.equal(r.statusCode, 200, r.body)
  assert.deepEqual(state.replies[0], { sec_item_id: 'sec-1', comment_id: 'c1', content: '有优惠，私信了解~' })
  assert.equal((await post('/v1/douyin/search/reply', { id: c1.id, text: 'again' })).statusCode, 409)
  assert.equal((await post('/v1/douyin/search/reply', { id: c2.id, text: '同一用户' })).statusCode, 409)
  assert.equal((await post('/v1/douyin/search/reply', { id: c3.id, text: '好用的' })).statusCode, 200)
  assert.equal(state.replies.length, 2)

  const again = (await post('/v1/douyin/search/comments', { secItemId: 'sec-1' })).json().comments
  assert.equal(again[0].replied, true)
  assert.equal(again[0].replyText, '有优惠，私信了解~')

  const b = await register(app, 'b@example.com', 'machine-0002')
  assert.equal((await post('/v1/douyin/search/reply', { id: c3.id, text: 'hi' }, b.auth)).statusCode, 404)
  await app.close()
})

test('关键词评论回复每日上限', async () => {
  const { app, post } = await setup({ replies: [] }, { searchReplyPerDay: 1 })
  const [c1, , c3] = (await post('/v1/douyin/search/comments', { secItemId: 'sec-1' })).json().comments
  assert.equal((await post('/v1/douyin/search/reply', { id: c1.id, text: 'a' })).statusCode, 200)
  const r = await post('/v1/douyin/search/reply', { id: c3.id, text: 'b' })
  assert.equal(r.statusCode, 429)
  assert.match(r.json().error, /上限 1 条/)
  await app.close()
})
