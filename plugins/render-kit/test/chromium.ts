/**
 * 离线用本机 Chrome / Edge（headless --dump-dom）跑自定义层页面运行时：不需要 Electron，也不经 rk-layer 协议，
 * 只验证页面内那一层（时钟 / 随机 / 新 realm / canvas / CSP）。找不到浏览器时测试跳过。
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function findChromium(): string | undefined {
  const env = process.env.RK_CHROMIUM
  if (env && existsSync(env)) return env
  const c = process.platform === 'win32'
    ? [
        join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
  return c.find((p) => existsSync(p))
}

const DRIVER = `(async () => {
  const out = {}
  const tryy = async (k, fn) => { try { out[k] = await fn() } catch (e) { out[k] = { thrown: String(e && e.message || e) } } }
  await tryy('ready', () => __rk.ready())
  await tryy('setup', () => __rk.setup())
  await tryy('frame0', () => __rk.customFrame(0))
  await tryy('frame1', () => __rk.customFrame(1))
  out.results = window.__results || null
  out.diag = __rk.diag()
  out.frames = window.length
  document.documentElement.setAttribute('data-rk-result', JSON.stringify(out))
})()`

/**
 * 真截图的离线宿主：本机 Chrome headless + CDP，按 host.ts 的做法截帧（setDeviceMetricsOverride 1 倍缩放、透明底、
 * Page.captureScreenshot fromSurface + optimizeForSpeed、每帧前 __rk.blank() 再截一张），每次 openCustom 开一个新标签页（= 新窗口）。
 * 不经 rk-layer 协议（file: 加载，字体换成 data:），所以不调 ready()（它会拒绝非 rk-layer 页面），只手动等字体。
 * 只用于确定性自检这类「截图是否一致」的测试；隔离（协议 / 代理 / 杀进程）只有 Electron 能验。
 */
export async function chromiumHost(browser: string, font: string): Promise<{ host: import('../src/index').RenderHost; opened: { width: number; height: number }[]; close(): Promise<void> }> {
  const { spawn } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'rk-cdp-'))
  const proc = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${join(dir, 'profile')}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  const wsUrl = await new Promise<string>((resolve, reject) => {
    let buf = ''
    const t = setTimeout(() => reject(new Error(`Chrome 没有启动调试端口：${buf.slice(0, 300)}`)), 30_000)
    proc.stderr!.on('data', (d) => { buf += String(d); const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf); if (m) { clearTimeout(t); resolve(m[1]) } })
    proc.on('exit', () => reject(new Error(`Chrome 退出了：${buf.slice(0, 300)}`)))
  })
  const httpBase = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '')
  const fontData = readFileSync(font).toString('base64')
  const opened: { width: number; height: number }[] = []
  let seq = 0
  const host: import('../src/index').RenderHost = {
    name: 'chromium-cdp',
    async open() { throw new Error('内置层不该被调用') },
    async openCustom({ width, height, root }) {
      opened.push({ width, height })
      const html = readFileSync(join(root, 'page.html'), 'utf8')
        .replace(/url\('rk-layer:\/\/layer\/__rk\/font\.ttf'\)/, `url('data:font/ttf;base64,${fontData}')`).replace(/font-src ([^;"]+)/, (_m, s) => `font-src ${s} data:`)
      const file = join(dir, `page-${++seq}.html`)
      writeFileSync(file, html, 'utf8')
      const target = await (await fetch(`${httpBase}/json/new?about:blank`, { method: 'PUT' })).json() as { id: string; webSocketDebuggerUrl: string }
      const ws = new WebSocket(target.webSocketDebuggerUrl)
      await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }) })
      let id = 0
      const pending = new Map<number, (m: any) => void>()
      const listeners: ((m: any) => void)[] = []
      ws.addEventListener('message', (ev) => { const m = JSON.parse(String(ev.data)); const p = m.id && pending.get(m.id); if (p) { pending.delete(m.id); p(m) } else for (const l of listeners) l(m) })
      const send = async (method: string, params: object = {}) => {
        const m = await new Promise<any>((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
        if (m.error) throw new Error(`${method}: ${JSON.stringify(m.error)}`)
        return m.result
      }
      const run = async (expression: string) => {
        const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
        return r.result.value
      }
      await send('Page.enable')
      const loaded = new Promise((r) => listeners.push((m) => { if (m.method === 'Page.loadEventFired') r(0) }))
      await send('Page.navigate', { url: pathToFileURL(file).href })
      await loaded
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
      await run(`document.fonts.load('64px "RenderKitSmiley"', '得意黑 Aa09').then(() => true)`)
      const shot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png', fromSurface: true, optimizeForSpeed: true, clip: { x: 0, y: 0, width, height, scale: 1 } })).data, 'base64')
      return {
        setup: async () => run('window.__rk.setup()'),
        async frame(f) { const r = await run(`window.__rk.customFrame(${Math.floor(f)})`); return r?.ok ? { ok: true as const, png: await shot() } : { ...r, frame: r?.frame ?? f } },
        async blank() { if ((await run('window.__rk.blank()')) === true) await shot() },
        async diag() { const d = await run('window.__rk.diag()'); return { console: d?.console ?? [], blocked: d?.blocked ?? [] } },
        async close() { try { ws.close() } catch {} ; await fetch(`${httpBase}/json/close/${target.id}`).catch(() => {}) },
      }
    },
  }
  return {
    host, opened,
    async close() {
      proc.kill()
      await new Promise((r) => setTimeout(r, 300))
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
    },
  }
}

/** 把页面 HTML 加一段驱动脚本（CSP 里补它的 hash），用 headless 浏览器跑完，读回结果 */
export async function runInChromium(browser: string, html: string, font?: string): Promise<any> {
  const hash = `'sha256-${createHash('sha256').update(DRIVER, 'utf8').digest('base64')}'`
  let page = html.replace(/script-src ([^;"]+)/, (_m, s) => `script-src ${s} ${hash}`).replace('</body></html>', `<script>${DRIVER}</script>\n</body></html>`)
  // file: 下没有 rk-layer 协议：字体换成 data:（只在测试里放宽 font-src）
  if (font) page = page.replace(/url\('rk-layer:\/\/layer\/__rk\/font\.ttf'\)/, `url('data:font/ttf;base64,${readFileSync(font).toString('base64')}')`).replace(/font-src ([^;"]+)/, (_m, s) => `font-src ${s} data:`)
  else page = page.replace(/@font-face \{[^}]*\}/, '')
  const dir = mkdtempSync(join(tmpdir(), 'rk-chromium-'))
  const file = join(dir, 'page.html')
  writeFileSync(file, page, 'utf8')
  try {
    const dom = await new Promise<string>((resolve, reject) => {
      execFile(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${join(dir, 'profile')}`, '--virtual-time-budget=15000', '--dump-dom', pathToFileURL(file).href], { timeout: 90_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err && !stdout ? reject(err) : resolve(stdout)))
    })
    const m = /data-rk-result="([^"]*)"/.exec(dom)
    if (!m) throw new Error(`页面没有写回结果：${dom.slice(0, 400)}`)
    const text = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    return JSON.parse(text)
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
}
