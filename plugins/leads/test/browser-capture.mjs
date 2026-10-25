import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { attachCapture, awemeIdFromUrl, classifyUrl, createCaptureState, mergeSnapshot } from '../../../apps/desktop/src/main/douyin-capture.ts'

const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/capture/${name}.json`, import.meta.url), 'utf8'))
const API = 'https://www.douyin.com/aweme/v1/web'
const VIDEO = '7300000000000000001'

// 只认抖音自己的 JSON 接口
assert.equal(classifyUrl(`${API}/aweme/detail/?aweme_id=1`), 'detail')
assert.equal(classifyUrl(`${API}/comment/list/?aweme_id=1&cursor=20`), 'comments')
assert.equal(classifyUrl(`${API}/comment/list/reply/?item_id=1`), 'comments')
assert.equal(classifyUrl(`${API}/notice/?count=10`), 'notice')
assert.equal(classifyUrl(`${API}/im/user/info/`), 'imUsers')
assert.equal(classifyUrl(`${API}/user/profile/self/`), 'self')
assert.equal(classifyUrl(`${API}/tab/feed/?count=10`), 'list')
assert.equal(classifyUrl('https://evil.example.com/aweme/v1/web/aweme/detail/'), undefined)
assert.equal(classifyUrl('https://www.douyin.com/video/1'), undefined)
assert.equal(awemeIdFromUrl(`https://www.douyin.com/video/${VIDEO}`), VIDEO)
assert.equal(awemeIdFromUrl(`https://www.douyin.com/jingxuan?modal_id=${VIDEO}`), VIDEO)
assert.equal(awemeIdFromUrl('https://www.douyin.com/'), undefined)

{
  const state = createCaptureState()
  assert.equal(state.snapshot('https://www.douyin.com/').loggedIn, undefined)
  state.setCookieLogin(true)
  state.ingest(`${API}/user/profile/self/`, await fixture('self'))
  state.ingest(`${API}/aweme/detail/?aweme_id=${VIDEO}`, await fixture('aweme-detail'))
  state.ingest(`${API}/comment/list/?aweme_id=${VIDEO}&cursor=0`, await fixture('comments-page1'))
  // 滚动加载第二页：累加、按 cid 去重
  state.ingest(`${API}/comment/list/?aweme_id=${VIDEO}&cursor=20`, await fixture('comments-page2'))
  state.ingest(`${API}/tab/feed/`, await fixture('feed'))

  const snap = state.snapshot(`https://www.douyin.com/video/${VIDEO}`)
  assert.equal(snap.loggedIn, true)
  assert.deepEqual(snap.video, {
    awemeId: VIDEO, title: '杭州家庭装修：儿童防坠窗怎么选 #儿童安全 #装修', author: '装修老王', authorId: 'MS4wAUTHOR',
    ipLocation: '浙江', hashtags: ['儿童安全', '装修'], url: `https://www.douyin.com/video/${VIDEO}`,
  })
  assert.deepEqual(snap.comments.map((c) => c.cid), ['c1', 'c2', 'c3'])
  assert.deepEqual(snap.comments[0], { cid: 'c1', text: '杭州可以上门安装吗？', user: '小满', userId: 'MS4wUSER1', ipLocation: '浙江', time: 1761100000000, isMine: undefined })
  assert.equal(snap.comments[2].isMine, true)

  // 推荐流地址不带作品 id：以最近打开评论的作品为当前视频；通知 / 私信页不带视频
  assert.equal(state.snapshot('https://www.douyin.com/').video?.awemeId, VIDEO)
  assert.equal(state.snapshot(`https://www.douyin.com/jingxuan?modal_id=7300000000000000002`).video?.title, '推荐流里的第二个视频')
  assert.deepEqual(state.snapshot('https://www.douyin.com/jingxuan?modal_id=7300000000000000002').comments, [])
  assert.equal(state.snapshot('https://www.douyin.com/notification').video, undefined)

  state.ingest(`${API}/notice/?count=10`, await fixture('notice'))
  state.ingest(`${API}/im/user/info/`, await fixture('im-user-info'))
  const inbox = state.snapshot('https://www.douyin.com/notification').inbox
  // 最新在前；未知类型丢弃；私信会话里的自己不算
  assert.deepEqual(inbox.map((i) => [i.type, i.user]), [['message', '咨询客户'], ['follow', '新粉丝'], ['like', '路人甲'], ['reply', '王姐']])
  assert.deepEqual(inbox.at(-1), { type: 'reply', user: '王姐', userId: 'MS4wUSER4', text: '多少钱一平', awemeId: VIDEO, time: 1761200000000 })
  assert.equal(inbox.find((i) => i.type === 'like').awemeId, '7300000000000000002')

  // 诊断摘要：接口路径、次数、字段名，不含任何值
  const summary = state.summary()
  const comments = summary.endpoints.find((e) => e.path === '/aweme/v1/web/comment/list/')
  assert.equal(comments.count, 2)
  for (const f of ['comments', 'comments[].cid', 'comments[].user.nickname', 'cursor', 'has_more']) assert.ok(comments.fields.includes(f), f)
  assert.ok(summary.endpoints.some((e) => e.path === '/aweme/v1/web/notice/' && e.fields.includes('notice_list_v2[].digg.from_user[].nickname')))
  const dumped = JSON.stringify(summary)
  for (const value of ['小满', '杭州可以上门安装吗', 'MS4wUSER1', '7300000000000000001', '浙江']) assert.ok(!dumped.includes(value), `摘要泄露了 ${value}`)

  // 退出登录：cookie 消失即为未登录，即便之前读到过当前用户
  state.setCookieLogin(false)
  assert.equal(state.snapshot('https://www.douyin.com/').loggedIn, false)
  state.setCookieLogin(true)
  state.ingest(`${API}/user/profile/self/`, { status_code: 8, status_msg: '用户未登录' })
  assert.equal(state.snapshot('https://www.douyin.com/').loggedIn, false)
}

// 网络数据优先，DOM 快照补缺
{
  const dom = { kind: 'other', url: 'u', comments: [{ cid: 'rendered-0', user: 'x', text: 'dom' }], inbox: [], loggedIn: false, captcha: false, rulesVersion: 'v', at: 1 }
  assert.deepEqual(mergeSnapshot(dom, { comments: [], inbox: [], at: 2 }), { ...dom, video: undefined })
  const video = { awemeId: '1', title: 't', author: 'a', hashtags: [], url: 'u' }
  const merged = mergeSnapshot(dom, { loggedIn: true, video, comments: [{ cid: 'c', user: 'u', text: 'net' }], inbox: [], at: 2 })
  assert.equal(merged.kind, 'video')
  assert.equal(merged.loggedIn, true)
  assert.equal(merged.comments[0].text, 'net')
  assert.equal(merged.captcha, false)
}

// attachCapture：只读监听 debugger 的 Network 事件，只调用 Network.enable / getResponseBody
{
  const bodies = new Map([['r1', await fixture('aweme-detail')], ['r2', await fixture('comments-page1')], ['r3', { secret: true }]])
  const commands = []
  const dbg = Object.assign(new EventEmitter(), {
    attached: false,
    isAttached() { return this.attached },
    attach() { this.attached = true },
    detach() { this.attached = false },
    async sendCommand(method, params) {
      commands.push(method)
      if (method === 'Network.getResponseBody') return { body: Buffer.from(JSON.stringify(bodies.get(params.requestId))).toString('base64'), base64Encoded: true }
      return {}
    },
  })
  const cookies = Object.assign(new EventEmitter(), {
    async get() { return [{ name: 'sessionid_ss', value: 'x', domain: '.douyin.com' }] },
  })
  const contents = { debugger: dbg, session: { cookies }, isDestroyed: () => false, getURL: () => `https://www.douyin.com/video/${VIDEO}` }
  const capture = attachCapture(contents)
  const respond = (requestId, url, status = 200) => {
    dbg.emit('message', {}, 'Network.responseReceived', { requestId, response: { url, status } })
    dbg.emit('message', {}, 'Network.loadingFinished', { requestId })
  }
  respond('r1', `${API}/aweme/detail/?aweme_id=${VIDEO}`)
  respond('r2', `${API}/comment/list/?aweme_id=${VIDEO}`)
  respond('r3', 'https://www.douyin.com/passport/web/account/info/')
  await new Promise((r) => setTimeout(r, 20))
  const snap = capture.snapshot()
  assert.deepEqual(capture.summary().endpoints.map((e) => e.path), ['/aweme/v1/web/aweme/detail/', '/aweme/v1/web/comment/list/'])
  assert.equal(snap.loggedIn, true)
  assert.equal(snap.video?.author, '装修老王')
  assert.equal(snap.comments.length, 2)
  assert.deepEqual([...new Set(commands)].sort(), ['Network.enable', 'Network.getResponseBody'])
  assert.equal(commands.filter((c) => c === 'Network.getResponseBody').length, 2, '非目标接口不读响应体')
  capture.dispose()
  assert.equal(dbg.attached, false)
  assert.equal(dbg.listenerCount('message'), 0)
  assert.equal(cookies.listenerCount('changed'), 0)
}

// 拆片取片（analyze.fetchRef）：保留作品详情原样，不可见作品记 null（feat/analyze-v2 追加）
{
  const state = createCaptureState()
  const raw = await fixture('aweme-detail')
  assert.equal(state.detail(VIDEO), undefined)
  state.ingest(`${API}/aweme/detail/?aweme_id=${VIDEO}`, raw)
  assert.deepEqual(state.detail(VIDEO), raw.aweme_detail)
  state.ingest(`${API}/aweme/detail/?aweme_id=7300000000000000099`, { status_code: 0, aweme_detail: null, filter_detail: { filter_reason: 'status_self_see' } })
  assert.equal(state.detail('7300000000000000099'), null)
  for (let i = 0; i < 25; i++) state.ingest(`${API}/aweme/detail/?aweme_id=8${i}`, { aweme_detail: { ...raw.aweme_detail, aweme_id: `8${i}` } })
  assert.equal(state.detail(VIDEO), undefined) // 只留最近 20 条
}

console.log('browser-capture ok')
