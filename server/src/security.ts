import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

// ---------- 密码：scrypt（N=16384, r=8, p=1） ----------
const N = 16384, R = 8, P = 1, KEYLEN = 64

export function hashPassword(pw: string): string {
  const salt = randomBytes(16)
  const key = scryptSync(pw, salt, KEYLEN, { N, r: R, p: P })
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, n, r, p, salt, key] = stored.split('$')
  if (alg !== 'scrypt' || !salt || !key) return false
  const expected = Buffer.from(key, 'base64')
  const actual = scryptSync(pw, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) })
  return timingSafeEqual(expected, actual)
}

// ---------- JWT（HS256，无第三方依赖） ----------
const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url')

export function signJwt(payload: Record<string, unknown>, secret: string, ttlSec: number): string {
  const now = Math.floor(Date.now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify({ iat: now, exp: now + ttlSec, ...payload }))
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')
  return `${head}.${body}.${sig}`
}

export function verifyJwt<T = Record<string, any>>(token: string, secret: string): (T & { exp: number; iat: number }) | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [head, body, sig] = parts
  const expected = createHmac('sha256', secret).update(`${head}.${body}`).digest()
  const given = Buffer.from(sig, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const h = JSON.parse(Buffer.from(head, 'base64url').toString())
    if (h.alg !== 'HS256') return null
    const p = JSON.parse(Buffer.from(body, 'base64url').toString())
    if (typeof p.exp !== 'number' || p.exp < Math.floor(Date.now() / 1000)) return null
    return p
  } catch {
    return null
  }
}

/** 常量时间比较字符串 */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** 卡密：XXXX-XXXX-XXXX-XXXX，去掉易混字符 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export function genLicenseCode(): string {
  const bytes = randomBytes(16)
  let s = ''
  for (let i = 0; i < 16; i++) {
    s += ALPHABET[bytes[i] % ALPHABET.length]
    if (i % 4 === 3 && i < 15) s += '-'
  }
  return s
}
