export class HttpError extends Error {
  constructor(public statusCode: number, message: string) { super(message) }
}
export const httpError = (status: number, msg: string) => new HttpError(status, msg)

export function str(v: unknown, name: string, { min = 1, max = 500 } = {}): string {
  if (typeof v !== 'string') throw httpError(400, `缺少参数 ${name}`)
  const s = v.trim()
  if (s.length < min || s.length > max) throw httpError(400, `参数 ${name} 长度应为 ${min}-${max}`)
  return s
}

export function int(v: unknown, name: string, { min = -Infinity, max = Infinity, def }: { min?: number; max?: number; def?: number } = {}): number {
  if ((v === undefined || v === null || v === '') && def !== undefined) return def
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw httpError(400, `参数 ${name} 应为 ${min}~${max} 的整数`)
  return n
}
