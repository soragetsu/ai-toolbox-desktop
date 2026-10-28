/**
 * 在真实 Electron 里跑自定义层（custom-e2e.test.ts 用）：
 * 3 个内置示例预览 + 确定性自检；运行时守卫（绕过 lint 的 Math.random / fetch / Date 构造器 / iframe realm / WebRTC / 超大 canvas）、
 * rk-layer 协议拦 ../ 与 file://主机（UNC）、死循环超时杀进程、内存炸弹、全透明；分区代理 / WebRTC 策略 / 窗口清理的宿主侧核对；
 * 最后把 counter 示例当自定义层叠进一条带主轨的成片，渲两次比较逐帧 md5。结果写 result.json。
 */
import { app, BrowserWindow, session } from 'electron'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RK_SCHEME_PRIVILEGES, WEBRTC_POLICY, framemd5Args, loadCustomDir, planLayer, prepareCustoms, previewCustom, renderHost, renderLayer, runFfmpeg, useElectronHost } from '../src/index'
import { makeTimeline } from './fixture'

const job: { outDir: string; ffmpeg: string; ffprobe: string; fontPath: string } = JSON.parse(process.env.RK_JOB ?? '{}')
app.on('window-all-closed', () => {})

function layerDir(ws: string, name: string, main: string, extra: Record<string, string> = {}, frames = 20) {
  const dir = join(ws, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'layer.json'), JSON.stringify({ kind: 'render-kit.custom', version: 1, durationFrames: frames }))
  writeFileSync(join(dir, 'main.js'), main)
  for (const [k, v] of Object.entries(extra)) writeFileSync(join(dir, k), v)
  return dir
}

async function main() {
  await app.whenReady()
  // 宿主侧核对用：记下每个自定义层分区与窗口
  const sessions: any[] = []
  const windows: any[] = []
  class SpyWindow extends BrowserWindow { constructor(o: any) { super(o); windows.push(this) } }
  const spySession = { fromPartition: (p: string, o: any) => { const s = session.fromPartition(p, o); if (p.startsWith('render-kit-custom-')) sessions.push(s); return s } }
  useElectronHost({ BrowserWindow: SpyWindow as any, session: spySession as any, app: app as any })
  const host = renderHost()!
  const ws = join(job.outDir, 'ws')
  mkdirSync(ws, { recursive: true })
  const env = { host, fontPath: job.fontPath, width: 360, height: 640, fps: 30 }
  const preview = async (dir: string, label: string) => previewCustom({ layer: loadCustomDir(dir, label), env, outDir: join(job.outDir, 'preview', label) })
  const examples: Record<string, unknown> = {}
  for (const name of ['bar-chart', 'counter', 'shape-sequence']) {
    const dir = join(ws, name)
    cpSync(join(import.meta.dirname, '..', 'examples', 'custom', name), dir, { recursive: true })
    examples[name] = await preview(dir, name)
  }
  // 宿主侧：分区代理是黑洞、WebRTC 策略生效（取最近一个窗口 / 分区，此时已关闭，但 session 对象仍可查询）
  const proxy = sessions.length ? await sessions[sessions.length - 1].resolveProxy('https://example.com/') : ''
  const host1 = { proxy, sessions: sessions.length, webrtc: windows.length ? (() => { try { return windows[0].isDestroyed() ? WEBRTC_POLICY + '(destroyed)' : windows[0].webContents.getWebRTCIPHandlingPolicy() } catch { return 'n/a' } })() : 'n/a' }
  // 运行时守卫：字符串拼接绕过 lint，靠页面运行时 / CSP / rk-layer 协议 / 宿主拦
  const draw = 'window.__setup = (c) => { c.stage.innerHTML = "<div style=\\"width:100px;height:100px;background:red\\"></div>" }\n'
  const secret = join(job.outDir, 'secret.png')
  writeFileSync(secret, Buffer.from('89504e470d0a1a0a', 'hex'))
  const imgSetup = (src: string) => `window.__setup = (c) => { const i = document.createElement('img'); i.src = ${src}; c.stage.appendChild(i) }\nwindow.__frame = () => {}\n`
  const guards = {
    random: await preview(layerDir(ws, 'g-random', `${draw}window.__frame = (f) => { Math['ran' + 'dom']() }\n`), 'g-random'),
    clock: await preview(layerDir(ws, 'g-clock', `${draw}window.__frame = (f) => { Date['n' + 'ow']() }\n`), 'g-clock'),
    dateCtor: await preview(layerDir(ws, 'g-datector', `${draw}window.__frame = (f) => { const C = new Date(0)['constr' + 'uctor']; __rk.stage.firstChild.style.width = (new C().getTime() % 300) + 'px' }\n`), 'g-datector'),
    fetch: await preview(layerDir(ws, 'g-fetch', `${draw}window.__frame = async (f) => { await window['fe' + 'tch']('https://example.com') }\n`), 'g-fetch'),
    webrtc: await preview(layerDir(ws, 'g-webrtc', `${draw}window.__frame = (f) => { new window['RTCPeer' + 'Connection']({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }) }\n`), 'g-webrtc'),
    iframe: await preview(layerDir(ws, 'g-iframe', `${draw}window.__frame = (f) => { __rk.stage.innerHTML = '<if' + 'rame></if' + 'rame>'; window[0].Date['n' + 'ow']() }\n`), 'g-iframe'),
    iframeParser: await preview(layerDir(ws, 'g-iframe2', `${draw}window.__frame = (f) => { const d = new DOMParser().parseFromString('<if' + 'rame></if' + 'rame>', 'text/html'); document.body.appendChild(d.body.firstChild); window[0].Date['n' + 'ow']() }\n`), 'g-iframe2'),
    fileRead: await preview(layerDir(ws, 'g-file', imgSetup(JSON.stringify(pathToFileURL(secret).href))), 'g-file'),
    dotdot: await preview(layerDir(ws, 'g-dotdot', imgSetup(`'..' + '/../../../../secret.png'`)), 'g-dotdot'),
    cssDotdot: await preview(layerDir(ws, 'g-cssdotdot', `window.__setup = (c) => { c.stage.style.backgroundImage = 'url(' + '..' + '/../secret.png)' }\nwindow.__frame = () => {}\n`), 'g-cssdotdot'),
    unc: await preview(layerDir(ws, 'g-unc', imgSetup(`'fi' + 'le://rk-test.invalid/share/x.png'`)), 'g-unc'),
    canvas: await preview(layerDir(ws, 'g-canvas', `${draw}window.__frame = (f) => { const c = document.createElement('canvas'); c['wid' + 'th'] = 100000 }\n`), 'g-canvas'),
    memory: await preview(layerDir(ws, 'g-memory', `${draw}window.__frame = (f) => { const a = []; for (;;) a.push(new Float64Array(1 << 24)) }\n`), 'g-memory'),
    loop: await preview(layerDir(ws, 'g-loop', `${draw}window.__frame = (f) => { if (f > 5) for (;;) {} }\n`), 'g-loop'),
    blank: await preview(layerDir(ws, 'g-blank', 'window.__frame = () => {}\n'), 'g-blank'),
    // 显式关预检（prelint:false）：要测的是运行时逐帧比对，预检命中同一脚本另见 custom-prelint.test.ts
    stateful: await preview(layerDir(ws, 'g-state', `${draw}// 本夹具故意非确定（模块级计数器），用于验证运行时逐帧比对\nlet n = 0\nwindow.__frame = (f) => { n++; __rk.stage.firstChild.style.width = (n * 7) + 'px' }\n`, { 'layer.json': JSON.stringify({ kind: 'render-kit.custom', version: 1, durationFrames: 30, prelint: false }) }, 30), 'g-state'),
    throws: await preview(layerDir(ws, 'g-throw', `${draw}window.__frame = (f) => {\n  document.getElementById('nope').style.left = '1px'\n}\n`), 'g-throw'),
  }
  const allClosed = windows.every((w) => w.isDestroyed())
  // 成片：counter 叠在主轨上（z=60 压在内置层上面），渲两次
  const timeline = makeTimeline(3, 30)
  const T = timeline.totalFrames
  const base = join(job.outDir, 'base.mp4')
  await runFfmpeg(job.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=360x640:rate=30:duration=${(T / 30).toFixed(3)}`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', base])
  const md5 = async (file: string) => (await runFfmpeg(job.ffmpeg, framemd5Args(file))).stdout.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop()!.trim())
  const runs = []
  for (let k = 0; k < 2; k++) {
    const plan = planLayer(timeline, { width: 360, height: 640, captions: false, custom: [{ dir: 'counter', startFrame: 10, z: 60 }] })
    const { loaded } = prepareCustoms(plan, ws)
    const r = await renderLayer(plan, { outDir: join(job.outDir, `run${k + 1}`), host, ffmpeg: job.ffmpeg, ffprobe: job.ffprobe, fontPath: job.fontPath, base, customs: loaded })
    runs.push({ composite: r.composite!, custom: r.customLayers![0].file, md5: await md5(r.composite!), customMd5: await md5(r.customLayers![0].file) })
  }
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])
  writeFileSync(join(job.outDir, 'result.json'), JSON.stringify({
    schemeOk: RK_SCHEME_PRIVILEGES.scheme === 'rk-layer', host: host1, allClosed, examples, guards,
    runs: runs.map((r) => ({ composite: r.composite, custom: r.custom, frames: r.md5.length, customFrames: r.customMd5.length })),
    compositeIdentical: same(runs[0].md5, runs[1].md5), customIdentical: same(runs[0].customMd5, runs[1].customMd5),
  }))
}

main().then(() => app.exit(0), (e) => { writeFileSync(join(job.outDir, 'error.txt'), String(e?.stack ?? e)); app.exit(1) })
