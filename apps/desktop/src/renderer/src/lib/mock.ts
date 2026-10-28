/**
 * 浏览器环境兜底：直接用浏览器打开 out/renderer（无 Electron preload）时 window.toolbox 不存在，
 * 这里注入一个 mock，保证页面能渲染、可截图、可点通主要交互，不会白屏。
 */
import type { ToolboxApi, Settings, Asset, LlmProviderInput, LlmProviderView } from '../../../preload'
// 纯数据模块（无 node 依赖），与插件保持一致
import { VIDEO_MODELS } from '@toolbox/plugin-image/src/video-workflows'
import { DEFAULT_GRSAI_IMAGE_MODEL, DEFAULT_GRSAI_VIDEO_MODEL, GRSAI_IMAGE_MODELS, GRSAI_RATIOS, GRSAI_VIDEO_MODELS } from '@toolbox/plugin-image/src/grsai-models'
import { IMAGE_TEMPLATES, applyTemplate } from '@toolbox/plugin-image/src/templates'
import { SUBTITLE_STYLES } from '@toolbox/plugin-editor/src/styles'
import { RATIO_SIZES } from './mock-data'
import { maskKey, normalizeProviderConfig, normalizeSelection, LLM_PRESETS, type LlmProviderConfig, migrateLlmSettings, normalizeFeatureSelections, resolveLlmSelection } from '@toolbox/agent/src/llm/presets'
import { DEFAULT_EXPERT, mergeExperts, sanitizeExpert, type Expert } from '@toolbox/agent/src/experts'
import type { ExpertChatOptions } from '@toolbox/agent/src/experts-runner'
import { createOfficeMock } from './office-mock'

const PALETTES = [
  ['#8b5cf6', '#22d3ee', '#0b0b12'],
  ['#f97316', '#facc15', '#1c1917'],
  ['#ec4899', '#8b5cf6', '#111827'],
  ['#10b981', '#22d3ee', '#052e2b'],
  ['#ef4444', '#f59e0b', '#1f0a0a'],
  ['#6366f1', '#a855f7', '#0f0b1f'],
]

/** 生成一张带渐变和简单构图的 SVG 占位图（不含文字：名称由界面在图片下方展示） */
export function mockImage(i: number, _label: string, w = 768, h = 768) {
  const [a, b, bg] = PALETTES[i % PALETTES.length]
  const r = Math.min(w, h)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
<radialGradient id="r" cx=".3" cy=".25" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<rect width="100%" height="100%" fill="${bg}"/>
<circle cx="${w * 0.62}" cy="${h * 0.42}" r="${r * 0.3}" fill="url(#g)"/>
<rect x="${w * 0.14}" y="${h * 0.58}" width="${w * 0.5}" height="${h * 0.22}" rx="${r * 0.04}" fill="url(#g)" opacity=".55"/>
<rect width="100%" height="100%" fill="url(#r)"/>
</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const SAMPLE_PROMPTS = ['极简风咖啡店海报，暖色调，晨光', '赛博朋克城市夜景，霓虹灯', '国潮风格月饼礼盒包装', '清新日系护肤品主图', '3D 卡通吉祥物，圆润可爱', '高级感香水电商主图']

/** 浏览器预览：产出卡片点开时（files.readText）回放的示例内容，排版与真实拆片报告一致 */
const MOCK_REPORT_MD = `# 拆片报告：冬天手裂口 7 天救回来

> 痛点开场 + 对比实验 + 价格锚点，结尾用评论引导成交。

- 格式：**口播种草（痛点型）**，置信度 86%。开场 3 秒直接点名人群。
- 原片：28.4 秒 · 1080×1920 · 14 个镜头 · 口播 212 字
- 核对：通过 21 条，删除 3 条，降级 1 条，未核对 2 条

## 钩子（开场 3 秒）

- 手法：否定式断言、人群点名
- 口播：「冬天手干到裂口的姐妹看过来」
- 画面：手部特写 + 大字「裂口 7 天」

## 分段时间线

| 时间 | 系统 | 动作 | 服务 |
| --- | --- | --- | --- |
| 0.0–3.2 | hook | 痛点大字弹出 | 留人 |
| 3.2–9.8 | demo | 左右分屏上手对比 | 建立信任 |
| 9.8–20.5 | proof | 7 天记录拼图 | 打消疑虑 |
| 20.5–28.4 | cta | 价格锚点 + 评论引导 | 促单 |

## 复刻建议

**必须保留：**

- 开场 3 秒点名人群
- 对比实验的左右分屏

**必须重做：**

- 把卖点换成我们自己的成分表
- 结尾引导语改成「评论区扣 1」
`

const MOCK_ANALYSIS_JSON = {
  schemaVersion: 2,
  source: { path: '参考爆款.mp4', durationMs: 28400, width: 1080, height: 1920 },
  format: { id: 'pain-point-demo', confidence: 0.86, why: '开场直接点名人群，随后用对比实验证明' },
  hook: { mechanism: ['否定式断言', '人群点名'], visual: '手部特写 + 大字', confidence: 'checked' },
  pacing: { avgShotMs: 2030, cutsInHook: 3, charsPerSecond: 7.5 },
  sections: [
    { id: 's1', phase: '钩子', startMs: 0, endMs: 3200 },
    { id: 's2', phase: '对比', startMs: 3200, endMs: 9800 },
    { id: 's3', phase: '证明', startMs: 9800, endMs: 20500 },
    { id: 's4', phase: '促单', startMs: 20500, endMs: 28400 },
  ],
  transferable: ['开场 3 秒点名人群', '对比实验的左右分屏'],
  notTransferable: ['原片的产品镜头'],
  openQuestions: ['结尾的口播是否需要保留主播口癖？'],
}

export function installMock() {
  if ((window as any).toolbox) return
  const progressSubs = new Set<(p: { taskId: string; value: number; note?: string }) => void>()
  const emit = (p: { taskId: string; value: number; note?: string }) => progressSubs.forEach((f) => f(p))
  const now = Date.now()
  const assets: Asset[] = SAMPLE_PROMPTS.map((prompt, i) => ({
    path: mockImage(i, prompt.slice(0, 8)),
    name: `toolbox_${String(i + 1).padStart(5, '0')}_.png`,
    kind: 'image',
    size: 1_200_000,
    mtime: now - (i + 1) * 3_600_000,
    source: 'assets',
    meta: { prompt, seed: 1000 + i * 37, width: 1024, height: 1024, ratio: '1:1', model: DEFAULT_GRSAI_IMAGE_MODEL, provider: 'grsai' },
  }))
  assets.unshift(
    { path: 'mock_export.mp4', name: '信息流成片-01.mp4', kind: 'video', size: 8_000_000, mtime: now - 30 * 60_000, source: 'exports' },
    { path: 'mock_composite.mp4', name: 'composite.mp4', kind: 'video', size: 6_000_000, mtime: now - 45 * 60_000, source: 'render' },
  )
  let settings: Settings = { imageMode: 'grsai', comfyUrl: 'http://127.0.0.1:8188', cloudUrl: 'http://127.0.0.1:8787', advancedAgent: false, llmAssistant: { providerId: 'cloud' }, llmService: { providerId: 'cloud' }, theme: 'system', reduceTransparency: false, nativeGlass: false, llmDefault: { providerId: 'cloud' }, llmFeatures: {} }
  let savedRaw: Record<string, unknown> = { llmDefault: settings.llmDefault }
  try { savedRaw = JSON.parse(localStorage.getItem('toolbox:settings') ?? '{}'); settings = { ...settings, ...savedRaw } } catch {}
  const q = new URLSearchParams(location.search)
  if (q.has('native')) settings.nativeGlass = true
  // 模型提供方：预览里放一个示例（Key 只保存在内存，只返回掩码，与桌面端一致）
  const ds = LLM_PRESETS[0]
  let providers: LlmProviderConfig[] = [{ id: 'p_demo', name: ds.name, protocol: ds.protocol, baseUrl: ds.baseUrl, models: ds.models, defaultModel: ds.models[0], preset: ds.id }]
  const keys: Record<string, string> = { p_demo: 'sk-demo0000000000abcd' }
  const view = (p: LlmProviderConfig): LlmProviderView => ({ ...p, hasKey: !!keys[p.id], keyMasked: maskKey(keys[p.id]) })
  const persist = () => { try { localStorage.setItem('toolbox:settings', JSON.stringify(settings)) } catch {} }
  const reselect = () => {
    settings = { ...settings, llmDefault: normalizeSelection(settings.llmDefault, providers), llmFeatures: normalizeFeatureSelections(settings.llmFeatures, providers) }
    persist()
  }
  // 与主进程一致：旧预览设置（没有 llmDefault）按 llmAssistant / llmService 迁移
  { const m = migrateLlmSettings(savedRaw, providers); settings = { ...settings, llmDefault: m.llmDefault, llmFeatures: m.llmFeatures } }
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  async function generate(input: any) {
    const n = Math.max(1, Math.min(8, input?.count ?? 1))
    for (let i = 0; i <= 10; i++) {
      emit({ taskId: 'image', value: i / 10, note: i < 2 ? '排队中' : i < 10 ? '生成中' : '完成' })
      await sleep(120)
    }
    const seed = input?.seed ?? Math.floor(Math.random() * 2 ** 32)
    const images = Array.from({ length: n }, (_, i) => mockImage(assets.length + i, String(input?.prompt ?? '').slice(0, 8), input?.width ?? 768, input?.height ?? 768))
    const grsai = settings.imageMode === 'grsai'
    const meta = { ...input, seed, ...(grsai ? { model: input?.model ?? DEFAULT_GRSAI_IMAGE_MODEL, provider: 'grsai' } : {}) }
    images.forEach((p, i) => assets.unshift({ path: p, name: `mock_${Date.now()}_${i}.png`, kind: 'image', size: 0, mtime: Date.now(), source: 'assets', meta }))
    return { images, seed }
  }

  // 账号（#3）：默认已登录；URL 带 ?login 时显示登录页，带 ?offline 时直接进入离线体验模式
  const authSubs = new Set<(s: { loggedIn: boolean; user: any; localMode?: boolean }) => void>()
  const creditSubs = new Set<(c: number) => void>()
  const mockUser = { id: 1, phone: null, email: null, username: 'demo', credits: 1000, vipUntil: 0, vip: false, maxDevices: 2 }
  let user: typeof mockUser | null = new URLSearchParams(location.search).has('login') ? null : { ...mockUser }
  const offlineUser = { id: 0, phone: null, email: '离线体验账号', username: null, credits: 0, vipUntil: 0, vip: false, maxDevices: 1 }
  let localMode = new URLSearchParams(location.search).has('offline')
  const authState = () => (localMode ? { loggedIn: true, user: offlineUser, localMode: true } : { loggedIn: !!user, user, localMode: false })
  const setUser = (u: typeof mockUser | null) => { user = u; authSubs.forEach((f) => f(authState())) }
  const ledger = [
    { id: 3, delta: -2, balance: 1000, kind: 'charge', sku: 'llm.chat', note: '预扣 ≈1200 tokens', created_at: now - 600_000 },
    { id: 2, delta: 1002, balance: 1002, kind: 'redeem', sku: null, note: '积分卡', created_at: now - 3_600_000 },
  ]
  // 预览里没有真实视频：写一条视频素材（卡片显示占位），与桌面端一样进入素材库
  async function generateVideo(i: any) {
    const taskId = i.taskId ?? 'video'
    for (let k = 0; k <= 10; k++) { emit({ taskId, value: k / 10, note: k < 10 ? '生成中' : '完成' }); await sleep(120) }
    const path = `mock_video_${Date.now()}.mp4`
    const refs = i.mode === 't2v' ? [] : [i.image, ...(i.images ?? [])].filter(Boolean)
    assets.unshift({ path, name: 'video.mp4', kind: 'video', size: 0, mtime: Date.now(), source: 'assets', meta: { kind: 'video', prompt: i.prompt, mode: refs.length ? 'i2v' : 't2v', refMode: i.mode, ratio: i.ratio, seconds: i.seconds, model: i.model, provider: i.provider ?? 'grsai' } })
    return path
  }
  const extraTools = mockTools(generate, sleep, generateVideo)
  const unsub = <T,>(set: Set<T>, f: T) => (set.add(f), () => void set.delete(f))

  const api: ToolboxApi & { __mock: true } = {
    __mock: true,
    auth: {
      state: async () => authState(),
      enterOffline: async () => { localMode = true; setUser(null); return authState() },
      login: async (account: string) => (await sleep(300), setUser({ ...mockUser, username: account }), user!),
      register: async (account: string) => (await sleep(300), setUser({ ...mockUser, username: account }), user!),
      logout: async () => { localMode = false; setUser(null) },
      redeem: async () => { await sleep(300); throw new Error('浏览器预览模式不支持兑换卡密') },
      me: async () => (localMode ? offlineUser : user),
      ledger: async () => ({ balance: user?.credits ?? 0, items: ledger }),
      onChange: (cb: any) => unsub(authSubs, cb),
      onCredits: (cb: any) => unsub(creditSubs, cb),
      serverInfo: async () => ({ requireLicenseToRegister: false }),
    },
    update: {
      status: async () => ({ state: 'idle', version: '0.0.0-preview' }),
      check: async () => ({ state: 'not-available' }),
      download: async () => {},
      install: async () => {},
      onStatus: () => () => {},
    },
    // 浏览器预览：?blur 模拟窗口失焦，?maximized 模拟最大化，?native 模拟原生毛玻璃生效（截图 / 调试用）
    win: {
      minimize: async () => {}, maximize: async () => {}, close: async () => {}, relaunch: async () => location.reload(),
      material: async () => (q.has('native')
        ? { supported: true, active: settings.nativeGlass && !settings.reduceTransparency, kind: 'acrylic' as const }
        : { supported: false, active: false, kind: 'none' as const, reason: '浏览器预览无原生材质（需 Windows 11 22H2 及以上）' }),
      state: async () => ({ focused: !q.has('blur') && document.hasFocus(), maximized: q.has('maximized'), platform: 'win32' }),
      onState: (cb: (s: { focused: boolean; maximized: boolean; platform: string }) => void) => {
        const emit = () => cb({ focused: !q.has('blur') && document.hasFocus(), maximized: q.has('maximized'), platform: 'win32' })
        window.addEventListener('focus', emit); window.addEventListener('blur', emit)
        return () => { window.removeEventListener('focus', emit); window.removeEventListener('blur', emit) }
      },
    },
    tools: {
      list: async () => [{ name: 'image.generate', description: '根据提示词生成图片（浏览器预览 mock）' }, { name: 'image.models', description: 'grsai 生图模型' }],
      invoke: async (name: string, input: any) => {
        if (name === 'image.generate') return generate(input)
        if (name === 'image.models') return { models: GRSAI_IMAGE_MODELS, ratios: GRSAI_RATIOS }
        if (name === 'image.templates') return { templates: IMAGE_TEMPLATES.filter((t) => !input?.category || t.category === input.category) }
        if (name === 'image.applyTemplate') return applyTemplate(input?.template, input?.vars, { count: input?.count })
        if (name === 'image.history') return { images: assets.map((a) => ({ path: a.path, prompt: a.meta?.prompt, time: a.mtime })) }
        if (name in extraTools) return extraTools[name](input ?? {})
        throw new Error(`浏览器预览模式不支持 ${name}`)
      },
    },
    douyinView: {
      state: async () => ({ open: true, docked: true, collapsed: false }),
      onState: () => () => {},
      dock: async () => {}, collapse: async () => {}, dragStart: () => {}, drag: () => {},
    },
    agent: {
      // 专家团预览：按 @ / 私聊 / 关键词模拟 speaker、handoff 事件和假回复
      async chat(messages: any[], onEvent: (e: any) => void, opts?: ExpertChatOptions) {
        const team = mockTeam()
        const speak = (expert: string) => onEvent({ type: 'speaker', expert })
        const handoff = (from: string, to: string, reason: string) => (onEvent({ type: 'handoff', from, to, reason }), speak(to))
        if (localMode) {
          speak(opts?.expert ?? opts?.mentions?.[0] ?? DEFAULT_EXPERT)
          onEvent({ type: 'text', delta: '当前是**离线体验模式**，AI 助手需要连接云端服务才能对话。' })
          return onEvent({ type: 'done' })
        }
        const last = String(messages[messages.length - 1]?.content ?? '')
        const stream = async (text: string) => {
          for (const ch of text.match(/.{1,3}/gsu) ?? []) {
            onEvent({ type: 'text', delta: ch })
            await sleep(15)
          }
        }
        const poster = async () => {
          await stream('好的，我来为你生成 **2 张**咖啡店海报：\n\n')
          const input = { prompt: '极简风咖啡店海报，暖色调，晨光，高级感', width: 896, height: 1152, count: 2 }
          onEvent({ type: 'tool_call', id: 'mock_1', name: 'image.generate', input })
          const output = await generate(input)
          onEvent({ type: 'tool_result', id: 'mock_1', name: 'image.generate', output })
          await stream('已生成完成 ✅\n\n- 风格：极简 / 暖色调\n- 比例：`3:4`，适合朋友圈与小红书')
        }
        const cut = async (after: boolean) => {
          await stream(after ? '收到小雅的图。我按「特写 → 产品 → 门店」排节奏，配轻快音乐和字幕。\n\n' : '好的，我来剪，默认竖屏 15 秒。\n\n')
          const input = { clips: ['示例片段-开箱.mp4', '示例片段-细节.mp4'], duration: 15, subtitles: true }
          onEvent({ type: 'tool_call', id: 'mock_2', name: 'editor.batchMix', input })
          await sleep(900)
          onEvent({ type: 'tool_result', id: 'mock_2', name: 'editor.batchMix', output: { outputs: ['示例成片-咖啡店-15s.mp4'] } })
          await stream('成片好了，字幕已加上。想换音乐可以私聊我细调。')
        }
        const subtitle = async () => {
          await stream('好，给刚才的视频加中英双语字幕，英文小一号放在下面。\n\n')
          onEvent({ type: 'tool_call', id: 'mock_3', name: 'editor.subtitle', input: { lang: ['zh', 'en'] } })
          await sleep(900)
          onEvent({ type: 'tool_result', id: 'mock_3', name: 'editor.subtitle', output: { outputs: ['示例成片-咖啡店-双语字幕.mp4'] } })
          await stream('已重新渲染，字幕时间轴和原片对齐 ✅')
        }
        const REPLY: Record<string, () => Promise<void>> = {
          guan: () => stream('这是**浏览器预览模式**，没有连接真实的 AI 内核。\n\n在桌面端运行 `pnpm dev` 即可体验完整功能；也可以 @ 专家看看预览效果。'),
          ya: poster,
          jian: () => (opts?.expert === 'jian' && last.includes('字幕') ? subtitle() : cut(false)),
          nuan: () => stream('先别急着解释。三句话就够：先认错，再给补偿，最后留个联系方式。\n\n> 非常抱歉这次让您失望了，这单已经给您全额退款，方便的话私信我，我当面跟进。'),
          tuo: () => stream('这条差评下面有 **4 条**同城评论在问「还值不值得去」，这是机会。建议先公开回复，我再私信这 4 位送新客券。'),
        }
        for (const e of team) if (!REPLY[e.id]) REPLY[e.id] = () => stream(`我是${e.name}（${e.role}），这是你创建的角色。\n\n这是**浏览器预览模式**，没有连接真实的 AI 内核；在桌面端我会按你写的偏好提示词回答。`)
        const hits = team.filter((e) => e.keywords.some((k) => last.includes(k))).map((e) => e.id)
        if (opts?.expert) {
          speak(opts.expert)
          await (REPLY[opts.expert] ?? REPLY.guan)()
        } else if (opts?.mentions?.length) {
          for (const id of opts.mentions) {
            speak(id)
            await (REPLY[id] ?? REPLY.guan)()
          }
        } else if (hits.includes('ya') && hits.includes('jian')) {
          speak('guan')
          await stream('这件事要小雅和阿剪接力完成，我先请小雅出图。')
          handoff('guan', 'ya', '出海报')
          await poster()
          handoff('ya', 'jian', '图出好了，剪成 15 秒视频')
          await cut(true)
        } else if (hits.length) {
          const to = team.find((e) => e.id === hits[0])!
          speak('guan')
          await stream(`这是${to.role}的活，我请${to.name}来。`)
          handoff('guan', to.id, '按需求处理')
          await REPLY[to.id]()
        } else {
          const prev = [...messages].reverse().find((m) => m.role === 'assistant' && m.name)?.name
          speak(prev && REPLY[prev] ? prev : DEFAULT_EXPERT)
          await REPLY.guan()
        }
        onEvent({ type: 'done' })
      },
      experts: async () => mockTeam(),
      async saveExpert(input: Partial<Expert>) {
        const team = mockTeam()
        const saved = sanitizeExpert(input, team, () => true)
        const custom = team.filter((e) => !e.builtin)
        const i = custom.findIndex((e) => e.id === saved.id)
        saveMockCustom(i >= 0 ? custom.map((e, j) => (j === i ? saved : e)) : [...custom, saved])
        return saved
      },
      async deleteExpert(id: string) {
        saveMockCustom(mockTeam().filter((e) => !e.builtin && e.id !== id))
        return mockTeam()
      },
    },
    settings: {
      get: async () => settings,
      set: async (patch: Partial<Settings>) => {
        // 与主进程一致：命令行能力总开关不能经 settings.set 修改（走 creative.setShell）
        const { 'creative.shell': _ignored, 'creative.customLayer': _ignored2, 'creative.fullAccess': _ignored3, ...rest } = patch
        settings = { ...settings, ...rest }
        reselect()
        return settings
      },
      testComfy: async () => (await sleep(400), { ok: false, error: '浏览器预览模式，无法连接 ComfyUI' }),
      testCloud: async () => (await sleep(400), { ok: false, error: '浏览器预览模式，无法连接云端' }),
    },
    llm: {
      list: async () => ({ providers: providers.map(view), encryption: true }),
      save: async (input: LlmProviderInput) => {
        const prev = providers.find((p) => p.id === input.id)
        const cfg = normalizeProviderConfig(input, prev)
        if (typeof input.apiKey === 'string') { if (input.apiKey.trim()) keys[cfg.id] = input.apiKey.trim(); else delete keys[cfg.id] }
        providers = prev ? providers.map((p) => (p.id === cfg.id ? cfg : p)) : [...providers, cfg]
        return view(cfg)
      },
      remove: async (id: string) => { providers = providers.filter((p) => p.id !== id); delete keys[id]; reselect(); return { ok: true } },
      test: async () => (await sleep(500), { ok: false, error: '浏览器预览模式，无法连接模型服务' }),
      models: async (input: LlmProviderInput) => (await sleep(400), { ok: true, models: LLM_PRESETS.find((p) => p.baseUrl === input.baseUrl)?.models ?? [] }),
    },
    assets: {
      list: async (opts?: { kind?: 'image' | 'video'; limit?: number }) => assets.filter((a) => !opts?.kind || a.kind === opts.kind).slice(0, opts?.limit ?? Infinity),
      reveal: async () => {},
      copy: async () => ({ image: false }),
      url: (p: string) => p,
    },
    files: {
      // 预览里「选择文件」返回示例文件：参考图 / 首帧可显示缩略图，剪辑页可导入片段、字幕后试 AI 识别
      open: async (o?: { kind?: string; multiple?: boolean }) => {
        const pick: Record<string, string[]> = {
          image: ['参考图-产品白底.png'],
          video: ['示例片段-开箱.mp4', '示例片段-细节.mp4', '示例片段-上身.mp4'],
          audio: ['示例BGM-轻快.mp3'],
          subtitle: ['示例字幕.srt'],
        }
        const files = pick[o?.kind ?? ''] ?? []
        return o?.multiple === false ? files.slice(0, 1) : files
      },
      pickFile: async () => [
        { path: 'C:\\Users\\预览\\Videos\\参考爆款.mp4', name: '参考爆款.mp4', kind: 'video' },
        { path: 'C:\\Users\\预览\\Pictures\\产品主图.png', name: '产品主图.png', kind: 'image' },
        { path: 'C:\\Users\\预览\\Documents\\产品资料.pdf', name: '产品资料.pdf', kind: 'file' },
      ],
      pickDir: async () => 'C:\\Users\\预览\\Documents\\扫地机项目',
      pathOf: (f: File) => f.name,
      showInFolder: async () => {},
      openPath: async () => '',
      // 产出预览：按扩展名回放示例内容（真实桌面端走 files:readText 读本机文件）
      readText: async (p: string) => {
        if (/\.(md|markdown)$/i.test(p)) return { text: MOCK_REPORT_MD, truncated: false }
        if (/\.jsonl?$/i.test(p)) return { text: JSON.stringify(MOCK_ANALYSIS_JSON, null, 2), truncated: false }
        return { text: `（浏览器预览示例）${p}\n\n这里显示文本类产出的内容。`, truncated: false }
      },
      // 示例图片文件名（非 data: / http）映射为占位图，其它原样返回
      mediaUrl: (p: string) => (/^(data:|https?:|blob:)/.test(p) || !/\.(png|jpe?g|webp)$/i.test(p) ? p : mockImage(p.length, p, 768, 1024)),
      isDir: async (p: string) => !/\.\w+$/.test(p),
    },
    // 预览模式：对话落盘用 localStorage 代替 userData/chat
    chat: {
      load: async () => { try { return JSON.parse(localStorage.getItem('mock.chat') ?? 'null') } catch { return null } },
      save: async (snapshot: unknown) => { try { localStorage.setItem('mock.chat', JSON.stringify(snapshot)) } catch {} },
    },
    agentStatus: {
      get: async () => {
        const sel = resolveLlmSelection(settings, 'assistant', providers).selection
        const p = providers.find((x) => x.id === sel.providerId)
        const model = p ? { provider: p.name, model: sel.model || p.defaultModel || '', custom: true } : { provider: '官方云端', model: 'deepseek-chat', custom: false }
        return { adapter: 'direct', mode: 'native' as const, advancedAgent: settings.advancedAgent, dshInstalled: false, model }
      },
      onChange: () => () => {},
      installDsh: async () => ({ ok: false, error: '浏览器预览不支持下载高级模式组件' }),
      onInstallProgress: () => () => {},
    },
    onProgress(cb: (p: { taskId: string; value: number; note?: string }) => void) {
      progressSubs.add(cb)
      return () => {
        progressSubs.delete(cb)
      }
    },
  } as any
  installSpeechMock(api, sleep)
  installGrsaiMock(api, sleep)
  installSearchMock(api, sleep)
  // AI 办公室：回放原型同款假脚本（见 office-mock.ts）
  api.office = createOfficeMock()
  // 命令行能力总开关（默认关闭）：只经 creative.setShell 修改
  const shellSubs = new Set<(s: { enabled: boolean }) => void>()
  const clSubs = new Set<(s: ReturnType<typeof clState>) => void>()
  const clState = () => ({ enabled: settings['creative.customLayer'] !== false, isDefault: settings['creative.customLayer'] === undefined, packaged: false })
  api.creative = {
    getShell: async () => ({ enabled: settings['creative.shell'] === true }),
    setShell: async (enabled: boolean) => {
      settings = { ...settings, 'creative.shell': enabled === true }
      const s = { enabled: settings['creative.shell'] === true }
      shellSubs.forEach((f) => f(s))
      return s
    },
    // 自定义动效层（mock 当开发版：未设置 = 开）
    getCustomLayer: async () => clState(),
    setCustomLayer: async (enabled: boolean) => {
      settings = { ...settings, 'creative.customLayer': enabled === true }
      const s = clState()
      clSubs.forEach((f) => f(s))
      return s
    },
    onCustomLayerChange(cb: (s: ReturnType<typeof clState>) => void) {
      clSubs.add(cb)
      return () => {
        clSubs.delete(cb)
      }
    },
    onShellChange(cb: (s: { enabled: boolean }) => void) {
      shellSubs.add(cb)
      return () => {
        shellSubs.delete(cb)
      }
    },
    // 完全权限模式（mock 当默认关闭）
    getFullAccess: async () => ({ enabled: settings['creative.fullAccess'] === true }),
    setFullAccess: async (enabled: boolean) => {
      settings = { ...settings, 'creative.fullAccess': enabled === true }
      return { enabled: settings['creative.fullAccess'] === true }
    },
    onFullAccessChange() {
      return () => {}
    },
  }
  // 第三方渲染组件（Hypit）引导：浏览器预览恒为未安装；「让 Hela 安装」只回一条假日志，不执行任何东西
  const hypitMock = () => ({
    id: 'hypit' as const, name: 'Hypit', installed: false, recommended: '0.3.1', sizeHint: '约 40MB', source: 'official' as const,
    officialUrl: 'https://github.com/hypit-ai/hypit', installCommand: 'npx skills add hypit-ai/hypit -g',
    targetDir: 'C:\\Users\\you\\AppData\\Roaming\\Hela\\components', confirmToken: 'mock-token',
  })
  api.components = {
    status: async () => [hypitMock()],
    copyCommand: async () => {
      const command = hypitMock().installCommand
      try { await navigator.clipboard?.writeText(command) } catch {}
      return { command, message: '已复制，发给我（或你的 agent）就能装' }
    },
    openOfficial: async () => { window.open(hypitMock().officialUrl, '_blank') },
    installOfficial: async () => {
      await sleep(600)
      return { ok: false, log: '浏览器预览不执行安装命令（mock）', status: hypitMock() }
    },
    runHypit: async () => { throw new Error('第三方组件 Hypit 未安装（mock）') },
    onChange: () => () => {},
  }
  ;(window as any).toolbox = api
  console.info('[toolbox] 浏览器环境：已启用 window.toolbox mock')
}

export const isMock = () => Boolean((window as any).toolbox?.__mock)

/** 剪辑 / 生视频 / 客服 / 获客 页面用到的工具的假数据，保证浏览器预览各页面都有内容 */
function mockTools(generate: (input: any) => Promise<{ images: string[]; seed: number }>, sleep: (ms: number) => Promise<unknown>, generateVideo: (input: any) => Promise<string>): Record<string, (input: any) => Promise<any>> {
  const now = Date.now()
  const docs = [
    { id: 'd1', title: '售后政策', source: '售后政策.docx', type: 'docx', createdAt: now - 86_400_000, chunks: 6, chars: 1820, preview: '七天无理由退换货，商品需保持完好…' },
    { id: 'd2', title: '常见问题', source: 'FAQ.md', type: 'md', createdAt: now - 3_600_000, chunks: 12, chars: 4210, preview: '发货时间：工作日 16:00 前下单当天发出…' },
  ]
  let config = { persona: '你是「小助手」，语气亲切专业', welcome: '您好，有什么可以帮您？', handoffKeywords: ['人工', '投诉'], handoffReply: '已为您转接人工客服，请稍候～', fallbackReply: '这个问题我需要确认一下，稍后人工客服会联系您。', autoReply: true, maxChars: 200 }
  const convs = new Map<string, any>()
  const leads = [
    { id: 'l1', kind: 'comment', user: '小鹿', text: '多少钱？怎么买？', score: 92, reason: '明确询价', status: 'new', time: now - 600_000 },
    { id: 'l2', kind: 'message', user: '阿杰', text: '可以加盟吗，想了解一下', score: 85, reason: '合作意向', status: 'new', time: now - 1_800_000 },
    { id: 'l3', kind: 'comment', user: 'Momo', text: '已下单，期待！', score: 40, reason: '已成交客户', status: 'replied', time: now - 7_200_000, replyText: '感谢支持～' },
    { id: 's1', kind: 'search', user: '抖音用户', text: '这款扫地机器人多少钱？哪里能买', score: 90, reason: '明确询价', status: 'new', time: now - 900_000, keyword: '扫地机器人', videoTitle: '2026 扫地机器人横评，这三款闭眼入', videoUrl: null },
  ]
  const keywords: any[] = [
    { id: 'k1', keyword: '扫地机器人', autoReply: false, minScore: 70, patrol: true, createdAt: now - 86_400_000, lastRunAt: now - 900_000, lastResult: { videos: 10, comments: 236, added: 1, replied: 0 } },
  ]
  const upsertKw = (i: any) => {
    let t = keywords.find((k) => k.keyword === i.keyword)
    if (!t) keywords.unshift((t = { id: `k${Date.now()}`, keyword: i.keyword, autoReply: false, minScore: 70, patrol: false, createdAt: Date.now() }))
    for (const f of ['autoReply', 'minScore', 'patrol'] as const) if (i[f] !== undefined) t[f] = i[f]
    return t
  }
  let browserProfile = { industry: '门窗安装', keywords: ['防盗窗', '儿童防坠'], city: '杭州' }
  const browserStats = { date: new Date().toISOString().slice(0, 10), filled: { comment: 1, reply: 0, dm: 0 }, sent: { comment: 0, reply: 0, dm: 0 }, failures: 0 }
  const browserSnapshot = {
    kind: 'video', url: 'https://www.douyin.com/video/123456', loggedIn: true, captcha: false, rulesVersion: 'mock-1', at: now,
    video: { awemeId: '123456', title: '家里有孩子，封阳台和防坠网应该怎么选？', author: '杭州装修老王', ipLocation: '浙江', hashtags: ['装修', '儿童安全'], url: 'https://www.douyin.com/video/123456' },
    comments: [
      { cid: 'c1', user: '小满', userId: 'u1', text: '杭州上门做吗？大概多少钱', ipLocation: '浙江' },
      { cid: 'c2', user: '小林', userId: 'u2', text: '这种会影响采光吗', ipLocation: '江苏' },
    ],
    inbox: [{ type: 'reply', user: '小满', userId: 'u1', text: '想了解一下儿童防坠', awemeId: '123456' }],
  }
  return {
    'video.models': async () => ({ models: Object.values(VIDEO_MODELS), grsai: GRSAI_VIDEO_MODELS }),
    'video.generate': async (i) => {
      const model = i.provider === 'comfy' ? i.model ?? 'wan2.2-5b' : i.model ?? DEFAULT_GRSAI_VIDEO_MODEL
      const path = await generateVideo({ ...i, model })
      if (i.provider === 'comfy') return { videos: [path], provider: 'comfy', model }
      return { videos: [path], provider: 'grsai', model, seconds: i.seconds, resolution: i.resolution }
    },
    'editor.styles': async () => ({ styles: Object.values(SUBTITLE_STYLES), ratios: RATIO_SIZES }),
    'editor.probe': async (i) => ({ items: (i.paths ?? []).map((path: string) => ({ path, duration: 8, width: 1080, height: 1920, hasVideo: true, hasAudio: true, isImage: false, rotation: 0 })) }),
    'editor.batchMix': async () => { await sleep(600); throw new Error('浏览器预览模式无法调用 ffmpeg，请在桌面端使用') },
    'editor.scanFolder': async (i) => (await sleep(300), {
      dir: i.dir, clips: ['开箱', '细节', '上身'].map((n) => `${i.dir}/示例片段-${n}.mp4`), intros: [], outros: [], bgms: [`${i.dir}/BGM/示例BGM-轻快.mp3`], subtitles: [], skipped: 0, truncated: false,
    }),
    'editor.copywrite': async (i) => {
      await sleep(800)
      const product = String(i.product || '这款好物')
      const hooks = ['家人们，今天这个真的要冲！', '还在为选不到好用的发愁？', '别划走，三十秒告诉你值不值！', '同事问了我八遍链接，今天统一回答。', '限时福利，最后三天！']
      const scripts = hooks.slice(0, Math.max(1, Math.min(5, Math.round(i.count ?? 3)))).map((hook, k) => {
        const body = `${product}${i.sellingPoints?.filter(Boolean).length ? `，${i.sellingPoints.filter(Boolean).join('，')}` : '，好用不贵'}，用过的都说回不去了。`
        const cta = '点击左下角链接，马上带回家！'
        const text = [hook, body, cta].join('\n')
        const chars = text.replace(/\s/g, '').length
        const estSeconds = Math.round((chars / 4) * 10) / 10
        return { title: `${product} · 示例 ${k + 1}`, hook, body, cta, text, chars, estSeconds, tooLong: estSeconds > (i.seconds ?? 30) * 1.3 }
      })
      return { scripts, model: '预览示例' }
    },
    // 缩略图：返回一个 .jpg 路径，预览模式下 mediaUrl 会换成占位图
    'editor.thumbs': async (i) => (await sleep(150), { items: (i.paths ?? []).map((path: string) => ({ path, thumb: `thumbs/${path.split(/[\\/]/).pop()}.jpg` })) }),
    'service.listKnowledge': async () => ({ docs }),
    'service.getKnowledge': async () => ({ chunks: ['七天无理由退换货，商品需保持完好、配件齐全。', '质量问题运费由商家承担。'] }),
    'service.addKnowledge': async (i) => { const d = { id: `d${Date.now()}`, title: i.title, source: '粘贴文本', type: 'text', createdAt: Date.now(), chunks: 1, chars: String(i.text).length, preview: String(i.text).slice(0, 40) }; docs.unshift(d); return d },
    'service.importFile': async () => ({ imported: [], failed: [] }),
    'service.deleteKnowledge': async (i) => { const k = i.all ? docs.length : docs.findIndex((d) => d.id === i.id); if (i.all) docs.length = 0; else if (k >= 0) docs.splice(k, 1); return { ok: true } },
    'service.search': async (i) => ({ hits: docs.map((d, k) => ({ docId: d.id, chunkId: `${d.id}-0`, title: d.title, source: d.source, text: d.preview, snippet: d.preview, score: 8 - k * 3 })).filter(() => !!i.query) }),
    'service.getConfig': async () => config,
    'service.saveConfig': async (i) => (config = { ...config, ...i }),
    'service.channels': async () => ({ channels: [
      { id: 'local', name: '本地测试', kind: 'local', state: 'running' },
      { id: 'douyin', name: '抖音私信', kind: 'douyin', state: 'unconfigured', detail: '需在云端配置开放平台应用' },
      { id: 'wecom', name: '企业微信', kind: 'wecom', state: 'unconfigured' },
    ] }),
    'service.simulateIncoming': async (i) => {
      const id = i.conversationId ?? `test-${Date.now()}`
      const c = convs.get(id) ?? { id, userName: i.userName, handoff: false, messages: [{ id: 'w', role: 'bot', text: config.welcome, at: Date.now(), mode: 'welcome' }] }
      c.messages.push({ id: `c${Date.now()}`, role: 'customer', text: i.text, at: Date.now() })
      await sleep(400)
      c.messages.push({ id: `b${Date.now()}`, role: 'bot', text: '（浏览器预览）支持七天无理由退换货，质量问题运费由我们承担～', at: Date.now(), sources: ['售后政策'], mode: 'local' })
      convs.set(id, c)
      return { conversation: c }
    },
    'service.conversations': async (i) => {
      const c = convs.get(i.id) ?? null
      if (c && i.action === 'delete') convs.delete(i.id)
      if (c && i.action === 'takeover') c.handoff = true
      if (c && i.action === 'resume') c.handoff = false
      if (c && i.action === 'reply') c.messages.push({ id: `h${Date.now()}`, role: 'human', text: i.text, at: Date.now() })
      return { conversation: c }
    },
    'leads.accounts': async () => ({ accounts: [{ openId: 'mock-open-id', nickname: '示例门店', avatar: null, status: 'active', expiresAt: now + 10 * 86_400_000 }] }),
    'leads.list': async () => ({ leads }),
    'leads.sync': async () => (await sleep(400), { added: 0, leads }),
    'leads.authorize': async () => { throw new Error('浏览器预览模式不支持抖音授权') },
    'leads.unbindAccount': async () => ({ ok: true }),
    'leads.setStatus': async (i) => { const l: any = leads.find((x) => x.id === i.leadId); if (l) l.status = i.status; return { lead: l } },
    'leads.draftReply': async (i) => (await sleep(400), { draft: '您好～感谢关注！已私信您详细价格和购买方式 😊', leadId: i.leadId }),
    'leads.sendReply': async (i) => { const l: any = leads.find((x) => x.id === i.leadId); if (l?.kind === 'browser') throw new Error('浏览器互动线索不能经官方接口发送，请在 B 档内置浏览器里填入后手动发送'); if (l) Object.assign(l, { status: 'replied', replyText: i.text, repliedAt: Date.now() }); return { lead: l } },
    'leads.exportCsv': async () => ({ csv: 'user,text,score\n小鹿,多少钱？怎么买？,92\n', path: 'leads.csv' }),
    'leads.keywords': async () => ({ keywords }),
    'leads.saveKeyword': async (i) => ({ task: upsertKw(i) }),
    'leads.removeKeyword': async (i) => { const k = keywords.findIndex((t) => t.id === i.id); if (k >= 0) keywords.splice(k, 1); return { ok: k >= 0 } },
    'leads.keywordScan': async (i) => {
      await sleep(800)
      const task = upsertKw(i)
      const result = { videos: 10, comments: 180, added: 0, replied: 0 }
      Object.assign(task, { lastRunAt: Date.now(), lastResult: result })
      return { task, result, leads }
    },
    'leads.browser.open': async () => ({ ok: true }),
    'leads.browser.close': async () => ({ ok: true }),
    'leads.browser.extract': async () => ({ snapshot: browserSnapshot }),
    'leads.browser.profile': async (i) => ({ profile: i.profile ? (browserProfile = i.profile) : browserProfile }),
    'leads.browser.score': async () => ({ result: { score: 88, sameCity: true, reason: '命中防盗窗、儿童防坠，同城' } }),
    'leads.browser.draft': async (i) => {
      await sleep(350)
      return { draft: i.target.kind === 'reply' ? '如果重视采光，可以优先比较细框和网片间距，儿童家庭还要重点看锁具与承重。' : '有孩子的家庭除了材质，还要重点看网片间距、锁具和安装承重，现场尺寸比单看报价更重要。' }
    },
    'leads.browser.fill': async (i) => { browserStats.filled[i.target.kind as keyof typeof browserStats.filled]++; return { result: { ok: true }, stats: browserStats } },
    'leads.browser.inbox': async () => ({ added: 1, leads: [] }),
    'leads.browser.stats': async () => ({ stats: browserStats, profile: browserProfile }),
    'leads.browser.diagnose': async () => ({ file: 'C:\\Users\\预览\\Downloads\\douyin-diagnose-preview.json' }),
    ...leadsAutoMock(sleep),
  }
}

/**
 * 剪辑 · 语音（ASR 字幕 / TTS 配音）mock：editor.asr / editor.tts / editor.voices / editor.saveSrt / editor.readSrt
 * 与 speech:get / speech:save。URL 参数：?speech=off 模拟未配置（自有 Key 模式缺 Key），?speech=own 模拟已填写自有 Key。
 */
function installSpeechMock(api: any, sleep: (ms: number) => Promise<unknown>) {
  const flag = new URLSearchParams(location.search).get('speech')
  const off = flag === 'off'
  const own = off || flag === 'own'
  let speech: any = {
    mode: own ? 'own' : 'cloud',
    vendor: 'volc',
    volc: {
      appId: flag === 'own' ? '8273641' : '',
      hasKey: flag === 'own',
      keyMasked: flag === 'own' ? 'ak-****9f3c' : '',
      hasApiKey: flag === 'own',
      apiKeyMasked: flag === 'own' ? '394e****e4d7' : '',
    },
    openai: { baseUrl: 'https://api.openai.com/v1', hasKey: false, keyMasked: '' },
    defaultVoice: 'zh_female_vv_uranus_bigtts',
    defaultSpeed: 1,
  }
  const keyView = (k: unknown, cur: { hasKey: boolean; keyMasked: string }) =>
    typeof k !== 'string' ? cur : k.trim() ? { hasKey: true, keyMasked: `${k.slice(0, 3)}****${k.trim().slice(-4)}` } : { hasKey: false, keyMasked: '' }
  api.speech = {
    get: async () => ({ settings: speech, encryption: true }),
    save: async (p: any) => {
      const { accessToken, apiKey: volcApiKey, ...volc } = p?.volc ?? {}
      const { apiKey, ...openai } = p?.openai ?? {}
      speech = {
        ...speech, ...p,
        volc: {
          ...speech.volc, ...volc,
          ...(accessToken !== undefined ? { hasKey: Boolean(accessToken), keyMasked: keyView(accessToken, speech.volc).keyMasked } : {}),
          ...(volcApiKey !== undefined ? { hasApiKey: Boolean(volcApiKey), apiKeyMasked: keyView(volcApiKey, speech.volc).keyMasked } : {}),
        },
        openai: { ...speech.openai, ...openai, ...keyView(apiKey, speech.openai) },
      }
      return speech
    },
  }
  const configured = () =>
    speech.mode === 'cloud'
      ? !off
      : speech.vendor === 'volc'
        ? Boolean(speech.volc.hasApiKey || (speech.volc.appId && speech.volc.hasKey))
        : speech.openai.hasKey
  const guard = () => {
    if (!configured()) throw new Error('未配置语音服务：请到「设置 · 剪辑 · 语音」中配置')
  }
  const voices = [
    { id: 'zh_female_vv_uranus_bigtts', name: 'Vivi 2.0', gender: 'female' },
    { id: 'zh_female_xiaohe_uranus_bigtts', name: '小何 2.0', gender: 'female' },
    { id: 'zh_male_m191_uranus_bigtts', name: '云舟 2.0', gender: 'male' },
    { id: 'zh_male_taocheng_uranus_bigtts', name: '小天 2.0', gender: 'male' },
  ]
  const LINES = ['家人们看过来', '这款是今年的爆款', '限时五折', '点击左下角链接', '马上抢购']
  /** 生成一段正弦波 wav（blob URL），供试听 */
  const tone = (sec: number) => {
    const rate = 8000, n = Math.round(rate * Math.min(sec, 15))
    const buf = new DataView(new ArrayBuffer(44 + n * 2))
    const str = (o: number, t: string) => [...t].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)))
    str(0, 'RIFF'); buf.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); buf.setUint32(16, 16, true); buf.setUint16(20, 1, true); buf.setUint16(22, 1, true)
    buf.setUint32(24, rate, true); buf.setUint32(28, rate * 2, true); buf.setUint16(32, 2, true); buf.setUint16(34, 16, true); str(36, 'data'); buf.setUint32(40, n * 2, true)
    for (let i = 0; i < n; i++) buf.setInt16(44 + i * 2, Math.sin((i / rate) * 2 * Math.PI * 330) * 3000, true)
    // blob: URL（页面 CSP 的 media-src 不允许 data:）
    return URL.createObjectURL(new Blob([buf.buffer], { type: 'audio/wav' }))
  }
  const tools: Record<string, (i: any) => Promise<any>> = {
    'editor.voices': async () => (guard(), { voices }),
    'editor.asr': async (i) => {
      await sleep(500)
      guard()
      const s0 = i.start ?? 0, d = Math.min(i.duration ?? 8, 8)
      const cues = LINES.slice(0, 3 + (String(i.source).length % 3)).map((text, k, a) => ({ start: +(s0 + (d * k) / a.length).toFixed(2), end: +(s0 + (d * (k + 1)) / a.length).toFixed(2), text }))
      return { cues, srtPath: 'subtitles/mock.srt', duration: d }
    },
    'editor.tts': async (i) => {
      await sleep(600)
      guard()
      const parts = String(i.text ?? '').split(/(?<=[。！？!?；;])/).map((x) => x.trim()).filter(Boolean)
      let t = 0
      const sentences = parts.map((text) => { const d = text.length / (4.2 * (i.speed ?? 1)); const s = { text, start: +t.toFixed(2), end: +(t + d).toFixed(2) }; t += d; return s })
      return { path: tone(t), duration: +t.toFixed(2), sentences, format: 'mp3' }
    },
    'editor.saveSrt': async (i) => ({ path: `subtitles/${i.name ?? 'subtitles'}.srt` }),
    'editor.readSrt': async () => ({ cues: LINES.map((text, k) => ({ start: k * 1.6, end: k * 1.6 + 1.5, text })) }),
    // 读片 · 拆片报告（固定结构化结果）
    'clone.read': async (i) => {
      await sleep(800)
      const id = i?.taskId ?? 'analyze-mock'
      const dir = `assets/${id}`
      return {
        path: `${dir}/拆片报告.md`, outputs: [`${dir}/analysis.json`, `${dir}/timeline.json`], dir, taskId: id, cached: false,
        calls: i?.depth === 'quick' ? 3 : 8, images: i?.depth === 'quick' ? 7 : 24, provider: '官方云端', model: 'deepseek-flash',
        summary: { format: 'listicle', thesis: '三条反常识清单，越往后越扎心', hook: ['否定式断言', '人群点名'], sections: 4, events: 18, texts: 9, checks: { passed: 21, dropped: 3, downgraded: 1, unverified: 2 }, openQuestions: 2 },
        warnings: [],
      }
    },
    // 复刻模板（固定摘要）
    'clone.template': async (i) => {
      await sleep(300)
      const id = i?.taskId ?? 'analyze-mock'
      const slots = [['hook', '数字钩子', [8, 16]], ['item1', '第一条', [20, 40]], ['items', '中间几条', [40, 90]], ['final', '压轴', [20, 40]], ['cta', '号召', [6, 14]]]
      return {
        path: i?.taskId || !i?.format ? `assets/${id}/template.json` : `clone/templates/${i.format}.json`, reused: false,
        summary: {
          format: i?.format ?? 'listicle',
          slots: slots.map(([sid, name, chars]) => ({ id: sid, name, chars })),
          marks: [
            { name: 'hook', cue: 'hook', meaning: '开场钩子', range: true, required: true },
            { name: 'reveal', cue: 'final', meaning: '揭晓 / 压轴的答案', range: true, required: true },
            { name: 'cta', cue: 'cta', meaning: '结尾号召', range: false, required: true },
          ],
          events: 9, estimateMs: 21000,
        },
        warnings: [],
      }
    },
    'clone.script': async (i) => {
      await sleep(500)
      const id = i?.taskId ?? i?.project ?? 'mock'
      const slots = [{ id: 'hook', text: '{hook}选这款真的省心！' }]
      return { path: `clone/${id}/script.json`, script: { slots }, slots: slots.map((x) => ({ ...x, chars: 9, estimateMs: 2000 })), calls: 1, provider: '官方云端', model: 'deepseek', warnings: [] }
    },
    'clone.voice': async (i) => {
      await sleep(600)
      const project = i?.project ?? 'mock'
      const dir = `clone/${project}/voice`
      const slots = Array.isArray(i?.script?.slots) ? i.script.slots : [{ id: 'hook', text: '{hook}选这款真的省心！' }]
      const voice = Object.fromEntries(slots.map((s: any) => [s.id, { durationMs: 2200, words: [{ text: '选', startMs: 0, endMs: 400 }, { text: '这', startMs: 400, endMs: 800 }, { text: '款', startMs: 800, endMs: 1200 }] }]))
      return { path: `${dir}/voice.json`, timelinePath: `${dir}/target-timeline.json`, audio: `${dir}/voice.mp3`, durationMs: 2200, voice, timeline: { fps: 30, totalFrames: 66, durationMs: 2200, slots: [], units: [], marks: {}, events: [], warnings: [] }, warnings: [] }
    },
    'clone.assets': async (i) => {
      await sleep(700)
      const project = i?.project ?? 'mock'
      const nodes = [{ id: 'main', role: 'main', kind: 'image', depth: 0, path: 'assets/mock-main/image_1.png', hash: 'mock-main', cached: false }]
      return { path: `clone/${project}/assets.json`, graph: { schemaVersion: 1, kind: 'clone.assets', project, maxDepth: 2, nodes, edges: [] }, generated: 1, reused: 0, outputs: nodes.map((x) => x.path) }
    },
    'clone.build': async (i) => {
      await sleep(900)
      const id = i?.buildId ?? 'mock-build'
      const dir = `clone/${i?.project ?? 'mock'}/builds/${id}`
      return { id, dir, recordPath: `${dir}/build.json`, base: `${dir}/base.mp4`, timeline: `${dir}/target-timeline.json`, composite: `${dir}/composite.mp4`, layer: `${dir}/render/layer.mov`, warnings: [], outputs: [`${dir}/composite.mp4`] }
    },
    // 动画层渲染（固定结果：20 秒竖屏）
    'render.layer': async (i) => {
      await sleep(900)
      const id = 'mock0render01'
      const dir = `render/${id}`
      return {
        id, dir, layer: `${dir}/layer${i?.codec === 'vp9' ? '.webm' : '.mov'}`, ...(i?.base ? { composite: `${dir}/composite.mp4` } : {}), sfxTrack: `${dir}/sfx.wav`,
        sfx: [{ frame: 182, kind: 'appear', source: 'ranking-board:电池不到四千' }, { frame: 318, kind: 'appear', source: 'ranking-board:没有防抖' }, { frame: 470, kind: 'hit', source: 'e5' }],
        width: i?.width ?? 1080, height: i?.height ?? 1920, fps: 30, totalFrames: 600, uniqueFrames: 512, shards: 2,
        timings: { planMs: 60, captureMs: 52000, encodeMs: 6000, sfxMs: 200, compositeMs: 18000, totalMs: 76260 },
        skipped: [], warnings: [],
      }
    },
    // 自定义层预览（固定结果：3 帧、自检通过）
    'render.preview': async (i) => {
      await sleep(600)
      const dir = 'render/preview-mock0custom'
      return { ok: true, layer: i?.dir ?? 'motion/mock', hash: 'mock0custom0001', durationFrames: 60, frames: [0, 29, 59].map((f) => ({ frame: f, path: `${dir}/f${String(f).padStart(6, '0')}.png` })), determinism: 'ok', warnings: [] }
    },
    // 动画模板清单（简化：只列示例名）
    'render.templates': async () => ({
      components: [{ id: 'headline', label: '关键词大字', params: {} }, { id: 'ranking', label: '榜单', params: {} }],
      custom: { summary: '自定义层：layer.json + main.js（window.__frame(f, ctx)），先 render.preview 再出片', examples: [{ name: 'bar-chart', title: '柱状图生长' }, { name: 'counter', title: '数字滚动 + 粒子' }, { name: 'shape-sequence', title: '图形依次出现（CSS 动画）' }] },
    }),
  }
  const invoke = api.tools.invoke
  api.tools.invoke = async (name: string, input: any) => (name in tools ? tools[name](input ?? {}) : invoke(name, input))
}

/** 获客 C 档浏览器托管 mock：leads.auto.*（风险确认、状态、待发队列、上限） */
function leadsAutoMock(sleep: (ms: number) => Promise<unknown>): Record<string, (input: any) => Promise<any>> {
  const now = Date.now()
  const defaults = { comment: 30, dm: 20 }, hard = { comment: 50, dm: 30 }
  let limits = { ...defaults }
  let consentAt: number | undefined
  const run = { running: false, browsing: false, paused: false, pauseReason: undefined as string | undefined, activity: '未开始', browsed: 0, phase: 'idle' }
  const settings = { source: 'feed', dwellMs: 8000, gapMs: 60000, minScore: 60, replyMinScore: 70, sameCityOnly: false, maxVideos: 20, includeInbox: true } as any
  const video = { awemeId: 'v1', title: '防盗窗怎么选材，不锈钢还是铝合金', author: '装修老王', ipLocation: '浙江', url: 'https://www.douyin.com/video/v1' }
  const item = (id: string, kind: string, text: string, extra: any = {}) => ({ id, target: { kind, awemeId: 'v1' }, text, status: 'pending', createdAt: now - Number(id.slice(1)) * 60_000, similarity: 0.1, similar: false, ...extra })
  const queue: any[] = [
    item('q1', 'comment', '选不锈钢的话看壁厚，2 毫米以上更耐用；铝合金轻但要注意防锈涂层', { video, score: 86, sameCity: true, reason: '标题含防盗窗' }),
    item('q2', 'reply', '价格主要看面积和材质，方便的话私信说下户型，帮你估一下', { video, comment: { cid: 'c1', user: '小鹿', text: '这个多少钱一平？' }, score: 90, reason: '明确询价' }),
    item('q3', 'reply', '需要的话加我vx详聊', { video, comment: { cid: 'c2', user: '阿杰', text: '能上门量尺寸吗' }, score: 85, reason: '咨询服务', contact: '含微信 / 电话等联系方式' }),
    item('q4', 'dm', '您好，看到您问能不能上门，我们周末可以安排，方便说下小区吗？', { target: { kind: 'dm', userId: 'u9' }, inbox: { type: 'reply', user: '张三', text: '你们能上门吗' }, reason: '回复了你' }),
    item('q5', 'comment', '选不锈钢的话看壁厚，2 毫米以上更耐用', { video: { ...video, title: '隐形防盗窗安装实拍' }, score: 80, similarity: 0.72, similar: true }),
    item('q6', 'comment', '儿童房建议做隐形网，钢丝间距不超过 5 厘米', { video, status: 'sent', sentAt: now - 3_600_000 }),
  ]
  const used = () => ({ comment: 6 + queue.filter((q) => q.status === 'sent' && q.target.kind !== 'dm').length, dm: 2 + queue.filter((q) => q.status === 'sent' && q.target.kind === 'dm').length })
  const need = () => { if (!consentAt) throw new Error('请先阅读并确认浏览器托管的风险说明') }
  const status = () => {
    const u = used()
    const score = Math.min(100, Math.round(35 * u.comment / 30 + 25 * u.dm / 20 + 10))
    const counts: any = { pending: 0, confirmed: 0, sending: 0, sent: 0, failed: 0 }
    for (const q of queue) counts[q.status]++
    return {
      consent: {
        accepted: !!consentAt, at: consentAt, version: 'mock', title: '开启浏览器托管前，请先了解以下风险', checkbox: '我已了解上述风险，并自行承担使用托管模式的后果',
        items: ['浏览器托管不是抖音官方接口，平台可能限流、限制评论或封号，风险由账号持有人承担。', '抖音网页改版期间功能可能暂时失效。', '不要在评论 / 私信里留微信号、电话，不要发重复内容。', '建议每天评论不超过 30 条、私信不超过 20 条；最多 50 / 30 条。'],
      },
      browserReady: false, dmSendReady: true, ...run, lastError: undefined, settings, limits, defaults, hard, used: u, today: { failures: 0 },
      risk: { score, level: score >= 70 ? 'red' : score >= 40 ? 'yellow' : 'green', tip: score >= 40 ? '内容相似度偏高，建议改写标红的内容，请留意' : '今日风险较低，继续保持内容差异化、别留联系方式' },
      counts,
    }
  }
  return {
    'leads.auto.status': async () => status(),
    'leads.auto.consent': async (i) => { consentAt = i.accept ? Date.now() : undefined; if (!i.accept) Object.assign(run, { paused: true, pauseReason: '已撤销风险确认' }); return status() },
    'leads.auto.start': async (i) => {
      need(); await sleep(300)
      if (i.source === 'search' && !String(i.keyword ?? '').trim()) throw new Error('关键词搜索模式需要填写关键词')
      Object.assign(settings, { source: i.source ?? settings.source, keyword: i.keyword, sameCityOnly: !!i.sameCityOnly, gapMs: (i.gapSeconds ?? 60) * 1000 })
      Object.assign(run, { running: true, browsing: true, paused: false, pauseReason: undefined, phase: 'browsing', activity: '正在浏览第 1 个视频（预览模式）', browsed: 0 })
      return status()
    },
    'leads.auto.pause': async () => (need(), Object.assign(run, { paused: true, pauseReason: '已手动暂停', activity: '已手动暂停' }), status()),
    'leads.auto.resume': async () => (need(), Object.assign(run, { paused: false, pauseReason: undefined, activity: '继续运行' }), status()),
    'leads.auto.queue': async (i) => (need(), { items: queue.filter((q) => !i.status || q.status === i.status) }),
    'leads.auto.updateItem': async (i) => {
      need()
      const q = queue.find((x) => x.id === i.id)
      if (!q) throw new Error('队列里没有这一条')
      Object.assign(q, { text: String(i.text).trim(), status: 'pending', contact: /微信|vx|wx|\d{7,}/i.test(i.text) ? '含微信 / 电话等联系方式' : undefined, similar: false, similarity: 0.1 })
      return { item: q }
    },
    'leads.auto.removeItem': async (i) => { need(); const k = queue.findIndex((x) => x.id === i.id); if (k >= 0) queue.splice(k, 1); return { ok: true } },
    'leads.auto.confirm': async (i) => {
      need()
      const picked = queue.filter((q) => (i.all || i.ids?.includes(q.id)) && (q.status === 'pending' || q.status === 'failed'))
      const ok = picked.filter((q) => !q.contact)
      for (const q of ok) q.status = 'confirmed'
      // 预览模式：模拟逐条发送
      ok.forEach((q, k) => setTimeout(() => { q.status = 'sent'; q.sentAt = Date.now() }, 1500 * (k + 1)))
      return { confirmed: ok.map((q) => q.id), skipped: [...picked.filter((q) => q.contact).map((q) => ({ id: q.id, reason: `${q.contact}，请修改后再确认` }))] }
    },
    'leads.auto.limits': async (i) => {
      need()
      for (const k of ['comment', 'dm'] as const) {
        if (i[k] === undefined) continue
        if (i[k] > hard[k]) throw new Error(`${k === 'comment' ? '评论' : '私信'}每日上限不能超过 ${hard[k]} 条`)
        limits = { ...limits, [k]: Number(i[k]) }
      }
      return { limits, defaults, hard }
    },
  }
}

/** 生图 / 生视频 · grsai 自有 Key mock：grsai:get / save / test。URL 参数 ?grsai=own 模拟已填写自己的 Key */
function installGrsaiMock(api: any, sleep: (ms: number) => Promise<unknown>) {
  const own = new URLSearchParams(location.search).get('grsai') === 'own'
  let grsai: any = { mode: own ? 'own' : 'cloud', node: 'global', hasKey: own, keyMasked: own ? 'sk-****8f2a' : '' }
  api.grsai = {
    get: async () => ({ settings: grsai, encryption: true }),
    save: async ({ apiKey, ...p }: any) => {
      grsai = { ...grsai, ...p }
      if (typeof apiKey === 'string') grsai = { ...grsai, hasKey: !!apiKey.trim(), keyMasked: apiKey.trim() ? `${apiKey.slice(0, 3)}****${apiKey.trim().slice(-4)}` : '' }
      return grsai
    },
    test: async () => (await sleep(400), { ok: false, error: '浏览器预览模式，无法连接 grsai' }),
  }
}

/** 专家团预览：自建角色存在 localStorage，读写失败时退回只有内置专家 */
const MOCK_EXPERTS_KEY = 'toolbox:experts'
function mockTeam(): Expert[] {
  try { return mergeExperts(JSON.parse(localStorage.getItem(MOCK_EXPERTS_KEY) ?? '[]'), () => true) } catch { return mergeExperts([]) }
}
function saveMockCustom(list: Expert[]) {
  try { localStorage.setItem(MOCK_EXPERTS_KEY, JSON.stringify(list)) } catch {}
}

/** 联网搜索 · 自用 DeepSeek Key mock：search:get / save / test。URL 参数 ?search=own 模拟已填写自己的 Key */
function installSearchMock(api: any, sleep: (ms: number) => Promise<unknown>) {
  const own = new URLSearchParams(location.search).get('search') === 'own'
  let search: any = { mode: own ? 'own' : 'cloud', hasKey: own, keyMasked: own ? 'sk-****3c9d' : '' }
  api.search = {
    get: async () => ({ settings: search, encryption: true }),
    save: async ({ apiKey, ...p }: any) => {
      search = { ...search, ...p }
      if (typeof apiKey === 'string') search = { ...search, hasKey: !!apiKey.trim(), keyMasked: apiKey.trim() ? `${apiKey.slice(0, 3)}****${apiKey.trim().slice(-4)}` : '' }
      return search
    },
    test: async () => (await sleep(400), { ok: false, error: '浏览器预览模式，无法联网搜索' }),
  }
}
