import { contextBridge, ipcRenderer } from 'electron'
import { authApi } from './auth'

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
  onProgress(cb: (p: { taskId: string; value: number; note?: string }) => void) {
    const l = (_: unknown, p: any) => cb(p)
    ipcRenderer.on('task:progress', l)
    return () => ipcRenderer.removeListener('task:progress', l)
  },
}

contextBridge.exposeInMainWorld('toolbox', api)
export type ToolboxApi = typeof api
