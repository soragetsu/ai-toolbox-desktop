import { WebContentsView, ipcMain, session, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { getBrowserRules, setBrowserHost, type BrowserHost, type DraftTarget, type NavigateTo } from '@toolbox/plugin-leads'

const HOME = 'https://www.douyin.com/'
const allowed = (raw: string) => {
  const url = new URL(raw, HOME)
  if (url.protocol !== 'https:' || !/(^|\.)douyin\.com$/.test(url.hostname)) throw new Error('内置浏览器只允许打开抖音页面')
  return url.toString()
}

export function registerDouyinBrowser(win: BrowserWindow) {
  let view: WebContentsView | undefined
  let visible = false
  let bounds = { x: 0, y: 0, width: 0, height: 0 }
  const pending = new Map<string, { resolve(value: any): void; reject(error: Error): void; timer: NodeJS.Timeout }>()

  const onResponse = (_event: Electron.IpcMainEvent, id: string, value: unknown) => {
    if (!view || _event.sender !== view.webContents) return
    const item = pending.get(id)
    if (!item) return
    clearTimeout(item.timer)
    pending.delete(id)
    item.resolve(value)
  }
  ipcMain.on('douyin-view:response', onResponse)

  function ensureView() {
    if (view && !view.webContents.isDestroyed()) return view
    view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, '../preload/douyin-view.js'),
        partition: 'persist:douyin',
        contextIsolation: true,
        sandbox: false,
        nodeIntegration: false,
      },
    })
    view.setBackgroundColor('#111111')
    view.webContents.setWindowOpenHandler(({ url }) => {
      try { void view?.webContents.loadURL(allowed(url)) } catch {}
      return { action: 'deny' }
    })
    view.webContents.on('will-navigate', (event, url) => {
      try { allowed(url) } catch { event.preventDefault() }
    })
    win.contentView.addChildView(view)
    view.setBounds(bounds)
    return view
  }

  function request(action: string, payload: { target?: DraftTarget; text?: string } = {}) {
    const active = view
    if (!active || active.webContents.isDestroyed() || !visible) return Promise.reject(new Error('请先打开内置浏览器'))
    const id = randomUUID()
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error('抖音页面响应超时，请刷新后重试'))
      }, 10_000)
      pending.set(id, { resolve, reject, timer })
      active.webContents.send('douyin-view:request', { id, action, rules: getBrowserRules(), ...payload })
    })
  }

  const host: BrowserHost = {
    async open(url = HOME) {
      const active = ensureView()
      visible = true
      active.setVisible(true)
      active.setBounds(bounds)
      if (!active.webContents.getURL() || url !== HOME) await active.webContents.loadURL(allowed(url))
    },
    async close() {
      visible = false
      view?.setVisible(false)
    },
    isOpen: () => visible && Boolean(view && !view.webContents.isDestroyed()),
    extract: () => request('extract'),
    fill: (target, text) => request('fill', { target, text }),
    submit: (target) => request('submit', { target }),
    async navigate(to: NavigateTo) {
      if (!visible || !view || view.webContents.isDestroyed()) return { ok: false, reason: 'error', detail: '请先打开内置浏览器' }
      try {
        const url = to.kind === 'feed' ? HOME
          : to.kind === 'search' ? `${HOME}search/${encodeURIComponent(to.keyword)}`
            : to.kind === 'video' ? `${HOME}video/${encodeURIComponent(to.awemeId)}`
              : to.kind === 'notice' ? `${HOME}notification`
                : `${HOME}message`
        await view.webContents.loadURL(allowed(url))
        return { ok: true }
      } catch (error) {
        return { ok: false, reason: 'error', detail: error instanceof Error ? error.message : String(error) }
      }
    },
    next: () => request('next'),
  }
  setBrowserHost(host)

  ipcMain.handle('douyin-browser:bounds', (_event, next: typeof bounds) => {
    bounds = {
      x: Math.max(0, Math.round(next.x)), y: Math.max(0, Math.round(next.y)),
      width: Math.max(0, Math.round(next.width)), height: Math.max(0, Math.round(next.height)),
    }
    if (visible) view?.setBounds(bounds)
  })
  win.on('closed', () => {
    setBrowserHost(undefined)
    ipcMain.removeListener('douyin-view:response', onResponse)
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('浏览器窗口已关闭')) }
    pending.clear()
    void session.fromPartition('persist:douyin').flushStorageData()
  })
}