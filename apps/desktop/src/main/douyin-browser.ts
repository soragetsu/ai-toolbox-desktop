import { WebContentsView, app, ipcMain, session, shell, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { attachCapture, mergeSnapshot, type DouyinCapture } from './douyin-capture'
import { getBrowserRules, setBrowserHost, type ActionResult, type BrowserHost, type DraftTarget, type NavigateTo } from '@toolbox/plugin-leads'

const HOME = 'https://www.douyin.com/'
const onDomain = (hostname: string, domains: string[]) => domains.some((d) => hostname === d || hostname.endsWith(`.${d}`))
/** 主动打开 / navigate 只允许抖音 */
const allowed = (raw: string) => {
  const url = new URL(raw, HOME)
  if (url.protocol !== 'https:' || !onDomain(url.hostname, ['douyin.com'])) throw new Error('内置浏览器只允许打开抖音页面')
  return url.toString()
}
/** 扫码 / 短信登录会经过字节系的 SSO 与回调域名，页面内跳转放行这些域名 */
const LOGIN_DOMAINS = ['douyin.com', 'iesdouyin.com', 'amemv.com', 'snssdk.com', 'bytedance.com', 'bytedance.net', 'zijieapi.com', 'toutiao.com', 'byteimg.com']
const allowedInPage = (raw: string) => {
  const url = new URL(raw, HOME)
  if (url.protocol !== 'https:' || !onDomain(url.hostname, LOGIN_DOMAINS)) throw new Error('内置浏览器只允许打开抖音及其登录页面')
  return url.toString()
}
const failed = (reason: Exclude<ActionResult, { ok: true }>['reason'], detail?: string): ActionResult => ({ ok: false, reason, detail })
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
/** 去掉 Electron 与应用名（可能含空格、中文）标记，还原成标准 Chrome UA，否则抖音登录风控会报"操作繁忙" */
const chromeUserAgent = (ua: string) => ua.replace(/ Electron\/\S+/, '').replace(/\(KHTML, like Gecko\) .*?(?=Chrome\/)/, '(KHTML, like Gecko) ')

export function registerDouyinBrowser(win: BrowserWindow) {
  const douyinSession = session.fromPartition('persist:douyin')
  douyinSession.setUserAgent(chromeUserAgent(douyinSession.getUserAgent()))
  let view: WebContentsView | undefined
  let capture: DouyinCapture | undefined
  let visible = false
  let bounds = { x: 0, y: 0, width: 0, height: 0 }
  /** 关键词搜索得到的视频队列，next() 依次进入；切到其他页面时清空 */
  let searchQueue: { ids: string[]; index: number } | undefined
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
    capture = attachCapture(view.webContents)
    view.webContents.setWindowOpenHandler(({ url }) => {
      try { void view?.webContents.loadURL(allowedInPage(url)) } catch {}
      return { action: 'deny' }
    })
    const guard = (event: Electron.Event, url: string) => {
      try { allowedInPage(url) } catch { event.preventDefault() }
    }
    view.webContents.on('will-navigate', guard)
    view.webContents.on('will-redirect', guard)
    win.contentView.addChildView(view)
    view.setBounds(bounds)
    return view
  }

  function request(action: string, payload: { target?: DraftTarget; text?: string; expect?: string; timeout?: number } = {}, timeoutMs = 10_000) {
    const active = view
    if (!active || active.webContents.isDestroyed() || !visible) return Promise.reject(new Error('请先打开内置浏览器'))
    const id = randomUUID()
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error('抖音页面响应超时，请刷新后重试'))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      active.webContents.send('douyin-view:request', { id, action, rules: getBrowserRules(), ...payload })
    })
  }

  const live = () => Boolean(visible && view && !view.webContents.isDestroyed())

  /** 加载页面并等目标区域渲染完才返回 */
  async function load(url: string, expect: string): Promise<ActionResult> {
    if (!live()) return failed('error', '请先打开内置浏览器')
    try {
      await view!.webContents.loadURL(allowed(url))
    } catch (error) {
      // SPA 内部改写地址会让 loadURL 以 ERR_ABORTED 结束，页面其实已经在渲染
      if (!/ERR_ABORTED/.test(errorText(error))) return failed('error', errorText(error))
    }
    try {
      return await request('ready', { expect, timeout: 12_000 }, 15_000)
    } catch (error) {
      return failed('error', errorText(error))
    }
  }

  const videoUrl = (awemeId: string) => `${HOME}video/${encodeURIComponent(awemeId)}`

  /** 私信：先进私信页，再按 userId 定位会话 */
  async function openDm(target: DraftTarget): Promise<ActionResult> {
    if (!target.userId) return failed('not-found', '缺少私信对象 userId')
    const onMessage = await request('ready', { expect: 'message', timeout: 300 }).catch(() => failed('error'))
    if (!onMessage.ok) {
      searchQueue = undefined
      const loaded = await load(`${HOME}message`, 'message')
      if (!loaded.ok) return loaded
    }
    return request('openDm', { target }, 12_000)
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
    isOpen: live,
    async extract() {
      const dom = await request('extract')
      return capture ? mergeSnapshot(dom, capture.snapshot()) : dom
    },
    async fill(target, text) {
      if (target.kind === 'dm') {
        const opened = await openDm(target)
        if (!opened.ok) return opened
      }
      return request('fill', { target, text }, 15_000)
    },
    submit: (target) => request('submit', { target }),
    async navigate(to: NavigateTo) {
      if (!live()) return failed('error', '请先打开内置浏览器')
      searchQueue = undefined
      switch (to.kind) {
        case 'feed': return load(HOME, 'feed')
        case 'video': return load(videoUrl(to.awemeId), 'video')
        case 'notice': return load(`${HOME}notification`, 'notice')
        case 'message': return load(`${HOME}message`, 'message')
        case 'search': {
          const listed = await load(`${HOME}search/${encodeURIComponent(to.keyword)}?type=video`, 'search')
          if (!listed.ok) return listed
          const ids: string[] = await request('searchResults', {}, 12_000).catch(() => [])
          if (!ids.length) return failed('not-found', '搜索结果里没有视频')
          searchQueue = { ids, index: 0 }
          return load(videoUrl(ids[0]), 'video')
        }
      }
    },
    async next() {
      if (!live()) return failed('error', '请先打开内置浏览器')
      if (searchQueue) {
        if (searchQueue.index + 1 >= searchQueue.ids.length) return failed('not-found', '搜索结果里的视频已看完')
        searchQueue.index++
        return load(videoUrl(searchQueue.ids[searchQueue.index]), 'video')
      }
      const clicked: ActionResult = await request('next')
      if (!clicked.ok) return clicked
      return request('ready', { expect: 'video', timeout: 8000 }, 10_000)
    },
    async diagnose() {
      const dump = await request('diagnose', {}, 15_000)
      const file = join(app.getPath('downloads'), `douyin-diagnose-${Date.now()}.json`)
      await writeFile(file, JSON.stringify({ dom: dump, network: capture?.summary() }, null, 2))
      shell.showItemInFolder(file)
      return { file }
    },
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
    capture?.dispose()
    ipcMain.removeHandler('douyin-browser:bounds')
    ipcMain.removeListener('douyin-view:response', onResponse)
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('浏览器窗口已关闭')) }
    pending.clear()
    void douyinSession.flushStorageData()
  })
}