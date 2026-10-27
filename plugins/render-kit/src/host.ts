/**
 * 截图宿主：插件本身不依赖 electron（离线单测不用装它），由主进程把 BrowserWindow / session / app 注入进来（useElectronHost）。
 * 每个分片一个离屏窗口（offscreen + transparent），用 webContents.debugger 发 CDP：
 * 固定设备尺寸与 1 倍缩放、透明底色、Page.captureScreenshot 从合成表面取 PNG（带 alpha）。不需要 puppeteer。
 *
 * 自定义层（智能体写的 HTML/JS，跑在客户机器上）的隔离是多层的，任何一层缺失都拒绝渲染（失败即关闭）：
 * 1. 每个窗口一个全新的内存分区；页面经分区上的 rk-layer: 协议加载（custom-protocol.ts：只伺服 page.html / 本层 assets / 内置字体，
 *    逐级 lstat + realpath），同一分区上 file: / http: / https: 一律 403；
 * 2. 分区代理设成黑洞（socks5://127.0.0.1:9，<-loopback> 去掉本机直连例外），并用 resolveProxy 复核不是 DIRECT；
 *    WebRTC 只许走代理（disable_non_proxied_udp → 实际上发不出 UDP / STUN）；
 * 3. webRequest 白名单（同一套 URL 解析）再挡一层；权限请求 / 检查全拒，下载取消，导航 / 重定向 / 新窗口 / webview 全拒；
 * 4. 任何子 frame 被创建（frame-created）→ 立即杀渲染进程；页面运行时（custom-page.ts）在 JS 层再拦一遍；
 * 5. 超时 / 内存超限（看门狗按 app.getAppMetrics 的 working set）→ forcefullyCrashRenderer（没有就按 pid 杀）再 destroy；
 * 6. 同时存在的自定义层窗口有上限。
 */
import { CUSTOM_LIMITS } from './custom'
import { RK_DENIED_SCHEMES, RK_PAGE_URL, RK_SCHEME, deniedProtocolHandler, layerProtocolHandler, layerRequestAllowed, type LayerMount } from './custom-protocol'

export interface CaptureSurface {
  /** 摆上一帧快照并截图，返回 PNG（RGBA） */
  capture(html: string): Promise<Buffer>
  close(): Promise<void>
}

/** 自定义层页面里一步（setup / 一帧）的结果：错误是结构化的，不抛异常 */
export type CustomStep = { ok: true } | { ok: false; stage: string; frame?: number; message: string; stack?: string; line?: number; col?: number }

/**
 * 自定义层截图面：一个独立分区的离屏窗口，经 rk-layer: 加载拼装好的静态页面（custom-page.ts）。
 * 超时由宿主判定（页面死循环时 executeJavaScript 永远不返回），超时 / 内存超限 / 出现子 frame 时渲染进程被杀，这个窗口不能再用。
 */
export interface CustomSurface {
  setup(timeoutMs: number): Promise<CustomStep>
  /** 摆上局部第 f 帧并截图 */
  frame(f: number, timeoutMs: number): Promise<{ ok: true; png: Buffer } | Exclude<CustomStep, { ok: true }>>
  /** 隐藏 #stage 截一张（每批开头一张，让 Chromium 局部重绘的起点一致，同 render.ts） */
  blank(): Promise<void>
  /** 控制台末尾几行 + 被拦下的地址 */
  diag(): Promise<{ console: string[]; blocked: string[] }>
  close(): Promise<void>
}

export interface CustomOpenOptions {
  width: number
  height: number
  /** 渲染目录（page.html + assets/）：协议只伺服这里 + 字体 */
  root: string
  /** 内置字体文件 */
  font: string
}

export interface RenderHost {
  name: string
  open(o: { width: number; height: number; pagePath: string }): Promise<CaptureSurface>
  /** 自定义层（可选：旧宿主没有时报错） */
  openCustom?(o: CustomOpenOptions): Promise<CustomSurface>
}

type Handler = (...a: any[]) => void
/** 自定义层分区用到的 Session 子集（结构类型，免得插件依赖 electron 的类型） */
export interface CustomSession {
  protocol?: { handle(scheme: string, handler: (req: { url: string; method?: string }) => Response | Promise<Response>): void; unhandle(scheme: string): void }
  webRequest: { onBeforeRequest(listener: ((details: { url: string }, cb: (r: { cancel?: boolean }) => void) => void) | null): void }
  setProxy?(config: { mode?: string; proxyRules?: string; proxyBypassRules?: string }): Promise<void>
  resolveProxy?(url: string): Promise<string>
  setPermissionRequestHandler?(h: ((wc: unknown, permission: string, cb: (ok: boolean) => void) => void) | null): void
  setPermissionCheckHandler?(h: ((...a: any[]) => boolean) | null): void
  on?(event: string, h: Handler): unknown
  clearStorageData?(): Promise<void>
}

/** 只用到 BrowserWindow 的这几样（结构类型） */
export interface ElectronLike {
  BrowserWindow: new (opts: Record<string, unknown>) => {
    loadFile(path: string): Promise<void>
    loadURL?(url: string): Promise<void>
    destroy(): void
    isDestroyed(): boolean
    webContents: {
      executeJavaScript(code: string): Promise<any>
      setWindowOpenHandler(h: () => { action: 'deny' }): void
      on(event: string, h: Handler): unknown
      setWebRTCIPHandlingPolicy?(policy: string): void
      getWebRTCIPHandlingPolicy?(): string
      forcefullyCrashRenderer?(): void
      getOSProcessId?(): number
      debugger: { attach(v?: string): void; detach(): void; isAttached(): boolean; sendCommand(method: string, params?: Record<string, unknown>): Promise<any> }
    }
  }
  /** 自定义层要用：每个窗口一个独立分区 */
  session?: { fromPartition(partition: string, o?: { cache?: boolean }): CustomSession }
  /** 自定义层要用：内存看门狗 */
  app?: { getAppMetrics(): { pid: number; memory: { workingSetSize: number } }[] }
}

/** 黑洞代理：所有协议都走一个不存在的 socks5；<-loopback> 去掉 Chromium 默认的本机直连例外 */
export const BLACKHOLE_PROXY = { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' } as const
export const WEBRTC_POLICY = 'disable_non_proxied_udp'

/** 自定义层窗口的 webPreferences（导出给测试核对） */
export const customWebPreferences = (partition: string) => ({
  offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
  webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, plugins: false, webgl: false, enableWebSQL: false, experimentalFeatures: false,
  navigateOnDragDrop: false, disableDialogs: true, safeDialogs: true, spellcheck: false, autoplayPolicy: 'document-user-activation-required', v8CacheOptions: 'none', partition,
})

let customSeq = 0

const TIMEOUT = Symbol('timeout')
class Killed { constructor(readonly why: string) {} }

const race = <T>(p: Promise<T>, ms: number, killed?: Promise<string>): Promise<T | typeof TIMEOUT | Killed> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(TIMEOUT), ms)
    killed?.then((w) => { clearTimeout(t); resolve(new Killed(w)) })
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })

/** 计数信号量：同时存在的自定义层窗口上限 */
export function semaphore(n: number) {
  let active = 0
  const q: (() => void)[] = []
  return {
    get active() { return active },
    get waiting() { return q.length },
    async acquire() {
      if (active < n) { active++; return }
      await new Promise<void>((r) => q.push(r))
    },
    release() {
      const next = q.shift()
      if (next) next()
      else active = Math.max(0, active - 1)
    },
  }
}

const DEAD_STAGE: Record<string, { stage: string; message: string }> = {
  timeout: { stage: 'timeout', message: '页面超时，渲染进程已被结束' },
  memory: { stage: 'memory', message: `渲染进程内存超过 ${CUSTOM_LIMITS.rendererMemoryMB} MB，已被结束` },
  frame: { stage: 'blocked', message: '页面创建了子 frame（iframe 等），渲染进程已被结束' },
  crashed: { stage: 'crashed', message: '渲染进程意外退出（多半是内存 / 计算量过大）' },
}
const deadStep = (why: string, frame?: number) => ({ ok: false as const, ...(DEAD_STAGE[why] ?? DEAD_STAGE.crashed), ...(frame !== undefined ? { frame } : {}) })

export interface ElectronHostOptions {
  loadTimeoutMs?: number
  watchdogMs?: number
  memoryMB?: number
  maxWindows?: number
}

export function electronHost(e: ElectronLike, opt: ElectronHostOptions = {}): RenderHost {
  const slots = semaphore(opt.maxWindows ?? CUSTOM_LIMITS.maxWindows)
  const loadTimeoutMs = opt.loadTimeoutMs ?? 10_000
  const watchdogMs = opt.watchdogMs ?? 500
  const memoryMB = opt.memoryMB ?? CUSTOM_LIMITS.rendererMemoryMB
  return {
    name: 'electron-offscreen',
    async open({ width, height, pagePath }) {
      const win = new e.BrowserWindow({
        width: Math.min(width, 640), height: Math.min(height, 640), show: false, frame: false, transparent: true, backgroundColor: '#00000000',
        webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, partition: 'render-kit' },
      })
      const wc = win.webContents
      try {
        wc.setWindowOpenHandler(() => ({ action: 'deny' }))
        await win.loadFile(pagePath)
        wc.on('will-navigate', (ev) => ev.preventDefault())
        const dbg = wc.debugger
        dbg.attach('1.3')
        await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
        await dbg.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
        await wc.executeJavaScript('window.__rk.ready()')
        return {
          async capture(html) {
            await wc.executeJavaScript(`window.__rk.frame(${JSON.stringify(html)})`)
            const r = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true, optimizeForSpeed: true, clip: { x: 0, y: 0, width, height, scale: 1 } })
            return Buffer.from(r.data, 'base64')
          },
          async close() {
            try { if (dbg.isAttached()) dbg.detach() } catch {}
            if (!win.isDestroyed()) win.destroy()
          },
        }
      } catch (err) {
        if (!win.isDestroyed()) win.destroy()
        throw err
      }
    },
    async openCustom({ width, height, root, font }) {
      // 缺任何一层都拒绝（失败即关闭）
      if (!e.session) throw new Error('当前渲染宿主不支持自定义层（没有注入 electron.session）')
      if (!e.app?.getAppMetrics) throw new Error('当前渲染宿主不支持自定义层（没有注入 electron.app，无法做内存看门狗）')
      await slots.acquire()
      let released = false
      const release = () => { if (!released) { released = true; slots.release() } }
      const mount: LayerMount = { root, font }
      const partition = `render-kit-custom-${process.pid}-${++customSeq}`
      let ses: CustomSession
      try {
        ses = e.session.fromPartition(partition, { cache: false })
      } catch (err) {
        release()
        throw err
      }
      const blocked: string[] = []
      const note = (u: string) => { if (blocked.length < 20) blocked.push(String(u).slice(0, 300)) }
      let win: InstanceType<ElectronLike['BrowserWindow']> | undefined
      let dead: string | undefined
      let closed = false
      let onKilled!: (why: string) => void
      const killed = new Promise<string>((r) => { onKilled = r })
      let watchdog: ReturnType<typeof setInterval> | undefined
      const handled: string[] = []
      const close = async () => {
        if (closed) return
        closed = true
        if (watchdog) clearInterval(watchdog)
        try { if (win && !win.isDestroyed() && win.webContents.debugger.isAttached()) win.webContents.debugger.detach() } catch {}
        try { if (win && !win.isDestroyed()) win.destroy() } catch {}
        for (const s of handled) try { ses.protocol?.unhandle(s) } catch {}
        try { ses.webRequest.onBeforeRequest(null) } catch {}
        await ses.clearStorageData?.().catch(() => {})
        release()
      }
      const kill = (why: string) => {
        if (dead) return
        dead = why
        const wc = win && !win.isDestroyed() ? win.webContents : undefined
        try {
          if (wc?.forcefullyCrashRenderer) wc.forcefullyCrashRenderer()
          else { const pid = wc?.getOSProcessId?.(); if (pid) process.kill(pid) }
        } catch {}
        onKilled(why)
        void close()
      }
      try {
        // 1. 分区：协议白名单 + 默认拒绝 + 黑洞代理 + webRequest 白名单 + 权限全拒 + 下载取消
        if (!ses.protocol?.handle) throw new Error('自定义层需要 session.protocol.handle（Electron ≥ 25），当前宿主没有，拒绝渲染')
        ses.protocol.handle(RK_SCHEME, layerProtocolHandler(mount, note))
        handled.push(RK_SCHEME)
        for (const s of RK_DENIED_SCHEMES) { ses.protocol.handle(s, deniedProtocolHandler(note)); handled.push(s) }
        if (!ses.setProxy) throw new Error('自定义层需要 session.setProxy（黑洞代理），当前宿主没有，拒绝渲染')
        await ses.setProxy({ ...BLACKHOLE_PROXY })
        if (ses.resolveProxy) {
          const p = String(await ses.resolveProxy('https://example.com/'))
          if (!p.trim() || /DIRECT/i.test(p)) throw new Error(`自定义层分区的黑洞代理没有生效（${p || '空'}），拒绝渲染`)
        }
        ses.webRequest.onBeforeRequest((d, cb) => {
          const ok = layerRequestAllowed(d.url, mount)
          if (!ok) note(d.url)
          cb(ok ? {} : { cancel: true })
        })
        ses.setPermissionRequestHandler?.((_wc, _p, cb) => cb(false))
        ses.setPermissionCheckHandler?.(() => false)
        ses.on?.('will-download', (ev: any) => ev?.preventDefault?.())
        // 2. 窗口
        win = new e.BrowserWindow({
          width: Math.min(width, 640), height: Math.min(height, 640), show: false, frame: false, transparent: true, backgroundColor: '#00000000',
          webPreferences: customWebPreferences(partition),
        })
        const wc = win.webContents
        if (!win.loadURL) throw new Error('当前宿主的 BrowserWindow 没有 loadURL，拒绝渲染')
        if (!wc.setWebRTCIPHandlingPolicy) throw new Error('当前宿主不能设置 WebRTC 策略，拒绝渲染')
        wc.setWebRTCIPHandlingPolicy(WEBRTC_POLICY)
        if (wc.getWebRTCIPHandlingPolicy && wc.getWebRTCIPHandlingPolicy() !== WEBRTC_POLICY) throw new Error('WebRTC 策略没有生效，拒绝渲染')
        if (!wc.forcefullyCrashRenderer && !wc.getOSProcessId) throw new Error('当前宿主不能结束渲染进程（超时保护无效），拒绝渲染')
        wc.setWindowOpenHandler(() => ({ action: 'deny' }))
        wc.on('will-navigate', (ev: any) => { note(String(ev?.url ?? '(navigate)')); ev?.preventDefault?.() })
        wc.on('will-frame-navigate', (ev: any) => { if (!(ev?.isMainFrame && ev?.url === RK_PAGE_URL)) { note(String(ev?.url ?? '(frame navigate)')); ev?.preventDefault?.() } })
        wc.on('will-redirect', (ev: any) => { note(String(ev?.url ?? '(redirect)')); ev?.preventDefault?.() })
        wc.on('will-attach-webview', (ev: any) => ev?.preventDefault?.())
        wc.on('frame-created', (_ev: unknown, details: any) => { if (details?.frame && details.frame.parent) { note('(子 frame)'); kill('frame') } })
        wc.on('render-process-gone', () => { if (!dead) { dead = 'crashed'; onKilled('crashed'); void close() } })
        // 3. 内存看门狗
        watchdog = setInterval(() => {
          try {
            if (!win || win.isDestroyed()) return
            const pid = wc.getOSProcessId?.()
            const m = pid ? e.app!.getAppMetrics().find((x) => x.pid === pid) : undefined
            if (m && m.memory.workingSetSize / 1024 > memoryMB) kill('memory')
          } catch {}
        }, watchdogMs)
        ;(watchdog as any).unref?.()
        // 4. 加载（页面顶层死循环时 loadURL 也可能不返回）
        const loaded = await race(win.loadURL(RK_PAGE_URL), loadTimeoutMs, killed)
        if (loaded === TIMEOUT) { kill('timeout'); throw new Error('自定义层页面加载超时（main.js 顶层是不是有死循环？）') }
        if (loaded instanceof Killed) throw new Error(deadStep(loaded.why).message)
        const run = async (code: string, ms: number): Promise<any> => {
          if (dead) return deadStep(dead)
          let r
          try {
            r = await race(wc.executeJavaScript(code), ms, killed)
          } catch (err) {
            if (dead) return deadStep(dead)
            throw err
          }
          if (r === TIMEOUT) { kill('timeout'); return TIMEOUT }
          if (r instanceof Killed) return deadStep(r.why)
          return r
        }
        const dbg = wc.debugger
        dbg.attach('1.3')
        await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
        await dbg.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
        const ready = await run('window.__rk ? window.__rk.ready() : ({ ok: false, stage: "load", message: "页面运行时没有启动" })', 10_000)
        if (ready === TIMEOUT || !ready?.ok) throw new Error(ready === TIMEOUT ? '字体加载超时' : String(ready?.message ?? '页面没有就绪'))
        const shot = async () => Buffer.from((await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true, optimizeForSpeed: true, clip: { x: 0, y: 0, width, height, scale: 1 } })).data, 'base64')
        return {
          async setup(ms) {
            const r = await run('window.__rk.setup()', ms)
            return r === TIMEOUT ? { ok: false, stage: 'setup-timeout', message: `__setup 超过 ${ms / 1000} 秒没有返回` } : r
          },
          async frame(f, ms) {
            const r = await run(`window.__rk.customFrame(${Math.floor(f)})`, ms)
            if (r === TIMEOUT) return { ok: false, stage: 'timeout', frame: f, message: `第 ${f} 帧超过 ${ms / 1000} 秒没有画完` }
            if (!r?.ok) return { ...r, frame: r?.frame ?? f }
            if (dead) return deadStep(dead, f)
            return { ok: true, png: await shot() }
          },
          async blank() {
            if (dead) return
            const r = await run('window.__rk.blank()', 2000)
            if (!dead && r === true) await shot()
          },
          async diag() {
            const d = dead ? null : await run('window.__rk.diag()', 2000).catch(() => null)
            const ok = d && d !== TIMEOUT && d.ok !== false
            return { console: ok ? d.console ?? [] : [], blocked: [...blocked, ...(ok ? d.blocked ?? [] : [])] }
          },
          close,
        } satisfies CustomSurface
      } catch (err) {
        await close()
        throw err
      }
    },
  }
}

let current: RenderHost | undefined

/** 主进程注入：import { app, BrowserWindow, session } from 'electron'; useElectronHost({ BrowserWindow, session, app }) */
export function useElectronHost(e: ElectronLike, opt?: ElectronHostOptions) {
  current = electronHost(e, opt)
}
export function setRenderHost(h: RenderHost | undefined) {
  current = h
}
export const renderHost = () => current
