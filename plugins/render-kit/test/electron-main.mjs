// Electron 主进程入口（测试 / 基准用）：注册 tsx 后直接跑 TS 写的渲染任务
import { protocol } from 'electron'
import { register } from 'tsx/esm/api'

// 自定义协议须在 ready 前同步注册（与 src/custom-protocol.ts 的 RK_SCHEME_PRIVILEGES 一致，custom-electron-job.ts 里会核对）
protocol.registerSchemesAsPrivileged([{ scheme: 'rk-layer', privileges: { standard: true, secure: true, bypassCSP: false, supportFetchAPI: false, corsEnabled: false, stream: false, allowServiceWorkers: false, codeCache: false } }])
register()
const job = JSON.parse(process.env.RK_JOB ?? '{}')
await import(job.script === 'custom' ? './custom-electron-job.ts' : './electron-job.ts')
