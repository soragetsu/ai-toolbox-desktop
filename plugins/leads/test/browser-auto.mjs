/**
 * 浏览器托管（C 档）测试：假 BrowserHost + 假打分 / 起草 + 内存计数器 + 可注入的 sleep / 时钟，
 * 校验风险确认、上限、私信只给互动过的人、联系方式拦截、相似度标红、只发已确认项、固定间隔、自动暂停。
 * 运行：pnpm --filter @toolbox/plugin-leads test
 */
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { autoTools, setAutoDeps, setDmSendReady } from '../src/browser/tools-auto.ts'
import { createAutoRunner, PAUSE } from '../src/browser/auto/runner.ts'
import { AutoStore } from '../src/browser/auto/store.ts'
import { applyLimits, bucketOf, DEFAULT_LIMITS, emptyStats, HARD_LIMITS, localDate } from '../src/browser/auto/limits.ts'
import { findContact, riskIndex, similarity } from '../src/browser/auto/risk.ts'
import { DM_NOT_READY, DM_SEND_READY } from '../src/browser/auto/queue.ts'
import { CONSENT_VERSION } from '../src/browser/auto/consent.ts'
import { setBrowserHost } from '../src/browser/host.ts'
import { initDaily, saveMerchantProfile } from '../src/browser/daily.ts'

const root = join(tmpdir(), `toolbox-leads-auto-test-${Date.now()}`)
mkdirSync(root, { recursive: true })
let pass = 0
const ok = async (name, fn) => { await fn(); pass++; console.log(`  ✓ ${name}`) }

const ctx = { dataDir: root, settings: { industry: '防盗窗' }, log() {}, progress() {}, async cloud() { throw new Error('offline') } }
const tool = (name) => autoTools.find((t) => t.name === name)
const call = (name, input = {}, c = ctx) => tool(name).run(input, c)

function memDaily() {
  const stats = emptyStats(localDate(Date.now()))
  return { stats, today: () => stats, recordSent: (k) => { stats.sent[k]++ }, recordFailure: () => { stats.failures++ }, recordFilled: (k) => { stats.filled[k]++ } }
}

const VIDEOS = [
  { awemeId: 'v1', title: '防盗窗怎么选材，不锈钢还是铝合金', author: 'A', ipLocation: '浙江', hashtags: ['防盗窗'], url: 'https://www.douyin.com/video/v1' },
  { awemeId: 'v2', title: '今天吃火锅', author: 'B', ipLocation: '四川', hashtags: [], url: 'https://www.douyin.com/video/v2' },
  { awemeId: 'v3', title: '儿童防坠隐形防盗窗安装实拍', author: 'C', ipLocation: '广东', hashtags: ['防盗窗'], url: 'https://www.douyin.com/video/v3' },
]
const COMMENTS = [
  { cid: 'c1', user: '路人甲', userId: 'u1', text: '这个多少钱一平？' },
  { cid: 'c2', user: '路人乙', userId: 'u2', text: '哈哈哈' },
  { cid: 'c3', user: '我', userId: 'me', text: '谢谢关注', isMine: true },
]
const INBOX = [
  { type: 'reply', user: '张三', userId: 'u9', text: '你们能上门吗', awemeId: 'v1' },
  { type: 'like', user: '无 ID 的人' },
]

/** 假 Host：记录调用；snapshot 由当前页面决定，可按调用注入失败 */
function fakeHost(opt = {}) {
  const calls = []
  let open = true, page = { kind: 'other' }, vi = -1
  const base = { url: '', comments: [], inbox: [], loggedIn: true, captcha: false, rulesVersion: 't', at: 0 }
  const host = {
    calls,
    setOpen: (v) => { open = v },
    async open() { open = true },
    async close() { open = false },
    isOpen: () => open,
    async navigate(to) { calls.push(['navigate', to]); page = to; if (to.kind === 'feed' || to.kind === 'search') vi = 0; return opt.navigate?.(to) ?? { ok: true } },
    // 与 B 的实现一致：搜索结果看完时 next() 返回 not-found
    async next() { calls.push(['next']); if (page.kind === 'search' && vi + 1 >= VIDEOS.length) return { ok: false, reason: 'not-found', detail: '搜索结果里的视频已看完' }; vi++; return { ok: true } },
    async extract() {
      calls.push(['extract'])
      const extra = opt.extract?.(page) ?? {}
      if (page.kind === 'notice') return { ...base, kind: 'notice', inbox: INBOX, ...extra }
      if (page.kind === 'video') return { ...base, kind: 'video', video: VIDEOS.find((v) => v.awemeId === page.awemeId), ...extra }
      if (page.kind === 'message') return { ...base, kind: 'message', ...extra }
      const video = VIDEOS[vi]
      return { ...base, kind: 'video', video, comments: video ? COMMENTS : [], ...extra }
    },
    async fill(t, text) { calls.push(['fill', t, text]); return opt.fill?.(t) ?? { ok: true } },
    async submit(t) { calls.push(['submit', t]); return opt.submit?.(t) ?? { ok: true } },
  }
  return host
}

let seq = 0
function setup({ host = fakeHost(), draft, onSleep, limits, dmSendReady } = {}) {
  const store = new AutoStore(join(root, `runner-${seq++}.json`))
  if (limits) store.limits = limits
  const daily = memDaily()
  const sleeps = []
  let clock = Date.now()
  let n = 0
  const deps = {
    host, daily,
    profile: () => ({ industry: '防盗窗', keywords: ['防盗窗'], city: '浙江' }),
    scoreVideo: async (v, p) => ({ score: v.title.includes('防盗窗') ? 85 : 10, sameCity: v.ipLocation === p.city, reason: '标题含关键词' }),
    draftText: async (input) => draft?.(input) ?? ({ comment: `观点${++n}：${input.video?.title}选材要看壁厚和防锈工艺${n}`, reply: `回复${++n}：价格要看面积和材质，可以私信我们问问${n}`, dm: `私信${++n}：您好，看到您的留言，具体是什么户型${n}` })[input.target.kind],
  }
  const runner = createAutoRunner({
    store, deps, ctx, now: () => clock, dmSendReady,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; await onSleep?.(runner, sleeps.length) },
    scoreIntent: async (t) => ({ score: /多少钱|能上门/.test(t) ? 90 : 10, reason: '询价' }),
  })
  return { store, daily, sleeps, runner, host, deps }
}

const addComment = (runner, awemeId, text) => runner.queue.add({ target: { kind: 'comment', awemeId }, text })
const sends = (host) => host.calls.filter((c) => c[0] === 'submit')

await ok('未确认风险说明：除 consent / status 外全部拒绝', async () => {
  const c = { ...ctx, dataDir: join(root, 'consent') }
  const s = await call('leads.auto.status', {}, c)
  assert.equal(s.consent.accepted, false)
  assert.equal(s.consent.version, CONSENT_VERSION)
  assert.ok(s.consent.items.some((t) => /非官方|不是抖音官方接口/.test(t)))
  for (const name of ['leads.auto.start', 'leads.auto.pause', 'leads.auto.resume', 'leads.auto.queue', 'leads.auto.updateItem', 'leads.auto.removeItem', 'leads.auto.confirm', 'leads.auto.limits']) {
    await assert.rejects(call(name, { id: 'x', text: 'x', all: true }, c), /风险说明/, name)
  }
  const after = await call('leads.auto.consent', { accept: true }, c)
  assert.equal(after.consent.accepted, true)
  assert.ok(after.consent.at > 0)
  assert.deepEqual((await call('leads.auto.queue', {}, c)).items, [])
  // 确认记录落盘
  const reload = new AutoStore(join(c.dataDir, 'leads-auto.json'))
  await reload.load()
  assert.equal(reload.consent.version, CONSENT_VERSION)
  // 未注入浏览器时开始托管提示先打开
  await assert.rejects(call('leads.auto.start', {}, c), /请先打开内置浏览器/)
  await call('leads.auto.consent', { accept: false }, c)
  await assert.rejects(call('leads.auto.queue', {}, c), /风险说明/)
})

await ok('每日上限：默认值、可调但不超硬上限、reply 计入评论', async () => {
  const c = { ...ctx, dataDir: join(root, 'limits') }
  await call('leads.auto.consent', { accept: true }, c)
  const r = await call('leads.auto.limits', {}, c)
  assert.deepEqual(r.limits, { comment: 30, dm: 20 })
  assert.deepEqual(r.hard, { comment: 50, dm: 30 })
  assert.deepEqual((await call('leads.auto.limits', { comment: 40 }, c)).limits, { comment: 40, dm: 20 })
  await assert.rejects(call('leads.auto.limits', { comment: 51 }, c), /不能超过 50/)
  await assert.rejects(call('leads.auto.limits', { dm: 31 }, c), /不能超过 30/)
  assert.throws(() => applyLimits(DEFAULT_LIMITS, { dm: -1 }), /非负整数/)
  assert.deepEqual(applyLimits(DEFAULT_LIMITS, { comment: HARD_LIMITS.comment }), { comment: 50, dm: 20 })
  assert.equal(bucketOf('reply'), 'comment')
  assert.equal(bucketOf('dm'), 'dm')
})

await ok('私信只能发给互动收件箱里互动过的人', async () => {
  const { runner } = setup()
  assert.throws(() => runner.queue.add({ target: { kind: 'dm', userId: 'stranger' }, text: '你好' }), /互动过的人/)
  assert.throws(() => runner.queue.add({ target: { kind: 'dm', userId: 'u1' }, text: '你好', inbox: { type: 'like', user: 'x', userId: 'u2' } }), /互动过的人/)
  const item = runner.queue.add({ target: { kind: 'dm', userId: 'u9' }, text: '您好，具体是什么户型？', inbox: INBOX[0] })
  assert.equal(item.status, 'pending')
})

await ok('联系方式拦截：标记且不允许确认', async () => {
  for (const t of ['加我vx详聊', '加V：abc123', '微信同号', 'Wx: fdc_88', '电话138-0013-8000', '幺三八零零一三八零零零', 'ＱＱ 12345678']) assert.ok(findContact(t), t)
  for (const t of ['不锈钢壁厚 2 毫米以上更耐用', '私信我们聊聊户型']) assert.equal(findContact(t), undefined, t)
  const { runner, host } = setup()
  const bad = addComment(runner, 'v1', '需要的话加我微信详聊')
  const good = addComment(runner, 'v3', '儿童防坠建议选隐形钢丝，间距不超过 5 厘米')
  assert.ok(bad.contact)
  const r = runner.queue.confirm('all')
  assert.deepEqual(r.confirmed, [good.id])
  assert.equal(r.skipped[0].id, bad.id)
  assert.match(r.skipped[0].reason, /联系方式/)
  assert.throws(() => runner.queue.update(bad.id, ''), /不能为空/)
  runner.queue.update(bad.id, '需要的话可以私信我们')
  assert.equal(runner.queue.get(bad.id).contact, undefined)
  runner.kick(); await runner.settle()
  assert.deepEqual(host.calls.filter((c) => c[0] === 'fill').map((c) => c[2]), [good.text])
})

await ok('相似度：与队列内或今日已发文本过高的标红', async () => {
  assert.ok(similarity('不锈钢防盗窗一定要看壁厚', '不锈钢防盗窗一定要看壁厚哦') > 0.8)
  assert.ok(similarity('不锈钢防盗窗一定要看壁厚', '今天天气不错') < 0.2)
  const { runner, store } = setup()
  const a = addComment(runner, 'v1', '不锈钢防盗窗一定要看壁厚，别贪便宜')
  const b = addComment(runner, 'v3', '不锈钢防盗窗一定要看壁厚，别贪便宜呀')
  const c = addComment(runner, 'v2', '火锅底料推荐牛油的')
  assert.equal(a.similar, true)
  assert.equal(b.similar, true)
  assert.equal(c.similar, false)
  store.sent.push({ kind: 'comment', text: '火锅底料推荐牛油的！', at: Date.now() })
  runner.queue.refresh()
  assert.equal(c.similar, true)
  const risk = riskIndex({ ...emptyStats('x'), sent: { comment: 28, reply: 0, dm: 0 } }, 0.7)
  assert.equal(risk.level, 'yellow')
  assert.equal(riskIndex(emptyStats('x'), 0).level, 'green')
  assert.equal(riskIndex({ ...emptyStats('x'), sent: { comment: 40, reply: 5, dm: 20 }, failures: 4 }, 0.6).level, 'red')
})

await ok('自动浏览只起草进队列、不发送；低相关 / 非同城跳过；私信只来自收件箱', async () => {
  const { runner, store, host, sleeps } = setup()
  runner.start({ maxVideos: 3, dwellMs: 5000 })
  await runner.settle()
  assert.equal(sends(host).length, 0)
  assert.equal(host.calls.filter((c) => c[0] === 'fill').length, 0)
  const q = store.queue
  assert.ok(q.every((i) => i.status === 'pending'))
  assert.deepEqual(q.filter((i) => i.target.kind === 'comment').map((i) => i.target.awemeId), ['v1', 'v3'])
  // 只回意向评论，不回自己的
  assert.deepEqual([...new Set(q.filter((i) => i.target.kind === 'reply').map((i) => i.target.cid))], ['c1'])
  const dms = q.filter((i) => i.target.kind === 'dm')
  assert.deepEqual(dms.map((i) => i.target.userId), ['u9'])
  assert.equal(dms[0].inbox.userId, 'u9')
  assert.ok(sleeps.every((ms) => ms === 5000))
  assert.deepEqual(host.calls[0], ['navigate', { kind: 'notice' }])

  const city = setup()
  city.runner.start({ maxVideos: 3, sameCityOnly: true, includeInbox: false })
  await city.runner.settle()
  assert.deepEqual(city.store.queue.filter((i) => i.target.kind === 'comment').map((i) => i.target.awemeId), ['v1'])

  // 起草内容含联系方式：进队列但被标记
  const leak = setup({ draft: () => '想了解可以加我vx' })
  leak.runner.start({ maxVideos: 1, includeInbox: false })
  await leak.runner.settle()
  assert.ok(leak.store.queue.length > 0 && leak.store.queue.every((i) => i.contact))
  assert.deepEqual(leak.runner.queue.confirm('all').confirmed, [])
})

await ok('只发送已确认的条目；全选确认后按顺序 navigate → fill → submit，条间固定间隔', async () => {
  const { runner, host, sleeps, daily, store } = setup()
  const a = addComment(runner, 'v1', '选材看壁厚和焊点')
  const b = runner.queue.add({ target: { kind: 'reply', awemeId: 'v1', cid: 'c1', userId: 'u1' }, text: '按面积和材质算，私信发您参考' })
  const pending = addComment(runner, 'v3', '儿童房建议做隐形网')
  runner.queue.confirm([a.id, b.id])
  runner.kick(); await runner.settle()
  assert.deepEqual(sends(host).map((c) => c[1]), [a.target, b.target])
  assert.equal(pending.status, 'pending')
  assert.deepEqual(host.calls.map((c) => c[0]), ['navigate', 'extract', 'fill', 'submit', 'navigate', 'extract', 'fill', 'submit'])
  assert.deepEqual(sleeps, [60_000])
  assert.deepEqual(daily.stats.sent, { comment: 1, reply: 1, dm: 0 })
  assert.equal(store.sentToday().length, 2)

  host.calls.length = 0
  const c = addComment(runner, 'v2', '牛油锅底更香')
  runner.queue.confirm('all')
  runner.kick(); await runner.settle()
  assert.deepEqual(sends(host).map((x) => x[1].awemeId), ['v3', 'v2'])
  assert.equal(c.status, 'sent')
  assert.deepEqual(sleeps, [60_000, 60_000, 60_000])
})

await ok('私信发送开关关闭（注入）：confirm 跳过私信，runner 不对私信调用 host', async () => {
  // B 已按 userId 定位会话，默认打开
  assert.equal(DM_SEND_READY, true)
  assert.equal(setup().runner.dmSendReady, true)
  const { runner, host, daily } = setup({ dmSendReady: false })
  assert.equal(runner.dmSendReady, false)
  const dm = runner.queue.add({ target: { kind: 'dm', userId: 'u9' }, text: '您好，具体是什么户型？', inbox: INBOX[0] })
  const a = addComment(runner, 'v1', '选材看壁厚和焊点')
  assert.deepEqual(runner.queue.confirm([dm.id]), { confirmed: [], skipped: [{ id: dm.id, reason: DM_NOT_READY }] })
  const all = runner.queue.confirm('all')
  assert.deepEqual(all.confirmed, [a.id])
  assert.deepEqual(all.skipped, [{ id: dm.id, reason: DM_NOT_READY }])
  // 开关打开前已确认的私信（如旧数据）：不发送、不计失败、保持原状态
  dm.status = 'confirmed'
  runner.kick(); await runner.settle()
  assert.equal(a.status, 'sent')
  assert.equal(dm.status, 'confirmed')
  assert.ok(host.calls.every((c) => !(c[1]?.kind === 'message' || c[1]?.kind === 'dm')))
  assert.equal(host.calls.filter((c) => c[0] === 'submit').length, 1)
  assert.equal(daily.stats.failures, 0)
  assert.equal(runner.paused, false)
  // 只剩私信时同样不碰 host
  host.calls.length = 0
  runner.kick(); await runner.settle()
  assert.deepEqual(host.calls, [])
})

await ok('私信默认可发：按 message 会话 → fill → submit 发送，fill / submit 都带 userId', async () => {
  const { runner, host, daily } = setup()
  const dm = runner.queue.add({ target: { kind: 'dm', userId: 'u9' }, text: '您好，具体是什么户型？', inbox: INBOX[0] })
  assert.deepEqual(runner.queue.confirm('all').confirmed, [dm.id])
  runner.kick(); await runner.settle()
  assert.equal(dm.status, 'sent')
  assert.deepEqual(host.calls.map((c) => c[0]), ['navigate', 'extract', 'fill', 'submit'])
  assert.deepEqual(host.calls[0], ['navigate', { kind: 'message' }])
  assert.deepEqual(sends(host)[0][1], dm.target)
  const fill = host.calls.find((c) => c[0] === 'fill')
  assert.deepEqual(fill[1], { kind: 'dm', userId: 'u9' })
  assert.equal(sends(host)[0][1].userId, 'u9')
  assert.equal(daily.stats.sent.dm, 1)
})

await ok('私信找不到目标会话（B 返回 not-found）：不 submit，记失败', async () => {
  const { runner, host, daily } = setup({ host: fakeHost({ fill: (t) => (t.kind === 'dm' ? { ok: false, reason: 'not-found', detail: '会话列表里没有该用户' } : undefined) }) })
  const dm = runner.queue.add({ target: { kind: 'dm', userId: 'u9' }, text: '您好，具体是什么户型？', inbox: INBOX[0] })
  runner.queue.confirm('all')
  runner.kick(); await runner.settle()
  assert.equal(dm.status, 'failed')
  assert.match(dm.error, /没找到目标.*会话列表里没有该用户/)
  assert.equal(sends(host).length, 0)
  assert.equal(daily.stats.sent.dm, 0)
  assert.equal(daily.stats.failures, 1)
})

await ok('关键词搜索：navigate 进第一个视频后用 next()，结果看完本轮结束且不算失败', async () => {
  const { runner, host, daily } = setup()
  runner.start({ source: 'search', keyword: '防盗窗', maxVideos: 10, includeInbox: false })
  await runner.settle()
  assert.deepEqual(host.calls.filter((c) => c[0] === 'navigate' || c[0] === 'next').map((c) => c[0]), ['navigate', 'next', 'next', 'next'])
  assert.deepEqual(host.calls[0], ['navigate', { kind: 'search', keyword: '防盗窗' }])
  assert.equal(runner.browsed, 3)
  assert.equal(runner.browsing, false)
  assert.equal(runner.paused, false)
  assert.equal(runner.failStreak, 0)
  assert.equal(daily.stats.failures, 0)
  assert.match(runner.activity, /已看完|已浏览/)
})

await ok('关键词搜索：中途发送后重新进入搜索，已看过的视频不重复计数', async () => {
  let confirmed = false
  const { runner, host, store } = setup({
    onSleep: (r) => {
      // 浏览完第一个视频后确认队列，触发一次发送
      if (!confirmed && store.queue.length) { confirmed = true; r.queue.confirm(store.queue.filter((i) => i.target.kind === 'comment').map((i) => i.id)) }
    },
  })
  runner.start({ source: 'search', keyword: '防盗窗', maxVideos: 10, includeInbox: false })
  await runner.settle()
  const steps = host.calls.filter((c) => c[0] === 'navigate' || c[0] === 'next' || c[0] === 'submit').map((c) => c[0] === 'navigate' ? c[1].kind : c[0])
  // 发送（video）之后重新 navigate(search)，不在视频详情页上直接 next()
  const sendAt = steps.indexOf('video')
  assert.ok(sendAt > 0)
  assert.equal(steps[sendAt + 1], 'submit')
  assert.equal(steps[sendAt + 2], 'search')
  assert.equal(runner.browsed, 3)
  assert.equal(runner.paused, false)
})

await ok('出现验证码自动暂停（浏览时 / 发送时）', async () => {
  const browse = setup({ host: fakeHost({ extract: (p) => (p.kind === 'feed' ? { captcha: true } : {}) }) })
  browse.runner.start({ includeInbox: false })
  await browse.runner.settle()
  assert.equal(browse.runner.paused, true)
  assert.equal(browse.runner.pauseReason, PAUSE.captcha)

  const send = setup({ host: fakeHost({ submit: () => ({ ok: false, reason: 'captcha' }) }) })
  const a = addComment(send.runner, 'v1', '第一条内容')
  const b = addComment(send.runner, 'v3', '第二条不同的话')
  send.runner.queue.confirm('all')
  send.runner.kick(); await send.runner.settle()
  assert.equal(send.runner.pauseReason, PAUSE.captcha)
  assert.equal(sends(send.host).length, 1)
  assert.equal(a.status, 'failed')
  assert.equal(b.status, 'confirmed')
  assert.equal(send.daily.stats.failures, 1)
})

await ok('连续 3 次失败暂停，成功会清零', async () => {
  let n = 0
  const { runner, host } = setup({ host: fakeHost({ submit: () => (++n === 2 ? { ok: true } : { ok: false, reason: 'blocked' }) }) })
  for (let i = 0; i < 6; i++) addComment(runner, `v${i}`, `内容各不相同第${i}条${'甲乙丙丁戊己'[i]}`)
  runner.queue.confirm('all')
  runner.kick(); await runner.settle()
  // 失败 → 成功 → 失败 ×3 → 暂停
  assert.equal(sends(host).length, 5)
  assert.equal(runner.pauseReason, PAUSE.failures)
  assert.equal(runner.queue.confirmed().length, 1)
})

await ok('达到每日上限自动暂停', async () => {
  const { runner, host, daily } = setup({ limits: { comment: 2, dm: 20 } })
  for (let i = 0; i < 3; i++) addComment(runner, `v${i}`, `第${i}条：${['选材', '安装', '售后'][i]}都很重要`)
  runner.queue.confirm('all')
  runner.kick(); await runner.settle()
  assert.equal(sends(host).length, 2)
  assert.equal(daily.stats.sent.comment, 2)
  assert.equal(runner.paused, true)
  assert.match(runner.pauseReason, /评论已达上限（2 条）/)
  // 到上限后浏览也不再起草评论
  const full = setup({ limits: { comment: 0, dm: 0 } })
  full.runner.start({ maxVideos: 3 })
  await full.runner.settle()
  assert.equal(full.store.queue.length, 0)
})

await ok('窗口关闭 / 未登录自动暂停', async () => {
  const { runner, host } = setup()
  addComment(runner, 'v1', '一条内容')
  runner.queue.confirm('all')
  host.setOpen(false)
  runner.kick(); await runner.settle()
  assert.equal(runner.pauseReason, PAUSE.closed)
  assert.equal(sends(host).length, 0)
  assert.throws(() => runner.start(), /请先打开内置浏览器/)

  const login = setup({ host: fakeHost({ extract: () => ({ loggedIn: false }) }) })
  const a = addComment(login.runner, 'v1', '一条内容')
  login.runner.queue.confirm('all')
  login.runner.kick(); await login.runner.settle()
  assert.equal(login.runner.pauseReason, PAUSE.login)
  assert.equal(sends(login.host).length, 0)
  assert.equal(a.status, 'confirmed')
})

await ok('pause / resume：间隔等待中暂停不再发送，继续后接着发', async () => {
  const { runner, host } = setup({ onSleep: (r, n) => { if (n === 1) r.pause() } })
  const a = addComment(runner, 'v1', '第一条：选材')
  const b = addComment(runner, 'v3', '第二条：安装')
  runner.queue.confirm('all')
  runner.kick(); await runner.settle()
  assert.equal(runner.paused, true)
  assert.equal(runner.pauseReason, PAUSE.manual)
  assert.equal(a.status, 'sent')
  assert.equal(b.status, 'confirmed')
  // 暂停时再确认也不会发送
  runner.kick(); await runner.settle()
  assert.equal(sends(host).length, 1)
  runner.resume(); await runner.settle()
  assert.equal(runner.paused, false)
  assert.equal(b.status, 'sent')
  assert.equal(sends(host).length, 2)
})

await ok('工具层：注入依赖后 start / confirm / status 联动，风险指数与计数可见', async () => {
  const c = { ...ctx, dataDir: join(root, 'tools') }
  const host = fakeHost()
  const daily = memDaily()
  setAutoDeps({ host, daily, scoreVideo: async (v) => ({ score: v.title.includes('防盗窗') ? 80 : 0, sameCity: false, reason: '' }), draftText: async (i) => `关于${i.video?.title ?? i.inbox?.user}的一点经验${Math.random()}` })
  await call('leads.auto.consent', { accept: true }, c)
  await assert.rejects(call('leads.auto.start', { source: 'search' }, c), /需要填写关键词/)
  await assert.rejects(call('leads.auto.start', { gapSeconds: 5 }, c), /发送间隔/)
  const s = await call('leads.auto.start', { source: 'search', keyword: '防盗窗', maxVideos: 1, includeInbox: false, dwellSeconds: 3 }, c)
  assert.equal(s.settings.source, 'search')
  // 真实 sleep 3 秒太慢：直接暂停后等结束
  await call('leads.auto.pause', {}, c)
  const st = await call('leads.auto.status', {}, c)
  assert.equal(st.paused, true)
  assert.ok(['green', 'yellow', 'red'].includes(st.risk.level))
  assert.deepEqual(st.used, { comment: 0, dm: 0 })
  assert.deepEqual(host.calls[0], ['navigate', { kind: 'search', keyword: '防盗窗' }])
  setAutoDeps(undefined)
  await assert.rejects(call('leads.auto.resume', {}, c), /请先打开内置浏览器/)
})

await ok('工具层：私信开关关闭时 status 暴露 dmSendReady=false，confirm 跳过私信；测试 setter 可打开', async () => {
  const c = { ...ctx, dataDir: join(root, 'tools-dm') }
  const host = fakeHost()
  setAutoDeps({ host, daily: memDaily(), scoreVideo: async () => ({ score: 0, sameCity: false, reason: '' }), draftText: async (i) => `您好${i.inbox?.user}，具体是什么户型` })
  // 预置一条收件箱私信草稿（起草进队列已在 runner 用例里覆盖）
  const seed = new AutoStore(join(c.dataDir, 'leads-auto.json'))
  seed.consent = { version: CONSENT_VERSION, at: Date.now() }
  createAutoRunner({ store: seed, deps: {}, ctx }).queue.add({ target: { kind: 'dm', userId: 'u9' }, text: '您好，具体是什么户型？', inbox: INBOX[0] })
  await seed.save()
  setDmSendReady(false)
  assert.equal((await call('leads.auto.status', {}, c)).dmSendReady, false)
  const { items } = await call('leads.auto.queue', {}, c)
  const dm = items.find((i) => i.target.kind === 'dm')
  assert.ok(dm)
  const r = await call('leads.auto.confirm', { all: true }, c)
  assert.ok(!r.confirmed.includes(dm.id))
  assert.deepEqual(r.skipped.find((s) => s.id === dm.id), { id: dm.id, reason: DM_NOT_READY })
  assert.deepEqual(host.calls, [])

  // 置空依赖后托管暂停，打开开关只验证可确认、不触发发送
  setAutoDeps(undefined)
  setDmSendReady(true)
  assert.equal((await call('leads.auto.status', {}, c)).dmSendReady, true)
  assert.deepEqual((await call('leads.auto.confirm', { ids: [dm.id] }, c)).confirmed, [dm.id])
  setDmSendReady(undefined)
})

await ok('接线：setBrowserHost 注入 / 置空同步到托管，计数读 B 的 daily', async () => {
  const c = { ...ctx, dataDir: join(root, 'wire') }
  await initDaily(c.dataDir)
  await saveMerchantProfile({ industry: '', keywords: ['防盗窗'], city: '杭州' })
  const host = fakeHost()
  setBrowserHost(host)
  let st = await call('leads.auto.status', {}, c)
  assert.equal(st.browserReady, true)
  assert.equal(st.today.date, localDate(Date.now()))
  setBrowserHost(undefined)
  st = await call('leads.auto.status', {}, c)
  assert.equal(st.browserReady, false)
  await call('leads.auto.consent', { accept: true }, c)
  await assert.rejects(call('leads.auto.start', {}, c), /请先打开内置浏览器/)
})

rmSync(root, { recursive: true, force: true })
console.log(`leads auto: ${pass} passed`)
