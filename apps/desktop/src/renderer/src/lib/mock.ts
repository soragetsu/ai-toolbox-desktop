/**
 * 浏览器环境兜底：直接用浏览器打开 out/renderer（无 Electron preload）时 window.toolbox 不存在，
 * 这里注入一个 mock，保证页面能渲染、可截图、可点通主要交互，不会白屏。
 */
import type { ToolboxApi, Settings, Asset } from '../../../preload'

const PALETTES = [
  ['#8b5cf6', '#22d3ee', '#0b0b12'],
  ['#f97316', '#facc15', '#1c1917'],
  ['#ec4899', '#8b5cf6', '#111827'],
  ['#10b981', '#22d3ee', '#052e2b'],
  ['#ef4444', '#f59e0b', '#1f0a0a'],
  ['#6366f1', '#a855f7', '#0f0b1f'],
]

/** 生成一张带渐变和简单构图的 SVG 占位图 */
export function mockImage(i: number, label: string, w = 768, h = 768) {
  const [a, b, bg] = PALETTES[i % PALETTES.length]
  const r = Math.min(w, h)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
<radialGradient id="r" cx=".3" cy=".25" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<rect width="100%" height="100%" fill="${bg}"/>
<circle cx="${w * 0.62}" cy="${h * 0.42}" r="${r * 0.3}" fill="url(#g)"/>
<rect x="${w * 0.14}" y="${h * 0.58}" width="${w * 0.5}" height="${h * 0.22}" rx="${r * 0.04}" fill="url(#g)" opacity=".55"/>
<rect width="100%" height="100%" fill="url(#r)"/>
<text x="${w * 0.08}" y="${h * 0.92}" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="${r * 0.05}" fill="#fff" opacity=".85">${label}</text>
</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const SAMPLE_PROMPTS = ['极简风咖啡店海报，暖色调，晨光', '赛博朋克城市夜景，霓虹灯', '国潮风格月饼礼盒包装', '清新日系护肤品主图', '3D 卡通吉祥物，圆润可爱', '高级感香水电商主图']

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
    meta: { prompt, seed: 1000 + i * 37, width: 1024, height: 1024 },
  }))
  let settings: Settings = { imageMode: 'local', comfyUrl: 'http://127.0.0.1:8188', cloudUrl: 'http://127.0.0.1:8787' }
  try { settings = { ...settings, ...JSON.parse(localStorage.getItem('toolbox:settings') ?? '{}') } } catch {}
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  async function generate(input: any) {
    const n = Math.max(1, Math.min(8, input?.count ?? 1))
    for (let i = 0; i <= 10; i++) {
      emit({ taskId: 'image', value: i / 10, note: i < 2 ? '排队中' : i < 10 ? '生成中' : '完成' })
      await sleep(120)
    }
    const seed = input?.seed ?? Math.floor(Math.random() * 2 ** 32)
    const images = Array.from({ length: n }, (_, i) => mockImage(assets.length + i, String(input?.prompt ?? '').slice(0, 8), input?.width ?? 768, input?.height ?? 768))
    images.forEach((p, i) => assets.unshift({ path: p, name: `mock_${Date.now()}_${i}.png`, kind: 'image', size: 0, mtime: Date.now(), meta: { ...input, seed } }))
    return { images, seed }
  }

  // 账号（#3）：默认已登录；URL 带 ?login 时显示登录页
  const authSubs = new Set<(s: { loggedIn: boolean; user: any }) => void>()
  const creditSubs = new Set<(c: number) => void>()
  const mockUser = { id: 1, phone: '13800138000', email: null, credits: 1000, vipUntil: 0, vip: false, maxDevices: 2 }
  let user: typeof mockUser | null = new URLSearchParams(location.search).has('login') ? null : { ...mockUser }
  const setUser = (u: typeof mockUser | null) => { user = u; authSubs.forEach((f) => f({ loggedIn: !!u, user: u })) }
  const ledger = [
    { id: 3, delta: -2, balance: 1000, kind: 'charge', sku: 'llm.chat', note: '预扣 ≈1200 tokens', created_at: now - 600_000 },
    { id: 2, delta: 1002, balance: 1002, kind: 'redeem', sku: null, note: '积分卡', created_at: now - 3_600_000 },
  ]
  const unsub = <T,>(set: Set<T>, f: T) => (set.add(f), () => void set.delete(f))

  const api: ToolboxApi & { __mock: true } = {
    __mock: true,
    auth: {
      state: async () => ({ loggedIn: !!user, user }),
      login: async (account: string) => (await sleep(300), setUser({ ...mockUser, phone: account }), user!),
      register: async (account: string) => (await sleep(300), setUser({ ...mockUser, phone: account }), user!),
      logout: async () => setUser(null),
      redeem: async () => { await sleep(300); throw new Error('浏览器预览模式不支持兑换卡密') },
      me: async () => user,
      ledger: async () => ({ balance: user?.credits ?? 0, items: ledger }),
      onChange: (cb: any) => unsub(authSubs, cb),
      onCredits: (cb: any) => unsub(creditSubs, cb),
    },
    update: {
      status: async () => ({ state: 'idle', version: '0.0.0-preview' }),
      check: async () => ({ state: 'not-available' }),
      download: async () => {},
      install: async () => {},
      onStatus: () => () => {},
    },
    win: { minimize: async () => {}, maximize: async () => {}, close: async () => {} },
    tools: {
      list: async () => [{ name: 'image.generate', description: '根据提示词生成图片（浏览器预览 mock）' }],
      invoke: async (name: string, input: any) => {
        if (name === 'image.generate') return generate(input)
        if (name === 'image.history') return { images: assets.map((a) => ({ path: a.path, prompt: a.meta?.prompt, time: a.mtime })) }
        throw new Error(`浏览器预览模式不支持 ${name}`)
      },
    },
    agent: {
      async chat(messages: any[], onEvent: (e: any) => void) {
        const last = String(messages[messages.length - 1]?.content ?? '')
        const stream = async (text: string) => {
          for (const ch of text.match(/.{1,3}/gsu) ?? []) {
            onEvent({ type: 'text', delta: ch })
            await sleep(15)
          }
        }
        if (/图|海报|画/.test(last)) {
          await stream('好的，我来为你生成 **2 张**咖啡店海报：\n\n')
          const input = { prompt: '极简风咖啡店海报，暖色调，晨光，高级感', width: 896, height: 1152, count: 2 }
          onEvent({ type: 'tool_call', id: 'mock_1', name: 'image.generate', input })
          const output = await generate(input)
          onEvent({ type: 'tool_result', id: 'mock_1', name: 'image.generate', output })
          await stream('已生成完成 ✅\n\n- 风格：极简 / 暖色调\n- 比例：`3:4`，适合朋友圈与小红书\n\n需要我再出一版 **国潮风** 的吗？')
        } else {
          await stream('这是**浏览器预览模式**，没有连接真实的 AI 内核。\n\n在桌面端运行 `pnpm dev` 即可体验完整功能。')
        }
        onEvent({ type: 'done' })
      },
    },
    settings: {
      get: async () => settings,
      set: async (patch: Partial<Settings>) => {
        settings = { ...settings, ...patch }
        localStorage.setItem('toolbox:settings', JSON.stringify(settings))
        return settings
      },
      testComfy: async () => (await sleep(400), { ok: false, error: '浏览器预览模式，无法连接 ComfyUI' }),
      testCloud: async () => (await sleep(400), { ok: false, error: '浏览器预览模式，无法连接云端' }),
    },
    assets: {
      list: async (opts?: { kind?: 'image' | 'video'; limit?: number }) => assets.filter((a) => !opts?.kind || a.kind === opts.kind).slice(0, opts?.limit ?? Infinity),
      reveal: async () => {},
      copy: async () => ({ image: false }),
      url: (p: string) => p,
    },
    onProgress(cb: (p: { taskId: string; value: number; note?: string }) => void) {
      progressSubs.add(cb)
      return () => {
        progressSubs.delete(cb)
      }
    },
  } as any
  ;(window as any).toolbox = api
  console.info('[toolbox] 浏览器环境：已启用 window.toolbox mock')
}

export const isMock = () => Boolean((window as any).toolbox?.__mock)
