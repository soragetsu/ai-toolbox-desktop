/**
 * 截图宿主：插件本身不依赖 electron（离线单测不用装它），由主进程把 BrowserWindow 注入进来（useElectronHost）。
 * 每个分片一个离屏窗口（offscreen + transparent），用 webContents.debugger 发 CDP：
 * 固定设备尺寸与 1 倍缩放、透明底色、Page.captureScreenshot 从合成表面取 PNG（带 alpha）。不需要 puppeteer。
 */
import { fileURLToPath } from 'node:url'

export interface CaptureSurface {
  /** 摆上一帧快照并截图，返回 PNG（RGBA） */
  capture(html: string): Promise<Buffer>
  close(): Promise<void>
}

/** 自定义层页面里一步（setup / 一帧）的结果：错误是结构化的，不抛异常 */
export type CustomStep = { ok: true } | { ok: false; stage: string; frame?: number; message: string; stack?: string; line?: number; col?: number }

/**
 * 自定义层截图面：一个独立分区的离屏窗口，加载拼装好的静态页面（custom-page.ts）。
 * 超时由宿主判定（页面死循环时 executeJavaScript 永远不返回），超时后这个窗口不能再用。
 */
export interface CustomSurface {
  setup(timeoutMs: number): Promise<CustomStep>
  /** 摆上局部第 f 帧并截图 */
  frame(f: number, timeoutMs: number): Promise<{ ok: true; png: Buffer } | Exclude<CustomStep, { ok: true }>>
  /** 隐藏 #stage 截一张（每批开头一张，让 Chromium 局部重绘的起点一致，同 render.ts） */
  blank(): Promise<void>
  /** 控制台末尾几行 + 被 CSP / 请求白名单拦下的地址 */
  diag(): Promise<{ console: string[]; blocked: string[] }>
  close(): Promise<void>
}

export interface CustomOpenOptions {
  width: number
  height: number
  pagePath: string
  /** file: 请求白名单：这些目录（含子路径）或文件之外的请求一律取消 */
  allow: string[]
}

export interface RenderHost {
  name: string
  open(o: { width: number; height: number; pagePath: string }): Promise<CaptureSurface>
  /** 自定义层（可选：旧宿主没有时报错） */
  openCustom?(o: CustomOpenOptions): Promise<CustomSurface>
}

/** 只用到 BrowserWindow 的这几样（结构类型，免得插件依赖 electron 的类型） */
export interface ElectronLike {
  BrowserWindow: new (opts: Record<string, unknown>) => {
    loadFile(path: string): Promise<void>
    destroy(): void
    isDestroyed(): boolean
    webContents: {
      executeJavaScript(code: string): Promise<any>
      setWindowOpenHandler(h: () => { action: 'deny' }): void
      on(event: 'will-navigate', h: (e: { preventDefault(): void }) => void): void
      debugger: { attach(v?: string): void; detach(): void; isAttached(): boolean; sendCommand(method: string, params?: Record<string, unknown>): Promise<any> }
    }
  }
  /** 自定义层要用：每个窗口一个独立分区 + webRequest 白名单 */
  session?: {
    fromPartition(partition: string, o?: { cache?: boolean }): {
      webRequest: { onBeforeRequest(listener: ((details: { url: string }, cb: (r: { cancel?: boolean }) => void) => void) | null): void }
      setPermissionRequestHandler?(h: ((wc: unknown, permission: string, cb: (ok: boolean) => void) => void) | null): void
      clearStorageData?(): Promise<void>
    }
  }
}

/**
 * file: 请求白名单（纯函数，可离线测）：只放行 allow 里的目录（含子路径）/ 文件；data: 放行；其他协议一律拒绝。
 * Windows 下大小写不敏感，分隔符统一。
 */
export function customRequestAllowed(url: string, allow: string[], isWin = process.platform === 'win32'): boolean {
  if (url.startsWith('data:')) return true
  if (!url.startsWith('file:')) return false
  let p: string
  try {
    p = fileURLToPath(url)
  } catch {
    return false
  }
  const norm = (s: string) => {
    const x = (isWin ? s.replace(/\//g, '\\') : s).replace(/[\\/]+$/, '')
    return isWin ? x.toLowerCase() : x
  }
  const t = norm(p)
  if (/[\\/]\.\.([\\/]|$)/.test(t)) return false
  const sepc = isWin ? '\\' : '/'
  return allow.some((a) => {
    const r = norm(a)
    return t === r || t.startsWith(r + sepc)
  })
}

let customSeq = 0

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(TIMEOUT), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
const TIMEOUT = Symbol('timeout')

export function electronHost(e: ElectronLike): RenderHost {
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
    async openCustom({ width, height, pagePath, allow }) {
      if (!e.session) throw new Error('当前渲染宿主不支持自定义层（没有注入 electron.session）')
      const partition = `render-kit-custom-${process.pid}-${++customSeq}`
      const ses = e.session.fromPartition(partition, { cache: false })
      const blocked: string[] = []
      // CSP 之外的第二道防线：只放行本层目录与字体文件的 file: 请求
      ses.webRequest.onBeforeRequest((d, cb) => {
        const ok = customRequestAllowed(d.url, allow)
        if (!ok && blocked.length < 20) blocked.push(d.url.slice(0, 300))
        cb(ok ? {} : { cancel: true })
      })
      ses.setPermissionRequestHandler?.((_wc, _p, cb) => cb(false))
      const win = new e.BrowserWindow({
        width: Math.min(width, 640), height: Math.min(height, 640), show: false, frame: false, transparent: true, backgroundColor: '#00000000',
        webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, webSecurity: true, spellcheck: false, partition },
      })
      const wc = win.webContents
      let dead = false
      const close = async () => {
        try { if (wc.debugger.isAttached()) wc.debugger.detach() } catch {}
        if (!win.isDestroyed()) win.destroy()
        try { ses.webRequest.onBeforeRequest(null) } catch {}
        await ses.clearStorageData?.().catch(() => {})
      }
      const run = async (code: string, ms: number): Promise<any> => {
        if (dead) return { ok: false, stage: 'host', message: '窗口已因超时关闭' }
        const r = await withTimeout(wc.executeJavaScript(code), ms)
        if (r === TIMEOUT) { dead = true; await close(); return TIMEOUT }
        return r
      }
      try {
        wc.setWindowOpenHandler(() => ({ action: 'deny' }))
        wc.on('will-navigate', (ev) => ev.preventDefault())
        // 页面同步死循环时 loadFile 也可能不返回：同样按 setup 上限计时
        const loaded = await withTimeout(win.loadFile(pagePath), 10_000)
        if (loaded === TIMEOUT) throw new Error('自定义层页面加载超时（main.js 顶层是不是有死循环？）')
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
            if (!r?.ok) return r
            return { ok: true, png: await shot() }
          },
          async blank() {
            if (dead) return
            await run('window.__rk.blank()', 2000)
            if (!dead) await shot()
          },
          async diag() {
            const d = dead ? null : await run('window.__rk.diag()', 2000).catch(() => null)
            return { console: d && d !== TIMEOUT ? d.console ?? [] : [], blocked: [...blocked, ...(d && d !== TIMEOUT ? d.blocked ?? [] : [])] }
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

/** 主进程注入：import { BrowserWindow } from 'electron'; useElectronHost({ BrowserWindow }) */
export function useElectronHost(e: ElectronLike) {
  current = electronHost(e)
}
export function setRenderHost(h: RenderHost | undefined) {
  current = h
}
export const renderHost = () => current
