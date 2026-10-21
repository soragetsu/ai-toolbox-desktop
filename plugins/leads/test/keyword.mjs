/**
 * 关键词获客测试：模拟 server 中转（关键词视频搜索 / 评论列表 / 评论回复 / LLM），
 * 校验线索入库与去重、意向打分、自动回复门槛、同一用户只回一次、限频即停、导出 CSV。
 * 运行：pnpm --filter @toolbox/plugin-leads test
 */
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { LeadStore, leadsToCsv, runKeywordScan } from '../src/index.ts'

const root = join(tmpdir(), `toolbox-leads-test-${Date.now()}`)
mkdirSync(root, { recursive: true })
let pass = 0
const ok = async (name, fn) => { await fn(); pass++; console.log(`  ✓ ${name}`) }

const COMMENTS = [
  { id: 1, commenterId: 'u1', text: '这个多少钱？哪里买', time: 1700000100000 },
  { id: 2, commenterId: 'u1', text: '求链接，想要', time: 1700000200000 },
  { id: 3, commenterId: 'u2', text: '在哪买的？价格多少', time: 1700000300000 },
  { id: 4, commenterId: 'u3', text: '哈哈哈', time: 1700000400000 },
]

function fakeCtx({ limitAfter = Infinity } = {}) {
  const calls = []
  const ctx = {
    dataDir: root, settings: { industry: '家电' }, log() {}, progress() {},
    async cloud(path, body) {
      calls.push({ path, body })
      if (path === '/v1/douyin/search/videos') return { openId: 'acc1', cursor: 10, hasMore: false, videos: [{ secItemId: 'sec-1', title: `${body.keyword}测评`, url: 'https://v.douyin.com/x', comments: 4 }] }
      if (path === '/v1/douyin/search/comments') return { openId: 'acc1', cursor: 50, hasMore: false, comments: COMMENTS }
      if (path === '/v1/llm/chat') {
        if (body.response_format) return { choices: [{ message: { content: JSON.stringify({ score: 90, reason: '询价' }) } }] }
        return { choices: [{ message: { content: '“有的，私信发你详细介绍~”' } }] }
      }
      if (path === '/v1/douyin/search/reply') {
        if (calls.filter((c) => c.path === path).length > limitAfter) throw new Error('云端错误 429: {"error":"发送过于频繁，请稍后再试"}')
        return { ok: true, repliedAt: 1 }
      }
      throw new Error(`unexpected ${path}`)
    },
  }
  return { ctx, calls }
}

await ok('只收集线索：入库、打分、重复搜索不重复', async () => {
  const store = new LeadStore(join(root, 'a.json'))
  const { ctx, calls } = fakeCtx()
  const task = { id: 'k1', keyword: '扫地机器人', autoReply: false, minScore: 70, patrol: false, createdAt: 0 }
  const r = await runKeywordScan(store, task, ctx, { gapMs: 0 })
  assert.deepEqual(r, { videos: 1, comments: 4, added: 4, replied: 0 })
  const leads = store.list()
  assert.equal(leads.length, 4)
  const top = store.get('s1')
  assert.equal(top.kind, 'search')
  assert.equal(top.keyword, '扫地机器人')
  assert.equal(top.videoTitle, '扫地机器人测评')
  assert.ok(top.score >= 70, `score ${top.score}`)
  assert.ok(store.get('s4').score < 70)
  assert.equal(calls.filter((c) => c.path === '/v1/douyin/search/reply').length, 0)
  // 打分时带上产品关键词
  assert.match(calls.find((c) => c.body?.response_format).body.messages[1].content, /产品关键词：扫地机器人/)

  const again = await runKeywordScan(store, task, ctx, { gapMs: 0 })
  assert.equal(again.added, 0)
  await store.save()
  const reload = new LeadStore(join(root, 'a.json'))
  await reload.load()
  assert.equal(reload.list().length, 4)
})

await ok('自动回复：只回达标评论，同一用户只回一次', async () => {
  const store = new LeadStore(join(root, 'b.json'))
  const { ctx, calls } = fakeCtx()
  const r = await runKeywordScan(store, { id: 'k1', keyword: '扫地机器人', autoReply: true, minScore: 70, patrol: false, createdAt: 0 }, ctx, { gapMs: 0 })
  const sent = calls.filter((c) => c.path === '/v1/douyin/search/reply')
  assert.equal(r.replied, 2)
  assert.deepEqual(new Set(sent.map((c) => store.get(`s${c.body.id}`).openId)), new Set(['u1', 'u2']))
  assert.equal(sent[0].body.text, '有的，私信发你详细介绍~')
  assert.ok(!sent.some((c) => c.body.id === 4))
  const skipped = store.list().filter((l) => l.skipReason)
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].openId, 'u1')
  assert.equal(store.list({ status: 'replied' }).length, 2)
})

await ok('触发限频即停止本轮，剩下的下一轮继续', async () => {
  const store = new LeadStore(join(root, 'c.json'))
  const task = { id: 'k1', keyword: '扫地机器人', autoReply: true, minScore: 70, patrol: false, createdAt: 0 }
  const first = await runKeywordScan(store, task, fakeCtx({ limitAfter: 1 }).ctx, { gapMs: 0 })
  assert.equal(first.replied, 1)
  assert.equal(first.replyError, '发送过于频繁，请稍后再试')
  const second = await runKeywordScan(store, task, fakeCtx().ctx, { gapMs: 0 })
  assert.equal(second.added, 0)
  assert.equal(second.replied, 1)
})

await ok('CSV 导出包含关键词与视频标题', async () => {
  const store = new LeadStore(join(root, 'd.json'))
  await runKeywordScan(store, { id: 'k1', keyword: '扫地机器人', autoReply: false, minScore: 70, patrol: false, createdAt: 0 }, fakeCtx().ctx, { gapMs: 0 })
  const csv = leadsToCsv(store.list())
  assert.match(csv, /关键词评论/)
  assert.match(csv, /扫地机器人测评/)
})

rmSync(root, { recursive: true, force: true })
console.log(`leads: ${pass} passed`)
