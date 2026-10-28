import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { authApi } from './auth'
import type { LlmFeatureSelections, LlmProviderInput, LlmProviderView, LlmSelection, LlmTestResult } from '@toolbox/agent/src/llm/presets'

import type { Expert } from '@toolbox/agent/src/experts'
import type { ExpertChatOptions } from '@toolbox/agent/src/experts-runner'
import type { AddCommentInput, ApprovalDecision, CreateTaskRequest, Employee, OfficeApi, OfficeEvent, OfficeTool, ShellChoice, Task, TaskComment, TaskFile } from '@toolbox/office'

export type { LlmFeatureSelections, LlmProviderInput, LlmProviderView, LlmSelection, LlmTestResult }
export type { Expert, ExpertChatOptions }
export type { OfficeApi, OfficeEvent, TaskFile }

/** AI 办公室（docs/OFFICE-P1-PLAN.md §4）：界面只订阅 office:event 自己归约（@toolbox/office 的 reduce） */
const office: Required<OfficeApi> = {
  employees: (): Promise<Employee[]> => ipcRenderer.invoke('office:employees'),
  tools: (): Promise<OfficeTool[]> => ipcRenderer.invoke('office:tools'),
  saveEmployee: (input: unknown): Promise<Employee> => ipcRenderer.invoke('office:saveEmployee', input),
  deleteEmployee: (id: string): Promise<Employee[]> => ipcRenderer.invoke('office:deleteEmployee', id),
  listTasks: (): Promise<Task[]> => ipcRenderer.invoke('office:listTasks'),
  createTask: (req: CreateTaskRequest): Promise<Task> => ipcRenderer.invoke('office:createTask', req),
  confirmQuote: (taskId: string, accept: boolean): Promise<void> => ipcRenderer.invoke('office:confirmQuote', taskId, accept),
  resolveApproval: (approvalId: string, decision: ApprovalDecision): Promise<void> => ipcRenderer.invoke('office:resolveApproval', approvalId, decision),
  cancelTask: (taskId: string): Promise<void> => ipcRenderer.invoke('office:cancelTask', taskId),
  resumeTask: (taskId: string): Promise<void> => ipcRenderer.invoke('office:resumeTask', taskId),
  /** 拖拽派活：把还没开始的步骤改派给另一位员工 */
  assignStep: (req: { taskId: string; stepId: string; employeeId: string }): Promise<void> => ipcRenderer.invoke('office:assignStep', req),
  /** 「需要开启命令行能力」提示卡：task = 仅本任务开启，always = 一直开启（可在设置关闭），deny = 不开启 */
  shellAccess: (taskId: string, choice: ShellChoice): Promise<void> => ipcRenderer.invoke('office:shellAccess', taskId, choice),
  /** 交付审阅：在成片某个时间点留一条评论（存进任务存档） */
  addComment: (taskId: string, input: AddCommentInput): Promise<TaskComment> => ipcRenderer.invoke('office:addComment', taskId, input),
  removeComment: (taskId: string, id: string): Promise<void> => ipcRenderer.invoke('office:removeComment', taskId, id),
  onEvent(cb: (ev: OfficeEvent) => void) {
    const l = (_: unknown, ev: OfficeEvent) => cb(ev)
    ipcRenderer.on('office:event', l)
    return () => {
      ipcRenderer.removeListener('office:event', l)
    }
  },
}

export interface Settings {
  /** grsai：云端模型（默认）；local / cloud：本地 / 云端 ComfyUI（高级） */
  imageMode: 'grsai' | 'local' | 'cloud'
  comfyUrl: string
  cloudUrl: string
  /** 高级 Agent 模式（DeepSeek Harness），重启后生效 */
  advancedAgent: boolean
  /** 免费模式（试用期不扣积分，默认开）：不弹计费审批、付费工具失败按普通失败重试。关掉即恢复积分审批 */
  billingFree?: boolean
  /** 完全权限模式（默认关）：只能经 creative.setFullAccess 修改，settings.set 不接受这个字段 */
  'creative.fullAccess'?: boolean
  /** 旧版 AI 助手 / 智能客服使用的模型：只读，已迁移到 llmDefault / llmFeatures */
  llmAssistant?: LlmSelection
  llmService?: LlmSelection
  /** 统一模型：所有板块默认使用（providerId 为 cloud 表示官方云端） */
  llmDefault: LlmSelection
  /** 按板块细分；没有的键 = 跟随统一 */
  llmFeatures: LlmFeatureSelections
  /** 外观主题：system 跟随系统 */
  theme: 'system' | 'light' | 'dark'
  /** 减少透明度（关闭毛玻璃模糊） */
  reduceTransparency: boolean
  /** 原生毛玻璃（Win11 acrylic / macOS vibrancy） */
  nativeGlass: boolean
  /** 命令行能力总开关（只读展示；只能经 creative.setShell 修改，settings.set 不接受） */
  'creative.shell'?: boolean
  /** 自定义动效层开关（三态，不设 = 开发版开 / 打包版关；只能经 creative.setCustomLayer 修改） */
  'creative.customLayer'?: boolean
}

/** 自定义动效层状态：enabled=当前是否可用；isDefault=用户没设过（跟随环境默认）；packaged=是否打包版 */
export interface CustomLayerState { enabled: boolean; isDefault: boolean; packaged: boolean }

/** 原生毛玻璃能力：supported=false 时界面回退到 CSS 绘制的背景色块 */
export interface WindowMaterialInfo {
  supported: boolean
  /** 当前是否正在使用原生材质（设置开启 + 系统支持 + 非石墨主题） */
  active: boolean
  kind: 'acrylic' | 'vibrancy' | 'none'
  reason?: string
}

export interface WindowState {
  focused: boolean
  maximized: boolean
  platform: string
}

/** 剪辑 · 语音（ASR 字幕 / TTS 配音）：Key 只返回掩码，见 main/speech.ts */
export interface SpeechSettingsView {
  mode: 'cloud' | 'own'
  vendor: 'volc' | 'openai'
  volc: {
    appId: string
    asrResourceId?: string
    ttsResourceId?: string
    ttsCluster?: string
    apiBase?: string
    hasKey: boolean
    keyMasked: string
    hasApiKey: boolean
    apiKeyMasked: string
  }
  openai: { baseUrl: string; asrModel?: string; ttsModel?: string; hasKey: boolean; keyMasked: string }
  defaultVoice?: string
  defaultSpeed: number
}
/** speech:save 输入：Key 字段不传=不修改，空串=清除 */
export interface SpeechSettingsInput {
  mode?: SpeechSettingsView['mode']
  vendor?: SpeechSettingsView['vendor']
  volc?: { appId?: string; asrResourceId?: string; ttsResourceId?: string; ttsCluster?: string; apiBase?: string; accessToken?: string; apiKey?: string }
  openai?: { baseUrl?: string; asrModel?: string; ttsModel?: string; apiKey?: string }
  defaultVoice?: string
  defaultSpeed?: number
}

/** 生图 / 生视频 · grsai：官方云端（扣积分）或自己的 grsai Key 直连；Key 只返回掩码，见 main/grsai.ts */
export interface GrsaiSettingsView {
  mode: 'cloud' | 'own'
  /** global=grsaiapi.com；cn=grsai.dakka.com.cn；custom=自定义 baseUrl */
  node: 'global' | 'cn' | 'custom'
  baseUrl?: string
  hasKey: boolean
  keyMasked: string
}
/** grsai:save / grsai:test 输入：apiKey 不传=不修改，空串=清除 */
export interface GrsaiSettingsInput {
  mode?: GrsaiSettingsView['mode']
  node?: GrsaiSettingsView['node']
  baseUrl?: string
  apiKey?: string
}

/** 联网搜索（爆款导演 web.search / web.fetch）：官方云端（默认）或自己的 DeepSeek Key 直连；Key 只返回掩码，见 main/search.ts */
export interface SearchSettingsView {
  mode: 'cloud' | 'own'
  baseUrl?: string
  hasKey: boolean
  keyMasked: string
}
/** search:save / search:test 输入：apiKey 不传=不修改，空串=清除 */
export interface SearchSettingsInput {
  mode?: SearchSettingsView['mode']
  baseUrl?: string
  apiKey?: string
}

/** Agent 内核状态：默认直连；高级模式且已安装组件时用 dsh，出错自动降级（compat） */
export interface AgentStatusInfo {
  adapter: string
  mode: 'native' | 'compat'
  reason?: string
  message?: string
  /** 设置里是否开启了高级模式 */
  advancedAgent: boolean
  /** dsh 组件是否已安装 */
  dshInstalled: boolean
  /** AI 助手当前使用的模型；custom = 用户自带 Key 的提供方 */
  model?: { provider: string; model: string; custom: boolean }
  /** 高级模式开着却没走 dsh 的原因（组件未装 / 提供方接口不认识），设置页直接显示 */
  kernelNote?: string
}

/** 高级模式组件安装进度（agent:installDshProgress） */
export interface DshInstallProgress {
  phase: 'manifest' | 'download' | 'verify' | 'extract' | 'done'
  received?: number
  total?: number
  note: string
}

export interface DouyinPanelState {
  /** 抖音工作台是否打开 */
  open: boolean
  docked: boolean
  collapsed: boolean
}

export interface Asset {
  path: string
  name: string
  kind: 'image' | 'video'
  size: number
  mtime: number
  source: 'assets' | 'exports' | 'render'
  meta?: { prompt?: string; negative?: string; seed?: number; width?: number; height?: number; [k: string]: unknown }
}

/** 第三方组件（目前只有 Hypit，见 main/components.ts 与 ADR-003 §4）：本应用不自带、不代下载；只给官方命令与官方页面 */
export interface ComponentStatus {
  id: 'hypit'
  name: string
  installed: boolean
  version?: string
  path?: string
  recommended: string
  sizeHint?: string
  source: 'official'
  officialUrl: string
  /** 官方原话（多步时一行一条） */
  installCommand: string
  installSteps?: { id: string; label: string; command: string; required: boolean }[]
  /** 最近一次安装各步骤结果 */
  steps?: { id: string; label: string; ok: boolean; exitCode: number | null; required: boolean; skipped?: boolean; timedOut?: boolean }[]
  /** required 步骤成功、可选步骤失败 */
  partial?: boolean
  /** 「让 Hela 安装」时的工作目录（确认框里显示） */
  targetDir: string
  installedBy?: 'user' | 'user-agent' | 'hela-confirmed'
  /** 仅未安装时下发；installOfficial 必须带回 */
  confirmToken?: string
}
export interface ComponentInstallResult { ok: boolean; log: string; logPath?: string; error?: string; steps?: ComponentStatus['steps']; status?: ComponentStatus; rejected?: boolean; timedOut?: boolean }
export interface RunHypitResult { ok: boolean; code: number | null; stdout: string; stderr: string; timedOut?: boolean; component: { name: string; version?: string } }

const api = {
  auth: authApi,
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    /** 查询 / 应用原生毛玻璃（主题或开关变化后调用） */
    material: (): Promise<WindowMaterialInfo> => ipcRenderer.invoke('win:material'),
    /** 窗口状态：是否聚焦（红绿灯失焦变灰）、是否最大化 / 全屏 */
    state: (): Promise<WindowState> => ipcRenderer.invoke('win:state'),
    onState(cb: (s: WindowState) => void) {
      const l = (_: unknown, s: WindowState) => cb(s)
      ipcRenderer.on('win:state', l)
      return () => { ipcRenderer.removeListener('win:state', l) }
    },
    /** 重启应用（原生材质个别情况下需重启才能完全生效） */
    relaunch: () => ipcRenderer.invoke('win:relaunch'),
  },
  tools: {
    list: () => ipcRenderer.invoke('tools:list'),
    invoke: (name: string, input: unknown) => ipcRenderer.invoke('tools:invoke', name, input),
  },
  /** 抖音工作台的悬浮助手面板（见 main/douyin-panel.ts）；打开 / 关闭工作台走工具 leads.browser.open / close */
  douyinView: {
    state: (): Promise<DouyinPanelState> => ipcRenderer.invoke('douyin-panel:state'),
    onState(cb: (s: DouyinPanelState) => void) {
      const l = (_: unknown, s: DouyinPanelState) => cb(s)
      ipcRenderer.on('douyin-panel:state', l)
      return () => { ipcRenderer.removeListener('douyin-panel:state', l) }
    },
    /** 贴回抖音窗口右侧 */
    dock: () => ipcRenderer.invoke('douyin-panel:dock'),
    /** 收起成小圆点 / 展开 */
    collapse: (collapsed: boolean) => ipcRenderer.invoke('douyin-panel:collapse', collapsed),
    /** 拖动面板：开始拖动即脱离贴靠；dx / dy 为相对按下位置的屏幕偏移 */
    dragStart: () => ipcRenderer.send('douyin-panel:drag-start'),
    drag: (dx: number, dy: number) => ipcRenderer.send('douyin-panel:drag', dx, dy),
  },
  agent: {
    /** opts.expert = 私聊；opts.mentions = 群聊里 @ 的专家；都不传 = 群聊（沿用上一位发言的专家） */
    chat(messages: unknown[], onEvent: (e: any) => void, opts?: ExpertChatOptions) {
      const id = Math.random().toString(36).slice(2)
      const ch = `agent:event:${id}`
      const listener = (_: unknown, ev: any) => {
        onEvent(ev)
        if (ev.type === 'done') ipcRenderer.removeListener(ch, listener)
      }
      ipcRenderer.on(ch, listener)
      return ipcRenderer.invoke('agent:chat', id, messages, opts)
    },
    experts: (): Promise<Expert[]> => ipcRenderer.invoke('agent:experts'),
    /** 新建 / 更新自建角色（主进程校验，返回规整后的角色）；内置专家不能改 */
    saveExpert: (expert: Partial<Expert>): Promise<Expert> => ipcRenderer.invoke('agent:saveExpert', expert),
    deleteExpert: (id: string): Promise<Expert[]> => ipcRenderer.invoke('agent:deleteExpert', id),
  },
  /** 对话落盘（<userData>/chat/threads.json）；结构由渲染进程定义 */
  chat: {
    load: (): Promise<{ version: 1; active?: string; conversations: unknown[] } | null> => ipcRenderer.invoke('chat:load'),
    save: (snapshot: { active?: string; conversations: unknown[] }): Promise<void> => ipcRenderer.invoke('chat:save', snapshot),
  },
  agentStatus: {
    get: (): Promise<AgentStatusInfo> => ipcRenderer.invoke('agent:status'),
    onChange(cb: (s: AgentStatusInfo) => void) {
      const l = (_: unknown, s: AgentStatusInfo) => cb(s)
      ipcRenderer.on('agent:status', l)
      return () => { ipcRenderer.removeListener('agent:status', l) }
    },
    /** 下载并安装高级模式组件（清单 + sha256 校验，装到 userData/components/dsh，重启后生效）；unsupported = 当前平台暂无组件 */
    installDsh: (): Promise<{ ok: boolean; error?: string; unsupported?: boolean; version?: string }> => ipcRenderer.invoke('agent:installDsh'),
    /** 安装进度：phase = manifest | download | verify | extract | done */
    onInstallProgress(cb: (p: DshInstallProgress) => void) {
      const l = (_: unknown, p: DshInstallProgress) => cb(p)
      ipcRenderer.on('agent:installDshProgress', l)
      return () => { ipcRenderer.removeListener('agent:installDshProgress', l) }
    },
  },
  update: {
    status: () => ipcRenderer.invoke('update:status'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    onStatus(cb: (s: any) => void) {
      const l = (_: unknown, s: any) => cb(s)
      ipcRenderer.on('update:status', l)
      return () => ipcRenderer.removeListener('update:status', l)
    },
  },
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
    set: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:set', patch),
    testComfy: (url?: string): Promise<{ ok: boolean; device?: string; vramTotal?: number; version?: string; error?: string }> =>
      ipcRenderer.invoke('settings:testComfy', url),
    testCloud: (url?: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('settings:testCloud', url),
  },
  /** 模型提供方：Key 只写不读，渲染进程只能拿到掩码；请求都在主进程发起 */
  speech: {
    get: (): Promise<{ settings: SpeechSettingsView; encryption: boolean }> => ipcRenderer.invoke('speech:get'),
    save: (input: SpeechSettingsInput): Promise<SpeechSettingsView> => ipcRenderer.invoke('speech:save', input),
  },
  grsai: {
    get: (): Promise<{ settings: GrsaiSettingsView; encryption: boolean }> => ipcRenderer.invoke('grsai:get'),
    save: (input: GrsaiSettingsInput): Promise<GrsaiSettingsView> => ipcRenderer.invoke('grsai:save', input),
    /** 测试连接（查询一个不存在的任务，不产生费用） */
    test: (input?: GrsaiSettingsInput): Promise<{ ok: boolean; error?: string; base?: string }> => ipcRenderer.invoke('grsai:test', input),
  },
  search: {
    get: (): Promise<{ settings: SearchSettingsView; encryption: boolean }> => ipcRenderer.invoke('search:get'),
    save: (input: SearchSettingsInput): Promise<SearchSettingsView> => ipcRenderer.invoke('search:save', input),
    /** 测试：真实搜索一次（自用 Key 按 DeepSeek 单价计费） */
    test: (input?: SearchSettingsInput): Promise<{ ok: boolean; error?: string; route?: 'cloud' | 'own'; results?: number; base?: string }> => ipcRenderer.invoke('search:test', input),
  },
  llm: {
    list: (): Promise<{ providers: LlmProviderView[]; encryption: boolean }> => ipcRenderer.invoke('llm:list'),
    /** apiKey 不传 = 不修改，传空串 = 清除 */
    save: (input: LlmProviderInput): Promise<LlmProviderView> => ipcRenderer.invoke('llm:save', input),
    remove: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('llm:remove', id),
    /** 测试连接（可传未保存的草稿；带 id 且未填 Key 时用已保存的 Key） */
    test: (input: LlmProviderInput & { model?: string }): Promise<LlmTestResult> => ipcRenderer.invoke('llm:test', input),
    models: (input: LlmProviderInput): Promise<{ ok: boolean; models?: string[]; error?: string }> => ipcRenderer.invoke('llm:models', input),
  },
  assets: {
    list: (opts?: { kind?: 'image' | 'video'; limit?: number }): Promise<Asset[]> => ipcRenderer.invoke('assets:list', opts),
    reveal: (path: string) => ipcRenderer.invoke('assets:reveal', path),
    copy: (path: string): Promise<{ image: boolean }> => ipcRenderer.invoke('assets:copy', path),
    /** 本地素材 → toolbox-asset:// 地址（主进程会校验路径位于素材库内） */
    url: (path: string) => (/^(data|blob|https?):/.test(path) ? path : `toolbox-asset://local/${encodeURIComponent(path)}`),
  },
  files: {
    /** 系统文件选择框；kind: video | audio | subtitle | image | doc */
    open: (o: { kind?: 'video' | 'audio' | 'subtitle' | 'image' | 'doc'; multiple?: boolean; title?: string } = {}): Promise<string[]> =>
      ipcRenderer.invoke('files:open', o),
    pickFile: (): Promise<TaskFile[]> => ipcRenderer.invoke('files:pickFile'),
    pickDir: (): Promise<string | null> => ipcRenderer.invoke('files:pickDir'),
    /** 拖拽进来的 File → 本地绝对路径（Electron 32+ 已移除 File.path） */
    pathOf: (f: File) => {
      const p = webUtils.getPathForFile(f)
      // 登记为用户授权路径（只读预览 / 打开 / isDir 才认它）；同步发送，保证随后的 isDir / mediaUrl 已能放行
      if (p) ipcRenderer.sendSync('files:grantDropped', p)
      return p
    },
    showInFolder: (p: string) => ipcRenderer.invoke('files:showInFolder', p),
    openPath: (p: string) => ipcRenderer.invoke('files:openPath', p),
    /** 只读预览文本类产出（.json / .md / .txt 等），超过 512KB 截断 */
    readText: (p: string): Promise<{ text: string; truncated: boolean }> => ipcRenderer.invoke('files:readText', p),
    /** 拖入的路径是否为文件夹 */
    isDir: (p: string): Promise<boolean> => ipcRenderer.invoke('files:isDir', p),
    /** 本地文件 → 可在 <img>/<video> 中使用的 toolbox-media:// 地址 */
    mediaUrl: (p: string) => `toolbox-media://local/?path=${encodeURIComponent(p)}`,
  },
  office,
  /** 创作类员工的命令行能力（默认关闭）：总开关只能由老板在设置页切换，主进程只认主窗口发来的调用 */
  creative: {
    getShell: (): Promise<{ enabled: boolean }> => ipcRenderer.invoke('creative:getShell'),
    setShell: (enabled: boolean): Promise<{ enabled: boolean }> => ipcRenderer.invoke('creative:setShell', enabled),
    getCustomLayer: (): Promise<CustomLayerState> => ipcRenderer.invoke('creative:getCustomLayer'),
    setCustomLayer: (enabled: boolean): Promise<CustomLayerState> => ipcRenderer.invoke('creative:setCustomLayer', enabled),
    onCustomLayerChange(cb: (s: CustomLayerState) => void) {
      const l = (_: unknown, s: CustomLayerState) => cb(s)
      ipcRenderer.on('creative:customLayer', l)
      return () => {
        ipcRenderer.removeListener('creative:customLayer', l)
      }
    },
    onShellChange(cb: (s: { enabled: boolean }) => void) {
      const l = (_: unknown, s: { enabled: boolean }) => cb(s)
      ipcRenderer.on('creative:shell', l)
      return () => {
        ipcRenderer.removeListener('creative:shell', l)
      }
    },
    /** 完全权限模式（默认关）：跳过办公室全部审批，含命令行与对外发送 */
    getFullAccess: (): Promise<{ enabled: boolean }> => ipcRenderer.invoke('creative:getFullAccess'),
    setFullAccess: (enabled: boolean): Promise<{ enabled: boolean }> => ipcRenderer.invoke('creative:setFullAccess', enabled),
    onFullAccessChange(cb: (s: { enabled: boolean }) => void) {
      const l = (_: unknown, s: { enabled: boolean }) => cb(s)
      ipcRenderer.on('creative:fullAccess', l)
      return () => {
        ipcRenderer.removeListener('creative:fullAccess', l)
      }
    },
  },
  /** 第三方渲染组件引导：复制官方安装命令 / 打开官方页面 / 用户确认后执行同一条官方命令 / 已装时调用其 CLI */
  components: {
    status: (): Promise<ComponentStatus[]> => ipcRenderer.invoke('components:status'),
    /** 主进程把官方命令写进剪贴板，返回被复制的命令 */
    copyCommand: (id: string): Promise<{ command: string; message: string }> => ipcRenderer.invoke('components:copyCommand', id),
    openOfficial: (id: string): Promise<void> => ipcRenderer.invoke('components:openOfficial', id),
    /** token 来自 status()；确认框里展示过命令全文与目标目录、用户点确认后才调用 */
    installOfficial: (id: string, confirmToken: string): Promise<ComponentInstallResult> => ipcRenderer.invoke('components:installOfficial', id, confirmToken),
    runHypit: (args: string[]): Promise<RunHypitResult> => ipcRenderer.invoke('components:runHypit', args),
    onChange(cb: (s: ComponentStatus[]) => void) {
      const l = (_: unknown, s: ComponentStatus[]) => cb(s)
      ipcRenderer.on('components:changed', l)
      return () => { ipcRenderer.removeListener('components:changed', l) }
    },
  },
  onProgress(cb: (p: { taskId: string; value: number; note?: string }) => void) {
    const l = (_: unknown, p: any) => cb(p)
    ipcRenderer.on('task:progress', l)
    return () => {
      ipcRenderer.removeListener('task:progress', l)
    }
  },
}

contextBridge.exposeInMainWorld('toolbox', api)
export type ToolboxApi = typeof api
