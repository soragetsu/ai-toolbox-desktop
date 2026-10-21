import { BrowserWindow, ipcMain, screen, shell, type Rectangle } from 'electron'
import { join } from 'node:path'

const WIDTH = 340
const BUBBLE = 56
/** 收起时小圆点离抖音窗口边缘的距离 */
const BUBBLE_INSET = 12

export interface PanelState {
  /** 抖音工作台是否打开 */
  open: boolean
  /** 贴靠在抖音窗口右侧（放不下时在窗口内右边缘） */
  docked: boolean
  collapsed: boolean
}

/** 面板的贴靠 / 收起偏好：同一会话里重建抖音窗口时沿用，并随窗口位置一起保存 */
export interface PanelPrefs {
  docked: boolean
  collapsed: boolean
  /** 脱离贴靠后面板（展开态）的位置与高度 */
  floating?: { x: number; y: number; height: number }
}

export interface DouyinPanel {
  readonly window: BrowserWindow
  state(): PanelState
  dock(): void
  setCollapsed(collapsed: boolean): void
  dragStart(): void
  drag(dx: number, dy: number): void
  dispose(): void
}

const clampInto = (r: Rectangle, area: Rectangle): Rectangle => {
  const width = Math.min(r.width, area.width)
  const height = Math.min(r.height, area.height)
  return {
    x: Math.round(Math.min(Math.max(r.x, area.x), area.x + area.width - width)),
    y: Math.round(Math.min(Math.max(r.y, area.y), area.y + area.height - height)),
    width: Math.round(width), height: Math.round(height),
  }
}

/** 助手面板：无边框子窗口，加载渲染层 #/float/assist（主 preload） */
export function createDouyinPanel(host: BrowserWindow, prefs: PanelPrefs, notify: () => void): DouyinPanel {
  const win = new BrowserWindow({
    parent: host,
    width: WIDTH,
    height: 600,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    title: '抖音助手',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true },
  })
  let disposed = false
  let dragOrigin: { x: number; y: number } | undefined

  /** 贴靠位置：优先贴在窗口右侧外面；所在屏幕放不下时贴在窗口内右边缘 */
  function dockedRect(): Rectangle & { outside: boolean } {
    const outer = host.getBounds()
    const content = host.getContentBounds()
    const area = screen.getDisplayMatching(outer).workArea
    const right = content.x + content.width
    // Windows 的外框含不可见的缩放边，按内容区右缘贴靠才不留缝
    const x = right + (process.platform === 'win32' ? 1 : 0)
    if (!host.isFullScreen() && x + WIDTH <= area.x + area.width) {
      return { x, y: outer.y, width: WIDTH, height: content.y + content.height - outer.y, outside: true }
    }
    return { x: right - WIDTH, y: content.y, width: WIDTH, height: content.height, outside: false }
  }

  function floatingRect(): Rectangle {
    const base = prefs.floating ?? (() => { const d = dockedRect(); return { x: d.x, y: d.y, height: d.height } })()
    const rect = { x: base.x, y: base.y, width: WIDTH, height: base.height }
    return clampInto(rect, screen.getDisplayMatching(rect).workArea)
  }

  function targetRect(): Rectangle {
    if (prefs.docked) {
      const d = dockedRect()
      if (!prefs.collapsed) return d
      const x = d.outside ? d.x + BUBBLE_INSET : d.x + d.width - BUBBLE - BUBBLE_INSET
      return { x, y: d.y + 72, width: BUBBLE, height: BUBBLE }
    }
    const f = floatingRect()
    return prefs.collapsed ? { x: f.x + f.width - BUBBLE, y: f.y, width: BUBBLE, height: BUBBLE } : f
  }

  function layout() {
    if (disposed || win.isDestroyed() || host.isDestroyed()) return
    win.setBounds(targetRect())
  }

  const followHost = () => { if (prefs.docked) layout() }
  const syncVisible = () => {
    if (disposed || win.isDestroyed()) return
    if (host.isVisible() && !host.isMinimized()) { layout(); win.showInactive() } else win.hide()
  }
  const listeners: [string, () => void][] = [
    ...['move', 'resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].map((ev) => [ev, followHost] as [string, () => void]),
    ...['show', 'hide', 'minimize', 'restore'].map((ev) => [ev, syncVisible] as [string, () => void]),
  ]
  for (const [ev, fn] of listeners) host.on(ev as any, fn)

  // 没有关闭按钮；Alt+F4 等系统关闭只收起成小圆点，面板随抖音窗口一起关闭
  let hostClosing = false
  host.once('close', () => { hostClosing = true })
  win.on('close', (event) => {
    if (disposed || hostClosing || host.isDestroyed()) return
    event.preventDefault()
    panel.setCollapsed(true)
  })
  win.webContents.setWindowOpenHandler(({ url }) => (shell.openExternal(url), { action: 'deny' }))
  win.once('ready-to-show', syncVisible)
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}#/float/assist`)
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: '/float/assist' })

  const panel: DouyinPanel = {
    window: win,
    state: () => ({ open: true, docked: prefs.docked, collapsed: prefs.collapsed }),
    dock() {
      prefs.docked = true
      layout()
      notify()
    },
    setCollapsed(collapsed) {
      if (!collapsed && !prefs.docked) {
        // 从小圆点展开：保持右上角位置不动
        const b = win.getBounds()
        prefs.floating = { x: b.x + b.width - WIDTH, y: b.y, height: prefs.floating?.height ?? dockedRect().height }
      }
      prefs.collapsed = collapsed
      layout()
      if (!collapsed) win.focus()
      notify()
    },
    /** 拖动开始即脱离贴靠，之后按起点偏移移动 */
    dragStart() {
      const b = win.getBounds()
      dragOrigin = { x: b.x, y: b.y }
      if (prefs.docked) {
        prefs.docked = false
        notify()
      }
      if (!prefs.collapsed) prefs.floating = { x: b.x, y: b.y, height: b.height }
      else if (!prefs.floating) prefs.floating = { x: b.x + BUBBLE - WIDTH, y: b.y, height: dockedRect().height }
    },
    drag(dx, dy) {
      if (!dragOrigin || win.isDestroyed()) return
      const x = Math.round(dragOrigin.x + dx)
      const y = Math.round(dragOrigin.y + dy)
      win.setPosition(x, y)
      const height = prefs.floating?.height ?? dockedRect().height
      prefs.floating = prefs.collapsed ? { x: x + BUBBLE - WIDTH, y, height } : { x, y, height }
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (!host.isDestroyed()) for (const [ev, fn] of listeners) host.removeListener(ev as any, fn)
      if (!win.isDestroyed()) win.destroy()
    },
  }
  return panel
}

/** 面板 IPC：贴回、收起 / 展开、拖动、读取状态；面板与主窗口的获客页共用 */
export function registerDouyinPanelIpc(current: () => DouyinPanel | undefined, state: () => PanelState) {
  ipcMain.handle('douyin-panel:state', () => state())
  ipcMain.handle('douyin-panel:dock', () => current()?.dock())
  ipcMain.handle('douyin-panel:collapse', (_event, collapsed: boolean) => current()?.setCollapsed(Boolean(collapsed)))
  ipcMain.on('douyin-panel:drag-start', (event) => {
    const panel = current()
    if (panel && event.sender === panel.window.webContents) panel.dragStart()
  })
  ipcMain.on('douyin-panel:drag', (event, dx: number, dy: number) => {
    const panel = current()
    if (panel && event.sender === panel.window.webContents && Number.isFinite(dx) && Number.isFinite(dy)) panel.drag(dx, dy)
  })
  return () => {
    for (const ch of ['douyin-panel:state', 'douyin-panel:dock', 'douyin-panel:collapse']) ipcMain.removeHandler(ch)
    ipcMain.removeAllListeners('douyin-panel:drag-start')
    ipcMain.removeAllListeners('douyin-panel:drag')
  }
}
