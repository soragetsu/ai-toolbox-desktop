import { definePlugin, defineTool, quoteCalls, type ToolPlugin } from '@toolbox/plugin-sdk'
import { expectedCalls, expectedImages, readClone, visionRoute, type ReadInput, type ReadResult } from './read'
import { runTemplate, type TemplateInput, type TemplateResult } from './template-tool'
import { FORMAT_IDS } from './formats'
import { scriptEstimate, writeScript, type ScriptInput, type ScriptResult } from './script'
import { synthesizeVoice, voiceEstimate, type VoiceInput, type VoiceResult } from './voice'
import { assetsEstimate, generateAssets, type AssetsInput, type AssetsResult } from './assets'
import { buildClone, buildEstimate, type BuildInput, type BuildResult } from './build'
import { detectHypit } from './hypit/run'
import { runBuildViaHypit, type HypitToolInput, type HypitToolResult } from './hypit/tool'
import { runSelfCheck, type SelfCheckInput, type SelfCheckResult } from './selfcheck'

export * from './formats'
export * from './schema'
export * from './prompts'
export * from './types'
export * from './evidence'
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
export * from './guard'
export * from './hypit/svml'
export * from './hypit/run'
export * from './hypit/tool'
export * from './selfcheck'

/** 插件 setup 时记住的设置（requiresApproval / estimate 拿不到 ctx，用它判断读图走云端还是自用 Key） */
let settingsRef: Record<string, any> = {}
/** hypit 探测结果：只有探测到才注册 clone.buildViaHypit（未安装时不出现，避免模型乱调） */
let hypitReady = false

const depthOf = (i: Partial<ReadInput> | undefined) => (i?.depth === 'quick' ? 'quick' : 'full')

export const cloneReadNote = (route: 'cloud' | 'own' | 'local', depth: 'quick' | 'full') => {
  const { min, max } = expectedCalls(depth)
  const calls = `预计 ${min}–${max} 次模型调用，按最多 ${max} 次报价；证据不足、需分批补核对时，可能比单批核对多 1–2 次`
  return route === 'own'
    ? `本机直连 · ${calls}`
    : `${calls}；预计约 ${expectedImages(depth)} 张图 × 1024 token + 文本，云端读图按 token 扣积分`
}

export default definePlugin({
  id: 'clone',
  name: '爆款复刻',
  version: '0.1.0',
  setup(ctx) {
    settingsRef = ctx.settings ?? {}
    // 不阻塞启动：探测完成后 tools getter 即时生效
    void detectHypit().then((found) => { hypitReady = Boolean(found) }, () => { hypitReady = false })
  },
  get tools() {
    return hypitReady ? [...baseTools, buildViaHypitTool] : baseTools
  },
})

const buildViaHypitTool = defineTool<HypitToolInput, HypitToolResult>({
  name: 'clone.buildViaHypit',
  description: '复刻出片（hypit 路线）：在 <工作区>/hypit/ 写 hypit 项目（骨架 film.scaffold.svml / look.svs / runtime），用本机已安装的第三方开源组件 Hypit 本地渲染（无 provider、不花钱）：check → plan → build → get，日志在 <工作区>/hypit/build.log。组件编排由你照 hypit skill 写进 hypit/film.svml（有就原样用）；没写或没装 skill 时降级为规则动效版（原语关键帧：大字升起 / 字幕擦除 / 贴纸缩放，非组件编排）。不生成 motion，不用 typo:Stroke。失败或未安装返回 ok:false，请回退 clone.build（render-kit）',
  parameters: {
    type: 'object',
    properties: {
      taskId: { type: 'string', description: 'clone.template 用的 taskId：读该任务目录的 template.json' },
      dir: { type: 'string', description: '或任务目录的本机路径' },
      template: { type: 'object', description: 'template.json 路径或对象（优先于 taskId）' },
      timeline: { type: 'object', description: '可选 clone.voice 的 target-timeline.json（路径或对象）：用真实配音帧；不给按槽位估时' },
      script: { type: 'object', description: '可选 clone.script 的 script.json（路径或对象）：字幕用新文案；不给用参考片原文' },
      width: { type: 'number' }, height: { type: 'number' },
      workDir: { type: 'string', description: '写 hypit 项目的目录（默认任务工作区）' },
    },
  },
  requiresApproval: false,
  run: (i, ctx) => runBuildViaHypit(i, ctx),
})

const baseTools: ToolPlugin['tools'] = [
    defineTool<ReadInput, ReadResult>({
      name: 'clone.read',
      description:
        '读片 · 拆片报告：基于 analyze.video 的取证产物（structure.json、拼图），用「拆片 · 读图」模型多轮看图读解——粗读判格式与钩子、分段细读事件、读画面文字、对照证据核对结论、给出可迁移的复刻要点。输出 analysis.json、timeline.json 与 拆片报告.md。先跑 analyze.video 拿 taskId',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'analyze.video 返回的 taskId' },
          structurePath: { type: 'string', description: '或 structure.json 的本机路径（不传 taskId 时用）' },
          depth: { type: 'string', enum: ['quick', 'full'], description: `quick = 粗读 + 核对 + 迁移（预计 ${expectedCalls('quick').min}–${expectedCalls('quick').max} 次模型调用）；full（默认）= 粗读 → 细读 → 读字 → 核对 → 迁移（预计 ${expectedCalls('full').min}–${expectedCalls('full').max} 次模型调用）` },
          force: { type: 'boolean', description: '忽略缓存重新读' },
        },
      },
      // 歧义决定：只有走官方云端（扣积分）时才审批；自用 Key 直连不打断
      requiresApproval: () => visionRoute(settingsRef) === 'cloud',
      estimate: (i, route) => {
        const depth = depthOf(i)
        const r = route
        return quoteCalls('clone.read', r, expectedCalls(depth).max, cloneReadNote(r, depth))
      },
      run: (i, ctx) => readClone(i, ctx),
    }),
    defineTool<TemplateInput, TemplateResult>({
      name: 'clone.template',
      description:
        '复刻模板：把 clone.read 的读片结果（analysis.json / timeline.json + structure.json）转成 template.json——槽位（每段改写字数）、语义标记（新文案里用 {标记名} 放到同一个意思的词上）、挂在标记上的事件（大字 / 贴纸 / 榜单 / 音效…）。目标时间以后由新配音的逐字时间决定，参考片秒数只作证据。已有 template.json（老板可能手改过）时只校验并沿用，force 才重新生成。本机执行，不调模型。还没读片时可只给 format 出格式库默认模板。复刻必须基于完整读片：读片是快速粗读（depth: quick）或读不出任何事件时直接报错，请先 clone.read depth: full、force: true 重读',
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
      description: '复刻配音与目标时间线：按槽用 editor 的火山 / OpenAI 兼容 TTS 合成，优先取 TTS 字级时间；没有时 ASR 回测，最后按字数插值并标 approx。用 C1 对齐器把词时间映射回脚本，解析模板标记为整数帧。每槽配音按文字 + 音色 + 语速缓存，重跑只为变了的槽位付费；输出按内容哈希分目录（voice.json、voice.mp3、target-timeline.json），不覆盖旧的。template 传 clone.template 返回的 path（或只传 taskId），script 传 clone.script 返回的 path；内联模板会进警告，和参考片原文几乎一样的文案会被拒绝',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string' }, template: { type: 'object', description: 'clone.template 返回的 template.json 路径（推荐）或对象；不传则用 taskId 目录的 template.json' },
          taskId: { type: 'string', description: 'clone.template 用的 taskId：找模板与参考片原文' },
          script: { type: 'object', description: 'clone.script 返回的 script.json 路径（推荐）或对象' },
          userScript: { type: 'boolean', description: '只有老板明确给了自己的口播原文（或明确要沿用原片文案）时传 true；否则文案必须来自 clone.script' },
          voice: { type: 'string', description: '音色 ID，默认剪辑语音设置' }, speed: { type: 'number', description: '语速 0.5–2' },
        },
        required: ['project', 'script'],
      },
      requiresApproval: true,
      estimate: voiceEstimate,
      run: (i, ctx) => synthesizeVoice(i, ctx),
    }),
    defineTool<AssetsInput, AssetsResult>({
      name: 'clone.assets',
      description: '复刻素材依赖图：主图（人像 / 产品）→ 派生 A-roll / B-roll，深度最多 2。复用现有 grsai image/video 通道；每个素材按提示词 + 参数 + 上游哈希缓存，同参数不重复生成；提交成功即落盘回执，重跑按回执续取、不重复扣费，提交结果不明时不自动重提。输出 assets.json',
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
      description: '复刻出片：读取 clone.voice 的目标时间线，按槽拼接主视觉并混配音 / BGM，render-kit 渲动画层并 overlay 成片。没有素材时给 background（如 #ffffff）用纯色底出片（白底复刻）；动画层、构建记录与纯色底主轨一致，主轨来源按哈希记进构建记录。产物和输入快照（含配音音频副本）、素材哈希、参数、日志、步骤状态都写入 dataDir/clone/<项目>/builds/<id>/，旧构建不覆盖；模板校验提示、内联模板、同帧 / 1 帧事件都会进 warnings',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string' }, template: { type: 'object', description: 'clone.template 返回的 template.json 路径（推荐）或对象；不传则用 taskId 目录的 template.json' },
          taskId: { type: 'string', description: 'clone.template 用的 taskId：找模板与参考片原文' },
          events: { type: 'array', items: {}, description: '直接给动效事件（与模板 events 同形）。优先级：template 优先，events 追加在模板事件后且 id 不能重复；没有 template 时用 taskId 模板；两者都没有时从 script 槽位构造最小骨架并只使用 events' },
          script: { type: 'object', description: 'clone.script 返回的 script.json 路径（推荐）或对象' },
          userScript: { type: 'boolean', description: '只有老板明确给了自己的口播原文时传 true' },
          voice: { type: 'object', description: 'voice.json 路径或对象' }, assets: { type: 'object', description: 'assets.json 路径或对象' },
          base: { type: 'string', description: '不用 assets 时的主视觉视频 / 图片' }, clips: { type: 'array', items: { type: 'string' }, description: '或按槽循环使用的视觉素材' },
          background: { type: 'string', description: '纯色底，如 #ffffff / white / 0xFFFFFF；没有 assets / base / clips 时用它当主视觉，按画布、帧率和目标时长生成主轨（白底复刻用这个）' },
          bg: { type: 'object', description: '{color:"#ffffff"}，同 background 的对象写法；两个都给时以 background 为准' },
          bgm: { type: 'string' }, buildId: { type: 'string' },
          width: { type: 'number' }, height: { type: 'number' }, fit: { type: 'string', enum: ['crop', 'pad', 'blur'] }, codec: { type: 'string', enum: ['qtrle', 'vp9'] }, concurrency: { type: 'number' }, keepFrames: { type: 'boolean' }, render: { type: 'boolean', description: 'false 只出主轨（调试用），默认 true' },
          layer: { type: 'object', description: '动画层选项，原样传给 render.layer：{captions?: false|对象, params?: {事件id: 组件参数}, defaults?: {组件id: 默认参数}, progressBar?: boolean, extra?: [{id?, component, startFrame, endFrame, params?}], custom?: [{dir, at: 事件id | startFrame, endFrame?, z?, params?}]}。steps / breakdown / balance / points / chat / stat / quote / compare 这些整场组件的文字走这里（params 按模板事件 id）或模板事件自带的 params。自定义层（自己写的 HTML/JS 动画，目录在本任务工作区里，先 render.preview 预览）：模板事件 component 为 custom / motion / overlay-ui 时用 params[事件id].dir 指向目录，或用 custom 直接加；会快照进构建目录' },
        },
        required: ['project', 'script', 'voice'],
      },
      estimate: buildEstimate,
      run: (i, ctx) => buildClone(i, ctx),
    }),
    defineTool<SelfCheckInput, SelfCheckResult>({
      name: 'clone.selfCheck',
      description: '出片自检（本机、不花钱）：成片出来后调用。检查 ① 时长与目标偏差 ≤10% ② 无 >1.5s 长黑帧 ③ 字幕条数 ≥ 字幕事件的 60% ④ 元素对账（读片的 graphic / broll / person 事件每条要有对应元素或缺失原因；除非 P0 指令要求只用文字，否则只有一层文字判不达标）。返回 note（第一行是本次生效指令 P0/P1/P2 + 理由，之后是各项结果与不达标原因），把 note 原样写进本步汇报；selfcheck.json 存在成片旁边',
      parameters: {
        type: 'object',
        properties: {
          video: { type: 'string', description: '成片 mp4 路径' },
          taskId: { type: 'string', description: 'clone.template 的 taskId：读该任务的 template.json（事件与目标时长）' },
          template: { type: 'object', description: '或 template.json 路径 / 对象' },
          timeline: { type: 'object', description: '可选 clone.voice 的 target-timeline.json（路径或对象）：目标时长以它为准' },
          targetMs: { type: 'number', description: '可选：直接给目标时长（毫秒）' },
          captions: { type: 'string', description: '成片字幕条数：数字（如 "18"），或 .srt / hypit/film.svml 路径' },
          directive: { type: 'object', description: '本次生效指令：{level:"P0"|"P1"|"P2", text:老板原话或依据, why:为什么这样取, textOnly?:P0 明确要求只用文字时 true}', properties: { level: { type: 'string', enum: ['P0', 'P1', 'P2'] }, text: { type: 'string' }, why: { type: 'string' }, textOnly: { type: 'boolean' } }, required: ['level', 'text'] },
          elements: { type: 'array', description: '元素清单：[{event:读片事件 id, kind:color-card / circle / card / arrow / image / broll / person / caption / headline…, desc}]', items: { type: 'object', properties: { event: { type: 'string' }, kind: { type: 'string' }, desc: { type: 'string' } }, required: ['kind'] } },
          missing: { type: 'array', description: '没画的视觉事件与原因：[{event, reason}]', items: { type: 'object', properties: { event: { type: 'string' }, reason: { type: 'string' } }, required: ['event', 'reason'] } },
        },
        required: ['video', 'directive'],
      },
      requiresApproval: false,
      run: (i, ctx) => runSelfCheck(i, ctx),
    }),
]
