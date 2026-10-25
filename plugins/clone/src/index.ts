import { definePlugin, defineTool, quoteCalls } from '@toolbox/plugin-sdk'
import { expectedCalls, expectedImages, readClone, visionRoute, type ReadInput, type ReadResult } from './read'

export * from './formats'
export * from './schema'
export * from './prompts'
export * from './types'
export * from './evidence'
export * from './quota'
export * from './report'
export * from './read'

/** 插件 setup 时记住的设置（requiresApproval / estimate 拿不到 ctx，用它判断读图走云端还是自用 Key） */
let settingsRef: Record<string, any> = {}

const depthOf = (i: Partial<ReadInput> | undefined) => (i?.depth === 'quick' ? 'quick' : 'full')

export const cloneReadNote = (route: 'cloud' | 'own' | 'local', depth: 'quick' | 'full') =>
  route === 'own'
    ? '本机直连 · 不扣积分'
    : `预计约 ${expectedImages(depth)} 张图 × 1024 token + 文本，云端读图按 token 扣积分`

export default definePlugin({
  id: 'clone',
  name: '爆款复刻',
  version: '0.1.0',
  setup(ctx) {
    settingsRef = ctx.settings ?? {}
  },
  tools: [
    defineTool<ReadInput, ReadResult>({
      name: 'clone.read',
      description:
        '读片 · 拆片报告：基于 analyze.video 的取证产物（structure.json、拼图），用「拆片 · 读图」模型多轮看图读解——粗读判格式与钩子、分段细读事件、读画面文字、对照证据核对结论、给出可迁移的复刻要点。输出 analysis.json、timeline.json 与 拆片报告.md。先跑 analyze.video 拿 taskId',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'analyze.video 返回的 taskId' },
          structurePath: { type: 'string', description: '或 structure.json 的本机路径（不传 taskId 时用）' },
          depth: { type: 'string', enum: ['quick', 'full'], description: 'quick = 粗读 + 核对 + 迁移（约 2 次读图）；full（默认）= 粗读 → 细读 → 读字 → 核对 → 迁移（约 7 次读图）' },
          force: { type: 'boolean', description: '忽略缓存重新读' },
        },
      },
      // 歧义决定：只有走官方云端（扣积分）时才审批；自用 Key 直连不扣积分不打断
      requiresApproval: () => visionRoute(settingsRef) === 'cloud',
      estimate: (i, route) => {
        const depth = depthOf(i)
        const r = route
        return quoteCalls('clone.read', r, expectedCalls(depth), cloneReadNote(r, depth))
      },
      run: (i, ctx) => readClone(i, ctx),
    }),
  ],
})
