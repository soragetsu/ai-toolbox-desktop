/**
 * 参数合并：只接受默认值里有的键、类型一致（数字 / 字符串 / 布尔 / 对象逐层，数组整体替换）；其余进 warnings。
 * 老板手改的参数直接能跑：写错的字段不崩，只提示。
 */
export function mergeParams<T>(defaults: T, input: unknown, path = '', warnings: string[] = []): T {
  if (input === undefined || input === null) return clone(defaults)
  if (typeof input !== 'object' || Array.isArray(input)) {
    warnings.push(`参数 ${path || '（根）'} 应是对象，已忽略`)
    return clone(defaults)
  }
  const out: any = clone(defaults)
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const p = path ? `${path}.${k}` : k
    const d = (defaults as any)?.[k]
    if (!(k in (defaults as any))) { warnings.push(`不认识的参数 ${p}，已忽略`); continue }
    if (v === undefined) continue
    if (d === null || d === undefined) { out[k] = v; continue } // 可选字段：原样收下，由组件自己校验
    if (Array.isArray(d)) {
      if (Array.isArray(v)) out[k] = clone(v)
      else warnings.push(`参数 ${p} 应是数组，已用默认值`)
    } else if (typeof d === 'object') {
      if (v === false && 'enabled' in d) out[k] = { ...out[k], enabled: false }
      else out[k] = mergeParams(d, v, p, warnings)
    } else if (typeof d === typeof v && (typeof v !== 'number' || Number.isFinite(v))) out[k] = v
    else warnings.push(`参数 ${p} 类型不对（应为 ${typeof d}），已用默认值`)
  }
  return out
}

export function oneOf<T extends string>(v: unknown, list: readonly T[], fallback: T, name: string, warnings: string[]): T {
  if (typeof v === 'string' && (list as readonly string[]).includes(v)) return v as T
  if (v !== undefined) warnings.push(`参数 ${name} 只能是 ${list.join(' / ')}，已用 ${fallback}`)
  return fallback
}

export const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)))
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
