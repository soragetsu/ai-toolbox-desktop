/** 工具页「交给仓仓」：把当前参数拼成一句话草稿，带进新对话（UI-REVAMP-PLAN §4.4） */

const clip = (s: string, n = 200) => { const t = s.trim().replace(/\s+/g, ' '); return t.length > n ? `${t.slice(0, n)}…` : t }
const tail = (parts: (string | false | undefined | null)[]) => { const p = parts.filter(Boolean) as string[]; return p.length ? `（${p.join('，')}）` : '' }

export function imageHandoff(o: { prompt: string; ratio?: string; count?: number; ref?: boolean }) {
  const p = clip(o.prompt)
  return `帮我生成${o.count && o.count > 1 ? ` ${o.count} 张` : '图片'}${p ? `：${p}` : '，画面我来补充'}${tail([o.ratio && `比例 ${o.ratio}`, o.ref && '带一张参考图'])}`
}
export function videoHandoff(o: { prompt: string; ratio?: string; seconds?: number; mode?: string }) {
  const p = clip(o.prompt)
  return `帮我生成一条视频${p ? `：${p}` : '，画面我来补充'}${tail([o.mode, o.ratio && `比例 ${o.ratio}`, o.seconds ? `${o.seconds} 秒` : undefined])}`
}
export function editorHandoff(o: { clips: number; variants?: number; ratio?: string; hasVoice?: boolean }) {
  return `帮我把${o.clips ? ` ${o.clips} 段` : ''}素材混剪成${o.variants ? ` ${o.variants} 个` : '多个'}版本${tail([o.ratio && `比例 ${o.ratio}`, o.hasVoice && '要配音'])}`
}
export function serviceHandoff() {
  return '帮我检查客服知识库和话术，看看还缺什么资料才能上岗'
}
export function leadsHandoff(o: { mode?: string; keywords?: number }) {
  return `帮我看看抖音获客的线索${tail([o.mode, o.keywords ? `${o.keywords} 个关键词` : undefined])}，挑出最值得先跟进的`
}
