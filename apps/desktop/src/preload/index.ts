import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { authApi } from './auth'

export interface Settings {
  imageMode: 'local' | 'cloud'
  comfyUrl: string
  cloudUrl: string
  /** 高级 Agent 模式（DeepSeek Harness），重启后生效 */
  advancedAgent: boolean
  /** 外观主题：system 跟随系统（浅色→晨雾，深色→夜幕） */
  theme: 'system' | 'mist' | 'dawn' | 'mint' | 'night' | 'graphite'
  /** 减少透明度（关闭毛玻璃模糊） */
  reduceTransparency: boolean
  /** 原生毛玻璃（Win11 acrylic / macOS vibrancy） */
  nativeGlass: boolean
}

/** 原生毛玻璃能力：supported=false 时界面回退到 CSS 绘制的背景色块 */
export interface WindowMaterialInfo {
  supported: boolean
  /** 当前是否正在使用原生材质（设置开启 + 系统支持 + 非石墨主题） */
  active: boolean
  kind: 'acrylic' | 'vibrancy' | 'none'
  reason?: string
}

export interface WindowState {
  focused: boolean
  maximized: boolean
  platform: string
}

/** Agent 内核状态：默认直连；高级模式且已安装组件时用 dsh，出错自动降级（compat） */
export interface AgentStatusInfo {
  adapter: string
  mode: 'native' | 'compat'
  reason?: string
  message?: string
  /** 设置里是否开启了高级模式 */
  advancedAgent: boolean
  /** dsh 组件是否已安装 */
  dshInstalled: boolean
}

export interface Asset {
  path: string
  name: string
  kind: 'image' | 'video'
  size: number
  mtime: number
  meta?: { prompt?: string; negative?: string; seed?: number; width?: number; height?: number; [k: string]: unknown }
}

const api = {
  auth: authApi,
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    /** 查询 / 应用原生毛玻璃（主题或开关变化后调用） */
    material: (): Promise<WindowMaterialInfo> => ipcRenderer.invoke('win:material'),
    /** 窗口状态：是否聚焦（红绿灯失焦变灰）、是否最大化 / 全屏 */
    state: (): Promise<WindowState> => ipcRenderer.invoke('win:state'),
    onState(cb: (s: WindowState) => void) {
      const l = (_: unknown, s: WindowState) => cb(s)
      ipcRenderer.on('win:state', l)
      return () => { ipcRenderer.removeListener('win:state', l) }
    },
    /** 重启应用（原生材质个别情况下需重启才能完全生效） */
    relaunch: () => ipcRenderer.invoke('win:relaunch'),
  },
  tools: {
    list: () => ipcRenderer.invoke('tools:list'),
    invoke: (name: string, input: unknown) => ipcRenderer.invoke('tools:invoke', name, input),
  },
  agent: {
    chat(messages: unknown[], onEvent: (e: any) => void) {
      const id = Math.random().toString(36).slice(2)
      const ch = `agent:event:${id}`
      const listener = (_: unknown, ev: any) => {
        onEvent(ev)
        if (ev.type === 'done') ipcRenderer.removeListener(ch, listener)
      }
      ipcRenderer.on(ch, listener)
      return ipcRenderer.invoke('agent:chat', id, messages)
    },
  },
  agentStatus: {
    get: (): Promise<AgentStatusInfo> => ipcRenderer.invoke('agent:status'),
    onChange(cb: (s: AgentStatusInfo) => void) {
      const l = (_: unknown, s: AgentStatusInfo) => cb(s)
      ipcRenderer.on('agent:status', l)
      return () => { ipcRenderer.removeListener('agent:status', l) }
    },
    /** 下载并安装高级模式组件（预留接口，当前返回未开放） */
    installDsh: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('agent:installDsh'),
  },
  update: {
    status: () => ipcRenderer.invoke('update:status'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    onStatus(cb: (s: any) => void) {
      const l = (_: unknown, s: any) => cb(s)
      ipcRenderer.on('update:status', l)
      return () => ipcRenderer.removeListener('update:status', l)
    },
  },
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
    set: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:set', patch),
    testComfy: (url?: string): Promise<{ ok: boolean; device?: string; vramTotal?: number; version?: string; error?: string }> =>
      ipcRenderer.invoke('settings:testComfy', url),
    testCloud: (url?: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('settings:testCloud', url),
  },
  assets: {
    list: (opts?: { kind?: 'image' | 'video'; limit?: number }): Promise<Asset[]> => ipcRenderer.invoke('assets:list', opts),
    reveal: (path: string) => ipcRenderer.invoke('assets:reveal', path),
    copy: (path: string): Promise<{ image: boolean }> => ipcRenderer.invoke('assets:copy', path),
    /** 本地素材 → toolbox-asset:// 地址（主进程会校验路径位于素材库内） */
    url: (path: string) => (/^(data|blob|https?):/.test(path) ? path : `toolbox-asset://local/${encodeURIComponent(path)}`),
  },
  files: {
    /** 系统文件选择框；kind: video | audio | subtitle | image | doc */
    open: (o: { kind?: 'video' | 'audio' | 'subtitle' | 'image' | 'doc'; multiple?: boolean; title?: string } = {}): Promise<string[]> =>
      ipcRenderer.invoke('files:open', o),
    pickDir: (): Promise<string | null> => ipcRenderer.invoke('files:pickDir'),
    /** 拖拽进来的 File → 本地绝对路径（Electron 32+ 已移除 File.path） */
    pathOf: (f: File) => webUtils.getPathForFile(f),
    showInFolder: (p: string) => ipcRenderer.invoke('files:showInFolder', p),
    openPath: (p: string) => ipcRenderer.invoke('files:openPath', p),
    /** 本地文件 → 可在 <img>/<video> 中使用的 toolbox-media:// 地址 */
    mediaUrl: (p: string) => `toolbox-media://local/?path=${encodeURIComponent(p)}`,
  },
  onProgress(cb: (p: { taskId: string; value: number; note?: string }) => void) {
    const l = (_: unknown, p: any) => cb(p)
    ipcRenderer.on('task:progress', l)
    return () => {
      ipcRenderer.removeListener('task:progress', l)
    }
  },
}

contextBridge.exposeInMainWorld('toolbox', api)
export type ToolboxApi = typeof api
