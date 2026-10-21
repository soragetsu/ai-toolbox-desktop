/**
 * 端到端自测：server（流式透传）+ DirectAdapter（SSE 解析 + 工具循环）+ 生图插件（grsai / 本地 ComfyUI / 云端 ComfyUI 三种模式）+ grsai 生视频。
 * 依赖 dev-mocks 提供的 Mock DeepSeek / Mock ComfyUI / Mock grsai。
 * 用法：pnpm --filter @toolbox/server e2e
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DirectAdapter, AgentCore, type AgentEvent } from '../../packages/agent/src/index'
import imagePlugin, { listAssets } from '../../plugins/image/src/index'
import type { PluginContext } from '../../packages/plugin-sdk/src/index'

const SERVER = 'http://127.0.0.1:8799'
const dbDir = mkdtempSync(join(tmpdir(), 'toolbox-e2e-db-'))
const procs = [
  spawn(process.execPath, ['--import', 'tsx', 'src/dev-mocks.ts'], { env: { ...process.env, MOCK_COMFY_MS: '1500', MOCK_GRSAI_MS: '1500' }, stdio: 'inherit' }),
  spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'src/index.ts'], {
    env: {
      ...process.env, PORT: '8799', HOST: '127.0.0.1', NODE_ENV: 'development', DB_PATH: join(dbDir, 'e2e.db'), JWT_SECRET: 'e2e-secret-e2e-secret-e2e-secret-e2e', SIGNUP_BONUS: '1000',
      DOUYIN_TOKEN_REFRESH_MS: '0', DEEPSEEK_API_KEY: 'mock', DEEPSEEK_BASE_URL: 'http://127.0.0.1:9701', COMFY_CLOUD_URL: 'http://127.0.0.1:9702',
      GRSAI_API_KEY: 'mock', GRSAI_BASE_URL: 'http://127.0.0.1:9703',
    },
    stdio: 'ignore',
  }),
]
const cleanup = () => procs.forEach((p) => p.kill())
const assert = (c: unknown, m: string) => { if (!c) throw new Error('断言失败：' + m); console.log('  ✓', m) }

async function waitUp(url: string) {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(url)).status < 500) return } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('启动超时 ' + url)
}

async function main() {
  await Promise.all([waitUp(`${SERVER}/health`), waitUp('http://127.0.0.1:9702/system_stats'), waitUp('http://127.0.0.1:9703/')])
  const dataDir = mkdtempSync(join(tmpdir(), 'toolbox-e2e-'))
  const progress: number[] = []
  // 注册新账号（SIGNUP_BONUS=1000）拿 JWT，再登录一次确认登录接口可用
  const cred = { account: `e2e${Date.now()}@example.com`, password: 'password123', machineId: 'e2e-machine-0001' }
  const reg = await fetch(`${SERVER}/v1/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cred) })
  assert(reg.ok, `注册账号（${reg.status}）`)
  const login: any = await (await fetch(`${SERVER}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cred) })).json()
  assert(typeof login.token === 'string' && login.user.credits === 1000, '登录拿到 JWT，赠送 1000 积分')
  const token = login.token as string
  const unauth = await fetch(`${SERVER}/v1/llm/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert(unauth.status === 401, '未带令牌调用付费接口返回 401')
  const cloudFetch = (p: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${token}`)
    return fetch(`${SERVER}${p}`, { ...init, headers })
  }
  const ctx: PluginContext = {
    dataDir,
    settings: { imageMode: 'grsai', comfyUrl: 'http://127.0.0.1:9702', cloudUrl: SERVER },
    log: () => {},
    progress: (_t, v) => progress.push(v),
    cloudFetch,
    cloud: async (p, body) => (await cloudFetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(),
  }
  const core = new AgentCore(new DirectAdapter(ctx), ctx)
  await core.use(imagePlugin)

  for (const mode of ['grsai', 'local', 'cloud'] as const) {
    console.log(`\n[${mode}] 帮我生成 2 张咖啡店海报`)
    ctx.settings.imageMode = mode // 模拟设置页修改，插件应立即生效
    progress.length = 0
    const events: AgentEvent[] = []
    await core.chat([{ role: 'user', content: '帮我生成 2 张咖啡店海报' }], (e) => events.push(e))
    const texts = events.filter((e) => e.type === 'text')
    const call = events.find((e) => e.type === 'tool_call') as any
    const result = events.find((e) => e.type === 'tool_result') as any
    assert(!events.some((e) => e.type === 'error'), '无 error 事件')
    assert(texts.length > 5, `text 事件逐 token 推送（${texts.length} 个 delta）`)
    assert(call?.name === 'image.generate' && call.input.count === 2 && call.id === 'call_1', '分片 tool_calls 正确拼接为 image.generate({count:2})')
    assert(result?.id === call.id && result.output.images.length === 2, '工具结果与调用 id 对应，返回 2 张图片')
    assert(result.output.images.every((p: string) => existsSync(p) && statSync(p).size > 100), '图片已下载到 dataDir/assets')
    assert(progress.length > 0 && progress[progress.length - 1] === 1, `上报进度 ${progress.length} 次，最终 100%`)
    const after = events.slice(events.indexOf(result)).filter((e) => e.type === 'text').map((e: any) => e.delta).join('')
    assert(after.includes('2 张'), '工具结果回填后模型继续流式回复')
    assert(events[events.length - 1].type === 'done', '以 done 结束')
  }
  const assets = await listAssets(dataDir, { kind: 'image' })
  assert(assets.length === 6 && assets[0].meta?.prompt && assets[0].mtime >= assets[5].mtime, '素材库按时间倒序列出 6 张，含 meta.json 提示词')
  assert(assets.filter((a) => a.meta?.provider === 'grsai').length === 2, 'grsai 生成的 2 张带 provider=grsai 元数据')

  console.log('\n[grsai] 生视频（默认通道）')
  const video = imagePlugin.tools.find((t) => t.name === 'video.generate')!
  const vr: any = await video.run({ prompt: '咖啡冒着热气', seconds: 5, ratio: '9:16', taskId: 'e2e-video' }, ctx)
  assert(vr.provider === 'grsai' && vr.model === 'agnes-video-2.5' && existsSync(vr.videos[0]), `video.generate 默认走 grsai，下载到 ${vr.videos[0]}`)

  console.log('\n[server] 非流式兼容')
  const r: any = await ctx.cloud('/v1/llm/chat', { messages: [{ role: 'user', content: '你好' }] })
  assert(r.choices[0].message.content.includes('mock'), '/v1/llm/chat 非流式返回 JSON')
  const me: any = await (await cloudFetch('/v1/me')).json()
  const credits = me.user?.credits ?? me.credits
  assert(credits < 1000, `云端已扣积分（剩余 ${credits}）`)
  const ledger: any = await (await cloudFetch('/v1/credits/ledger')).json()
  const skus = new Set(ledger.items.filter((i: any) => i.kind === 'charge').map((i: any) => i.sku))
  assert(skus.has('llm.chat') && skus.has('comfy.image') && skus.has('grsai.image') && skus.has('grsai.video'), '流水含 llm.chat（流式结算）、comfy.image（云端 ComfyUI 按张）、grsai.image / grsai.video')
  assert(ledger.items.some((i: any) => i.kind === 'refund' && /实际用量|估算/.test(i.note ?? '')), '流式按 usage 帧多退少补')

  console.log('\n[server] 流式中途断开')
  const before = ledger.balance
  const ac = new AbortController()
  const sr = await cloudFetch('/v1/llm/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: '讲个很长的故事' }] }), signal: ac.signal })
  assert(sr.headers.get('content-type')?.includes('text/event-stream'), '返回 SSE')
  const rd = sr.body!.getReader()
  await rd.read()
  ac.abort()
  await new Promise((r) => setTimeout(r, 800))
  const after2: any = await (await cloudFetch('/v1/credits/ledger')).json()
  assert(after2.balance <= before && before - after2.balance <= 2, `断开后已结算，未多扣（${before} → ${after2.balance}）`)
  console.log('\n全部通过 ✅')
}

main().then(() => (cleanup(), process.exit(0)), (e) => (console.error(e), cleanup(), process.exit(1)))
