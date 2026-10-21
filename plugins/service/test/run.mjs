/**
 * 客服插件测试：生成 txt(UTF-8/GBK) / md / docx / pdf 样本，验证解析、导入、检索命中来源、
 * 配置持久化、转人工关键词、云端失败本地兜底、旧版 kb.json 兼容、渠道会话流程。
 * 运行：pnpm --filter @toolbox/plugin-service test   （需要 python3 + python-docx + reportlab 生成样本）
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import plugin, { parseFile, stripMarkdown, splitChunks, decodeText, localAnswer } from '../src/index.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(tmpdir(), `toolbox-service-test-${Date.now()}`)
const files = join(root, '资料 a\'b')
const data = join(root, 'data')
mkdirSync(files, { recursive: true })
mkdirSync(data, { recursive: true })

let pass = 0
const ok = async (name, fn) => { await fn(); pass++; console.log(`  ✓ ${name}`) }
const tool = (name) => { const t = plugin.tools.find((x) => x.name === name); assert.ok(t, name); return t }

// 可切换的云端：默认失败（模拟未登录 / 断网），测试 LLM 路径时替换
let cloud = async () => { throw new Error('未登录') }
const calls = []
const ctx = {
  dataDir: data, settings: {}, log: () => {}, progress: () => {},
  cloud: (p, b) => { calls.push({ p, b }); return cloud(p, b) },
}
const run = (name, input = {}) => tool(name).run(input, ctx)

// ---------- 样本 ----------
writeFileSync(join(files, '价格表.txt'), '基础版每月99元，包含1个账号。\n\n专业版每月299元，包含5个账号和优先客服。\n\n年付享受八折优惠。')
writeFileSync(join(files, '常见问题.md'), '# 常见问题\n\n## 怎么开发票？\n\n登录后在 **订单中心** 点击「申请发票」，[查看教程](https://example.com)。\n\n| 项目 | 说明 |\n| --- | --- |\n| 到账 | 1-3 个工作日 |\n\n- 支持支付宝\n- 支持微信支付\n')
// GBK 文本：用 iconv 风格的已知字节（“营业时间”）
writeFileSync(join(files, '营业时间.txt'), Buffer.from([0xd3, 0xaa, 0xd2, 0xb5, 0xca, 0xb1, 0xbc, 0xe4, 0xa3, 0xba, 0xc3, 0xbf, 0xcc, 0xec, 0x39, 0x3a, 0x30, 0x30, 0x2d, 0x32, 0x32, 0x3a, 0x30, 0x30]))
execFileSync('python3', [join(here, 'make-samples.py'), files], { stdio: 'inherit' })

console.log('解析')
await ok('txt UTF-8 / GBK 自动识别', async () => {
  assert.match((await parseFile(join(files, '价格表.txt'))).text, /专业版每月299元/)
  assert.equal((await parseFile(join(files, '营业时间.txt'))).text, '营业时间：每天9:00-22:00')
  assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), 'a')
})
await ok('md 去除标记、表格转行', async () => {
  const t = (await parseFile(join(files, '常见问题.md'))).text
  assert.ok(!/[#*|\[\]]{2}|\*\*|\(https/.test(t), t)
  assert.match(t, /在 订单中心 点击「申请发票」，查看教程/)
  assert.match(t, /到账 \| 1-3 个工作日/)
  assert.match(t, /^支持支付宝$/m)
  assert.equal(stripMarkdown('```js\nconst a = 1\n```'), 'const a = 1')
})
await ok('docx（含表格）', async () => {
  const d = await parseFile(join(files, '售后政策.docx'))
  assert.equal(d.type, 'docx')
  assert.match(d.text, /七天无理由退换货/)
  assert.match(d.text, /保修期[\s\S]*一年/)
})
await ok('pdf（多页、嵌入字体）', async () => {
  const d = await parseFile(join(files, '物流说明.pdf'))
  assert.equal(d.type, 'pdf')
  assert.match(d.text, /顺丰快递/)
  assert.match(d.text, /海外订单暂不支持配送/)
})
await ok('不支持/损坏/未嵌入字体 给出明确错误', async () => {
  writeFileSync(join(files, '坏.docx'), 'not a zip')
  writeFileSync(join(files, 'a.xlsx'), 'x')
  await assert.rejects(parseFile(join(files, 'a.xlsx')), /暂不支持 \.xlsx/)
  await assert.rejects(parseFile(join(files, '坏.docx')), /Word 文档解析失败/)
  await assert.rejects(parseFile(join(files, '不存在.txt')), /找不到文件/)
  await assert.rejects(parseFile(join(files, '未嵌入字体.pdf')), /未嵌入的中文字体/)
})
await ok('分块：长段硬切、短句合并', async () => {
  const parts = splitChunks('一句话。'.repeat(200))
  assert.ok(parts.every((p) => p.length <= 300))
  assert.equal(parts.join('').replace(/\n/g, ''), '一句话。'.repeat(200))
  assert.deepEqual(splitChunks('  \n\n '), [])
})

console.log('知识库')
// 旧格式 kb.json：[{title,text}]
writeFileSync(join(data, 'kb.json'), JSON.stringify([{ title: '旧资料', text: '门店地址在人民路88号。' }, { title: '旧资料', text: '停车免费两小时。' }]))
await plugin.setup(ctx)
await ok('兼容旧版 kb.json 并迁移为文档', async () => {
  const { docs } = await run('service.listKnowledge')
  assert.equal(docs.length, 1)
  assert.equal(docs[0].title, '旧资料')
  assert.equal(docs[0].chunks, 2)
})
let ids
await ok('importFile 批量导入（部分失败不影响其他）', async () => {
  const paths = ['价格表.txt', '常见问题.md', '售后政策.docx', '物流说明.pdf', '营业时间.txt', 'a.xlsx'].map((f) => join(files, f))
  const r = await run('service.importFile', { paths })
  assert.equal(r.imported.length, 5)
  assert.equal(r.failed.length, 1)
  assert.match(r.failed[0].error, /xlsx/)
  ids = Object.fromEntries(r.imported.map((d) => [d.title, d.id]))
  // 重复导入同一文件覆盖旧版本
  await run('service.importFile', { path: join(files, '价格表.txt') })
  const { docs } = await run('service.listKnowledge')
  assert.equal(docs.filter((d) => d.title === '价格表').length, 1)
  assert.equal(docs.length, 6)
  ids = Object.fromEntries(docs.map((d) => [d.title, d.id]))
})
await ok('search 返回命中来源、片段与得分', async () => {
  const { hits } = await run('service.search', { query: '专业版多少钱' })
  assert.equal(hits[0].title, '价格表')
  assert.ok(hits[0].source.endsWith('价格表.txt'))
  assert.match(hits[0].snippet, /专业版/)
  assert.ok(hits[0].score > 0)
  assert.equal((await run('service.search', { query: '发什么快递' })).hits[0].title, '物流说明')
  assert.equal((await run('service.search', { query: '能退货吗' })).hits[0].title, '售后政策')
  assert.equal((await run('service.search', { query: 'zzzz qqqq' })).hits.length, 0)
})
await ok('deleteKnowledge 删除文档后不再命中', async () => {
  assert.equal((await run('service.deleteKnowledge', { id: ids['旧资料'] })).deleted, 1)
  assert.equal((await run('service.search', { query: '门店地址在哪' })).hits.length, 0)
  const saved = JSON.parse(readFileSync(join(data, 'kb.json'), 'utf8'))
  assert.equal(saved.version, 2)
  assert.equal(saved.docs.length, 5)
})

console.log('回答与配置')
await ok('默认配置 + 保存持久化（关键词字符串自动拆分）', async () => {
  const c = await run('service.getConfig')
  assert.ok(c.handoffKeywords.includes('人工'))
  const saved = await run('service.saveConfig', { welcome: '欢迎光临小店～', handoffKeywords: '人工，投诉 差评、差评', handoffReply: '马上为您转人工', maxChars: 9999 })
  assert.deepEqual(saved.handoffKeywords, ['人工', '投诉', '差评'])
  assert.equal(saved.maxChars, 500)
  const disk = JSON.parse(readFileSync(join(data, 'service-config.json'), 'utf8'))
  assert.equal(disk.welcome, '欢迎光临小店～')
  await run('service.saveConfig', { maxChars: 80 })
})
await ok('命中配置的转人工关键词', async () => {
  const r = await run('service.reply', { question: '我要给差评！' })
  assert.equal(r.handoff, true)
  assert.equal(r.mode, 'keyword')
  assert.equal(r.answer, '马上为您转人工')
})
await ok('无资料 → 兜底话术 + 转人工', async () => {
  const r = await run('service.reply', { question: 'zzzz qqqq' })
  assert.equal(r.mode, 'nohit')
  assert.equal(r.handoff, true)
})
await ok('云端失败 → 本地摘录回答，附来源', async () => {
  const r = await run('service.reply', { question: '专业版多少钱一个月' })
  assert.equal(r.mode, 'local')
  assert.match(r.answer, /专业版每月299元/)
  assert.deepEqual(r.sources.slice(0, 1), ['价格表'])
  assert.ok(r.hits.length > 0)
  assert.ok(localAnswer('专业版', r.hits, 10).length <= 12)
})
await ok('云端 LLM：带资料与历史，识别【转人工】标记', async () => {
  cloud = async (_p, b) => {
    const sys = b.messages[0].content
    assert.match(sys, /价格表/)
    assert.match(sys, /热情专业/)
    return { choices: [{ message: { content: b.messages.at(-1).content.includes('定制') ? '这个需要同事确认【转人工】' : '专业版每月299元哦～' } }] }
  }
  const a = await run('service.reply', { question: '专业版多少钱', history: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '您好' }] })
  assert.equal(a.mode, 'llm')
  assert.equal(a.handoff, false)
  assert.equal(a.answer, '专业版每月299元哦～')
  assert.equal(calls.at(-1).b.messages.length, 4)
  const b = await run('service.reply', { question: '专业版可以定制吗' })
  assert.equal(b.handoff, true)
  assert.equal(b.answer, '这个需要同事确认')
  cloud = async () => { throw new Error('未登录') }
})
await ok('ctx.llm：使用设置页为客服选择的模型，失败时本地兜底', async () => {
  const llmCalls = []
  ctx.llm = async (feature, req) => {
    llmCalls.push({ feature, req })
    return { content: '专业版每月299元～', provider: 'DeepSeek', model: 'deepseek-chat' }
  }
  const n = calls.length
  const a = await run('service.reply', { question: '专业版多少钱' })
  assert.equal(a.mode, 'llm')
  assert.equal(a.model, 'DeepSeek · deepseek-chat')
  assert.equal(calls.length, n, '有 ctx.llm 时不应再走 ctx.cloud')
  assert.equal(llmCalls[0].feature, 'service')
  assert.equal(llmCalls[0].req.messages[0].role, 'system')
  assert.match(llmCalls[0].req.messages[0].content, /价格表/)
  assert.equal(llmCalls[0].req.messages.at(-1).content, '专业版多少钱')
  ctx.llm = async () => { throw new Error('HTTP 401（API Key 无效或未填写）') }
  const b = await run('service.reply', { question: '专业版多少钱一个月' })
  assert.equal(b.mode, 'local')
  assert.match(b.reason, /大模型不可用（HTTP 401/)
  assert.match(b.answer, /专业版每月299元/)
  delete ctx.llm
})

console.log('渠道与会话')
await ok('渠道状态：本地运行，抖音/企微未配置', async () => {
  const { channels } = await run('service.channels')
  const by = Object.fromEntries(channels.map((c) => [c.id, c]))
  assert.equal(by.local.state, 'running')
  assert.equal(by.douyin.state, 'unconfigured')
  assert.equal(by.wecom.state, 'unconfigured')
  ctx.settings = { serviceChannels: { wecom: { enabled: true, corpId: 'x', secret: 'y', token: 'z', encodingAESKey: 'w' } } }
  assert.equal((await run('service.channels')).channels.find((c) => c.id === 'wecom').state, 'error')
  ctx.settings = {}
})
await ok('模拟来信：欢迎语 → 自动回复 → 转人工后暂停 → 恢复', async () => {
  let { conversation: c } = await run('service.simulateIncoming', { text: '怎么开发票', conversationId: 'u1', userName: '小王' })
  assert.deepEqual(c.messages.map((m) => m.role), ['bot', 'customer', 'bot'])
  assert.equal(c.messages[0].text, '欢迎光临小店～')
  assert.ok(c.messages[2].sources.includes('常见问题'))
  ;({ conversation: c } = await run('service.simulateIncoming', { text: '我要投诉', conversationId: 'u1' }))
  assert.equal(c.handoff, true)
  assert.equal(c.messages.at(-1).role, 'system')
  const n = c.messages.length
  ;({ conversation: c } = await run('service.simulateIncoming', { text: '在吗', conversationId: 'u1' }))
  assert.equal(c.messages.length, n + 1, '转人工后不应自动回复')
  ;({ conversation: c } = await run('service.conversations', { id: 'local:u1', action: 'reply', text: '您好，我是人工客服' }))
  assert.equal(c.messages.at(-1).role, 'human')
  ;({ conversation: c } = await run('service.conversations', { id: 'local:u1', action: 'resume' }))
  assert.equal(c.handoff, false)
  const { conversations } = await run('service.conversations')
  assert.equal(conversations[0].id, 'local:u1')
  assert.equal(conversations[0].userName, '小王')
})
await ok('会话持久化并可重新加载', async () => {
  await plugin.dispose()
  const saved = JSON.parse(readFileSync(join(data, 'service-conversations.json'), 'utf8'))
  assert.equal(saved[0].id, 'local:u1')
  await plugin.setup(ctx)
  assert.equal((await run('service.conversations')).conversations.length, 1)
  assert.equal((await run('service.conversations', { id: 'local:u1', action: 'delete' })).deleted, true)
  assert.equal((await run('service.listKnowledge')).total, 5)
  await plugin.dispose()
})

console.log(`\n全部通过：${pass} 项`)
if (!process.argv.includes('--keep')) rmSync(root, { recursive: true, force: true })
else console.log(`样本保留在 ${root}`)
