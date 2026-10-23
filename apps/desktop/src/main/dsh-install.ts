import { app, ipcMain, net, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { DSH_VERSION, installDshRuntime, type DshInstallProgress, type DshInstallResult } from '@toolbox/agent'

/**
 * 高级模式组件（DeepSeek Harness 运行时）按需下载：IPC `agent:installDsh`，进度推送 `agent:installDshProgress`。
 * 清单地址：TOOLBOX_DSH_MANIFEST_URL，默认 `<云端地址>/downloads/dsh/manifest.json`
 * （由 `pnpm --filter @toolbox/agent dsh:pack` 生成后上传 CDN / 云端静态目录）。
 * 装到 `<userData>/components/dsh`，dshRuntimeDirs() 第一个候选目录，重启后生效。
 */
export function registerDshInstallIpc(getWin: () => BrowserWindow | undefined, cloudUrl: () => string) {
  let running: Promise<DshInstallResult> | undefined
  ipcMain.handle('agent:installDsh', () => {
    running ??= installDshRuntime({
      manifestUrl: process.env.TOOLBOX_DSH_MANIFEST_URL || `${cloudUrl().replace(/\/+$/, '')}/downloads/dsh/manifest.json`,
      destDir: join(app.getPath('userData'), 'components', 'dsh'),
      expectedVersion: DSH_VERSION,
      fetch: net.fetch as unknown as typeof fetch,
      onProgress: (p: DshInstallProgress) => getWin()?.webContents.send('agent:installDshProgress', p),
    }).finally(() => {
      running = undefined
    })
    return running
  })
}
