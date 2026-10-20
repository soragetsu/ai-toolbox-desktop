import { contextBridge, ipcRenderer, webUtils } from 'electron'

const api = {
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
    return () => ipcRenderer.removeListener('task:progress', l)
  },
}

contextBridge.exposeInMainWorld('toolbox', api)
export type ToolboxApi = typeof api
