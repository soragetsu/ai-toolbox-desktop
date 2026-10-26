/**
 * 测试夹具：榜单格式模板 + 一段新脚本 + 假配音（按字数出词级时间，可复现）→ resolveTemplate 的目标时间线。
 */
import { parseSlotScript, resolveTemplate, templateFromFormat, type ResolvedTimeline, type SlotVoice } from '@toolbox/plugin-clone'
import type { TimedWord } from '@toolbox/plugin-analyze'

export const SCRIPT: Record<string, string> = {
  hook: '这{count}三种手机千万别买！',
  item1: '第一种，{item1}电池不到四千{/item1}的，用半天就没电了。',
  items: '第二种，{items}没有防抖{/items}的，拍视频全是晃的。',
  final: '最后一种最坑：{reveal}发烫的旗舰机{/reveal}，夏天根本拿不住。',
  cta: '你踩过哪种坑？{cta}评论区告诉我。',
}

/** 假 TTS：每个口播词 msPerWeight × 权重，句读后停顿 */
export function fakeVoice(text: string, msPerWeight = 200): SlotVoice {
  const p = parseSlotScript('x', text)
  const words: TimedWord[] = []
  let t = 100
  for (const u of p.units) {
    for (const [k, tok] of u.sayUnits.entries()) {
      const d = Math.round(tok.weight * msPerWeight)
      words.push({ text: tok.core, startMs: t, endMs: t + d })
      t += d
      if (k === u.sayUnits.length - 1 && /[，。！？：,.!?:]$/.test(u.show)) t += 240
    }
  }
  return { words, durationMs: t + 150 }
}

/** 约 seconds 秒的目标时间线（按字数调语速） */
export function makeTimeline(seconds = 20, fps = 30): ResolvedTimeline {
  const t = templateFromFormat('listicle')
  const probe = (ms: number) => resolveTemplate(t, SCRIPT, Object.fromEntries(Object.entries(SCRIPT).map(([k, v]) => [k, fakeVoice(v, ms)])), { fps })
  let ms = 200
  for (let k = 0; k < 4; k++) {
    const d = probe(ms).durationMs
    ms = Math.max(40, ms * ((seconds * 1000) / d))
  }
  return probe(Math.round(ms))
}
