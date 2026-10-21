import type { PluginContext } from '@toolbox/plugin-sdk'

const STRONG = /多少钱|价格|怎么卖|怎么买|哪里买|链接|求推荐|联系方式|怎么联系|报价|预约|想要|能做吗|在哪/
const WEAK = /好看|不错|心动|种草|想试|同款|怎么弄|教程/
const NEG = /广告|骗子|假的|垃圾|举报/

/** 意向打分：规则先打分，边界样本再让 AI 复核，节省调用 */
export async function scoreIntent(text: string, industry: string, ctx?: PluginContext) {
  let score = 20
  if (STRONG.test(text)) score += 50
  if (WEAK.test(text)) score += 20
  if (/[?？]/.test(text)) score += 10
  if (NEG.test(text)) score -= 40
  score = Math.max(0, Math.min(100, score))
  let reason = '规则判断'

  if (ctx && score >= 30 && score <= 80) {
    try {
      const messages = [
        { role: 'system' as const, content: '判断这条互动的发布者是否是潜在客户。只输出 JSON：{"score":0-100,"reason":"不超过15字"}' },
        { role: 'user' as const, content: `行业：${industry}\n内容：${text}` },
      ]
      // 设置里选了自定义模型时走 ctx.llm（离线也能用），否则经云端中转
      const content = ctx.llm
        ? (await ctx.llm('leads', { messages, temperature: 0.1, maxTokens: 100 })).content
        : (await ctx.cloud('/v1/llm/chat', { model: 'deepseek-chat', response_format: { type: 'json_object' }, messages })).choices[0].message.content
      // 自定义模型可能包一层 ```json，取第一段花括号
      const j = JSON.parse(/\{[\s\S]*\}/.exec(content)?.[0] ?? content)
      score = Math.round((score + j.score) / 2)
      reason = j.reason
    } catch {}
  }
  return { score, reason }
}
