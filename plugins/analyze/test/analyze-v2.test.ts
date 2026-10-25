/**
 * C1 取证增强：structure.json v2、帧差分、音频节奏、拼图 / 单帧 / 截片段、按短语定位、抖音取片（假 host）。
 * 样片由 ffmpeg 现场生成，口播走 mock cloudFetch（带 / 不带词级两种段），全部离线。
 * KEEP_SAMPLES=<目录> 时把生成的拼图复制过去（PR 里挑样例用）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { ffprobeFrom } from '@toolbox/plugin-editor'
import plugin, {
  analyzeVideo, buildSpeechWords, cellLabel, clockCs, diffPeaks, fetchRef, fileTime, loadMetrics, locatePhrase, makeCut, makeFrames, makeTiles,
  musicPresent, onsetsOf, parseAudioLog, parseDouyinInput, pickPlayUrl, resolveFont, RefError, sampleTimes, snapToFrame, summarize, tileLayout,
  type DouyinRefHost, type Structure,
} from '../src/index'
import { makeSample } from './sample'

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const FFPROBE = ffprobeFrom(FFMPEG)
const hasFfmpeg = (() => { try { execFileSync(FFMPEG, ['-version']); return true } catch { return false } })()
const md5 = (p: string) => createHash('md5').update(readFileSync(p)).digest('hex')
const dims = (p: string) => execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', p]).toString().trim().split(',').map(Number)

// ───────── 纯函数 ─────────

test('tileLayout：竖屏 3×3 等比缩到长边 1536、标签区固定；横屏不缩', () => {
  const v = tileLayout(1080, 1920)
  assert.equal(Math.max(v.pageW, v.pageH) <= 1536, true)
  assert.ok(v.pageH >= 1530, String(v.pageH))
  assert.equal(v.columns, 3)
  assert.equal(v.rows, 3)
  assert.ok(v.cellW >= 240 && v.cellW <= 256, String(v.cellW)) // ≈ 246（BRIEF §3）
  assert.equal(v.labelH, 56) // 72 × 0.78
  assert.deepEqual(tileLayout(360, 640), v) // 只看比例，与源分辨率无关
  const h = tileLayout(1920, 1080)
  assert.deepEqual([h.cellW, h.frameH, h.labelH, h.pageW, h.pageH], [448, 252, 72, 1380, 1008])
  const read = tileLayout(1080, 1920, { columns: 2, rows: 2, cell: 540 })
  assert.equal(Math.max(read.pageW, read.pageH) <= 1536, true)
  assert.equal(read.columns, 2)
})

test('sampleTimes：区间中点；不给 every / frames 时整片约 1 秒一格、时间段 4–9 格；超 90 格报错', () => {
  assert.deepEqual(sampleTimes(0, 4000, { everyMs: 1000 }).map((s) => s.atMs), [500, 1500, 2500, 3500])
  assert.deepEqual(sampleTimes(1000, 2000, { frames: 2 }).map((s) => [s.from, s.atMs, s.to]), [[1000, 1250, 1500], [1500, 1750, 2000]])
  assert.equal(sampleTimes(0, 26_000, { overview: true }).length, 26)
  assert.equal(sampleTimes(0, 600_000, { overview: true }).length, 36)
  assert.equal(sampleTimes(0, 2000).length, 4)
  assert.equal(sampleTimes(0, 20_000).length, 9)
  assert.throws(() => sampleTimes(0, 60_000, { everyMs: 500 }), /最多 90 格/)
})

test('snapToFrame / clockCs / fileTime：落到整帧、seek 比帧时间早 1ms', () => {
  assert.deepEqual(snapToFrame(500, 30), { atMs: 500, seek: 0.499, frame: 15 })
  assert.equal(snapToFrame(2345, 30).atMs, 2333)
  assert.deepEqual(snapToFrame(10, 30), { atMs: 0, seek: 0, frame: 0 })
  assert.equal(clockCs(2500), '00:02.50')
  assert.equal(clockCs(61_234), '01:01.23')
  assert.equal(fileTime(12_340), 't012.340')
})

test('cellLabel：三行（格号 + 时间 / 此刻的字 / 前后各 4 个词），approx 加 ≈，无口播灰字', () => {
  const font = resolveFont()
  assert.ok(font, '仓库里应有得意黑字体')
  const m = loadMetrics(font!)
  assert.ok(m.has('得') && m.has('≈') && m.has('…'))
  const L = tileLayout(1080, 1920)
  const words = [...'三种人千万别做短视频'].map((c, i) => ({ id: `w${i + 1}`, text: c, startMs: i * 100, endMs: (i + 1) * 100, approx: i === 4 }))
  const at = cellLabel(3, 450, words, L, m, true)
  assert.equal(at[0].text, '#3   00:00.45')
  assert.equal(at[1].text, '此刻：')
  assert.equal(at[2].text, '万≈')
  assert.deepEqual(at.slice(3).map((p) => p.text), ['三种人千', '[万]', '别做短视…'])
  assert.ok(at[3].x < at[4].x && at[4].x < at[5].x)
  assert.ok(at.every((p) => p.x + m.width(p.text, p.size) <= L.cellW - L.pad + 2), '不超出格宽')
  const silent = cellLabel(1, 5000, words, L, m, true)
  assert.equal(silent[2].text, '（无口播）')
  assert.deepEqual(silent.slice(3).map((p) => p.text), ['…做短视频', ' | '])
  assert.equal(cellLabel(1, 0, [], L, m, false)[2].text, '（无转写）')
})

test('locatePhrase：多处匹配不给 occurrence 报错并列出时间；occurrence 越界报错', () => {
  const words = [...'千万别做千万别信'].map((c, i) => ({ id: `w${i + 1}`, text: c, startMs: i * 1000, endMs: (i + 1) * 1000 }))
  assert.throws(() => locatePhrase(words, '千万别'), (e: Error) => /出现了 2 处/.test(e.message) && e.message.includes('00:00.00–00:03.00') && e.message.includes('00:04.00–00:07.00'))
  assert.equal(locatePhrase(words, '千万，别', 2).startMs, 4000)
  assert.throws(() => locatePhrase(words, '千万别', 3), /occurrence 超出范围：「千万别」只有 2 处/)
  assert.throws(() => locatePhrase(words, '不存在'), /找不到/)
  assert.equal(locatePhrase(words, '别信').from, 6)
})

test('buildSpeechWords：有词的段对齐（带标点）、没词的段插值标 approx，wordLevel=approx', () => {
  const r = buildSpeechWords([
    { start: 0.2, end: 1.0, text: '你好，世界！', words: [{ text: '你', start: 0.2, end: 0.4 }, { text: '好', start: 0.4, end: 0.6 }, { text: '世', start: 0.7, end: 0.85 }, { text: '界', start: 0.85, end: 1.0 }] },
    { start: 1.5, end: 2.5, text: '再见。' },
  ])
  assert.deepEqual(r.segments.map((s) => s.id), ['u1', 'u2'])
  assert.deepEqual(r.words.map((w) => [w.id, w.seg, w.text, w.startMs, w.endMs, Boolean(w.approx)]), [
    ['w1', 'u1', '你', 200, 400, false], ['w2', 'u1', '好，', 400, 600, false], ['w3', 'u1', '世', 700, 850, false], ['w4', 'u1', '界！', 850, 1000, false],
    ['w5', 'u2', '再', 1500, 2000, true], ['w6', 'u2', '见。', 2000, 2500, true],
  ])
  assert.equal(r.wordLevel, 'approx')
  assert.equal(buildSpeechWords([]).wordLevel, 'none')
  assert.equal(buildSpeechWords([{ start: 0, end: 1, text: '好', words: [{ text: '好', start: 0, end: 1 }] }]).wordLevel, 'exact')
})

test('parseAudioLog / onsetsOf / musicPresent：ebur128 + silencedetect 日志', () => {
  const log = [
    ...[-120.7, -120.7, -120.7, -26, -22, -22, -21.9, -60, -70, -25].map((m, i) => `[Parsed_ebur128_0 @ 0x1] t: ${(i + 1) / 10}  TARGET:-23 LUFS    M:${m} S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU`),
    '[silencedetect @ 0x2] silence_start: 0', '[silencedetect @ 0x2] silence_end: 0.3 | silence_duration: 0.3',
    '[silencedetect @ 0x2] silence_start: 0.7',
  ].join('\n')
  const r = parseAudioLog(log, 1000)
  assert.deepEqual(r.loudness.lufs, [-70, -70, -70, -26, -22, -22, -21.9, -60, -70, -25])
  assert.deepEqual(r.silences, [{ startMs: 0, endMs: 300 }, { startMs: 700, endMs: 1000 }])
  assert.deepEqual(r.onsets, [300, 900])
  assert.deepEqual(onsetsOf([-70, -70, -30, -20, -70, -30], 100), [200, 500])
  const music = musicPresent(r, [{ startMs: 300, endMs: 700 }])
  assert.equal(music.approx, true)
  assert.equal(typeof music.present, 'boolean')
  assert.equal(musicPresent({ ...r, loudness: { ...r.loudness, lufs: Array(10).fill(-30) } }, []).present, true)
  assert.equal(musicPresent({ ...r, loudness: { ...r.loudness, lufs: Array(10).fill(-60) } }, []).present, false)
})

test('diffPeaks：≥ 0.08 的局部极大', () => {
  assert.deepEqual(diffPeaks({ fps: 10, scores: [0, 0.01, 0.3, 0.1, 0.02, 0.09, 0.09, 0.01] }), [{ atMs: 200, score: 0.3 }, { atMs: 500, score: 0.09 }])
})

test('parseDouyinInput：分享口令 / 短链 / 视频页 / 作品 id；非抖音域名拒绝', () => {
  assert.deepEqual(parseDouyinInput('7.43 复制打开抖音，看看【某某的作品】三种人千万别做短视频 https://v.douyin.com/iAbCdEf/ dEu:/ 01/26'), { url: 'https://v.douyin.com/iAbCdEf/' })
  assert.deepEqual(parseDouyinInput('https://www.douyin.com/video/7300000000000000001?previous_page=app'), { url: 'https://www.douyin.com/video/7300000000000000001', awemeId: '7300000000000000001' })
  assert.deepEqual(parseDouyinInput('https://www.iesdouyin.com/share/video/7300000000000000002/?region=CN'), { url: 'https://www.douyin.com/video/7300000000000000002', awemeId: '7300000000000000002' })
  assert.deepEqual(parseDouyinInput('https://www.douyin.com/discover?modal_id=7300000000000000003'), { url: 'https://www.douyin.com/video/7300000000000000003', awemeId: '7300000000000000003' })
  assert.equal(parseDouyinInput('7300000000000000004').awemeId, '7300000000000000004')
  assert.throws(() => parseDouyinInput('https://www.youtube.com/watch?v=x'), /只支持抖音/)
  assert.throws(() => parseDouyinInput('随便一句话'), /没找到抖音链接/)
})

test('pickPlayUrl：只用 play_addr、短边 ≤ 1080 里码率最高、同码率优先 H.264；都没有时报「拿不到播放地址」', () => {
  const detail = {
    video: {
      width: 1080, height: 1920,
      download_addr: { url_list: ['https://x/watermark.mp4'] },
      play_addr: { url_list: ['https://x/default.mp4'] },
      bit_rate: [
        { bit_rate: 4_000_000, is_h265: 0, play_addr: { url_list: ['https://x/2k.mp4'], width: 1440, height: 2560 } },
        { bit_rate: 2_000_000, is_h265: 1, play_addr: { url_list: ['https://x/1080-265.mp4'], width: 1080, height: 1920 } },
        { bit_rate: 2_000_000, is_h265: 0, play_addr: { url_list: ['https://x/1080-264.mp4', 'https://y/1080-264.mp4'], width: 1080, height: 1920 } },
        { bit_rate: 900_000, is_h265: 0, play_addr: { url_list: ['https://x/720.mp4'], width: 720, height: 1280 } },
      ],
    },
  }
  const c = pickPlayUrl(detail)
  assert.equal(c.url, 'https://x/1080-264.mp4')
  assert.deepEqual(c.fallbacks, ['https://y/1080-264.mp4'])
  assert.equal(pickPlayUrl({ video: { play_addr: { url_list: ['https://x/default.mp4'] } } }).url, 'https://x/default.mp4')
  assert.throws(() => pickPlayUrl({ video: { download_addr: { url_list: ['https://x/w.mp4'] } } }), (e: any) => e instanceof RefError && e.code === 'no-play-url' && /手动保存/.test(e.message))
})

// ───────── 抖音取片（假 host + 本地 http 文件，不访问抖音） ─────────

async function fileServer(body: Buffer) {
  const hits: string[] = []
  const srv = createServer((req, res) => {
    hits.push(req.url ?? '')
    if (req.url === '/broken.mp4') { res.writeHead(403); res.end(); return }
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(body.length) })
    res.end(body)
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  return { base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, hits, close: () => new Promise((r) => srv.close(r)) }
}

const fakeHost = (page: Awaited<ReturnType<DouyinRefHost['openVideo']>>, opened: string[] = []): DouyinRefHost => ({
  async openVideo(url) { opened.push(url); return page },
  fetch: (url) => fetch(url),
})

test('fetchRef：选码率 → 同 session 下载 → 落盘 refs/<id>.mp4 + 来源记录；首选地址失败换备用', async () => {
  const body = Buffer.alloc(64 * 1024, 7)
  const srv = await fileServer(body)
  const dataDir = mkdtempSync(join(tmpdir(), 'fetchref-'))
  const opened: string[] = []
  const detail = {
    aweme_id: '7300000000000000009', desc: '三种人千万别做短视频', duration: 26_480, author: { nickname: '某博主' },
    video: { bit_rate: [{ bit_rate: 2_000_000, is_h265: 0, play_addr: { url_list: [`${srv.base}/broken.mp4`, `${srv.base}/ok.mp4`], width: 1080, height: 1920 } }] },
  }
  try {
    const r = await fetchRef({ url: 'https://v.douyin.com/iAbCdEf/' }, { dataDir, maxDurationMs: 1_800_000, host: fakeHost({ finalUrl: 'https://www.douyin.com/video/7300000000000000009', awemeId: '7300000000000000009', detail, loggedIn: true }, opened) })
    assert.deepEqual(opened, ['https://v.douyin.com/iAbCdEf/'])
    assert.equal(r.path, join(dataDir, 'refs', '7300000000000000009.mp4'))
    assert.equal(r.bytes, body.length)
    assert.equal(r.title, '三种人千万别做短视频')
    assert.equal(r.author, '某博主')
    assert.equal(r.durationMs, 26_480)
    assert.deepEqual(srv.hits, ['/broken.mp4', '/ok.mp4'])
    assert.deepEqual(readFileSync(r.path), body)
    const meta = JSON.parse(readFileSync(join(dataDir, 'refs', '7300000000000000009.json'), 'utf8'))
    assert.equal(meta.kind, 'douyin')
    assert.match(meta.note, /仅用于本机拆片/)
    assert.ok(!existsSync(`${r.path}.part`))
    // 大小上限：超了中止、删掉半截文件
    await assert.rejects(fetchRef({ url: '7300000000000000009' }, { dataDir: join(dataDir, 'x'), maxBytes: 1024, maxDurationMs: 1_800_000, host: fakeHost({ finalUrl: '', awemeId: '7300000000000000009', detail, loggedIn: true }) }), (e: any) => e.code === 'too-large')
    assert.ok(!existsSync(join(dataDir, 'x', 'refs', '7300000000000000009.mp4.part')))
  } finally {
    await srv.close()
  }
})

test('fetchRef：失败分类（未登录 / 不可见 / 图文 / 太长 / 拿不到详情 / 没有抖音窗口）', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'fetchref-err-'))
  const o = (page: any) => ({ dataDir, maxDurationMs: 1_800_000, host: fakeHost({ finalUrl: 'https://www.douyin.com/video/7300000000000000001', awemeId: '7300000000000000001', ...page }) })
  const code = (c: string) => (e: any) => e instanceof RefError && e.code === c
  await assert.rejects(fetchRef({ url: '7300000000000000001' }, o({ loggedIn: false })), code('not-logged-in'))
  await assert.rejects(fetchRef({ url: '7300000000000000001' }, o({ loggedIn: true, detail: null })), code('unavailable'))
  await assert.rejects(fetchRef({ url: '7300000000000000001' }, o({ loggedIn: true, detail: { aweme_type: 68, images: [{}] } })), code('not-video'))
  await assert.rejects(fetchRef({ url: '7300000000000000001' }, o({ loggedIn: true, detail: { duration: 31 * 60_000, video: {} } })), code('too-long'))
  await assert.rejects(fetchRef({ url: '7300000000000000001' }, o({ loggedIn: undefined })), (e: any) => e.code === 'no-play-url' && /也可能是没登录/.test(e.message))
  await assert.rejects(fetchRef({ url: '7300000000000000001' }, { dataDir, maxDurationMs: 1 }), code('no-host'))
})

test('analyze.fetchRef / tiles / frames / cut：工具定义（取片要审批、其余本机不审批、积分 0）', () => {
  const byName = Object.fromEntries(plugin.tools.map((t) => [t.name, t]))
  assert.deepEqual(Object.keys(byName), ['analyze.video', 'analyze.tiles', 'analyze.frames', 'analyze.cut', 'analyze.fetchRef'])
  assert.equal((byName['analyze.fetchRef'].requiresApproval as any)({ url: 'x' }), true)
  for (const n of ['analyze.tiles', 'analyze.frames', 'analyze.cut']) assert.ok(!byName[n].requiresApproval)
  const q = byName['analyze.fetchRef'].estimate!({ url: 'x' }, 'local')
  assert.equal(q.totalCredits, 0)
  assert.match(q.items[0].note!, /将用你的抖音登录态打开该视频并保存到本机，仅用于本机拆片，不上传、不二次分发/)
})

// ───────── 端到端：样片 → analyze.video v2 → tiles / frames / cut ─────────

/** 带停顿的样片：红 2s / 蓝 1.5s / 测试图 2.5s；音轨 0–2s 正弦、2–3s 静音、3–6s 正弦 */
function makeRhythmSample(dir: string) {
  const out = join(dir, '节奏 样片.mp4')
  execFileSync(FFMPEG, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red:s=360x640:d=2:r=30',
    '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:d=1.5:r=30',
    '-f', 'lavfi', '-i', 'testsrc=s=360x640:d=2.5:r=30',
    '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1', '-f', 'lavfi', '-i', 'sine=f=330:d=3',
    '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0[v];[3][4][5]concat=n=3:v=0:a=1[a]', '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out,
  ])
  return out
}

/** 云端 ASR mock：第 1 段带逐字词（火山形态经 server 转成秒），第 2 段不带；第 3 段重复短语 */
const ASR = {
  segments: [
    { start: 0.2, end: 1.8, text: '三种人千万别做短视频！', words: [...'三种人千万别做短视频'].map((c, i) => ({ text: c, start: 0.2 + i * 0.16, end: 0.36 + i * 0.16 })) },
    { start: 3.1, end: 4.4, text: '千万别信iPhone 16。' },
    { start: 4.6, end: 5.8, text: '千万别错过。' },
  ],
  duration: 6,
  wordLevel: 'exact',
}

function e2eCtx(root: string, asrCalls: any[] = []): PluginContext {
  return {
    dataDir: join(root, 'data'),
    settings: { ffmpegPath: FFMPEG, ffprobePath: FFPROBE },
    log() {},
    progress() {},
    cloud: async () => { throw new Error('应走 cloudFetch') },
    cloudFetch: async (path, init) => {
      asrCalls.push({ path, body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify(ASR), { status: 200 })
    },
  }
}

test('analyze.video v2 端到端：差分 / 候选 / 音频节奏 / 词级 / 粗读拼图 / v1 字段不变', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'analyze-v2-'))
  const asrCalls: any[] = []
  const ctx = e2eCtx(root, asrCalls)
  const r = await analyzeVideo({ source: makeRhythmSample(root), taskId: 'v2', asr: true }, ctx)
  const s: Structure = JSON.parse(readFileSync(r.path, 'utf8'))
  assert.equal(s.schemaVersion, 2)
  assert.deepEqual(s.source.origin, { kind: 'file' })
  assert.equal(asrCalls[0].body.words, true)
  // v1 字段原样
  assert.equal(s.shots.length, 3)
  for (const k of ['subtitles', 'transcript', 'timeline', 'metrics']) assert.ok(k in s, k)
  assert.equal(s.evidence.grids.length, 1)
  // 差分：全量（10fps × 6s）、切换处有峰值，并入镜头候选
  const diff = s.visual!.diff
  assert.equal(diff.fps, 10)
  assert.ok(Math.abs(diff.scores.length - 60) <= 1, String(diff.scores.length))
  const peakAt = (ms: number) => diff.scores[Math.round(ms / 100)] >= 0.08
  assert.ok(peakAt(2000) && peakAt(3500), JSON.stringify(diff.scores.slice(15, 40)))
  assert.ok(s.shots[1].candidates?.some((c) => Math.abs(c.atMs - 2000) <= 100), JSON.stringify(s.shots))
  // 音频：100ms 一个响度值；2–3s 的静音；3s 附近有起音点
  const a = s.audio!
  assert.equal(a.loudness.stepMs, 100)
  assert.ok(Math.abs(a.loudness.lufs.length - 60) <= 2)
  assert.ok(a.silences.some((x) => Math.abs(x.startMs - 2000) < 150 && Math.abs(x.endMs - 3000) < 150), JSON.stringify(a.silences))
  assert.ok(a.onsets.some((t) => Math.abs(t - 3000) <= 200), JSON.stringify(a.onsets))
  assert.equal(a.music.approx, true)
  // 词级：带标点的显示单元；第 1 段来自 ASR 词（exact），第 2、3 段插值（approx）
  assert.equal(s.speech.wordLevel, 'approx')
  assert.deepEqual(s.speech.segments.map((g) => g.id), ['u1', 'u2', 'u3'])
  const w = s.speech.words
  assert.deepEqual(w.slice(0, 3).map((x) => [x.id, x.seg, x.text, x.startMs]), [['w1', 'u1', '三', 200], ['w2', 'u1', '种', 360], ['w3', 'u1', '人', 520]])
  assert.equal(w[9].text, '频！')
  assert.ok(w.filter((x) => x.seg === 'u1').every((x) => !x.approx))
  assert.ok(w.filter((x) => x.seg !== 'u1').every((x) => x.approx))
  assert.ok(w.some((x) => x.text === 'iPhone'))
  for (let k = 1; k < w.length; k++) assert.ok(w[k].startMs >= w[k - 1].endMs - 0 || w[k].seg !== w[k - 1].seg)
  // 粗读拼图：6 秒 → 6 格一页，.json 同名
  const pages = s.evidence.pages!
  assert.equal(pages.length, 1)
  assert.equal(pages[0].id, 'p-overview-01')
  assert.equal(pages[0].path, 'evidence/overview-01.jpg')
  assert.deepEqual(pages[0].samples.map((x) => x.atMs), [500, 1500, 2500, 3500, 4500, 5500])
  assert.ok(existsSync(join(r.dir, pages[0].path)))
  const pj = JSON.parse(readFileSync(join(r.dir, 'evidence/overview-01.json'), 'utf8'))
  assert.equal(pj.cells[0].n, 1)
  assert.deepEqual(pj.cells[0].wordIds, ['w2']) // 0.5 秒落在「种」（0.36–0.52）
  assert.ok(s.warnings.every((x) => !/拼图/.test(x)), s.warnings.join(' | '))
  // 给导演的精简版带上 wordLevel 与拼图页
  const sum = summarize(s)
  assert.equal(sum.wordLevel, 'approx')
  assert.match(sum.pages[0], /^p-overview-01 evidence\/overview-01\.jpg/)
  if (process.env.KEEP_SAMPLES) { mkdirSync(process.env.KEEP_SAMPLES, { recursive: true }); copyFileSync(join(r.dir, pages[0].path), join(process.env.KEEP_SAMPLES, 'overview-01.jpg')) }
})

test('analyze.tiles / frames / cut：按时间段、按短语、确定性、尺寸', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'analyze-tiles-'))
  const ctx = e2eCtx(root)
  // 1080×1920 竖屏样片，检查整页尺寸
  const big = join(root, 'big.mp4')
  execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:d=6:r=30', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', big])
  await analyzeVideo({ source: big, taskId: 'big', asr: true, tiles: false }, ctx)

  const a = await makeTiles({ taskId: 'big', start: 0, end: 4.5, every: 0.5 }, ctx)
  assert.equal(a.pages.length, 1)
  assert.equal(a.pages[0].id, 'p-t000.000-t004.500-every0.5-01')
  assert.equal(a.pages[0].samples.length, 9)
  const L = tileLayout(1080, 1920)
  assert.deepEqual(dims(a.pages[0].path), [L.pageW, L.pageH])
  assert.ok(Math.max(...dims(a.pages[0].path)) <= 1536)
  const size = statSync(a.pages[0].path).size
  assert.ok(size > 50_000 && size < 900_000, String(size))
  // 确定性：同输入同参数两次 md5 一致
  const first = md5(a.pages[0].path)
  await makeTiles({ taskId: 'big', start: 0, end: 4.5, every: 0.5 }, ctx)
  assert.equal(md5(a.pages[0].path), first)
  // 每格的字：0.25 秒落在「三」（0.20–0.36）；0.75 秒落到第 22 帧（0.733），在「千」（0.68–0.84）
  assert.deepEqual(a.pages[0].samples[0].words, [{ id: 'w1', text: '三' }])
  assert.equal(a.pages[0].samples[1].atMs, 733)
  assert.deepEqual(a.pages[0].samples[1].words, [{ id: 'w4', text: '千' }])
  // 按短语：「千万别」出现 3 处 → 不给 occurrence 报错列出时间
  await assert.rejects(makeTiles({ taskId: 'big', around: '千万别' }, ctx), (e: Error) => /出现了 3 处/.test(e.message) && /第 2 处 00:03\.10/.test(e.message))
  await assert.rejects(makeTiles({ taskId: 'big', around: '千万别', occurrence: 4 }, ctx), /occurrence 超出范围/)
  const b = await makeTiles({ taskId: 'big', around: '千万别', occurrence: 2, columns: 2, rows: 2, cell: 540 }, ctx)
  assert.match(b.pages[0].id, /^p-around-t003\.100-2x2w540-01$/)
  assert.ok(b.pages[0].startMs >= 2800 - 1 && b.pages[0].endMs <= 4400, `${b.pages[0].startMs}-${b.pages[0].endMs}`)
  assert.ok(b.pages[0].samples.some((x) => x.words.some((w) => w.text.startsWith('千'))))
  // 读字页（2×2）尺寸
  const R = tileLayout(1080, 1920, { columns: 2, rows: 2, cell: 540 })
  assert.deepEqual(dims(b.pages[0].path), [R.pageW, R.pageH])

  const f = await makeFrames({ taskId: 'big', at: [0, 2.345, 2.345, 9] }, ctx)
  assert.deepEqual(f.frames.map((x) => basename(x.path)), ['t000.000.jpg', 't002.333.jpg', 't005.967.jpg'])
  assert.deepEqual(dims(f.frames[1].path), [720, 1280])
  const c = await makeCut({ taskId: 'big', start: 1, end: 2.5 }, ctx)
  assert.equal(basename(c.path), 'cut-t001.000-t002.500.mp4')
  assert.equal(c.labeled, true)
  const d = Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', c.path]).toString())
  assert.ok(Math.abs(d - 1.5) < 0.1, String(d))
  await assert.rejects(makeCut({ taskId: 'big', start: 0, end: 100 }, ctx), /最多截 60 秒/)
  await assert.rejects(makeTiles({ taskId: 'nope' }, ctx), /找不到任务 nope/)
  if (process.env.KEEP_SAMPLES) {
    copyFileSync(a.pages[0].path, join(process.env.KEEP_SAMPLES, 'fine-every0.5.jpg'))
    copyFileSync(b.pages[0].path, join(process.env.KEEP_SAMPLES, 'around-2x2.jpg'))
  }
})

test('analyze.video：参考片来自 fetchRef（refs/<id>.mp4 + 来源记录）时 source.origin = douyin', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'analyze-origin-'))
  const ctx = e2eCtx(root)
  const refs = join(ctx.dataDir, 'refs')
  mkdirSync(refs, { recursive: true })
  const src = join(refs, '7300000000000000009.mp4')
  copyFileSync(makeSample(root), src)
  writeFileSync(join(refs, '7300000000000000009.json'), JSON.stringify({ kind: 'douyin', awemeId: '7300000000000000009', title: '标题', author: '作者', url: 'https://www.douyin.com/video/7300000000000000009' }))
  const r = await analyzeVideo({ source: src, taskId: 'o', asr: false, tiles: false }, ctx)
  const s: Structure = JSON.parse(readFileSync(r.path, 'utf8'))
  assert.deepEqual(s.source.origin, { kind: 'douyin', awemeId: '7300000000000000009', title: '标题', author: '作者', url: 'https://www.douyin.com/video/7300000000000000009' })
  assert.equal(s.speech.wordLevel, 'none')
  assert.equal(s.evidence.pages!.length, 0)
})
