/**
 * 极简 JSON Schema 校验（不加依赖）：只支持读片各轮用到的子集——
 * type（可为数组）、enum、required、properties、items、minItems、maxItems、minimum、maximum。多余字段放行。
 */
export interface Schema {
  type?: SchemaType | SchemaType[]
  enum?: readonly (string | number | boolean | null)[]
  required?: string[]
  properties?: Record<string, Schema>
  items?: Schema
  minItems?: number
  maxItems?: number
  minimum?: number
  maximum?: number
  description?: string
}
type SchemaType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'

const typeOf = (v: unknown): SchemaType => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : (typeof v as SchemaType))

export function normalize(v: unknown, s: Schema, onDrop?: () => void): unknown {
  if (Array.isArray(v) && s.items) {
    const question = s.items.type === 'object' && s.items.required?.includes('q')
    return v.flatMap((x) => {
      if (question && typeof x === 'string') return [{ q: x }]
      if (question && x && typeof x === 'object' && !Array.isArray(x)) {
        const item = x as Record<string, unknown>
        const q = ['q', 'question', 'text', 'title'].map((k) => item[k]).find((text) => typeof text === 'string' && text.trim())
        if (!q) { onDrop?.(); return [] }
        return [normalize({ ...item, q }, s.items!, onDrop)]
      }
      return [normalize(x, s.items!, onDrop)]
    })
  }
  if (!v || typeof v !== 'object' || !s.properties) return v
  const out = { ...(v as Record<string, unknown>) }
  for (const [k, sub] of Object.entries(s.properties)) {
    if (out[k] === null && !s.required?.includes(k)) delete out[k]
    else if (out[k] !== undefined) out[k] = normalize(out[k], sub, onDrop)
  }
  return out
}

/** 返回错误列表（空 = 通过），路径形如 $.events[2].at */
export function validate(v: unknown, s: Schema, path = '$', out: string[] = []): string[] {
  if (out.length >= 20) return out
  if (s.type) {
    const types = Array.isArray(s.type) ? s.type : [s.type]
    const t = typeOf(v)
    const ok = types.includes(t) || (t === 'integer' && types.includes('number'))
    if (!ok) {
      out.push(`${path} 应为 ${types.join(' / ')}，实际是 ${t}`)
      return out
    }
  }
  if (s.enum && !s.enum.includes(v as any)) out.push(`${path} 只能是 ${s.enum.map((x) => JSON.stringify(x)).join(' / ')}，实际是 ${JSON.stringify(v)}`)
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) out.push(`${path} 不能小于 ${s.minimum}`)
    if (s.maximum !== undefined && v > s.maximum) out.push(`${path} 不能大于 ${s.maximum}`)
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) out.push(`${path} 至少 ${s.minItems} 项`)
    if (s.maxItems !== undefined && v.length > s.maxItems) out.push(`${path} 最多 ${s.maxItems} 项`)
    if (s.items) v.forEach((x, i) => validate(x, s.items!, `${path}[${i}]`, out))
  } else if (v && typeof v === 'object') {
    for (const k of s.required ?? []) if (!(k in (v as object)) || (v as any)[k] === undefined) out.push(`${path}.${k} 缺失`)
    for (const [k, sub] of Object.entries(s.properties ?? {})) if ((v as any)[k] !== undefined) validate((v as any)[k], sub, `${path}.${k}`, out)
  }
  return out
}

export const isJsonTruncationError = (message: string) => /Expected ',' or '(?:\]|})'|Unterminated string|Unexpected end of JSON input|after property value/i.test(message)

/** 从模型回复里取 JSON：容忍 ```json 围栏、前后多余文字、<think> 块 */
export function extractJson(text: string): unknown {
  let t = String(text ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)
  if (fence) t = fence[1].trim()
  let parseError: unknown
  try {
    return JSON.parse(t)
  } catch (e) { parseError = e }
  const a = t.indexOf('{')
  const b = t.lastIndexOf('}')
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1))
  if (parseError instanceof Error && isJsonTruncationError(parseError.message)) throw parseError
  throw new Error('回复里没有 JSON 对象')
}

// ---------- 各轮输出的 Schema ----------

const str: Schema = { type: 'string' }
const num: Schema = { type: 'number' }
const strs: Schema = { type: 'array', items: str }
const evidence: Schema = { type: 'array', items: str, description: '证据 id：拼图页 id#格号、帧文件名或词 id' }
const openQuestions: Schema = { type: 'array', items: { type: 'object', required: ['q'], properties: { q: str, at: { type: ['number', 'null'] }, evidence } } }

export function r1Schema(formatIds: readonly string[], systemKinds: readonly string[]): Schema {
  return {
    type: 'object',
    required: ['format', 'thesis', 'hook', 'systems', 'arc'],
    properties: {
      format: { type: 'object', required: ['id', 'confidence', 'why'], properties: { id: { type: 'string', description: `格式 id：${formatIds.join(' / ')}；都不像时写 custom 并在 def 里用一句话定义` }, def: { type: 'string', description: 'id 为 custom 时必填：一句话定义这种格式' }, confidence: { type: 'number', minimum: 0, maximum: 1 }, why: str } },
      thesis: str,
      hook: { type: 'object', required: ['mechanism', 'words', 'visual', 'evidence'], properties: { mechanism: strs, words: strs, visual: str, evidence } },
      systems: { type: 'array', items: { type: 'object', required: ['id', 'kind', 'role', 'behavior', 'evidence'], properties: { id: str, kind: { type: 'string', description: `系统种类，优先从词表选：${systemKinds.join(' / ')}；词表里没有时可写自己的词（会被保留并记为待确认）` }, role: str, behavior: str, evidence } } },
      arc: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', required: ['phase', 'start', 'end'], properties: { phase: str, start: num, end: num, words: strs, detail: { type: 'boolean' }, why: str } } },
      textMoments: { type: 'array', items: num },
      pacingNote: str,
      openQuestions,
    },
  }
}

export function r2Schema(eventKinds: readonly string[], framings: readonly string[]): Schema {
  return {
    type: 'object',
    required: ['events', 'shots'],
    properties: {
      events: {
        type: 'array',
        items: {
          type: 'object',
          required: ['system', 'kind', 'at', 'serves', 'evidence'],
          properties: {
            system: str, kind: { type: 'string', enum: eventKinds }, at: num, until: { type: ['number', 'null'] },
            word: { type: ['string', 'null'] }, edge: { type: ['string', 'null'], enum: ['start', 'end', null] },
            serves: str, detail: { type: 'object', properties: { position: str, sizeTier: str, color: str, motion: str, text: str } }, evidence,
          },
        },
      },
      shots: { type: 'array', items: { type: 'object', required: ['id', 'framing', 'face'], properties: { id: str, framing: { type: 'string', enum: framings }, face: { type: 'boolean' }, subjectPos: str } } },
      openQuestions,
    },
  }
}

export function r3Schema(roles: readonly string[]): Schema {
  return {
    type: 'object',
    required: ['texts'],
    properties: {
      texts: {
        type: 'array',
        items: {
          type: 'object',
          required: ['text', 'role', 'at', 'evidence'],
          properties: {
            text: str, role: { type: 'string', enum: roles }, at: num, until: { type: ['number', 'null'] },
            box: { type: ['array', 'null'], items: { type: 'number', minimum: 0, maximum: 1 }, minItems: 4, maxItems: 4 },
            style: { type: 'object', properties: { sizeTier: str, color: str, stroke: { type: 'boolean' } } }, evidence,
          },
        },
      },
      openQuestions,
    },
  }
}

export const R4_SCHEMA: Schema = {
  type: 'object',
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'verdict', 'reason'],
        properties: { id: str, verdict: { type: 'string', enum: ['keep', 'fix', 'drop'] }, reason: str, fix: { type: ['object', 'null'], properties: { text: str, serves: str, behavior: str, at: num, until: num } } },
      },
    },
  },
}

const wordSpan: Schema = { type: ['object', 'null'], properties: { mechanism: str, text: str, words: strs } }
export const R5_SCHEMA: Schema = {
  type: 'object',
  required: ['transferable', 'notTransferable'],
  properties: { transferable: strs, notTransferable: strs, payoff: wordSpan, cta: wordSpan },
}
