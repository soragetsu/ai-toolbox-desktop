import { readFileSync } from 'node:fs'
import { definePlugin, defineTool, quoteCalls } from '@toolbox/plugin-sdk'
import { expectedCalls, expectedImages, readClone, visionRoute, type ReadInput, type ReadResult } from './read'
import { runTemplate, type TemplateInput, type TemplateResult } from './template-tool'
import { FORMAT_IDS } from './formats'
import { scriptEstimate, writeScript, type ScriptInput, type ScriptResult } from './script'
import { synthesizeVoice, voiceEstimate, type VoiceInput, type VoiceResult } from './voice'
import { assetsEstimate, generateAssets, type AssetsInput, type AssetsResult } from './assets'
import { buildClone, buildEstimate, type BuildInput, type BuildResult } from './build'
import { matrixEstimate, runMatrix, type MatrixInput, type MatrixResult } from './matrix'
import { addReviewComment, applyReviewRevision, readReview, reviewEstimate, type CommentInput, type ReviewComment, type ReviewResult } from './review'

export * from './formats'
export * from './schema'
export * from './prompts'
export * from './types'
export * from './evidence'
export * from './quota'
export * from './report'
export * from './read'
export * from './template'
export * from './resolve'
export * from './generate'
export * from './template-tool'
export * from './script'
export * from './voice'
export * from './assets'
export * from './build'
export * from './derived'
export * from './matrix'
export * from './review'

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
    defineTool<TemplateInput, TemplateResult>({
      name: 'clone.template',
      description:
        '复刻模板：把 clone.read 的读片结果（analysis.json / timeline.json + structure.json）转成 template.json——槽位（每段改写字数）、语义标记（新文案里用 {标记名} 放到同一个意思的词上）、挂在标记上的事件（大字 / 贴纸 / 榜单 / 音效…）。目标时间以后由新配音的逐字时间决定，参考片秒数只作证据。已有 template.json（老板可能手改过）时只校验并沿用，force 才重新生成。本机执行，不调模型。还没读片时可只给 format 出格式库默认模板',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'analyze.video / clone.read 用的 taskId' },
          dir: { type: 'string', description: '或任务目录的本机路径（不传 taskId 时用）' },
          format: { type: 'string', enum: FORMAT_IDS, description: '覆盖读片判断的格式；不给 taskId 时按这个格式出默认模板' },
          force: { type: 'boolean', description: '忽略已有 template.json 重新生成（旧的备份为 template.bak.json）' },
        },
      },
      run: (i, ctx) => runTemplate(i, ctx),
    }),
    defineTool<ScriptInput, ScriptResult>({
      name: 'clone.script',
      description: '复刻改写：按 template.json 逐槽生成老板产品的口播，遵守槽位字数与语气，保留 analysis.hook.mechanism 和全部必放语义标记。只使用 product.facts，资料外数字会被拒绝；每槽校验失败自动重试一次。输出 script.json，供 clone.voice 使用',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'C1/C2 的 taskId；默认读该目录 template.json / analysis.json' },
          project: { type: 'string', description: '项目 id（无 taskId 时必填）' },
          template: { type: 'object', description: 'template.json 路径、JSON 文本或对象' },
          analysis: { type: 'object', description: '可选 analysis.json 路径或对象，用于保留钩子机制' },
          product: { type: 'object', description: '{name,facts:[真实卖点/参数],audience?,tone?,extra?}；facts 至少一条', required: ['name', 'facts'] },
        },
        required: ['product'],
      },
      requiresApproval: () => true,
      estimate: scriptEstimate,
      run: (i, ctx) => writeScript(i, ctx),
    }),
    defineTool<VoiceInput, VoiceResult>({
      name: 'clone.voice',
      description: '复刻配音与目标时间线：按槽用 editor 的火山 / OpenAI 兼容 TTS 合成，优先取 TTS 字级时间；没有时 ASR 回测，最后按字数插值并标 approx。用 C1 对齐器把词时间映射回脚本，解析模板标记为整数帧。输出 voice.json、voice.mp3、target-timeline.json',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string' }, template: { type: 'object', description: 'template.json 路径或对象' }, script: { type: 'object', description: 'clone.script 的 script.json 路径或对象' },
          voice: { type: 'string', description: '音色 ID，默认剪辑语音设置' }, speed: { type: 'number', description: '语速 0.5–2' }, voiceId: { type: 'string', description: '可选变体内容键，用于隔离配音目录' },
        },
        required: ['project', 'template', 'script'],
      },
      requiresApproval: true,
      estimate: voiceEstimate,
      run: (i, ctx) => synthesizeVoice(i, ctx),
    }),
    defineTool<AssetsInput, AssetsResult>({
      name: 'clone.assets',
      description: '复刻素材依赖图：主图（人像 / 产品）→ 派生 A-roll / B-roll，深度最多 2。复用现有 grsai image/video 通道；每个素材按提示词 + 参数 + 上游哈希缓存，同参数不重复生成。输出 assets.json',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string' },
          main: { type: 'object', description: '{prompt,path?,params?}；给 path 则不生成主图' },
          broll: { type: 'array', items: { type: 'object', description: '{id,kind:image|video,prompt,path?,params?}' } },
          aroll: { type: 'array', items: { type: 'object', description: '可选 A-roll，结构与 broll 相同' } },
        },
        required: ['project', 'main'],
      },
      requiresApproval: true,
      estimate: assetsEstimate,
      run: (i, ctx) => generateAssets(i, ctx),
    }),
    defineTool<BuildInput, BuildResult>({
      name: 'clone.build',
      description: '复刻出片：读取 clone.voice 的目标时间线，按槽拼接主视觉并混配音 / BGM，render-kit 渲动画层并 overlay 成片。传 from=既有 build.json 可显式派生：仅复用父构建 done 步骤且哈希一致的产物；模板局部变化只重渲受影响槽位。文案变化必须先跑 clone.voice 并显式传新 voice',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string' }, from: { type: 'string', description: '可选：父构建 build.json；缺省输入、参数和素材从父构建继承' }, template: { type: 'object' }, script: { type: 'object' }, voice: { type: 'object', description: 'voice.json 路径或对象' }, assets: { type: 'object', description: 'assets.json 路径或对象' },
          base: { type: 'string', description: '不用 assets 时的主视觉视频 / 图片' }, clips: { type: 'array', items: { type: 'string' }, description: '或按槽循环使用的视觉素材' }, bgm: { type: 'string' }, buildId: { type: 'string' },
          width: { type: 'number' }, height: { type: 'number' }, fit: { type: 'string', enum: ['crop', 'pad', 'blur'] }, codec: { type: 'string', enum: ['qtrle', 'vp9'] }, concurrency: { type: 'number' }, keepFrames: { type: 'boolean' }, render: { type: 'boolean', description: 'false 只出主轨（调试用），默认 true' },
        },
        required: ['project'],
      },
      estimate: buildEstimate,
      run: (i, ctx) => buildClone(i, ctx),
    }),
    defineTool<MatrixInput, MatrixResult>({
      name: 'clone.matrix',
      description: '变体矩阵：主体 × 产品 × 钩子 × 语言 × 比例，从既有构建派生。产品 / 钩子 / 语言每个内容键只改写 + 配音 + 对齐一次；比例只换画布，不重跑生成。执行前 estimate 汇总全部唯一付费步骤，一次审批后顺序出片',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: '父构建 build.json' },
          subjects: { type: 'array', items: { type: 'object', description: '{id,assets?|assetsInput?|base?|clips?}' } },
          products: { type: 'array', items: { type: 'object', description: '{id,product:{name,facts,...}}' } },
          hooks: { type: 'array', items: { type: 'object', description: '{id,text?,slot?}；text 为含必要标记的完整槽位文案' } },
          languages: { type: 'array', items: { type: 'object', description: '{id,language}；每种语言重新改写、配音、对齐' } },
          ratios: { type: 'array', items: { type: 'object', description: '{id,width,height}；只换画布，不重新生成内容' } },
          matrixId: { type: 'string' }, execute: { type: 'boolean', description: 'false 只展开和报价，默认 true' },
        },
        required: ['from'],
      },
      requiresApproval: (i) => i.execute !== false,
      estimate: (i, route) => {
        const parent = readBuildRecordSync(i.from)
        const script = JSON.parse(readFileSync(parent.snapshots.script, 'utf8'))
        return matrixEstimate(i, parent, script, route)
      },
      run: (i, ctx) => runMatrix(i, ctx),
    }),
    defineTool<{ build: string }, ReviewResult>({
      name: 'clone.review',
      description: '打开复刻审阅：读取构建、逐词目标时间线、评论和修订历史，本机操作',
      parameters: { type: 'object', properties: { build: { type: 'string', description: 'build.json 路径' } }, required: ['build'] },
      estimate: reviewEstimate,
      run: (i) => readReview(i.build),
    }),
    defineTool<CommentInput, ReviewComment>({
      name: 'clone.comment',
      description: '在成片某一时刻留评论，并转成明确修订指令：修改事件文字，或在某个词上新增 / 更新大字。保存到父构建 review.json',
      parameters: { type: 'object', properties: { build: { type: 'string' }, atMs: { type: 'number' }, text: { type: 'string' }, value: { type: 'string', description: '修订后的文字，缺省同 text' }, eventId: { type: 'string' }, slot: { type: 'string' }, unit: { type: 'number' } }, required: ['build', 'atMs', 'text'] },
      estimate: reviewEstimate,
      run: (i) => addReviewComment(i),
    }),
    defineTool<{ build: string; commentId: string }, BuildResult>({
      name: 'clone.revise',
      description: '应用一条未处理评论：把指令写到模板对应事件 / 词锚，保留修订历史，并从父构建派生新构建，只增量重渲受影响段',
      parameters: { type: 'object', properties: { build: { type: 'string' }, commentId: { type: 'string' } }, required: ['build', 'commentId'] },
      estimate: reviewEstimate,
      run: (i, ctx) => applyReviewRevision(i, ctx),
    }),
  ],
})

function readBuildRecordSync(path: string) {
  const record = JSON.parse(readFileSync(path, 'utf8'))
  if (record.kind !== 'clone.build') throw new Error('from 不是有效的构建记录')
  return record as import('./build').BuildRecord
}
