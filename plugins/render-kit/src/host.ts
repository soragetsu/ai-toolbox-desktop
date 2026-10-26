/**
 * 截图宿主：插件本身不依赖 electron（离线单测不用装它），由主进程把 BrowserWindow 注入进来（useElectronHost）。
 * 每个分片一个离屏窗口（offscreen + transparent），用 webContents.debugger 发 CDP：
 * 固定设备尺寸与 1 倍缩放、透明底色、Page.captureScreenshot 从合成表面取 PNG（带 alpha）。不需要 puppeteer。
 */

export interface CaptureSurface {
  /** 摆上一帧快照并截图，返回 PNG（RGBA） */
  capture(html: string): Promise<Buffer>
  close(): Promise<void>
}

export interface RenderHost {
  name: string
  open(o: { width: number; height: number; pagePath: string }): Promise<CaptureSurface>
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
}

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
