import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { CREATIVE_SHELL_KEY, SHELL_CHOICES, ShellAccess, type ShellChoice } from '@toolbox/office'
import type { UserSettings } from './settings'
import { isAppUrl } from './app-origin'

/**
 * 命令行能力总开关（settings['creative.shell']，默认关闭）与按任务临时开启（docs/DSH.md「命令行能力默认关闭」）。
 *
 * - 开关值只存在主进程这里（启动时从 settings.json 读一次），不读 ctx.settings（插件能改那个对象）；
 * - settings:set 不接受这个字段（sanitizePatch 白名单里没有），只能经本文件的专用 IPC 改，
 *   并且只认主窗口主框架发来的调用（抖音窗口 / 动画层离屏窗口 / iframe 都不行）；
 * - 模型 / 工具 / handoff / 插件都拿不到 setGlobal：ShellAccess 只读 global()。
 */
let enabled = false
let access: ShellAccess | undefined
let syncHook: (() => void) | undefined

export const shellGlobal = () => enabled

/** 启动时调用：读出保存的开关（只认严格的 true） */
export function initCreativeShell(settings: UserSettings) {
  enabled = settings[CREATIVE_SHELL_KEY] === true
}

/** 办公室初始化时把 ShellAccess 和「同步 dsh 会话」的钩子交给这里 */
export function bindShellAccess(a: ShellAccess, sync: () => void) {
  access = a
  syncHook = sync
}

export const shellAccess = () => access

function fromMainWindow(e: IpcMainInvokeEvent, win: () => BrowserWindow | undefined) {
  const w = win()
  return Boolean(w && !w.isDestroyed() && e.sender === w.webContents && e.senderFrame === w.webContents.mainFrame && isAppUrl(e.senderFrame?.url ?? ''))
}

export function registerCreativeShellIpc(o: { win: () => BrowserWindow | undefined; save: (patch: Partial<UserSettings>) => void }) {
  const setGlobal = (on: boolean) => {
    if (enabled === on) return
    enabled = on
    o.save({ [CREATIVE_SHELL_KEY]: on })
    // 提示卡按「一直开启」收起，dsh 会话更新（patch 变化，空闲时重启生效）
    if (access) access.globalChanged()
    else syncHook?.()
    const w = o.win()
    if (w && !w.isDestroyed()) w.webContents.send('creative:shell', { enabled })
  }
  ipcMain.handle('creative:getShell', () => ({ enabled }))
  ipcMain.handle('creative:setShell', (e, on: unknown) => {
    if (!fromMainWindow(e, o.win)) throw new Error('只能在主窗口的设置页里切换命令行能力')
    if (typeof on !== 'boolean') throw new Error('参数必须是 true / false')
    setGlobal(on)
    return { enabled }
  })
  // 任务里「需要开启命令行能力」提示卡的三个按钮
  ipcMain.handle('office:shellAccess', (e, taskId: unknown, choice: unknown) => {
    if (!fromMainWindow(e, o.win)) throw new Error('只能在主窗口里处理这张提示卡')
    if (typeof taskId !== 'string' || !taskId) throw new Error('缺少任务 id')
    if (!SHELL_CHOICES.includes(choice as ShellChoice)) throw new Error(`未知的选择：${String(choice)}`)
    if (!access) throw new Error('办公室还没初始化')
    // 任务已结束 / 不存在（过期的提示卡）：什么都不改，也不开总开关
    if (!access.resolve(taskId, choice as ShellChoice)) return { ok: false as const, error: 'not_found' }
    if (choice === 'always') setGlobal(true)
    return { ok: true as const }
  })
}
