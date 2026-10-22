import { useCallback, useEffect, useState } from 'react'
import { BUILTIN_EXPERTS } from '@toolbox/agent/src/experts'
import type { Expert } from './types'

/**
 * 专家列表（内置 + 自建）。首帧先用内置专家渲染，读到内核名单后替换；
 * reload 在新建 / 编辑 / 删除角色后调用。
 */
export function useExperts() {
  const [experts, setExperts] = useState<Expert[]>(BUILTIN_EXPERTS)
  const reload = useCallback(() => window.toolbox.agent.experts().then((list) => { if (list?.length) setExperts(list) }).catch(() => {}), [])
  useEffect(() => { void reload() }, [reload])
  return { experts, reload }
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
