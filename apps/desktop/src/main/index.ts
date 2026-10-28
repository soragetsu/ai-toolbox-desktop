import { app, BrowserWindow, clipboard, ipcMain, nativeTheme, protocol, session, shell } from 'electron'
import { join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import { AgentCore, DirectAdapter, DshAdapter, ExpertRunner, DEFAULT_EXPERT, mergeExperts, sanitizeExpert, EXPERT_LIMITS, type ChatMessage, type Expert, type ExpertChatOptions } from '@toolbox/agent'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { mergeEmployees } from '@toolbox/office'
import imagePlugin, { comfyFor, listAssets } from '@toolbox/plugin-image'
import editorPlugin from '@toolbox/plugin-editor'
import servicePlugin from '@toolbox/plugin-service'
import leadsPlugin from '@toolbox/plugin-leads'
import analyzePlugin from '@toolbox/plugin-analyze'
import clonePlugin from '@toolbox/plugin-clone'
import webPlugin from '@toolbox/plugin-web'
import renderKitPlugin, { RK_SCHEME_PRIVILEGES, setCustomLayerGate, useElectronHost } from '@toolbox/plugin-render-kit'
import { registerDouyinBrowser } from './douyin-browser'
import { setupUpdater } from './updater'
import { getToken, isOffline, OFFLINE_ERROR, registerAuthIpc, trackResponse } from './auth'
import { loadSettings, saveSettings, sanitizePatch, type UserSettings } from './settings'
import { assetScheme, handleAssetProtocol, revealAsset, copyAsset, isInside } from './assets'
import { mediaScheme, registerMediaHandlers } from './media'
import { ReadGrants } from './read-grants'
import { dshUpstream, llmCall, llmTarget, registerLlmIpc, type DshUpstream, type LlmHost } from './llm'
import { bindSpeechSettings, registerSpeechIpc } from './speech'
import { bindGrsaiSettings, registerGrsaiIpc } from './grsai'
import { applyWindowMaterial, initialWindowOptions } from './appearance'
import { BRAND } from '../shared/brand'
import { isAppUrl } from './app-origin'
import { registerDshInstallIpc } from './dsh-install'
import { loadChat, saveChat } from './chat-store'
import { initOffice, officeHandoffTool, officeRoster, officeSessionBuiltins, officeSessionTools, officeShellExposed, registerOfficeIpc } from './office'
import { customLayerGate, initCreativeCustomLayer, registerCreativeCustomLayerIpc } from './creative-custom-layer'
import { initCreativeShell, registerCreativeShellIpc, shellAccess } from './creative-shell'
import { initCreativeFullAccess, registerCreativeFullAccessIpc } from './creative-full-access'
import { createRequestShellTool } from '@toolbox/office'
import { bindSearchSettings, registerSearchIpc } from './search'
import { componentStatuses, configureComponents, copyInstallCommand, hypitComponentPlugin, installOfficial, openOfficialPage, runHypit } from './components'

// 改名后 productName 变了，Electron 默认的 userData（appData/<productName>）也会变；固定在原名目录，
// 老用户的 settings.json、登录状态（auth.bin）、各类 Key、素材、localStorage 都在这里。须在 ready 前、任何 getPath('userData') 之前调用
app.setPath('userData', join(app.getPath('appData'), BRAND.legacyName))

// 自定义协议须在 ready 前注册，且 registerSchemesAsPrivileged 全局只能调用一次：所有 scheme 放在同一个数组里
// rk-layer：render-kit 自定义层页面专用（只在各自的独立分区上 handle，默认分区上没有处理函数）
protocol.registerSchemesAsPrivileged([assetScheme, mediaScheme, { ...RK_SCHEME_PRIVILEGES, privileges: { ...RK_SCHEME_PRIVILEGES.privileges } }])

let win: BrowserWindow
let core: AgentCore
let experts: ExpertRunner
let ctx: PluginContext
let dataDir = ''
let userSettings: UserSettings
/** 高级模式的模型上游（启动时决定，见 llm.ts 的 dshUpstream） */
let dshLlm: DshUpstream | undefined
/** 高級模式开着却没启用 dsh 的原因，显示在设置页 */
let dshBlockReason: string | undefined
/** 专家团对话用的 dsh 引擎（高级模式生效时才有，见 agent:chat） */
let chatDsh: DshAdapter | undefined

/** 对话本轮可用的 dsh 会话引擎：dsh 实例存在（高级模式 + 组件已装）且没降级才有；没有就不传，ExpertRunner 回退直连 */
const chatSessions = () => (chatDsh && core?.status.mode === 'native' ? chatDsh : undefined)

/** 写入设置：持久化 + 原地同步到插件 ctx.settings，并通知界面刷新内核状态 */
function updateSettings(patch: Partial<UserSettings>) {
  userSettings = { ...userSettings, ...patch }
  saveSettings(userSettings)
  if (ctx) Object.assign(ctx.settings, userSettings)
  win?.webContents.send('agent:status', agentStatus())
  return userSettings
}
const llmHost: LlmHost = { settings: () => userSettings, update: updateSettings, ctx: () => ctx }
function winState() {
  return { focused: win?.isFocused() ?? true, maximized: Boolean(win?.isMaximized() || win?.isFullScreen()), platform: process.platform }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1100,
    minHeight: 700,
    // 隐藏原生标题栏但保留 DWM 边框：Win11 上获得系统圆角、阴影与边缘缩放，acrylic 也只在有边框窗口上可靠生效。
    // 不用 frame:false / transparent:true（会失去 acrylic、圆角和阴影）；窗口按钮由渲染层的红绿灯绘制，不使用 titleBarOverlay。
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 18, y: 18 } } : {}),
    // 底色 / 原生材质：开启原生毛玻璃时以 acrylic + 全透明底色创建，否则用主题底色避免首屏闪烁
    ...initialWindowOptions(userSettings),
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true },
  })
  win.once('ready-to-show', () => {
    win.show()
    applyWindowMaterial(win, userSettings)
  })
  // 窗口状态同步给渲染层：红绿灯失焦变灰、最大化时去掉内容区圆角
  const sendState = () => !win.isDestroyed() && win.webContents.send('win:state', winState())
  for (const ev of ['focus', 'blur', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) win.on(ev as any, sendState)
  // 主窗口不许离开应用自己的页面（dev server / 打包后的 file:），否则带着 preload 的窗口会被带到外站
  win.webContents.on('will-navigate', (e, url) => {
    if (isAppUrl(url)) return
    e.preventDefault()
    if (/^https?:/i.test(url)) void shell.openExternal(url)
  })
  win.webContents.on('will-redirect', (e, url) => { if (!isAppUrl(url)) e.preventDefault() })
  win.webContents.setWindowOpenHandler(({ url }) => ((/^https?:/i.test(url) ? shell.openExternal(url) : undefined), { action: 'deny' }))
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

const EXE = process.platform === 'win32' ? '.exe' : ''

async function initCore() {
  const cloudFetch = async (path: string, init: RequestInit = {}) => {
    // 离线体验模式：不发起任何云端请求，直接给出明确提示（插件 / 页面会把它显示为错误信息）
    if (isOffline()) throw new Error(OFFLINE_ERROR)
    const headers = new Headers(init.headers)
    const t = getToken()
    if (t) headers.set('authorization', `Bearer ${t}`)
    // 同步积分余额；401 时回到登录页（流式响应也会带 x-credits-balance）
    return fetch(`${userSettings.cloudUrl}${path}`, { ...init, headers }).then((r) => (trackResponse(r), r))
  }
  ctx = {
    dataDir,
    // 同一个对象原地更新：插件每次读取 ctx.settings 都拿到最新设置
    settings: {
      ...userSettings,
      // 打包后使用内置的 resources/bin/ffmpeg(.exe) / ffprobe(.exe)（见 scripts/fetch-ffmpeg.ps1、fetch-ffmpeg-mac.sh）
      ffmpegPath: app.isPackaged ? join(process.resourcesPath, 'bin', `ffmpeg${EXE}`) : 'ffmpeg',
      ffprobePath: app.isPackaged ? join(process.resourcesPath, 'bin', `ffprobe${EXE}`) : 'ffprobe',
      // 拆片拼图标签用的得意黑（resources/fonts，electron-builder extraResources 打进包）
      fontsDir: app.isPackaged ? join(process.resourcesPath, 'fonts') : join(app.getAppPath(), 'resources', 'fonts'),
    },
    log: (...a) => console.log('[plugin]', ...a),
    progress: (taskId, value, note) => win?.webContents.send('task:progress', { taskId, value, note }),
    cloudFetch,
    cloud: async (path, body) => {
      const r = await cloudFetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      if (!r.ok) throw new Error(`云端错误 ${r.status}: ${await r.text()}`)
      return r.json()
    },
    // 插件（客服）按功能调用设置页选择的模型：官方云端或用户自带 Key 的提供方
    llm: (feature, req) => llmCall(llmHost, feature, req),
  }
  // 剪辑 · 语音：插件读取时实时带上解密后的 Key（只在主进程内存）
  bindSpeechSettings(ctx.settings, () => userSettings)
  // 生图 / 生视频 · grsai 自有 Key：同上，直连 grsai 时插件从这里取 Key
  bindGrsaiSettings(ctx.settings, () => userSettings)
  // 联网搜索 · 自用 DeepSeek Key：同上（爆款导演的 web.search / web.fetch）
  bindSearchSettings(ctx.settings, () => userSettings)
  // Agent 内核：默认直连 DeepSeek（经云端中转）。
  // 设置里开启「高级 Agent 模式」且已安装 DeepSeek Harness 组件时，改用 DshAdapter，出错自动降级到直连（兼容模式）。
  // 环境变量 TOOLBOX_AGENT=direct|dsh 可强制指定（调试用）。切换设置后重启生效。
  // AI 助手的模型每轮对话开始时按设置解析：官方云端（默认）或自建提供方（本机直连厂商、不扣积分）。
  // 高级模式下两种都能用：官方云端经桥转发到云端中转，OpenAI 兼容的自建提供方由桥原样转发到它的 baseURL
  // （dsh 的模型适配器是 dsh-llm-pi-ai，说 openai-completions）。只有 Anthropic / Gemini 这类原生协议说不通，
  // 这时才不启用 dsh，并把原因写进 kernelNote 显示出来。
  const direct = new DirectAdapter(ctx, () => llmTarget(llmHost, 'assistant'))
  const dshDirs = dshRuntimeDirs()
  dshLlm = dshUpstream(llmHost)
  dshBlockReason = dshLlm.ok ? undefined : dshLlm.reason
  const forced = process.env.TOOLBOX_AGENT === 'dsh' ? true : process.env.TOOLBOX_AGENT === 'direct' ? false : undefined
  const useDsh = dshLlm.ok && (forced ?? (Boolean(userSettings.advancedAgent) && dshInstalled(dshDirs)))
  // 办公室员工在同一 dsh 进程里按 office-<id>@<taskId> 分会话，按基础员工注册表限制工具（见 main/office.ts）；
  // dsh 的 cwd / workspace-write 沙箱根是 <userData>/workspaces（不是 dataDir），每个任务一个子目录；
  // 内置读写 / 命令工具只给有对应能力的员工会话（sessionBuiltins），AI 助手 / 专家团会话一个都拿不到
  const dsh = useDsh
    ? new DshAdapter(ctx, {
        home: join(app.getPath('userData'), 'dsh'),
        workspace: join(app.getPath('userData'), 'workspaces'),
        runtimeDirs: dshDirs,
        llm: dshLlm.ok ? dshLlm.upstream : undefined,
        model: dshLlm.ok ? dshLlm.model : undefined,
        sessionTools: officeSessionTools(teamOf(), userSettings['office.customEmployees']),
        sessionBuiltins: officeSessionBuiltins(teamOf(), userSettings['office.customEmployees']),
        // 命令行能力默认关闭：总开关 creative.shell 关着时 patch 里没有 pwsh / bash（员工勾了 shell 也一样）
        shellEnabled: officeShellExposed(),
      })
    : undefined
  // 不再用 preferFallback 把自定义模型踢回直连：上游已经接进去了，出问题走正常的降级（fallback）
  core = dsh ? new AgentCore(dsh, ctx, { fallback: direct }) : new AgentCore(direct, ctx)
  chatDsh = dsh
  core.onStatus(() => win?.webContents.send('agent:status', agentStatus()))
  // 动画层渲染（render.layer）：注入离屏窗口截图宿主（插件本身不依赖 electron）；session 给自定义层的独立分区 + rk-layer 协议 + 黑洞代理 + 请求白名单，app 给内存看门狗
  useElectronHost({ BrowserWindow, session, app })
  for (const p of [imagePlugin, editorPlugin, servicePlugin, leadsPlugin, analyzePlugin, webPlugin, clonePlugin, renderKitPlugin]) await core.use(p)
  // 办公室员工主动交接（handoff_to）：不是业务插件工具，注册进 AgentCore 才能给 dsh 员工会话 restrict；
  // AI 助手 / 专家团每轮自带工具集，不会看到它。目标同事列表在注册时取一份快照（自建员工改动后重启生效）。
  // request_shell 同理：只给有 shell 能力的员工会话（见 officeSessionTools），只能申请，改不了命令行能力开关
  // 第三方组件 Hypit（ADR-003 §4）：clone.buildViaHypit 只在已安装时出现在工具列表里（tools 是 getter，重新检测后即时生效）
  await core.use(hypitComponentPlugin)
  await core.use({ id: 'office-handoff', name: '办公室交接', version: '0.1.0', tools: [officeHandoffTool(mergeEmployees(userSettings['office.customEmployees'], teamOf())), createRequestShellTool(shellAccess)] })
  experts = new ExpertRunner(core, { experts: teamOf })
  await core.start().catch((e) => console.error('Agent 启动失败', e))
  // AI 办公室：dsh 可用（没降级、没给助手选自定义模型）时员工走 dsh 会话，否则走直连
  void initOffice({
    win: () => win,
    ctx: () => ctx,
    userData: app.getPath('userData'),
    tools: () => core.tools,
    experts: teamOf,
    customEmployees: () => userSettings['office.customEmployees'],
    updateCustomEmployees: (custom) => updateSettings({ 'office.customEmployees': custom }),
    llm: () => llmTarget(llmHost, 'assistant'),
    dsh,
    // 自建员工改动后 office.ts 会 updateSessions，dsh 在空闲时带新 patch 重启，所以自建员工也能走 dsh。
    // 自建模型提供方不再排除：只要 dsh 起来且没降级，员工就走 dsh（上游已在 DshAdapter 的 llm 里接好）
    dshUsable: () => Boolean(dsh?.healthy) && core.status.adapter === 'dsh',
  })
}

/**
 * dsh 运行时候选目录：用户下载的组件 → 安装包内置（可选打包 dist:win:dsh）→ 开发时的 packages/agent / 仓库根。
 * 仓库用 node-linker=hoisted（见 .npmrc），依赖只落在仓库根的 node_modules，packages/agent/node_modules 里没有
 * @deepseek-ai/dsh；不把仓库根也列进来，开发模式下会误判「组件未安装」而一直走直连。
 */
function dshRuntimeDirs() {
  const dirs = [join(app.getPath('userData'), 'components', 'dsh')]
  if (app.isPackaged) dirs.push(join(process.resourcesPath, 'bin', 'dsh'))
  else dirs.push(join(app.getAppPath(), 'resources', 'bin', 'dsh'), join(app.getAppPath(), '..', '..', 'packages', 'agent'), join(app.getAppPath(), '..', '..'))
  return dirs
}
function dshInstalled(dirs = dshRuntimeDirs()) {
  return dirs.some((d) => existsSync(join(d, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')))
}
function assistantCustom() {
  try {
    return llmTarget(llmHost, 'assistant').custom
  } catch {
    return true
  }
}
function agentStatus() {
  const s = core?.status ?? { adapter: 'direct', mode: 'native' as const }
  let model: { provider: string; model: string; custom: boolean } | undefined
  try {
    if (userSettings) { const t = llmTarget(llmHost, 'assistant'); model = { provider: t.label, model: t.model, custom: t.custom } }
  } catch {}
  // 高级模式开着、组件也装着，却没走 dsh 时给出明确原因（以前这里静默显示「直连」，看不出为什么）
  const kernelNote = s.adapter === 'dsh'
    ? undefined
    : userSettings?.advancedAgent
      ? (dshBlockReason ?? (dshInstalled() ? undefined : '高级模式组件未安装：点上面的「下载组件」，或改用内置组件的安装包'))
      : undefined
  return { ...s, chatEngine: chatSessions() ? ('dsh' as const) : ('direct' as const), advancedAgent: Boolean(userSettings?.advancedAgent), dshInstalled: dshInstalled(), model, ...(kernelNote ? { kernelNote } : {}) }
}

registerAuthIpc(() => userSettings?.cloudUrl ?? process.env.TOOLBOX_SERVER_URL ?? 'http://127.0.0.1:8787', () => win)
ipcMain.handle('win:minimize', () => win.minimize())
ipcMain.handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()))
ipcMain.handle('win:close', () => win.close())
ipcMain.handle('win:material', () => applyWindowMaterial(win, userSettings))
ipcMain.handle('win:state', () => winState())
ipcMain.handle('win:relaunch', () => { app.relaunch(); app.exit(0) })
ipcMain.handle('tools:list', () => core.tools.map((t) => ({ name: t.name, description: t.description })))
ipcMain.handle('tools:invoke', (_e, name: string, input: unknown) => core.invoke(name, input))
ipcMain.handle('settings:get', () => userSettings)
ipcMain.handle('settings:set', (_e, patch: Record<string, unknown>) => {
  const next = updateSettings(sanitizePatch(patch ?? {}, userSettings))
  // 外观相关设置变化：重新应用原生材质 / 窗口底色（石墨主题始终不透明）
  if (patch && ['theme', 'nativeGlass', 'reduceTransparency'].some((k) => k in patch)) applyWindowMaterial(win, userSettings, { repaint: true })
  return next
})
registerLlmIpc(llmHost)
registerSpeechIpc(llmHost)
registerGrsaiIpc(llmHost)
registerSearchIpc(llmHost)
ipcMain.handle('settings:testComfy', (_e, url?: string) => comfyFor(ctx, { mode: 'local', comfyUrl: url || userSettings.comfyUrl }).stats())
ipcMain.handle('settings:testCloud', async (_e, url?: string) => {
  const base = (url || userSettings.cloudUrl).replace(/\/+$/, '')
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) })
    return { ok: r.ok, error: r.ok ? undefined : `HTTP ${r.status}` }
  } catch (e: any) {
    return { ok: false, error: e?.name === 'TimeoutError' ? '连接超时' : String(e?.cause?.code ?? e?.message ?? e) }
  }
})
ipcMain.handle('assets:list', (_e, opts?: { kind?: 'image' | 'video'; limit?: number }) => listAssets(dataDir, opts))
ipcMain.handle('assets:reveal', (_e, p: string) => revealAsset([dataDir, assetReadRoot()], p))
ipcMain.handle('assets:copy', (_e, p: string) => copyAsset(dataDir, p))
/** 专家团：内置专家 + settings['assistant.experts'] 里的自建角色；自建头像只认素材目录内的文件 */
const avatarOk = (p: string) => Boolean(dataDir) && isInside(dataDir, p)
const customExperts = () => mergeExperts(userSettings?.['assistant.experts'], avatarOk).filter((e) => !e.builtin)
const teamOf = () => mergeExperts(userSettings?.['assistant.experts'], avatarOk)
ipcMain.handle('agent:status', () => agentStatus())
// 高级模式组件按需下载（清单 + sha256 校验 + 解压到 userData/components/dsh），见 docs/DSH.md「P0 摸底结论」
registerDshInstallIpc(() => win, () => userSettings?.cloudUrl ?? process.env.TOOLBOX_SERVER_URL ?? 'http://127.0.0.1:8787')
// AI 办公室：office:* IPC 与 office:event 推送
registerOfficeIpc()
// 命令行能力总开关 + 任务里的开启提示卡：只认主窗口的专用 IPC（settings:set 改不了）
registerCreativeShellIpc({ win: () => win, save: (patch) => void updateSettings(patch) })
// 自定义动效层总闸：同一套做法（值在主进程，settings:set 改不了，只认主窗口专用 IPC）；render-kit 只拿到只读查询函数
setCustomLayerGate(customLayerGate)
registerCreativeCustomLayerIpc({ win: () => win, save: (patch) => void updateSettings(patch) })
// 完全权限模式：同一套做法（值在主进程、settings:set 改不了、只认主窗口专用 IPC）
registerCreativeFullAccessIpc({ win: () => win, save: (patch) => void updateSettings(patch) })
// 第三方渲染组件（Hypit）引导：只给官方安装命令 / 官方页面，用户确认后才执行同一条官方命令；不代下载、不镜像（见 main/components.ts 红线）
// 安装与调用 CLI 只认主窗口；confirmToken 由 components:status 下发
const fromMainWin = (e: Electron.IpcMainInvokeEvent) => Boolean(win) && e.sender === win.webContents
ipcMain.handle('components:status', () => componentStatuses())
ipcMain.handle('components:copyCommand', (_e, id: string) => ({ command: copyInstallCommand(id), message: '已复制，发给我（或你的 agent）就能装' }))
ipcMain.handle('components:openOfficial', (_e, id: string) => openOfficialPage(id))
ipcMain.handle('components:installOfficial', (e, id: string, token: string) => {
  if (!fromMainWin(e)) return { ok: false, rejected: true, log: '拒绝：只能从主窗口发起安装' }
  return installOfficial(id, token)
})
ipcMain.handle('components:runHypit', (e, args: string[]) => {
  if (!fromMainWin(e)) throw new Error('只能从主窗口调用')
  return runHypit(args)
})
// 对话落盘：<userData>/chat/threads.json（用户私有状态，不进仓库 / data/）；内容由渲染进程定义
const chatFile = () => join(app.getPath('userData'), 'chat', 'threads.json')
ipcMain.handle('chat:load', () => loadChat(chatFile()))
ipcMain.handle('chat:save', (_e, snapshot: { active?: string; conversations: unknown[] }) => saveChat(chatFile(), snapshot))
ipcMain.handle('agent:experts', () => teamOf())
ipcMain.handle('agent:saveExpert', (_e, input: unknown) => {
  const custom = customExperts()
  const team = teamOf()
  const id = (input as Partial<Expert> | null)?.id
  if (!custom.some((c) => c.id === id) && custom.length >= EXPERT_LIMITS.count) throw new Error(`最多创建 ${EXPERT_LIMITS.count} 个角色`)
  const saved = sanitizeExpert(input, team, avatarOk)
  const i = custom.findIndex((c) => c.id === saved.id)
  updateSettings({ 'assistant.experts': i >= 0 ? custom.map((c, j) => (j === i ? saved : c)) : [...custom, saved] })
  return saved
})
ipcMain.handle('agent:deleteExpert', (_e, id: string) => {
  updateSettings({ 'assistant.experts': customExperts().filter((c) => c.id !== id) })
  return teamOf()
})
ipcMain.handle('agent:chat', async (e, id: string, messages: ChatMessage[], opts?: ExpertChatOptions) => {
  // 官方云端经 /v1/llm/chat 中转：离线且未选自定义模型时直接回复提示，不走 Agent 内核
  if (isOffline() && !assistantCustom()) {
    const send = (ev: unknown) => e.sender.send(`agent:event:${id}`, ev)
    send({ type: 'speaker', expert: opts?.expert ?? opts?.mentions?.[0] ?? DEFAULT_EXPERT })
    send({ type: 'text', delta: '当前是**离线体验模式**，AI 助手需要连接云端服务（DeepSeek 中转）才能对话。\n\n本地功能仍可直接使用：**AI 生图（本地 ComfyUI）**、**信息流剪辑（FFmpeg）**、**客服知识库**。\n\n如需使用助手：在「设置 → 模型」给 AI 助手选择自定义模型，或退出离线体验并登录。' })
    send({ type: 'done' })
    return
  }
  // 办公室员工名册：专家知道团队里有谁、谁负责什么；用户 @名字 就是直接派活
  const roster = opts?.roster?.length ? opts.roster : await officeRoster()
  // 专家团：按专家切换提示词与工具，群聊里可交接（见 packages/agent/src/experts-runner.ts）
  // 引擎选择（ADR-002）：dsh 起来且没降级就走 dsh 对话会话 chat-<对话 id>；否则直连，speaker 事件带 engine 标记。
  // sessions 只由主进程注入，渲染层传来的同名字段一律覆盖掉
  const sessions = chatSessions()
  await experts.chat(messages, (ev) => e.sender.send(`agent:event:${id}`, ev), { ...opts, ...(roster.length ? { roster } : {}), sessions })
})

// 只读预览额外放开 agent 产物目录（与 dsh 的 workspace 同一处）；写操作不在此列
const assetReadRoot = () => join(app.getPath('userData'), 'workspaces')

app.whenReady().then(async () => {
  dataDir = join(app.getPath('userData'), 'data')
  mkdirSync(dataDir, { recursive: true })
  userSettings = loadSettings()
  initCreativeShell(userSettings)
  initCreativeCustomLayer(userSettings)
  initCreativeFullAccess(userSettings)
  configureComponents({
    // 用户级组件目录 %APPDATA%\Hela\components（不随包；安装包里只有 resources/components/components.json 清单）
    dir: join(app.getPath('appData'), 'Hela', 'components'),
    writeClipboard: (t) => clipboard.writeText(t),
    openExternal: (u) => void shell.openExternal(u),
    onChange: (s) => win?.webContents.send('components:changed', s),
  })
  // 启动时探测一次，让 clone.buildViaHypit 按结果出现（不阻塞启动）
  void componentStatuses().catch(() => {})
  handleAssetProtocol({ dataDir, extraReadRoots: [assetReadRoot()] })
  // 只读根之外，用户亲自选择 / 拖入过的路径也可预览与打开（持久化在 userData，见 read-grants.ts）
  registerMediaHandlers(() => [dataDir, assetReadRoot()], new ReadGrants(join(app.getPath('userData'), 'read-grants.json')))
  createWindow()
  registerDouyinBrowser(win)
  // 跟随系统主题时，系统深浅色切换后同步窗口底色
  nativeTheme.on('updated', () => userSettings.theme === 'system' && applyWindowMaterial(win, userSettings))
  setupUpdater(() => win)
  await initCore()
})
app.on('window-all-closed', async () => {
  await core?.stop()
  app.quit()
})
