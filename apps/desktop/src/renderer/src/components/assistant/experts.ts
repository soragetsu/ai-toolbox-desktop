import { useEffect, useState } from 'react'
import type { Expert, ExpertAgentApi } from './types'

/** 内核未提供 experts() 时的兜底：五位内置专家 */
export const BUILTIN_EXPERTS: Expert[] = [
  {
    id: 'guan', name: '小管', role: '管家', color: '#6c5ce7', color2: '#a29bfe', builtin: true, tools: [], keywords: [],
    glyph: '<circle cx="12" cy="12" r="5.5" fill="none" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12" r="1.8" fill="#fff"/>',
    prompt: '先弄清你要什么，再找对的人。话说短，不替专家拍板。',
    greeting: '我是小管，负责接待。直接说要做什么就行，我会找对的专家；想点名的话输入 @。',
    suggestions: ['帮我生成 3 张咖啡店海报再剪成 15 秒视频', '@暖暖 @阿拓 有个差评客户怎么处理，顺便看看能不能转化', '评论区好多人问价格，怎么获客？'],
  },
  {
    id: 'ya', name: '小雅', role: '视觉设计师', color: '#f43f74', color2: '#ff9a76', builtin: true, tools: ['image'], keywords: ['海报', '生图', '图片', '设计', '配色', '封面', '主图'],
    glyph: '<path d="M5 17L10.5 7.5 16 17z" fill="#fff"/><circle cx="16.5" cy="8.5" r="3" fill="#fff" opacity=".65"/>',
    prompt: '偏好干净版式和品牌色；出图前先确认尺寸和用途。',
    greeting: '我是小雅，海报、主图、封面都可以找我。', suggestions: ['做一张国潮风月饼礼盒主图'],
  },
  {
    id: 'jian', name: '阿剪', role: '剪辑师', color: '#e58a00', color2: '#fcd34d', builtin: true, tools: ['editor', 'video'], keywords: ['剪辑', '视频', '字幕', '配音', '成片', '剪成'],
    glyph: '<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><circle cx="7.5" cy="16.5" r="2.6"/><circle cx="16.5" cy="16.5" r="2.6"/><path d="M9.4 14.6L17 5M14.6 14.6L7 5"/></g>',
    prompt: '节奏优先，前 3 秒抓住注意力，默认加字幕。',
    greeting: '我是阿剪，剪辑、字幕、配音交给我。', suggestions: ['把最近的素材剪成 15 秒竖屏视频'],
  },
  {
    id: 'nuan', name: '暖暖', role: '客服主管', color: '#0f9f8f', color2: '#5eead4', builtin: true, tools: ['service'], keywords: ['客户', '回复', '差评', '投诉', '售后', '客服'],
    glyph: '<path d="M5 8.5A2.5 2.5 0 017.5 6h9A2.5 2.5 0 0119 8.5v5a2.5 2.5 0 01-2.5 2.5H11l-3.5 3v-3A2.5 2.5 0 015 13.5z" fill="#fff"/><path d="M12 13.2l-2.2-2a1.3 1.3 0 012.2-1 1.3 1.3 0 012.2 1z" fill="#14b8a6"/>',
    prompt: '先共情再解决；话术真诚，不承诺做不到的事。',
    greeting: '我是暖暖，客户回复、差评处理找我。', suggestions: ['帮我写一段差评回复'],
  },
  {
    id: 'tuo', name: '阿拓', role: '获客顾问', color: '#0a84ff', color2: '#64d2ff', builtin: true, tools: ['leads'], keywords: ['获客', '评论', '私信', '引流', '转化', '线索'],
    glyph: '<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="13" r="6"/><path d="M11 13l7-7M15 6h3v3"/></g><circle cx="11" cy="13" r="2" fill="#fff"/>',
    prompt: '看数据说话：先找高意向评论，再引导私信，不骚扰。',
    greeting: '我是阿拓，获客、评论意向、私信引导找我。', suggestions: ['评论区好多人问价格，怎么获客？'],
  },
]

export const agentApi = () => window.toolbox.agent as unknown as ExpertAgentApi

/** 专家列表：优先读内核，失败或旧内核时用内置兜底 */
export function useExperts() {
  const [experts, setExperts] = useState<Expert[]>(BUILTIN_EXPERTS)
  useEffect(() => {
    let alive = true
    agentApi().experts?.().then((list) => { if (alive && list?.length) setExperts(list) }).catch(() => {})
    return () => { alive = false }
  }, [])
  return experts
}

/** 本地关键词预感知：按出现位置排序；只认两字及以上关键词，避免“图”“剪”这类单字误触 */
export function detectExperts(text: string, experts: Expert[]) {
  const hits: [number, string][] = []
  for (const e of experts) {
    let best = Infinity
    for (const k of e.keywords) {
      if (k.length < 2) continue
      const i = text.indexOf(k)
      if (i >= 0 && i < best) best = i
    }
    if (best < Infinity) hits.push([best, e.id])
  }
  return hits.sort((a, b) => a[0] - b[0]).map((x) => x[1])
}

/** 默认接待的专家：管家，没有则取第一位 */
export const hostOf = (experts: Expert[]) => experts.find((e) => e.id === 'guan')?.id ?? experts[0]?.id ?? 'guan'
