import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { UserSettings } from './settings'
import { isAppUrl } from './app-origin'

/**
 * 完全权限模式（settings['creative.fullAccess']，默认关闭）：跳过办公室的全部审批 ——
 * 扣积分类、对外发送类（抖音 / 客服回复 / 取片）、命令行类都不再弹卡，工具直接执行。
 *
 * 与命令行能力（creative-shell.ts）、自定义动效层（creative-custom-layer.ts）同一套做法：
 * - 值只在主进程（启动时从 settings.json 读一次），不读 ctx.settings（插件能改那个对象）；
 * - settings:set 不接受这个字段（sanitizePatch 白名单里没有），只能经本文件的专用 IPC 改；
 * - 只认主窗口主框架 + 应用 origin 发来的调用（抖音窗口 / 动画层离屏窗口 / iframe 都不行）；
 * - 模型 / 工具 / 插件只能读（fullAccessOn）。
 *
 * 风险：开启后 AI 写的命令不经确认就会执行，对外发送也不会再问一次。默认关闭，面向客户的版本不要开。
 */
export const CREATIVE_FULL_ACCESS_KEY = 'creative.fullAccess' as const

let enabled = false

export const fullAccessOn = () => enabled

/** 启动时调用：只认严格的 true */
export function initCreativeFullAccess(settings: UserSettings) {
  enabled = settings[CREATIVE_FULL_ACCESS_KEY] === true
}

function fromMainWindow(e: IpcMainInvokeEvent, win: () => BrowserWindow | undefined) {
  const w = win()
  return Boolean(w && !w.isDestroyed() && e.sender === w.webContents && e.senderFrame === w.webContents.mainFrame && isAppUrl(e.senderFrame?.url ?? ''))
}

export function registerCreativeFullAccessIpc(o: { win: () => BrowserWindow | undefined; save: (patch: Partial<UserSettings>) => void }) {
  const state = () => ({ enabled })
  ipcMain.handle('creative:getFullAccess', () => state())
  ipcMain.handle('creative:setFullAccess', (e, on: unknown) => {
    if (!fromMainWindow(e, o.win)) throw new Error('只能在主窗口的设置页里切换完全权限模式')
    if (typeof on !== 'boolean') throw new Error('参数必须是 true / false')
    enabled = on
    o.save({ [CREATIVE_FULL_ACCESS_KEY]: on })
    const w = o.win()
    if (w && !w.isDestroyed()) w.webContents.send('creative:fullAccess', state())
    return state()
  })
}
