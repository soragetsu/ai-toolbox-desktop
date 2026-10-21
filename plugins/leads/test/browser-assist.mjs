import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { filterContactDetails } from '../src/browser/draft.ts'
import { scoreVideo } from '../src/browser/relevance.ts'
import { FALLBACK_BROWSER_RULES, mergeBrowserRules } from '../src/browser/rules.ts'
import { sendReply } from '../src/keyword.ts'
import { initDaily, recordFailure, recordFilled, recordSent, saveMerchantProfile, today } from '../src/browser/daily.ts'

const videoHtml = await readFile(new URL('./fixtures/video.html', import.meta.url), 'utf8')
const noticeHtml = await readFile(new URL('./fixtures/notice.html', import.meta.url), 'utf8')
const searchHtml = await readFile(new URL('./fixtures/search.html', import.meta.url), 'utf8')
const messageHtml = await readFile(new URL('./fixtures/message.html', import.meta.url), 'utf8')

// 仿抖音 fixture 覆盖内置规则的首选选择器，防止规则字段改名后静默失效。
for (const [group, key, html] of [
  ['page', 'video', videoHtml], ['page', 'loggedIn', videoHtml],
  ['video', 'root', videoHtml], ['video', 'title', videoHtml], ['video', 'author', videoHtml],
  ['comments', 'root', videoHtml], ['comments', 'user', videoHtml], ['comments', 'text', videoHtml],
  ['comments', 'input', videoHtml], ['comments', 'submit', videoHtml],
  ['page', 'notice', noticeHtml], ['inbox', 'root', noticeHtml], ['inbox', 'user', noticeHtml], ['inbox', 'text', noticeHtml],
  ['comments', 'replyButton', videoHtml], ['comments', 'replyInput', videoHtml], ['comments', 'replySubmit', videoHtml],
  ['search', 'videoLink', searchHtml],
  ['page', 'message', messageHtml], ['actions', 'dmConversation', messageHtml], ['actions', 'dmActivePeer', messageHtml],
  ['actions', 'dmInput', messageHtml], ['actions', 'dmSubmit', messageHtml],
]) {
  const selector = FALLBACK_BROWSER_RULES[group][key][0]
  const e2e = /data-e2e="([^"]+)"/.exec(selector)?.[1]
  // 回复框是点「回复」后才插入的，fixture 里以转义形式出现在 onclick 中
  assert.ok(e2e && (html.includes(`data-e2e="${e2e}"`) || html.includes(`data-e2e=&quot;${e2e}&quot;`)), `${group}.${key} fixture 缺少 ${selector}`)
}
assert.equal((videoHtml.match(/data-e2e="comment-item"/g) ?? []).length, 2)
assert.match(noticeHtml, /data-interaction="reply"/)

// 旧版云端规则缺新字段时用内置规则补齐
const merged = mergeBrowserRules({ ...FALLBACK_BROWSER_RULES, version: 'old', search: undefined, comments: { ...FALLBACK_BROWSER_RULES.comments, replyButton: undefined, input: ['#custom'] } })
assert.equal(merged.version, 'old')
assert.deepEqual(merged.comments.input, ['#custom'])
assert.deepEqual(merged.comments.replyButton, FALLBACK_BROWSER_RULES.comments.replyButton)
assert.deepEqual(merged.search.videoLink, FALLBACK_BROWSER_RULES.search.videoLink)

// 浏览器互动线索不能走官方接口发送
await assert.rejects(
  sendReply({ id: 'b1', kind: 'browser' }, '你好', { cloud: async () => { throw new Error('不应调用官方接口') } }),
  /浏览器互动线索不能经官方接口发送/,
)

const score = await scoreVideo(
  { awemeId: '1', title: '儿童防坠窗选购和安装', author: '装修老王', ipLocation: '浙江', hashtags: ['防盗窗'], url: 'https://www.douyin.com/video/1' },
  { industry: '门窗安装', keywords: ['防坠窗', '防盗窗'], city: '杭州市' },
)
assert.equal(score.sameCity, false) // IP 只有省份，不把未知城市误判为同城
assert.ok(score.score >= 60)
assert.match(score.reason, /防坠窗/)

const filtered = filterContactDetails('加微信 wx_test，电话 13800138000，网址 https://example.com')
assert.doesNotMatch(filtered, /微信|13800138000|https?:/)
assert.match(filtered, /私信/)

const dir = await mkdtemp(join(tmpdir(), 'leads-browser-'))
try {
  await initDaily(dir)
  await saveMerchantProfile({ industry: '门窗安装', keywords: ['防坠窗', '防坠窗', '防盗窗'], city: '杭州' })
  await recordFilled('comment')
  await recordFilled('reply')
  await recordSent('dm')
  await recordFailure()
  const stats = today()
  assert.equal(stats.filled.comment, 1)
  assert.equal(stats.filled.reply, 1)
  assert.equal(stats.sent.dm, 1)
  assert.equal(stats.failures, 1)
  const saved = JSON.parse(await readFile(join(dir, 'leads-browser.json'), 'utf8'))
  assert.deepEqual(saved.profile.keywords, ['防坠窗', '防盗窗'])
} finally {
  await rm(dir, { recursive: true, force: true })
}

console.log('browser assist tests passed')