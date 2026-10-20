import { contextBridge, ipcRenderer } from 'electron'
import { authApi } from './auth'

export interface Settings {
  imageMode: 'local' | 'cloud'
  comfyUrl: string
  cloudUrl: string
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
