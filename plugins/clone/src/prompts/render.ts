import type { PromptBlock, PromptTemplate } from './types'

export interface RenderOptions {
  /** 只渲染固定块与轴块，跳过 slot 块（用于只要「镜头描述」、没有运行时填空的场景） */
  skipSlots?: boolean
}

const list = (keys: string[]) => (keys.length ? keys.join('、') : '（无）')

export function axesOf(t: PromptTemplate): string[] {
  return t.blocks.flatMap((b) => ('axis' in b ? [b.axis] : []))
}

export function slotsOf(t: PromptTemplate): string[] {
  return t.blocks.flatMap((b) => ('slot' in b ? [b.slot] : []))
}

/**
 * 按 order 升序（同 order 按块 id）拼段落，段落间空行。
 * 纯函数：只依赖模板与 values，同输入输出逐字节相同。
 * values 同时承载轴取值与 slot 填空；轴未给值走 defaults。
 */
export function renderPrompt(t: PromptTemplate, values: Record<string, string> = {}, o: RenderOptions = {}): string {
  const axes = new Set(axesOf(t))
  const slots = new Set(slotsOf(t))
  const unknown = Object.keys(values).filter((k) => !axes.has(k) && !slots.has(k))
  if (unknown.length) {
    throw new Error(`提示词模板 ${t.id} 不认识这些参数：${list(unknown)}。可用的轴：${list([...axes])}；可用的 slot：${list([...slots])}`)
  }
  const ordered: PromptBlock[] = [...t.blocks].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const parts: string[] = []
  for (const b of ordered) {
    if ('fixed' in b) {
      parts.push(b.fixed.trim())
    } else if ('axis' in b) {
      const options = t.choices[b.axis] ?? {}
      const value = values[b.axis] ?? t.defaults[b.axis]
      if (value === undefined) {
        throw new Error(`提示词模板 ${t.id} 的轴 ${b.axis} 没有取值也没有默认值。请从这些取值里选一个：${list(Object.keys(options))}`)
      }
      if (!Object.prototype.hasOwnProperty.call(options, value)) {
        throw new Error(`提示词模板 ${t.id} 的轴 ${b.axis} 没有取值「${value}」。可用取值：${list(Object.keys(options))}`)
      }
      parts.push(options[value].trim())
    } else {
      if (o.skipSlots) continue
      const text = typeof values[b.slot] === 'string' ? values[b.slot].trim() : ''
      if (!text) throw new Error(`提示词模板 ${t.id} 缺少 slot「${b.slot}」（块 ${b.id}）。请在 slots 里提供 ${b.slot} 的内容`)
      parts.push(text)
    }
  }
  return parts.join('\n\n')
}
