import { BrowserWindow, app, ipcMain, screen, session, shell } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { attachCapture, mergeSnapshot, type DouyinCapture } from './douyin-capture'
import { createDouyinPanel, registerDouyinPanelIpc, type DouyinPanel, type PanelPrefs, type PanelState } from './douyin-panel'
import { getBrowserRules, setBrowserHost, type ActionResult, type BrowserHost, type DraftTarget, type NavigateTo } from '@toolbox/plugin-leads'
import { awemeIdOf, setDouyinRefHost, type DouyinRefHost, type DouyinRefPage } from '@toolbox/plugin-analyze'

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

const WINDOW_FILE = 'douyin-window.json'
type WindowPrefs = { bounds?: Electron.Rectangle; maximized?: boolean; panel?: PanelPrefs }

function readPrefs(): WindowPrefs {
  try { return JSON.parse(readFileSync(join(app.getPath('userData'), WINDOW_FILE), 'utf8')) } catch { return {} }
}
function writePrefs(prefs: WindowPrefs) {
  try { writeFileSync(join(app.getPath('userData'), WINDOW_FILE), JSON.stringify(prefs)) } catch {}
}
/** 上次的位置只在仍落在某块屏幕工作区内时沿用（拔掉副屏后不会开到屏幕外） */
const onScreen = (b: Electron.Rectangle) => screen.getAllDisplays().some(({ workArea: a }) =>
  b.x < a.x + a.width - 100 && b.x + b.width > a.x + 100 && b.y >= a.y - 20 && b.y < a.y + a.height - 100)

export function registerDouyinBrowser(main: BrowserWindow) {
  const douyinSession = session.fromPartition('persist:douyin')
  douyinSession.setUserAgent(chromeUserAgent(douyinSession.getUserAgent()))
  const prefs = readPrefs()
  const panelPrefs: PanelPrefs = { docked: true, collapsed: false, ...prefs.panel }
  /** 「抖音工作台」独立窗口；用户关掉即销毁（登录态保存在分区里），下次 open() 重建 */
  let win: BrowserWindow | undefined
  let panel: DouyinPanel | undefined
  let capture: DouyinCapture | undefined
  /** 关键词搜索得到的视频队列，next() 依次进入；切到其他页面时清空 */
  let searchQueue: { ids: string[]; index: number } | undefined
  const pending = new Map<string, { resolve(value: any): void; reject(error: Error): void; timer: NodeJS.Timeout }>()

  const live = () => Boolean(win && !win.isDestroyed() && !win.webContents.isDestroyed())
  const panelState = (): PanelState => panel && live() ? panel.state() : { open: false, docked: panelPrefs.docked, collapsed: panelPrefs.collapsed }
  const notify = () => {
    const state = panelState()
    for (const target of [main, panel?.window]) if (target && !target.isDestroyed()) target.webContents.send('douyin-panel:state', state)
  }
  const disposePanelIpc = registerDouyinPanelIpc(() => (live() ? panel : undefined), panelState)

  const rejectPending = (reason: string) => {
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error(reason)) }
    pending.clear()
  }

  const onResponse = (_event: Electron.IpcMainEvent, id: string, value: unknown) => {
    if (!live() || _event.sender !== win!.webContents) return
    const item = pending.get(id)
    if (!item) return
    clearTimeout(item.timer)
    pending.delete(id)
    item.resolve(value)
  }
  ipcMain.on('douyin-view:response', onResponse)

  function ensureWindow() {
    if (win && live()) return win
    const saved = prefs.bounds && onScreen(prefs.bounds) ? prefs.bounds : undefined
    const created = new BrowserWindow({
      title: '抖音工作台',
      width: saved?.width ?? 1280,
      height: saved?.height ?? 860,
      ...(saved ? { x: saved.x, y: saved.y } : {}),
      minWidth: 1000,
      minHeight: 700,
      backgroundColor: '#111111',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: join(__dirname, '../preload/douyin-view.js'),
        partition: 'persist:douyin',
        contextIsolation: true,
        sandbox: false,
        nodeIntegration: false,
        // 托管时抖音窗口常被主窗口挡住，不能被节流，否则等待页面渲染会超时
        backgroundThrottling: false,
      },
    })
    win = created
    if (prefs.maximized) created.maximize()
    created.on('page-title-updated', (event) => event.preventDefault())
    capture = attachCapture(created.webContents)
    created.webContents.setWindowOpenHandler(({ url }) => {
      try { void created.webContents.loadURL(allowedInPage(url)) } catch {}
      return { action: 'deny' }
    })
    const guard = (event: Electron.Event, url: string) => {
      try { allowedInPage(url) } catch { event.preventDefault() }
    }
    created.webContents.on('will-navigate', guard)
    created.webContents.on('will-redirect', guard)
    created.on('close', () => {
      prefs.bounds = created.getNormalBounds()
      prefs.maximized = created.isMaximized()
      prefs.panel = { ...panelPrefs }
      writePrefs(prefs)
    })
    created.on('closed', () => {
      if (win === created) win = undefined
      panel?.dispose()
      panel = undefined
      // 窗口已销毁，capture 的清理不能依赖 webContents 仍可用
      try { capture?.dispose() } catch {}
      capture = undefined
      searchQueue = undefined
      rejectPending('抖音工作台已关闭')
      void douyinSession.flushStorageData()
      notify()
    })
    panel = createDouyinPanel(created, panelPrefs, notify)
    return created
  }

  function request(action: string, payload: { target?: DraftTarget; text?: string; expect?: string; timeout?: number } = {}, timeoutMs = 10_000) {
    const active = win
    if (!active || !live()) return Promise.reject(new Error('请先打开抖音工作台'))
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

  /** 加载页面并等目标区域渲染完才返回 */
  async function load(url: string, expect: string): Promise<ActionResult> {
    if (!live()) return failed('error', '请先打开抖音工作台')
    try {
      await win!.webContents.loadURL(allowed(url))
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
      const target = allowed(url)
      const active = ensureWindow()
      if (active.isMinimized()) active.restore()
      active.show()
      active.focus()
      notify()
      if (!active.webContents.getURL() || url !== HOME) await active.webContents.loadURL(target)
    },
    async close() {
      if (live()) win!.close()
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
      if (!live()) return failed('error', '请先打开抖音工作台')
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
      if (!live()) return failed('error', '请先打开抖音工作台')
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

  /**
   * 拆片取片（analyze.fetchRef，老板审批后才会调用）：在用户自己的抖音窗口里打开视频页，
   * 等页面自己请求到 aweme/detail（douyin-capture 只读响应），下载用同一个 session。不发额外的接口请求。
   */
  async function fetchDouyinVideo(raw: string): Promise<DouyinRefPage> {
    const active = ensureWindow()
    if (active.isMinimized()) active.restore()
    active.show()
    notify()
    searchQueue = undefined
    const go = async (url: string) => {
      try { await active.webContents.loadURL(allowedInPage(url)) } catch (error) {
        if (!/ERR_ABORTED/.test(errorText(error))) throw error
      }
    }
    await go(raw)
    let finalUrl = live() ? active.webContents.getURL() : raw
    const awemeId = awemeIdOf(finalUrl) ?? awemeIdOf(raw)
    // 短链 / 分享页（iesdouyin）落地后换到网页版视频页，页面才会请求作品详情
    if (awemeId && !finalUrl.startsWith(`${HOME}video/`)) {
      await go(videoUrl(awemeId))
      finalUrl = live() ? active.webContents.getURL() : finalUrl
    }
    const loggedIn = () => capture?.snapshot().loggedIn
    if (!awemeId) return { finalUrl, loggedIn: loggedIn() }
    const deadline = Date.now() + 15_000
    while (live() && Date.now() < deadline) {
      const detail = capture?.detail(awemeId)
      if (detail !== undefined) return { finalUrl, awemeId, detail, loggedIn: loggedIn() }
      await new Promise((r) => setTimeout(r, 300))
    }
    if (!live()) throw new Error('抖音工作台已关闭')
    return { finalUrl, awemeId, loggedIn: loggedIn() }
  }
  const refHost: DouyinRefHost = {
    openVideo: fetchDouyinVideo,
    // 视频 CDN 需要抖音页面的来源；Cookie 等仍由同一个 persist:douyin 分区自动带上
    fetch: (url, init) => douyinSession.fetch(url, { referrer: HOME, referrerPolicy: 'unsafe-url', credentials: 'include', signal: init?.signal }),
  }
  setDouyinRefHost(refHost)

  main.on('closed', () => {
    setBrowserHost(undefined)
    setDouyinRefHost(undefined)
    disposePanelIpc()
    ipcMain.removeListener('douyin-view:response', onResponse)
    if (live()) win!.close()
    rejectPending('浏览器窗口已关闭')
  })
}
