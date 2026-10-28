import type { OutputRef } from '@toolbox/office'

/** 产出预览方式的纯决策（OutputViewer / 办公室成果墙共用，可在 node 下单测） */
export type OutputPreviewKind = 'json' | 'markdown' | 'text' | 'image' | 'video' | 'other'

export const extOf = (p?: string) => (p ? (/\.([a-z0-9]+)(?:[?#].*)?$/i.exec(p)?.[1] ?? '').toLowerCase() : '')

const IMAGE_EXT = /^(png|jpe?g|webp|gif|bmp|avif)$/
const VIDEO_EXT = /^(mp4|mov|m4v|webm|mkv)$/

/**
 * kind 为 image / video 的以 kind 为准；kind 是 file / card 等但后缀明确是图片或视频的，
 * 也按图片 / 视频预览（否则会落到 other，表现为「点了没有窗」）。
 */
export function outputPreviewKind(o: Pick<OutputRef, 'kind' | 'ref'>): OutputPreviewKind {
  if (o.kind === 'image') return 'image'
  if (o.kind === 'video') return 'video'
  const ext = extOf(o.ref)
  if (ext === 'json' || ext === 'jsonl') return 'json'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (/^(txt|csv|tsv|log|ya?ml|srt|ass|vtt)$/.test(ext)) return 'text'
  if (IMAGE_EXT.test(ext)) return 'image'
  if (VIDEO_EXT.test(ext)) return 'video'
  if (!o.ref) return 'text'
  return 'other'
}

/** 点产出卡的结果：一律在窗内给出反馈（other 也开窗，窗里说明并给「在文件夹中显示」），不再静默跳资源管理器 */
export const OTHER_HINT = '这个类型暂不支持窗内预览，请用下面的「用默认应用打开」或「在文件夹中显示」。'
export const MEDIA_FAIL_HINT = '媒体文件加载失败（文件可能已被移动或删除，或格式不被支持）。可以点「用默认应用打开」或「在文件夹中显示」。'
export const OUTPUT_EXPIRED_HINT = '这条产出记录已过期（可能是重启前的旧任务），无法预览。请到素材库或任务工作区文件夹里找原文件。'
