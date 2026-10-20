/**
 * 剪辑插件端到端测试：用 ffmpeg 生成测试素材（横/竖/方、有/无音轨、图片、BGM、SRT），
 * 放在包含特殊字符的目录里，实际跑通 editor.batchMix / editor.cover / editor.probe 并校验成片。
 * 运行：pnpm --filter @toolbox/plugin-editor test   （需要 PATH 中有 ffmpeg / ffprobe，或设置 FFMPEG_PATH）
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import plugin, { escapeFilterValue, ffprobeFrom, makeOrders, parseSrt, srtToAss, toFfmpegPath, probeMedia } from '../src/index.ts'

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const FFPROBE = ffprobeFrom(FFMPEG)
const KEEP = process.argv.includes('--keep')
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

console.log(`\n全部通过：${pass} 项${KEEP ? `（产物保留在 ${root}）` : ''}`)
if (!KEEP) rmSync(root, { recursive: true, force: true })
