/**
 * 剪辑插件端到端测试：用 ffmpeg 生成测试素材（横/竖/方、有/无音轨、图片、BGM、SRT），
 * 放在包含特殊字符的目录里，实际跑通 editor.batchMix / editor.cover / editor.probe 并校验成片。
 * 运行：pnpm --filter @toolbox/plugin-editor test   （需要 PATH 中有 ffmpeg / ffprobe，或设置 FFMPEG_PATH）
 * 只跑不依赖 ffmpeg 的单测：pnpm --filter @toolbox/plugin-editor test -- --unit
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import plugin, {
  escapeFilterValue, ffprobeFrom, makeOrders, parseSrt, srtToAss, toFfmpegPath, probeMedia,
  cuesToSrt, splitSegments, offsetClipCues, extractAudioArgs, buildMixCommand, mapLimit,
  planVariant, planVariants, MERGE_TAIL,
  parseCopywrite, estimateSeconds, buildCopywriteMessages,
  copywriteBudget, isLengthLimitOutput, COPY_MIN_TOKENS, COPY_MAX_TOKENS,
} from '../src/index.ts'
import {
  mixVoiceovers, pendingScripts, variantScript, clampVariants, scriptOfVoiceover, restoreScripts, verifyScripts, sentenceCues, scriptSummary, voiceSeconds,
} from '../src/voiceovers.ts'

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const FFPROBE = ffprobeFrom(FFMPEG)
const KEEP = process.argv.includes('--keep')
const UNIT_ONLY = process.argv.includes('--unit')
const root = join(tmpdir(), `toolbox-editor-test-${Date.now()}`)
// 刻意包含空格、中文、单引号、逗号、方括号、分号、冒号（Linux/mac 允许冒号；Windows 盘符冒号走单测）
const dir = join(root, process.platform === 'win32' ? "素材 a'b,c[1];x" : "素材 a'b,c[1];x:y")
mkdirSync(dir, { recursive: true })

let pass = 0
const ok = (name, fn) =>
  Promise.resolve()
    .then(fn)
    .then(() => {
      pass++
      console.log(`  ✓ ${name}`)
    })
const ff = (...a) => execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', ...a])
const tool = (name) => plugin.tools.find((t) => t.name === name)
const progress = []
const ctx = {
  dataDir: root,
  settings: { ffmpegPath: FFMPEG, subtitleFont: process.env.SUB_FONT },
  log: () => {},
  progress: (taskId, value, note) => progress.push({ taskId, value, note }),
  cloud: async () => {
    throw new Error('offline')
  },
}

console.log('▶ 单元测试')
await ok('Windows 路径转义', () => {
  assert.equal(toFfmpegPath('C:\\Users\\张三\\My Videos\\a.srt'), 'C:/Users/张三/My Videos/a.srt')
  assert.equal(escapeFilterValue('C:/Users/张三/My Videos/a,b[1].srt'), 'C\\\\:/Users/张三/My Videos/a\\,b\\[1\\].srt')
  // 官方文档示例
  assert.equal(
    escapeFilterValue("this is a 'string': may contain one, or more, special characters"),
    "this is a \\\\\\'string\\\\\\'\\\\: may contain one\\, or more\\, special characters",
  )
})
await ok('ffprobe 路径推导', () => {
  assert.equal(ffprobeFrom('ffmpeg'), 'ffprobe')
  assert.equal(
    ffprobeFrom('C:\\Program Files\\AI 工具箱\\resources\\bin\\ffmpeg.exe'),
    'C:\\Program Files\\AI 工具箱\\resources\\bin\\ffprobe.exe',
  )
  assert.equal(ffprobeFrom('/usr/local/bin/ffmpeg'), '/usr/local/bin/ffprobe')
})
await ok('版本顺序互不相同', () => {
  const o = makeOrders(4, 6, true, 42)
  assert.deepEqual(o[0], [0, 1, 2, 3])
  assert.equal(new Set(o.map(String)).size, 6)
  assert.deepEqual(makeOrders(4, 6, true, 42), o)
})

await ok('SRT 解析 / 转 ASS', () => {
  const cues = parseSrt(
    '\ufeff1\r\n00:00:01,5 --> 00:00:02,000\r\n<b>你好</b>{x}\r\n第二行\r\n\r\n\r\n00:00:03,000 --> 00:00:04,250\r\nB\r\n',
  )
  assert.deepEqual(
    cues.map((c) => [c.start, c.end]),
    [
      [1.5, 2],
      [3, 4.25],
    ],
  )
  const ass = srtToAss('1\n00:00:01,000 --> 00:00:02,000\n<b>你好</b>{x}\n第二行\n', 'title', 'Microsoft YaHei', 1080, 1920)
  assert.match(ass, /PlayResX: 240\nPlayResY: 427/)
  assert.match(ass, /Style: Default,Microsoft YaHei,21,.*,8,16,16,94,1/)
  assert.match(ass, /Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,\{\\b1\}你好\{\\b0\}｛x｝\\N第二行/)
})

console.log('▶ editor.scanFolder')
const scanRoot = join(root, '素材文件夹')
const touch = (...parts) => {
  const f = join(scanRoot, ...parts)
  mkdirSync(join(f, '..'), { recursive: true })
  writeFileSync(f, '')
  return f
}
const scan = (i) => tool('editor.scanFolder').run(i, ctx)
const rel = (list, base = scanRoot) => list.map((f) => f.slice(base.length + 1).split(/[\\/]/).join('/'))
{
  for (const n of ['片段10.mp4', '片段2.mp4', '片段1.MOV', '片段3.JPG', '口播.mp3', '说明.txt', '字幕.srt', '.隐藏.mp4', 'Thumbs.db', 'desktop.ini'])
    touch('约定', n)
  touch('约定', '片头', 'a.mp4'); touch('约定', '片头', 'b.png')
  touch('约定', 'OUTRO', '结尾.mp4')
  touch('约定', 'Music', '轻快.mp3'); touch('约定', 'bgm', '舒缓.flac'); touch('约定', '音乐', '激昂.wav')
  touch('约定', 'Subtitles', '整片.ass')
  touch('约定', '.cache', 'x.mp4')
  touch('约定', 'exports', 'mix_v1.mp4')
  touch('约定', '我的导出', 'mix_v2.mp4')
  touch('约定', '分组', '3.mp4'); touch('约定', '分组', '片头', '深层.mp4')
  for (const n of ['b.mp4', 'a.webm', 'c.m4a']) touch('散放', n)
  for (let k = 1; k <= 12; k++) touch('很多', `${k}.mp4`)
}
await ok('scanFolder：分类 + 子目录约定（中英文名、大小写）', async () => {
  const base = join(scanRoot, '约定')
  const r = await scan({ dir: base, exclude: [join(base, '我的导出')] })
  assert.deepEqual(rel(r.intros, base), ['片头/a.mp4', '片头/b.png'])
  assert.deepEqual(rel(r.outros, base), ['OUTRO/结尾.mp4'])
  assert.deepEqual(rel(r.bgms, base).sort(), ['Music/轻快.mp3', 'bgm/舒缓.flac', '口播.mp3', '音乐/激昂.wav'].sort())
  assert.deepEqual(rel(r.subtitles, base).sort(), ['Subtitles/整片.ass', '字幕.srt'].sort())
  // 更深一层的「片头」不算约定目录，按普通片段
  assert.ok(rel(r.clips, base).includes('分组/片头/深层.mp4'))
  assert.equal(r.skipped, 1) // 说明.txt
  assert.equal(r.truncated, false)
})
await ok('scanFolder：隐藏文件 / 系统文件 / 导出目录跳过，自然排序', async () => {
  const base = join(scanRoot, '约定')
  // 数据目录 exports 不在这里，用 exclude 模拟「当前设置的导出目录」
  const r = await scan({ dir: base, exclude: [join(base, 'exports'), join(base, '我的导出')] })
  const c = rel(r.clips, base)
  assert.ok(!c.some((f) => /隐藏|\.cache|mix_v/.test(f)), c.join())
  assert.deepEqual(c.filter((f) => !f.includes('/')), ['片段1.MOV', '片段2.mp4', '片段3.JPG', '片段10.mp4'])
  const r2 = await tool('editor.scanFolder').run({ dir: base }, { ...ctx, dataDir: base })
  assert.ok(!rel(r2.clips, base).some((f) => f.startsWith('exports/')), '数据目录 exports 总是跳过')
})
await ok('scanFolder：不按约定放也能用；recursive=false 不进普通子目录', async () => {
  const r = await scan({ dir: join(scanRoot, '散放') })
  assert.deepEqual(rel(r.clips, join(scanRoot, '散放')), ['a.webm', 'b.mp4'])
  assert.deepEqual(rel(r.bgms, join(scanRoot, '散放')), ['c.m4a'])
  assert.deepEqual([r.intros, r.outros], [[], []])
  const flat = await scan({ dir: join(scanRoot, '约定'), recursive: false })
  assert.ok(!flat.clips.some((f) => f.includes('分组')))
  assert.equal(flat.intros.length, 2, '约定目录不受 recursive 影响')
})
await ok('scanFolder：上限截断 + 文件夹不存在', async () => {
  const r = await scan({ dir: join(scanRoot, '很多'), maxFiles: 5 })
  assert.equal(r.clips.length, 5)
  assert.equal(r.truncated, true)
  assert.deepEqual(rel(r.clips, join(scanRoot, '很多')), ['1.mp4', '2.mp4', '3.mp4', '4.mp4', '5.mp4'])
  await assert.rejects(scan({ dir: join(scanRoot, '不存在') }), /文件夹不存在/)
})
await ok('mapLimit：并发不超过上限且保持顺序', async () => {
  let running = 0, peak = 0
  const r = await mapLimit(Array.from({ length: 20 }, (_, i) => i), 4, async (x) => {
    peak = Math.max(peak, ++running)
    await new Promise((res) => setTimeout(res, 5))
    running--
    return x * 2
  })
  assert.equal(peak, 4)
  assert.deepEqual(r, Array.from({ length: 20 }, (_, i) => i * 2))
})

console.log('▶ editor.copywrite')
/** 假的 ctx.llm：记录请求，返回给定内容 */
const llmCtx = (content) => {
  const calls = []
  return {
    calls,
    ctx: { ...ctx, llm: async (feature, req) => (calls.push({ feature, req }), { content, provider: '测试', model: 'fake-1' }) },
  }
}
const SCRIPTS = [
  { title: '早起神器', hook: '每天早上起不来？', body: '这款咖啡三秒速溶，冷水也能冲，提神不心慌。', cta: '点击左下角，马上带走' },
  { title: '办公室必备', hook: '打工人看过来！', body: '一盒二十条，一杯不到两块钱。', cta: '评论区扣 1 领券。' },
  { title: '第三条', hook: '最后一条', body: '正文正文正文正文。', cta: '下单吧' },
]
await ok('copywrite：正常 JSON，走 ctx.llm(editor)', async () => {
  const { calls, ctx: c } = llmCtx(JSON.stringify({ scripts: SCRIPTS }))
  const r = await tool('editor.copywrite').run({ product: '冻干咖啡', sellingPoints: ['三秒速溶', ' '], style: 'pain', seconds: 15, count: 3, context: 'x'.repeat(3000) }, c)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].feature, 'editor')
  const user = calls[0].req.messages[1].content
  assert.match(user, /产品 \/ 服务：冻干咖啡/)
  assert.match(user, /- 三秒速溶/)
  assert.match(user, /风格：痛点/)
  assert.ok(!user.includes('x'.repeat(2001)), 'context 应截断到 2000 字')
  assert.equal(r.model, 'fake-1')
  assert.equal(r.scripts.length, 3)
  const [a] = r.scripts
  assert.equal(a.title, '早起神器')
  assert.equal(a.text, '每天早上起不来？\n这款咖啡三秒速溶，冷水也能冲，提神不心慌。\n点击左下角，马上带走。')
  assert.equal(a.chars, a.text.replace(/\s/g, '').length)
})
await ok('copywrite：```json 包裹 / 前后有说明文字', async () => {
  const { ctx: c } = llmCtx('好的，以下是文案：\n```json\n' + JSON.stringify({ scripts: SCRIPTS.slice(0, 2) }, null, 2) + '\n```\n希望有帮助')
  const r = await tool('editor.copywrite').run({ product: '咖啡', count: 2 }, c)
  assert.deepEqual(r.scripts.map((s) => s.title), ['早起神器', '办公室必备'])
  assert.equal(r.scripts[1].cta, '评论区扣 1 领券。')
})
await ok('copywrite：非 JSON 按空行拆分兜底', async () => {
  const { ctx: c } = llmCtx('1. 家人们，这款咖啡真的绝了，三秒就能冲好！\n\n2. 早上起不来？一杯冻干咖啡帮你开启元气满满的一天。\n\n好')
  const r = await tool('editor.copywrite').run({ product: '咖啡', count: 5 }, c)
  assert.equal(r.scripts.length, 2, '过短的段落应丢弃')
  assert.equal(r.scripts[0].body, '家人们，这款咖啡真的绝了，三秒就能冲好！')
  assert.equal(r.scripts[0].hook, '')
  assert.equal(r.scripts[0].text, r.scripts[0].body)
  assert.ok(r.scripts[0].title && r.scripts[0].title.length <= 15)
  // 空结果报错而不是返回空列表
  await assert.rejects(tool('editor.copywrite').run({ product: '咖啡' }, llmCtx('  ').ctx), /没有返回可用的文案/)
  await assert.rejects(tool('editor.copywrite').run({ product: ' ' }, llmCtx('{}').ctx), /请填写产品/)
})
await ok('copywrite：条数截断与默认值', async () => {
  const many = Array.from({ length: 7 }, (_, k) => ({ ...SCRIPTS[0], title: `第${k + 1}条` }))
  const { calls, ctx: c } = llmCtx(JSON.stringify({ scripts: many }))
  assert.equal((await tool('editor.copywrite').run({ product: '咖啡', count: 9 }, c)).scripts.length, 5)
  assert.equal((await tool('editor.copywrite').run({ product: '咖啡' }, c)).scripts.length, 3)
  assert.equal((await tool('editor.copywrite').run({ product: '咖啡', count: 0.2 }, c)).scripts.length, 1)
  assert.match(calls[1].req.messages[0].content, /写 3 条/)
  assert.equal(parseCopywrite(JSON.stringify(many), { count: 2, seconds: 30 }).length, 2, '顶层数组也能解析')
})
await ok('copywrite：时长估算与超长标记', () => {
  assert.equal(estimateSeconds('一二三四五六七八'), 2)
  assert.equal(estimateSeconds('一二 三四\n五六'), 1.5)
  assert.equal(estimateSeconds('一二三四五六七八', 2), 1)
  const long = '字'.repeat(80) // 20 秒
  const [ok15, ok16] = [15, 16].map((seconds) => parseCopywrite(JSON.stringify({ scripts: [{ body: long }] }), { count: 1, seconds })[0])
  assert.equal(ok15.estSeconds, 20.3) // 补了句号：81 字
  assert.equal(ok15.tooLong, true)
  assert.equal(ok16.tooLong, false)
  assert.match(buildCopywriteMessages({ product: 'a', seconds: 60 }).messages[0].content, /约 240 字/)
})
await ok('copywrite 预算：按条数 / 时长 / 输入长度自适应，重试放大且有上下限', () => {
  assert.ok(copywriteBudget({ count: 1, seconds: 10 }) >= COPY_MIN_TOKENS)
  const small = copywriteBudget({ count: 1, seconds: 10, inputChars: 100 })
  const big = copywriteBudget({ count: 5, seconds: 60, inputChars: 100 })
  assert.ok(big > small, '条数 / 时长更多时预算更大')
  assert.ok(copywriteBudget({ count: 3, seconds: 30, inputChars: 100 }) > copywriteBudget({ count: 3, seconds: 30 }), '输入更长时预算更大')
  assert.ok(copywriteBudget({ count: 3, seconds: 30, attempt: 1 }) > copywriteBudget({ count: 3, seconds: 30 }), '重试预算放大')
  assert.equal(copywriteBudget({ count: 5, seconds: 300, inputChars: 100000, attempt: 3 }), COPY_MAX_TOKENS, '有上限')
  assert.ok(isLengthLimitOutput(''))
  assert.ok(isLengthLimitOutput('<think>还在想'))
  assert.ok(isLengthLimitOutput('{"scripts":[{"title":"半'))
  assert.ok(isLengthLimitOutput(JSON.stringify({ scripts: SCRIPTS }), 'length'), 'finish_reason=length 优先')
  assert.ok(!isLengthLimitOutput(JSON.stringify({ scripts: SCRIPTS })))
})

await ok('copywrite：正文前撞长度上限 → 换更大预算并要求直接输出，重试成功', async () => {
  const calls = []
  const c = {
    ...ctx,
    llm: async (feature, req) => {
      calls.push(req)
      return { content: calls.length === 1 ? '' : JSON.stringify({ scripts: SCRIPTS }), provider: '测试', model: 'reasoner-1' }
    },
  }
  const r = await tool('editor.copywrite').run({ product: '咖啡', count: 2, seconds: 20 }, c)
  assert.equal(calls.length, 2)
  assert.equal(r.scripts.length, 2)
  assert.equal(r.model, 'reasoner-1')
  assert.ok(calls[1].maxTokens > calls[0].maxTokens, `预算应放大：${calls[0].maxTokens} → ${calls[1].maxTokens}`)
  const retry = calls[1].messages.at(-1).content
  assert.match(retry, /maxTokens=\d+/)
  assert.match(retry, /不要写任何思考过程/)
  assert.match(retry, /直接输出完整 JSON 正文/)
})

await ok('copywrite：提供方把长度上限抛成错误 → 同样换预算重试', async () => {
  const calls = []
  const c = {
    ...ctx,
    llm: async (feature, req) => {
      calls.push(req)
      if (calls.length === 1) throw new Error('DeepSeek 输出还没到正文就触到长度上限')
      return { content: JSON.stringify({ scripts: SCRIPTS.slice(0, 1) }), provider: '测试', model: 'reasoner-1' }
    },
  }
  const r = await tool('editor.copywrite').run({ product: '咖啡', count: 1 }, c)
  assert.equal(calls.length, 2)
  assert.equal(r.scripts.length, 1)
  assert.ok(calls[1].maxTokens > calls[0].maxTokens)
})

await ok('copywrite：两次都撞上限 → 报错带可执行建议', async () => {
  const sent = []
  const c = {
    ...ctx,
    cloud: async (path, body) => (sent.push(body), { model: 'deepseek-reasoner', choices: [{ message: { content: '' }, finish_reason: 'length' }] }),
  }
  await assert.rejects(
    tool('editor.copywrite').run({ product: '咖啡', count: 3, seconds: 30 }, c),
    (e) => /没有返回可用的文案/.test(e.message) && /两次/.test(e.message) && /maxTokens=\d+/.test(e.message) && /换非推理模型/.test(e.message) && /最大输出长度/.test(e.message),
  )
  assert.equal(sent.length, 2)
  assert.ok(sent[1].max_tokens > sent[0].max_tokens)
})

await ok('copywrite：非长度问题的无效输出只试一次', async () => {
  const { ctx: c, calls } = llmCtx('这些不是文案')
  await assert.rejects(tool('editor.copywrite').run({ product: '咖啡' }, c), /没有返回可用的文案/)
  assert.equal(calls.length, 1)
})

await ok('copywrite：没有 ctx.llm 时经云端 /v1/llm/chat', async () => {
  const sent = []
  const c = { ...ctx, cloud: async (path, body) => (sent.push({ path, body }), { model: 'deepseek-chat', choices: [{ message: { content: JSON.stringify({ scripts: SCRIPTS }) } }] }) }
  const r = await tool('editor.copywrite').run({ product: '咖啡', count: 1 }, c)
  assert.equal(sent[0].path, '/v1/llm/chat')
  assert.equal(sent[0].body.response_format.type, 'json_object')
  assert.equal(r.scripts.length, 1)
  assert.equal(r.model, 'deepseek-chat')
})

console.log('▶ 每个版本不同文案（voiceovers 纯函数）')
const voR = (path, duration) => ({ path, duration, sentences: [{ text: '第一句。', start: 0, end: 1.2 }, { text: '这是比较长的第二句话需要按字数拆成两行显示。', start: 1.2, end: duration }] })
const scriptsFx = () => [
  { id: 'a', text: '文案一', status: 'done', result: voR('/v/1.mp3', 5) },
  { id: 'b', text: '文案二', status: 'error', error: '失败' },
  { id: 'c', text: '   ', status: 'idle' },
  { id: 'd', text: '文案四', status: 'done', result: voR('/v/4.mp3', 8), cues: [{ start: 0, end: 8, text: '自定义' }] },
  { id: 'e', text: '文案五', status: 'busy' },
]
await ok('voiceovers：已完成条目 → batchMix 参数，空白条目跳过，记录条目序号', () => {
  const m = mixVoiceovers(scriptsFx())
  assert.deepEqual(m.scripts, [0, 3])
  assert.deepEqual(m.voiceovers.map((o) => [o.path, o.duration]), [['/v/1.mp3', 5], ['/v/4.mp3', 8]])
  assert.deepEqual(m.voiceovers[0].cues, sentenceCues(voR('/v/1.mp3', 5)), '没有 cues 时用配音每句时间生成，与单条模式一致')
  assert.ok(m.voiceovers[0].cues.length >= 3, '长句按字数拆行')
  assert.deepEqual(m.voiceovers[1].cues, [{ start: 0, end: 8, text: '自定义' }], '条目自己的 cues 优先')
  assert.ok(mixVoiceovers(scriptsFx(), false).voiceovers.every((o) => !('cues' in o)), '关闭生成字幕时不带 cues')
  assert.equal(pendingScripts(scriptsFx()), 2, '失败 + 生成中算未完成，空白不算')
  assert.equal(pendingScripts([]), 0)
})
await ok('voiceovers：版本与文案对应（轮换）、版本数不小于条数', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((v) => variantScript(v, 2)), [0, 1, 0, 1, 0])
  assert.equal(variantScript(3, 0), -1)
  assert.equal(clampVariants(1, 3), 3)
  assert.equal(clampVariants(7, 3), 7)
  assert.equal(clampVariants(80, 3), 50)
  assert.equal(clampVariants(1, 60), 60, '条数超过上限时仍等于条数')
  assert.equal(clampVariants(0, 0), 1)
  const m = mixVoiceovers(scriptsFx())
  assert.equal(scriptOfVoiceover('/v/4.mp3', m), 3)
  assert.equal(scriptOfVoiceover('/v/1.mp3', m), 0)
  assert.equal(scriptOfVoiceover('/v/x.mp3', m), -1)
  assert.equal(scriptOfVoiceover(undefined, m), -1)
})
await ok('voiceovers：localStorage 恢复与文件校验', async () => {
  const r = restoreScripts(JSON.parse(JSON.stringify(scriptsFx())))
  assert.deepEqual(r.map((s) => s.status), ['done', 'idle', 'idle', 'done', 'idle'], '失败 / 生成中回到未生成')
  assert.ok(r[0].cues?.length, '恢复时补上字幕')
  assert.equal(r[1].error, undefined)
  assert.deepEqual(restoreScripts([{ id: 'x', text: 't', status: 'done' }, null, 3, { text: 'y' }]).map((s) => s.status), ['idle', 'idle'])
  assert.ok(restoreScripts([{ text: 'y' }])[0].id, '缺 id 时补上')
  assert.deepEqual(restoreScripts('bad'), [])
  const v = await verifyScripts(r, async (p) => p === '/v/4.mp3')
  assert.equal(v.lost, 1)
  assert.deepEqual(v.items.map((s) => s.status), ['idle', 'idle', 'idle', 'done', 'idle'])
  assert.equal(v.items[0].result, undefined)
  assert.equal((await verifyScripts(r, async () => { throw new Error('x') })).lost, 2, '检查出错按不存在处理')
})
await ok('voiceovers：摘要与时长估算', () => {
  assert.equal(scriptSummary({ title: '标题', text: '正文' }), '标题')
  assert.equal(scriptSummary({ text: '  第一行\n第二行 ' }), '第一行 第二行')
  assert.equal(scriptSummary({ text: 'x'.repeat(40) }, 10), `${'x'.repeat(10)}…`)
  assert.equal(scriptSummary({ text: ' ' }), '（空文案）')
  assert.equal(voiceSeconds(42, 1), 10)
  assert.equal(voiceSeconds(42, 2), 5)
})

if (UNIT_ONLY) {
  console.log(`\n单测全部通过：${pass} 项（--unit，跳过 ffmpeg 集成测试）`)
  rmSync(root, { recursive: true, force: true })
  process.exit(0)
}

console.log('▶ 生成测试素材 →', dir)
const p = (n) => join(dir, n)
ff(
  '-f',
  'lavfi',
  '-i',
  'testsrc=size=1920x1080:rate=30:duration=4',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440:duration=4',
  '-shortest',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  p('横屏 有声.mp4'),
)
ff('-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=25:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', p('竖屏_无音轨.mp4'))
ff(
  '-f',
  'lavfi',
  '-i',
  'smptebars=size=1080x1080:rate=24:duration=5',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=660:sample_rate=22050:duration=5',
  '-ac',
  '1',
  '-shortest',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  p("方形 mono'22k.mp4"),
)
ff('-f', 'lavfi', '-i', 'color=c=black:size=640x360:rate=30:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', p('black.mp4'))
ff('-f', 'lavfi', '-i', 'testsrc=size=800x600', '-frames:v', '1', p('片头 logo.png'))
ff('-f', 'lavfi', '-i', 'mandelbrot=size=640x480:rate=30', '-t', '1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', p('片尾.mp4'))
ff('-f', 'lavfi', '-i', 'sine=frequency=220:duration=3', '-c:a', 'libmp3lame', p('bgm 1.mp3'))
ff('-f', 'lavfi', '-i', 'anoisesrc=d=2:a=0.1', '-c:a', 'aac', p('bgm2.m4a'))
writeFileSync(p('gbk.srt'), Buffer.from('310d0a30303a30303a30302c303030202d2d3e2030303a30303a30322c3030300d0acfdecab1cee5d5db0d0a', 'hex'))
writeFileSync(
  p('字幕, 测试.srt'),
  '\ufeff1\n00:00:00,200 --> 00:00:03,500\n今天给大家推荐一款好物，限时 5 折！\n\n2\n00:00:03,600 --> 00:00:08,000\n点击左下角[链接]，马上抢购; 数量有限\n',
  'utf8',
)

console.log('▶ planVariant')
const durs = (a) => a.map((duration) => ({ duration }))
const sum = (p) => p.segments.reduce((a, s) => a + s.duration, 0)
await ok('不给目标时长：与 makeOrders 一致（旧行为不变）', () => {
  const ps = planVariants({ clips: durs([4, 3, 2, 5]), seed: 42, keepFirstOrder: true }, 6)
  assert.deepEqual(ps.map((p) => p.clips), makeOrders(4, 6, true, 42))
  assert.ok(ps.every((p) => Math.abs(p.duration - 14) < 1e-6 && !p.looped))
})
await ok('抽片：时长误差 ≤ 1ms，末段裁剪，不超出片段时长', () => {
  const clips = durs(Array.from({ length: 40 }, (_, i) => 1.3 + (i % 7) * 0.9))
  for (const target of [15, 30, 60, 7.77]) {
    for (const p of planVariants({ clips, seed: 7, target }, 5)) {
      assert.ok(Math.abs(sum(p) - target) < 0.002, `${target}: ${sum(p)}`)
      assert.ok(!p.looped)
      p.segments.forEach((s, i) => assert.ok(s.duration <= clips[s.index].duration + (i === p.segments.length - 1 ? MERGE_TAIL : 0) + 1e-6))
      assert.equal(new Set(p.clips).size, p.clips.length, '不循环时同一片段不应重复')
    }
  }
})
await ok('抽片：版本间不重复同一组合', () => {
  const ps = planVariants({ clips: durs(Array(40).fill(3)), seed: 3, target: 15 }, 10)
  assert.equal(new Set(ps.map((p) => p.key)).size, 10)
  // 只有 3 个片段、每版只用 1 段：组合最多 3 种，不能死循环
  const few = planVariants({ clips: durs([10, 10, 10]), seed: 3, target: 5, keepFirstOrder: false }, 3)
  assert.equal(new Set(few.map((p) => p.key)).size, 3)
})
await ok('素材不够时循环：凑满目标并标记 looped，衔接处不连续重复', () => {
  const clips = durs([4, 5, 3])
  const p = planVariant({ clips, variant: 1, seed: 9, target: 20 })
  assert.ok(p.looped)
  assert.ok(Math.abs(sum(p) - 20) < 0.002)
  for (let i = 1; i < p.clips.length; i++) assert.notEqual(p.clips[i], p.clips[i - 1])
  const one = planVariant({ clips: durs([2]), variant: 0, seed: 1, target: 5 })
  assert.ok(one.looped && Math.abs(sum(one) - 5) < 0.002)
})
await ok('种子可复现，不同种子 / 版本结果不同', () => {
  const clips = durs(Array.from({ length: 20 }, (_, i) => 1 + (i % 5)))
  const a = planVariants({ clips, seed: 123, target: 30 }, 4)
  assert.deepEqual(planVariants({ clips, seed: 123, target: 30 }, 4), a)
  assert.deepEqual(planVariant({ clips, seed: 123, target: 30, variant: 2, avoid: a.slice(0, 2).map((p) => p.key) }), a[2])
  assert.notDeepEqual(planVariants({ clips, seed: 124, target: 30 }, 4).map((p) => p.key), a.map((p) => p.key))
  assert.deepEqual(a[0].clips.slice(0, 3), [0, 1, 2], '第一个版本默认保持原始顺序')
})
await ok('剩余不足 MERGE_TAIL 时并入上一段', () => {
  const p = planVariant({ clips: durs([3, 3, 3]), variant: 0, seed: 1, target: 6.1 })
  assert.deepEqual(p.segments, [{ index: 0, duration: 3 }, { index: 1, duration: 3.1 }])
})

console.log('▶ editor.probe')
await ok('probe：时长 / 音轨 / 图片识别', async () => {
  const { items } = await tool('editor.probe').run(
    { paths: [p('横屏 有声.mp4'), p('竖屏_无音轨.mp4'), p('片头 logo.png'), p('bgm 1.mp3')] },
    ctx,
  )
  assert.ok(Math.abs(items[0].duration - 4) < 0.1 && items[0].hasAudio && items[0].width === 1920)
  assert.ok(!items[1].hasAudio && items[1].height === 1280)
  assert.ok(items[2].isImage && items[2].hasVideo)
  assert.ok(!items[3].hasVideo && items[3].hasAudio)
})

async function check(file, { w, h, dur }) {
  const m = await probeMedia(file, FFPROBE)
  assert.equal(m.width, w, `宽度 ${m.width}≠${w}`)
  assert.equal(m.height, h, `高度 ${m.height}≠${h}`)
  assert.ok(m.hasAudio, '缺少音轨')
  assert.ok(Math.abs(m.duration - dur) < 0.2, `时长 ${m.duration} 与预期 ${dur} 不符`)
}
/** 取某时刻画面某区域的最大亮度（检测字幕是否烧录） */
function maxLuma(file, t, w, h, region) {
  const buf = execFileSync(FFMPEG, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-ss',
    String(t),
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    `scale=${w}:${h},format=gray`,
    '-f',
    'rawvideo',
    '-',
  ])
  const [y0, y1] = region.map((r) => Math.floor(r * h))
  let mx = 0
  for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) mx = Math.max(mx, buf[y * w + x])
  return mx
}
function silent(file) {
  const out = execFileSync(FFMPEG, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString()
  return out
}

console.log('▶ editor.thumbs')
{
  // 包一层 ffmpeg 记录调用次数，用来判断缓存是否命中（Windows 下改为比较缩略图修改时间）
  const counter = join(root, 'ffmpeg-calls.log')
  let thumbFfmpeg = FFMPEG
  if (process.platform !== 'win32') {
    thumbFfmpeg = join(root, 'bin', 'ffmpeg-count')
    mkdirSync(join(root, 'bin'), { recursive: true })
    writeFileSync(thumbFfmpeg, `#!/bin/sh\necho x >> '${counter}'\nexec '${FFMPEG.replace(/'/g, `'\\''`)}' "$@"\n`)
    chmodSync(thumbFfmpeg, 0o755)
  }
  const calls = () => (existsSync(counter) ? readFileSync(counter, 'utf8').split('\n').filter(Boolean).length : 0)
  const tctx = { ...ctx, dataDir: join(root, 'thumb-data'), settings: { ...ctx.settings, ffmpegPath: thumbFfmpeg, ffprobePath: FFPROBE } }
  const thumbs = (i) => tool('editor.thumbs').run(i, tctx)
  const img = join(root, 'thumb-src.png')
  copyFileSync(p('片头 logo.png'), img)
  writeFileSync(p('坏文件.mp4'), 'not a video')
  const paths = [p('横屏 有声.mp4'), img, p('坏文件.mp4'), p('竖屏_无音轨.mp4'), p('不存在.mp4')]
  let first
  await ok('thumbs：视频截帧 / 图片缩小到 width，坏文件只影响自己', async () => {
    first = await thumbs({ paths })
    const it = first.items
    assert.equal(it.length, paths.length)
    assert.deepEqual(it.map((x) => x.path), paths)
    for (const k of [0, 1, 3]) {
      assert.ok(it[k].thumb && !it[k].error, `${paths[k]} 应有缩略图：${it[k].error}`)
      assert.ok(it[k].thumb.startsWith(join(tctx.dataDir, 'thumbs')) && it[k].thumb.endsWith('.jpg'))
      const info = await probeMedia(it[k].thumb, FFPROBE)
      assert.equal(info.width, 160)
    }
    assert.equal((await probeMedia(it[1].thumb, FFPROBE)).height, 120) // 800x600 → 160x120
    assert.ok(it[2].error && !it[2].thumb)
    assert.ok(it[4].error && !it[4].thumb)
    // at 超出时长取中间；宽度不同缓存键不同
    const far = await thumbs({ paths: [p('竖屏_无音轨.mp4')], at: 100, width: 90 })
    assert.ok(far.items[0].thumb && far.items[0].thumb !== it[3].thumb)
    assert.equal((await probeMedia(far.items[0].thumb, FFPROBE)).width, 90)
  })
  await ok('thumbs：缓存命中不重复调用 ffmpeg', async () => {
    const before = calls()
    const mtime = statSync(first.items[0].thumb).mtimeMs
    const again = await thumbs({ paths })
    assert.deepEqual(again.items.map((x) => x.thumb), first.items.map((x) => x.thumb))
    if (process.platform !== 'win32') assert.equal(calls(), before, '缓存命中不应再调用 ffmpeg（坏文件在 ffprobe 阶段就失败）')
    assert.equal(statSync(first.items[0].thumb).mtimeMs, mtime)
  })
  await ok('thumbs：文件修改后重新生成', async () => {
    ff('-f', 'lavfi', '-i', 'testsrc2=size=400x400', '-frames:v', '1', img)
    const t = Date.now() / 1000 + 5
    utimesSync(img, t, t)
    const before = calls()
    const r = await thumbs({ paths: [img] })
    assert.ok(r.items[0].thumb && r.items[0].thumb !== first.items[1].thumb)
    assert.equal((await probeMedia(r.items[0].thumb, FFPROBE)).height, 160)
    if (process.platform !== 'win32') assert.equal(calls() - before, 1)
  })
}

console.log('▶ editor.batchMix')
const clips = [p('横屏 有声.mp4'), p('竖屏_无音轨.mp4'), { path: p("方形 mono'22k.mp4"), start: 1, duration: 2 }]
for (const ratio of ['9:16', '16:9', '1:1']) {
  await ok(`混剪 ${ratio}：横竖混合 + 无音轨 + 裁剪 + 片头图片 + 片尾 + BGM + 字幕 + 特殊路径`, async () => {
    progress.length = 0
    const r = await tool('editor.batchMix').run(
      {
        clips,
        intro: { path: p('片头 logo.png'), duration: 1 },
        outro: p('片尾.mp4'),
        bgms: [p('bgm 1.mp3'), p('bgm2.m4a')],
        subtitles: p('字幕, 测试.srt'),
        subtitleStyles: ['yellow', 'box'],
        ratio,
        variants: 2,
        outDir: join(dir, `导出 ${ratio.replace(':', 'x')}`),
        taskId: 't1',
        seed: 7,
      },
      ctx,
    )
    const [w, h] = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080] }[ratio]
    assert.equal(r.items.length, 2)
    assert.notDeepEqual(r.items[0].order, r.items[1].order)
    assert.equal(r.items[1].style, 'box')
    for (const it of r.items) {
      await check(it.path, { w, h, dur: 1 + 4 + 3 + 2 + 1.5 })
      assert.ok(existsSync(it.cover), '封面未生成')
    }
    assert.ok(progress.length > 2 && progress.every((x) => x.taskId === 't1'))
    assert.equal(progress.at(-1).value, 1)
    for (let i = 1; i < progress.length; i++) assert.ok(progress[i].value >= progress[i - 1].value - 1e-9, '进度倒退')
  })
}

await ok('字幕样式：底部 / 顶部位置正确烧录', async () => {
  for (const [style, region, other] of [
    ['classic', [0.7, 0.95], [0.03, 0.3]],
    ['title', [0.03, 0.3], [0.7, 0.95]],
  ]) {
    const r = await tool('editor.batchMix').run(
      {
        clips: [p('black.mp4')],
        subtitles: p('字幕, 测试.srt'),
        subtitleStyle: style,
        ratio: '9:16',
        variants: 1,
        fit: 'crop',
        outDir: join(dir, 'sub'),
        prefix: style,
        coverAt: -1,
      },
      ctx,
    )
    const out = r.items[0].path
    assert.ok(maxLuma(out, 1.5, 270, 480, region) > 180, `${style} 字幕区域没有文字`)
    assert.ok(maxLuma(out, 1.5, 270, 480, other) < 40, `${style} 字幕出现在错误位置`)
    assert.equal(r.items[0].cover, undefined)
  }
})

await ok('GBK 编码 SRT 自动识别', async () => {
  const r = await tool('editor.batchMix').run(
    { clips: [p('black.mp4')], subtitles: p('gbk.srt'), variants: 1, fit: 'crop', outDir: join(dir, 'gbk'), coverAt: -1 },
    ctx,
  )
  assert.ok(maxLuma(r.outputs[0], 1, 270, 480, [0.6, 0.95]) > 180)
})

await ok('仅 BGM（不保留原声）+ 单片段 + 无字幕', async () => {
  const r = await tool('editor.batchMix').run(
    { clips: [p('竖屏_无音轨.mp4')], bgm: p('bgm 1.mp3'), keepOriginalAudio: false, variants: 1, ratio: '9:16', outDir: join(dir, 'bgm') },
    ctx,
  )
  await check(r.outputs[0], { w: 1080, h: 1920, dur: 3 })
  const vol = silent(r.outputs[0])
  assert.ok(!/max_volume: -91/.test(vol), 'BGM 未混入')
})

await ok('全部无音轨也能导出（补静音）', async () => {
  const r = await tool('editor.batchMix').run(
    { clips: [p('竖屏_无音轨.mp4'), p('black.mp4')], variants: 3, ratio: '1:1', fit: 'pad', outDir: join(dir, 'silent') },
    ctx,
  )
  assert.equal(r.outputs.length, 3)
  for (const o of r.outputs) await check(o, { w: 1080, h: 1080, dur: 7 })
})

await ok('editor.cover 截取封面', async () => {
  const { cover } = await tool('editor.cover').run({ video: p('横屏 有声.mp4'), at: 2 }, ctx)
  const m = await probeMedia(cover, FFPROBE)
  assert.ok(m.isImage && m.width === 1920)
})

await ok('错误提示：不存在的文件', async () => {
  await assert.rejects(tool('editor.batchMix').run({ clips: [p('不存在.mp4')], outDir: dir }, ctx), /无法读取媒体信息/)
})

console.log('▶ ASR 字幕 / TTS 配音（本地假云端）')
await ok('SRT 往返一致', () => {
  const cues = [
    { start: 0.2, end: 1.234, text: '今天给大家推荐' },
    { start: 61.5, end: 3725.007, text: '第二行\n换行也保留' },
  ]
  assert.deepEqual(parseSrt(cuesToSrt(cues)), cues)
  assert.match(cuesToSrt(cues), /^1\n00:00:00,200 --> 00:00:01,234\n/)
  assert.match(cuesToSrt(cues), /01:02:05,007/)
  assert.equal(parseSrt(cuesToSrt([{ start: 1, end: 1, text: 'x' }, { start: 1, end: 2, text: ' ' }])).length, 0)
})
await ok('识别分段按标点 / 字数拆分，时间按字数分配', () => {
  const cues = splitSegments([{ start: 1, end: 7, text: '今天给大家推荐一款好物，限时五折！点击下方链接马上抢购数量有限先到先得。' }], 12)
  assert.deepEqual(cues.map((c) => c.text), ['今天给大家推荐一款好物', '限时五折！', '点击下方链接马上抢购', '数量有限先到先得'])
  assert.equal(cues[0].start, 1)
  assert.equal(cues.at(-1).end, 7)
  for (let i = 1; i < cues.length; i++) assert.ok(Math.abs(cues[i].start - cues[i - 1].end) < 0.002, '时间不连续')
  // 12 字（含逗号）vs 5 字：时长按字数比例
  const d0 = cues[0].end - cues[0].start,
    d1 = cues[1].end - cues[1].start
  assert.ok(Math.abs(d0 / d1 - 12 / 5) < 0.01, `比例 ${d0 / d1}`)
  assert.deepEqual(splitSegments([{ start: 0, end: 1, text: '好，' }, { start: 2, end: 1, text: '无效' }, { start: 3, end: 4, text: '  ' }]).map((c) => c.text), ['好'])
})
await ok('按片段字幕：随顺序与裁剪偏移', () => {
  const clipCues = [[{ start: 0.5, end: 1.5, text: 'A' }, { start: 3.5, end: 5, text: 'A2' }], null, [{ start: 0, end: 2, text: 'C' }]]
  const clips = [{ start: 1, duration: 3 }, { start: 0, duration: 2 }, { start: 0, duration: 1 }]
  assert.deepEqual(offsetClipCues(clipCues, clips, [0, 1, 2]), [
    { start: 0, end: 0.5, text: 'A' },
    { start: 2.5, end: 3, text: 'A2' },
    { start: 5, end: 6, text: 'C' },
  ])
  assert.deepEqual(offsetClipCues(clipCues, clips, [2, 1, 0]).map((c) => [c.text, c.start, c.end]), [
    ['C', 0, 1],
    ['A', 3, 3.5],
    ['A2', 5.5, 6],
  ])
})
await ok('抽音轨命令：16kHz 单声道 32kbps mp3', () => {
  const a = extractAudioArgs('/a.mp4', '/o.mp3', { start: 1.5, duration: 2 })
  assert.deepEqual(a.slice(a.indexOf('-ss')), ['-ss', '1.5', '-t', '2', '-i', '/a.mp4', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', '/o.mp3'])
})
await ok('配音音频链：replace 静音 / mix 降低原声 / adelay / 有配音时 BGM 默认 0.2', () => {
  const c = { path: '/c.mp4', start: 0, duration: 2, hasAudio: true, isImage: false }
  const intro = { path: '/i.png', start: 0, duration: 1.5, hasAudio: false, isImage: true }
  const fc = (spec) => { const a = buildMixCommand({ output: '/o.mp4', ...spec }); return a[a.indexOf('-filter_complex') + 1] }
  const rep = fc({ clips: [c], intro, voiceover: '/v.mp3', bgm: '/b.mp3' })
  assert.match(rep, /anullsrc[^;]*\[a1\]/)
  assert.match(rep, /\[2:a\][^;]*volume=0\.2,/)
  assert.match(rep, /\[3:a\][^;]*adelay=delays=1500:all=1[^;]*\[vo\]/)
  const mix = fc({ clips: [c], voiceover: '/v.mp3', voiceoverMode: 'mix' })
  assert.match(mix, /\[0:a\][^;]*volume=0\.3[^;]*\[a0\]/)
  assert.doesNotMatch(mix, /adelay/)
  // 不传配音时与原来一致
  assert.doesNotMatch(fc({ clips: [c], bgm: '/b.mp3' }), /\[vo\]|volume=0\.3,|volume=0\.2,/)
})

ff('-f', 'lavfi', '-i', 'sine=frequency=1000:duration=2', '-c:a', 'libmp3lame', '-b:a', '64k', p('tts.mp3'))
ff('-f', 'lavfi', '-i', 'color=c=black:size=640x360:rate=30:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', p('black3.mp4'))
const ttsAudio = readFileSync(p('tts.mp3')).toString('base64')
const calls = []
const fakeCloud = async (path, body) => {
  calls.push({ path, body })
  if (path === '/v1/asr/transcribe') {
    assert.ok(body.audio.length > 100 && body.format === 'mp3')
    return { duration: 2, segments: [{ start: 0.2, end: 1.8, text: '大家好，欢迎来到直播间。' }] }
  }
  if (path === '/v1/tts/voices') return { voices: [{ id: 'v1', name: '甜美女声' }] }
  if (path === '/v1/tts/synthesize') return { audio: ttsAudio, format: 'mp3', duration: 2, sentences: [{ text: '你好', start: 0, end: 2 }] }
  throw new Error(`云端错误 404: ${path}`)
}
const speechCtx = {
  ...ctx,
  settings: { ...ctx.settings, 'editor.speech': { mode: 'cloud', vendor: 'volc', defaultVoice: 'v1', defaultSpeed: 1 } },
  cloud: fakeCloud,
  cloudFetch: async (path, init = {}) => {
    if (path === '/v1/tts/voices') return new Response(JSON.stringify({ voices: [{ id: 'v1', name: '甜美女声' }] }), { headers: { 'content-type': 'application/json' } })
    const out = await fakeCloud(path, init.body ? JSON.parse(String(init.body)) : undefined)
    return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } })
  },
}

await ok('editor.asr：抽音轨 → 识别 → 拆行，时间加上 start，并保存 SRT', async () => {
  const r = await tool('editor.asr').run({ source: p('横屏 有声.mp4'), start: 1, duration: 2 }, speechCtx)
  assert.deepEqual(r.cues.map((c) => c.text), ['大家好', '欢迎来到直播间'])
  assert.equal(r.cues[0].start, 1.2)
  assert.equal(r.cues.at(-1).end, 2.8)
  assert.deepEqual(parseSrt(readFileSync(r.srtPath, 'utf8')), r.cues)
  assert.ok(Math.abs(r.duration - 2) < 0.01)
  await assert.rejects(tool('editor.asr').run({ source: p('竖屏_无音轨.mp4') }, speechCtx), /没有音轨/)
})
await ok('editor.saveSrt / editor.readSrt', async () => {
  const cues = [{ start: 0, end: 1.5, text: '编辑后的字幕' }]
  const { path } = await tool('editor.saveSrt').run({ cues, name: '导出' }, speechCtx)
  assert.ok(path.startsWith(join(root, 'subtitles')))
  assert.deepEqual((await tool('editor.readSrt').run({ path }, speechCtx)).cues, cues)
  assert.equal((await tool('editor.readSrt').run({ path: p('gbk.srt') }, speechCtx)).cues[0].text, '限时五折')
})
await ok('editor.tts / editor.voices：保存到 voiceovers', async () => {
  const r = await tool('editor.tts').run({ text: '你好' }, speechCtx)
  assert.ok(r.path.startsWith(join(root, 'voiceovers')) && existsSync(r.path))
  assert.equal(r.duration, 2)
  assert.equal(calls.at(-1).body.voice, 'v1')
  const m = await probeMedia(r.path, FFPROBE)
  assert.ok(m.hasAudio && Math.abs(m.duration - 2) < 0.2)
  assert.equal((await tool('editor.voices').run({}, speechCtx)).voices[0].id, 'v1')
  await assert.rejects(tool('editor.tts').run({ text: '  ' }, speechCtx), /请填写配音文案/)
})
await ok('未配置：抛 SpeechNotConfiguredError（cloud 503 / own 缺 Key）', async () => {
  const c503 = { ...speechCtx, cloud: async () => { throw new Error('云端错误 503: {"error":"服务端未配置语音服务"}') }, cloudFetch: async () => new Response('{}', { status: 503 }) }
  const own = { ...speechCtx, settings: { ...speechCtx.settings, 'editor.speech': { mode: 'own', vendor: 'volc', volc: { appId: '', accessToken: '' } } } }
  for (const c of [c503, own]) {
    await assert.rejects(tool('editor.tts').run({ text: '你好' }, c), (e) => e.code === 'SPEECH_NOT_CONFIGURED' && /^未配置语音服务/.test(e.message))
    await assert.rejects(tool('editor.asr').run({ source: p('横屏 有声.mp4') }, c), (e) => e.code === 'SPEECH_NOT_CONFIGURED')
  }
})

await ok('按片段字幕跟随打乱后的顺序（修复字幕错位）', async () => {
  // 片段 1（4s）整段有字幕，片段 2（3s）无字幕；第 2 个版本顺序为 2-1
  const r = await tool('editor.batchMix').run(
    {
      clips: [p('black.mp4'), p('black3.mp4')],
      clipCues: [[{ start: 0, end: 4, text: '第一段的字幕' }], null],
      subtitleStyle: 'classic',
      variants: 2,
      fit: 'crop',
      seed: 1,
      outDir: join(dir, 'clipcues'),
      coverAt: -1,
    },
    speechCtx,
  )
  const [a, b] = r.items
  assert.deepEqual(a.order, [0, 1])
  assert.deepEqual(b.order, [1, 0])
  const bottom = [0.6, 0.95]
  assert.ok(maxLuma(a.path, 1.5, 270, 480, bottom) > 180, 'v1 开头应有字幕')
  assert.ok(maxLuma(a.path, 5.5, 270, 480, bottom) < 40, 'v1 第二段不应有字幕')
  assert.ok(maxLuma(b.path, 1.5, 270, 480, bottom) < 40, 'v2 开头（片段 2）不应有字幕')
  assert.ok(maxLuma(b.path, 4.5, 270, 480, bottom) > 180, 'v2 第二段（片段 1）应有字幕')
})

await ok('subtitleCues：直接使用编辑后的字幕', async () => {
  const r = await tool('editor.batchMix').run(
    { clips: [p('black.mp4')], subtitleCues: [{ start: 2, end: 3.5, text: '编辑后' }], variants: 1, fit: 'crop', outDir: join(dir, 'subcues'), coverAt: -1 },
    speechCtx,
  )
  assert.ok(maxLuma(r.outputs[0], 1, 270, 480, [0.6, 0.95]) < 40)
  assert.ok(maxLuma(r.outputs[0], 2.5, 270, 480, [0.6, 0.95]) > 180)
})

/** 某频段在 [t, t+d] 内的最大音量（dB） */
function bandMax(file, freq, t, d) {
  // volumedetect 的结果在 stderr
  const out = spawnSync(FFMPEG, ['-hide_banner', '-ss', String(t), '-t', String(d), '-i', file, '-vn', '-af', `bandpass=f=${freq}:width_type=h:w=60,bandpass=f=${freq}:width_type=h:w=60,volumedetect`, '-f', 'null', '-']).stderr.toString()
  const m = /max_volume: (-?[\d.]+|-inf) dB/.exec(out)
  return m && m[1] !== '-inf' ? Number(m[1]) : -120
}

const { path: vo } = await tool('editor.tts').run({ text: '你好' }, speechCtx)
for (const mode of ['replace', 'mix']) {
  await ok(`配音 ${mode}：从片头结束处开始，${mode === 'replace' ? '原声静音' : '原声降低后混合'}`, async () => {
    const r = await tool('editor.batchMix').run(
      {
        clips: [p('横屏 有声.mp4')],
        intro: { path: p('片头 logo.png'), duration: 1 },
        voiceover: vo,
        voiceoverMode: mode,
        variants: 1,
        ratio: '16:9',
        outDir: join(dir, `vo-${mode}`),
        coverAt: -1,
      },
      speechCtx,
    )
    const out = r.outputs[0]
    await check(out, { w: 1920, h: 1080, dur: 5 })
    assert.ok(bandMax(out, 1000, 0, 0.9) < -50, '片头期间不应有配音')
    assert.ok(bandMax(out, 1000, 1.2, 1.5) > -35, '片头后应有配音')
    assert.ok(bandMax(out, 1000, 3.3, 1.5) < -50, '配音结束后应无配音')
    const orig = bandMax(p('横屏 有声.mp4'), 440, 0.5, 2)
    // 配音结束后（3s 起）单看原声频段，避免配音频谱泄漏干扰
    const kept = bandMax(out, 440, 3.3, 1.5)
    if (mode === 'replace') assert.ok(kept < -50, `原声未静音：${kept}`)
    else assert.ok(kept < orig - 6 && kept > orig - 16, `原声应降到约 0.3：${orig} → ${kept}`)
  })
}

await ok('按配音配片：配音 20s、片段共 12s → 成片 20s，配音不被截断，循环使用并提示', async () => {
  const vo20 = p('配音20s.m4a')
  ff('-f', 'lavfi', '-i', 'sine=frequency=1000:duration=20', '-c:a', 'aac', vo20)
  const r = await tool('editor.batchMix').run(
    {
      clips: [p('横屏 有声.mp4'), { path: p('black.mp4'), duration: 4 }, p('片头 logo.png')],
      imageSeconds: 4,
      voiceovers: [{ path: vo20, duration: 20 }],
      fitTo: 'voiceover',
      variants: 2,
      ratio: '16:9',
      fit: 'crop',
      seed: 5,
      outDir: join(dir, 'fit-vo'),
      coverAt: -1,
    },
    speechCtx,
  )
  for (const it of r.items) {
    await check(it.path, { w: 1920, h: 1080, dur: 20 })
    assert.ok(Math.abs(it.duration - 20) < 0.01, `计划时长 ${it.duration}`)
    assert.ok(bandMax(it.path, 1000, 18.8, 1) > -35, '配音结尾被截断')
    assert.equal(it.voiceover, vo20)
    assert.ok(/循环/.test(it.warning ?? ''), `应提示循环：${it.warning}`)
    assert.deepEqual(it.order, it.clips)
    assert.ok(it.clips.length > 3)
  }
  assert.notDeepEqual(r.items[0].clips, r.items[1].clips)
})

await ok('fitTo 默认（clips）时配音比画面长：保持旧行为并返回提示', async () => {
  const r = await tool('editor.batchMix').run(
    { clips: [p('black.mp4')], voiceover: p('配音20s.m4a'), variants: 1, fit: 'crop', outDir: join(dir, 'vo-long'), coverAt: -1 },
    speechCtx,
  )
  assert.ok(Math.abs(r.items[0].duration - 4) < 0.05)
  assert.ok(/截断/.test(r.items[0].warning ?? ''))
})

await ok('抽片 pick：每版正片 ≈ 目标秒数，voiceovers 按版本轮换并带各自字幕', async () => {
  const r = await tool('editor.batchMix').run(
    {
      clips: [p('black.mp4'), p('black3.mp4')],
      pick: { seconds: 6 },
      voiceovers: [
        { path: vo, cues: [{ start: 0, end: 5, text: '第一条' }] },
        { path: p('配音20s.m4a') },
      ],
      voiceoverMode: 'mix',
      subtitleStyle: 'classic',
      variants: 2,
      fit: 'crop',
      outDir: join(dir, 'pick'),
      coverAt: -1,
    },
    speechCtx,
  )
  const [a, b] = r.items
  await check(a.path, { w: 1080, h: 1920, dur: 6 })
  await check(b.path, { w: 1080, h: 1920, dur: 6 })
  assert.equal(a.voiceover, vo)
  assert.equal(b.voiceover, p('配音20s.m4a'))
  assert.equal(a.style, 'classic')
  assert.ok(maxLuma(a.path, 2, 270, 480, [0.6, 0.95]) > 180, 'v1 应有本条配音的字幕')
  assert.ok(maxLuma(b.path, 2, 270, 480, [0.6, 0.95]) < 40, 'v2 的配音没有字幕')
})

console.log(`\n全部通过：${pass} 项${KEEP ? `（产物保留在 ${root}）` : ''}`)
if (!KEEP) rmSync(root, { recursive: true, force: true })

// 语音客户端单测（server 分支提供 speech-client.test.mjs，合并后才存在）
const clientTest = new URL('./speech-client.test.mjs', import.meta.url)
if (existsSync(clientTest)) await import(clientTest.href)
else console.log('（跳过 speech-client.test.mjs：合并 server 分支后才有）')
