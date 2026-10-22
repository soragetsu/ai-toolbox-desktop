import type { PluginContext } from '@toolbox/plugin-sdk'

/** 口播 / 种草 / 痛点 / 剧情 / 促销 */
export type CopyStyle = 'talk' | 'seed' | 'pain' | 'story' | 'promo'

export interface CopywriteInput {
  product: string
  sellingPoints?: string[]
  audience?: string
  /** 默认 talk */
  style?: CopyStyle
  /** 目标时长（秒），默认 30 */
  seconds?: number
  /** 1–5，默认 3 */
  count?: number
  extra?: string
  /** 参考素材：片段文件名、已识别的字幕文本，截断到 2000 字 */
  context?: string
}

export interface CopyScript {
  /** 一句话概括，列表里显示 */
  title: string
  hook: string
  body: string
  cta: string
  /** hook + body + cta 拼好的完整配音文案 */
  text: string
  chars: number
  estSeconds: number
  /** 预估时长超出目标 30% 以上 */
  tooLong?: boolean
}

export interface CopywriteResult { scripts: CopyScript[]; model: string }

export const COPY_STYLES: Record<CopyStyle, { name: string; guide: string }> = {
  talk: { name: '口播', guide: '真人对镜头口播，口语化、节奏快，像朋友推荐' },
  seed: { name: '种草', guide: '分享亲身体验，突出使用感受和细节，让人想买' },
  pain: { name: '痛点', guide: '先戳中目标人群的痛点，再给出产品作为解决方案' },
  story: { name: '剧情', guide: '用一个简短的小场景 / 小故事带出产品，有反转更好' },
  promo: { name: '促销', guide: '突出优惠力度和限时紧迫感，引导立即下单' },
}

/** 中文口播语速：每秒约 4 字（语速 1） */
export const CHARS_PER_SECOND = 4
export const CONTEXT_LIMIT = 2000

/** 计入时长的字数：去掉空白 */
export const countChars = (s: string) => s.replace(/\s/g, '').length
export const estimateSeconds = (s: string, speed = 1) => Math.round((countChars(s) / (CHARS_PER_SECOND * speed)) * 10) / 10

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))

export function normalizeInput(i: CopywriteInput) {
  const product = String(i.product ?? '').trim()
  if (!product) throw new Error('请填写产品 / 服务')
  return {
    product,
    sellingPoints: (i.sellingPoints ?? []).map((s) => String(s).trim()).filter(Boolean),
    audience: i.audience?.trim() ?? '',
    style: (i.style && i.style in COPY_STYLES ? i.style : 'talk') as CopyStyle,
    seconds: clamp(Math.round(Number(i.seconds) || 30), 5, 300),
    count: clamp(Math.round(Number(i.count) || 3), 1, 5),
    extra: i.extra?.trim() ?? '',
    context: (i.context?.trim() ?? '').slice(0, CONTEXT_LIMIT),
  }
}

export function buildCopywriteMessages(input: CopywriteInput) {
  const i = normalizeInput(input)
  const chars = i.seconds * CHARS_PER_SECOND
  const system = [
    '你是资深短视频信息流广告文案，擅长写抖音 / 快手口播配音文案。',
    `按要求写 ${i.count} 条风格各不相同的配音文案，每条由三部分组成：`,
    'hook：开头 3 秒抓住注意力的一句话；body：正文，讲清卖点；cta：结尾引导行动（点击链接 / 评论 / 私信 / 下单等）。',
    `每条 hook + body + cta 合计约 ${chars} 字（对应 ${i.seconds} 秒配音，每秒约 ${CHARS_PER_SECOND} 字），不要超过 ${Math.round(chars * 1.2)} 字。`,
    '文案要能直接朗读：口语化，不用表情符号、话题标签、括号注释、镜头说明，不编造产品信息中没有的数据和承诺，避免「最」「第一」等广告法违禁词。',
    '只输出 JSON，不要任何解释：{"scripts":[{"title":"一句话概括，不超过 15 字","hook":"…","body":"…","cta":"…"}]}',
  ].join('\n')
  const user = [
    `产品 / 服务：${i.product}`,
    i.sellingPoints.length && `卖点：\n${i.sellingPoints.map((s) => `- ${s}`).join('\n')}`,
    i.audience && `目标人群：${i.audience}`,
    `风格：${COPY_STYLES[i.style].name}（${COPY_STYLES[i.style].guide}）`,
    `目标时长：${i.seconds} 秒`,
    i.extra && `补充要求：${i.extra}`,
    i.context && `参考素材（视频片段文件名与片段里识别到的字幕，文案要贴合画面内容）：\n${i.context}`,
  ].filter(Boolean).join('\n')
  return { messages: [{ role: 'system' as const, content: system }, { role: 'user' as const, content: user }], ...i }
}

const ENDS = /[。！？!?…~～.]$/

/** 拼成完整配音文案：每部分补上句末标点，分行 */
export function joinScript(parts: string[]) {
  return parts.map((s) => s.trim()).filter(Boolean).map((s) => (ENDS.test(s) ? s : `${s}。`)).join('\n')
}

export function makeScript(p: { title?: string; hook?: string; body?: string; cta?: string }, seconds: number): CopyScript {
  const hook = String(p.hook ?? '').trim()
  const body = String(p.body ?? '').trim()
  const cta = String(p.cta ?? '').trim()
  const text = joinScript([hook, body, cta])
  const estSeconds = estimateSeconds(text)
  const title = String(p.title ?? '').trim() || text.replace(/\s+/g, '').slice(0, 15)
  return { title, hook, body, cta, text, chars: countChars(text), estSeconds, tooLong: estSeconds > seconds * 1.3 }
}

/**
 * 解析模型输出：先找 JSON（自定义模型可能包一层 ```json，取第一个 { 到最后一个 }），
 * 失败时按空行拆成纯文本条目兜底。
 */
export function parseCopywrite(content: string, opts: { count: number; seconds: number }): CopyScript[] {
  const raw = String(content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  let items: any[] | undefined
  for (const m of [/\{[\s\S]*\}/.exec(raw), /\[[\s\S]*\]/.exec(raw)]) {
    try {
      const j = JSON.parse(m?.[0] ?? '')
      items = Array.isArray(j) ? j : Array.isArray(j?.scripts) ? j.scripts : undefined
      if (items) break
    } catch {}
  }
  let scripts = (items ?? [])
    .filter((x) => x && typeof x === 'object')
    .map((x) => makeScript(typeof x.text === 'string' && !x.body && !x.hook ? { ...x, body: x.text } : x, opts.seconds))
    .filter((s) => s.text)
  if (!scripts.length) {
    scripts = raw
      .replace(/```\w*/g, '')
      .split(/\n\s*\n/)
      .map((s) => s.replace(/^\s*(?:第?\s*\d+\s*[条、.:：)）]|[-*#]+)\s*/, '').trim())
      .filter((s) => countChars(s) >= 8)
      .map((body) => makeScript({ body }, opts.seconds))
  }
  return scripts.slice(0, opts.count)
}

/** editor.copywrite：有 ctx.llm 时按「editor」功能选的模型，否则经云端中转（扣积分） */
export async function copywrite(input: CopywriteInput, ctx: PluginContext): Promise<CopywriteResult> {
  const { messages, count, seconds } = buildCopywriteMessages(input)
  const maxTokens = Math.min(8192, 1024 + count * seconds * CHARS_PER_SECOND * 3)
  let content: string
  let model: string
  if (ctx.llm) {
    const r = await ctx.llm('editor', { messages, temperature: 0.9, maxTokens })
    content = r.content
    model = r.model
  } else {
    const r = await ctx.cloud('/v1/llm/chat', { model: 'deepseek-chat', response_format: { type: 'json_object' }, temperature: 0.9, max_tokens: maxTokens, messages })
    content = r.choices?.[0]?.message?.content ?? ''
    model = r.model ?? 'deepseek-chat'
  }
  const scripts = parseCopywrite(content, { count, seconds })
  if (!scripts.length) throw new Error('模型没有返回可用的文案，请重试或换个模型')
  return { scripts, model }
}
