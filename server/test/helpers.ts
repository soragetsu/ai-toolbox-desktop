import { createHash } from 'node:crypto'
import { buildApp } from '../src/app'
import { loadConfig, type Config } from '../src/config'

export const SECRET = 'dy-secret-for-test'
export const ADMIN = 'admin-token-for-test'

export type FetchCall = { url: string; init: any; body: any }
export type FetchHandler = (url: URL, init: any, body: any) => { status?: number; json: any } | Promise<{ status?: number; json: any }>

/** 可编程的上游 mock：DeepSeek、生图、抖音开放平台都走这里，测试不访问外网 */
export function mockFetch(handler: FetchHandler) {
  const calls: FetchCall[] = []
  const fn = (async (input: any, init: any = {}) => {
    const url = new URL(String(input))
    let body: any = init.body
    if (typeof body === 'string') {
      try { body = JSON.parse(body) } catch { body = Object.fromEntries(new URLSearchParams(body)) }
    }
    calls.push({ url: url.toString(), init, body })
    const r = await handler(url, init, body)
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fn, calls }
}

export function makeApp(handler: FetchHandler = () => ({ status: 404, json: {} }), { douyin, ...overrides }: Partial<Omit<Config, 'douyin'>> & { douyin?: Partial<Config['douyin']> } = {}) {
  const m = mockFetch(handler)
  const base = loadConfig({ JWT_SECRET: 'test-secret-test-secret-test-secret', ADMIN_TOKEN: ADMIN, DEEPSEEK_API_KEY: 'sk-test', IMAGE_API_URL: 'https://img.example/gen', MAX_DEVICES: '2' })
  const cfg: Config = {
    ...base,
    dbPath: ':memory:',
    logger: false,
    fetch: m.fn,
    tokenRefreshIntervalMs: 0,
    douyin: { ...base.douyin, clientKey: 'ck_test', clientSecret: SECRET, redirectUri: 'https://api.example/oauth/douyin/callback', retryDelaysMs: [1, 1, 1], ...douyin },
    ...overrides,
  }
  const app = buildApp(cfg)
  return { app, calls: m.calls }
}

export async function register(app: ReturnType<typeof makeApp>['app'], account = '13800138000', machineId = 'machine-0001') {
  const r = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { account, password: 'password123', machineId } })
  if (r.statusCode !== 200) throw new Error(`register failed ${r.statusCode} ${r.body}`)
  const j = r.json()
  return { token: j.token as string, user: j.user, auth: { authorization: `Bearer ${j.token}` } }
}

export async function adminCredits(app: ReturnType<typeof makeApp>['app'], userId: number, delta: number) {
  const r = await app.inject({ method: 'POST', url: `/admin/users/${userId}/credits`, headers: { 'x-admin-token': ADMIN }, payload: { delta } })
  if (r.statusCode !== 200) throw new Error(r.body)
  return r.json()
}

export const sign = (raw: string) => createHash('sha1').update(SECRET + raw).digest('hex')
