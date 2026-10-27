import { ipcMain, app, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { UserSettings } from './settings'
import { isAppUrl } from './app-origin'
import { CustomLayerSwitch, CREATIVE_CUSTOM_LAYER_KEY } from './custom-layer-switch'

/**
 * 自定义动效层总闸（settings['creative.customLayer']，三态；未设置时开发 / 测试开、打包版关）。
 * 与命令行能力开关（creative-shell.ts）同一套：值只在主进程；settings:set 不接受；
 * 只能经本文件的专用 IPC 改，并且只认主窗口主框架 + 应用 origin；模型 / 工具 / 插件只能读（render-kit 的 setCustomLayerGate 查询函数）。
 */
export const customLayerSwitch = new CustomLayerSwitch(() => app.isPackaged)

export const customLayerGate = () => customLayerSwitch.enabled()

export function initCreativeCustomLayer(settings: UserSettings) {
  customLayerSwitch.init(settings[CREATIVE_CUSTOM_LAYER_KEY])
}

function fromMainWindow(e: IpcMainInvokeEvent, win: () => BrowserWindow | undefined) {
  const w = win()
  return Boolean(w && !w.isDestroyed() && e.sender === w.webContents && e.senderFrame === w.webContents.mainFrame && isAppUrl(e.senderFrame?.url ?? ''))
}

export function registerCreativeCustomLayerIpc(o: { win: () => BrowserWindow | undefined; save: (patch: Partial<UserSettings>) => void }) {
  const state = () => ({ enabled: customLayerSwitch.enabled(), isDefault: customLayerSwitch.isDefault(), packaged: app.isPackaged })
  ipcMain.handle('creative:getCustomLayer', () => state())
  ipcMain.handle('creative:setCustomLayer', (e, on: unknown) => {
    if (!fromMainWindow(e, o.win)) throw new Error('只能在主窗口的设置页里切换自定义动效层')
    if (typeof on !== 'boolean') throw new Error('参数必须是 true / false')
    customLayerSwitch.set(on)
    o.save({ [CREATIVE_CUSTOM_LAYER_KEY]: on })
    const w = o.win()
    if (w && !w.isDestroyed()) w.webContents.send('creative:customLayer', state())
    return state()
  })
}
