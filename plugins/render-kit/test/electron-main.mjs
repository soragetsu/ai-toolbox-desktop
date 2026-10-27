// Electron 主进程入口（测试 / 基准用）：注册 tsx 后直接跑 TS 写的渲染任务
import { register } from 'tsx/esm/api'

register()
const job = JSON.parse(process.env.RK_JOB ?? '{}')
await import(job.script === 'custom' ? './custom-electron-job.ts' : './electron-job.ts')
