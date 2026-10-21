/**
 * grsai 模型清单（纯数据，无 node 依赖，渲染层的浏览器 mock 也直接引用）。
 * 字段映射与校验在 server/src/grsai.ts，这里只决定界面上给用户的可选项。
 * 依据官方文档：https://qmy27nhsd9.apifox.cn/452392911e0（nano-banana）、452409160e0（gpt-image）、
 * 523334530e0（agnes-video）、514679297e0（minimax-h3）
 */
import type { VideoRatio } from './video-workflows'

export type GrsaiImageSize = '1K' | '2K' | '4K'

export interface GrsaiImageModel {
  id: string
  name: string
  desc: string
  /** 支持的分辨率档位（为空表示不可选，由模型决定） */
  sizes: GrsaiImageSize[]
  /** 是否支持参考图（图生图 / 改图） */
  refImages: boolean
}

export const GRSAI_IMAGE_MODELS: GrsaiImageModel[] = [
  { id: 'nano-banana-2', name: 'Nano Banana 2', desc: '默认，文生图 / 参考图改图，可选 1K/2K/4K', sizes: ['1K', '2K', '4K'], refImages: true },
  { id: 'nano-banana-fast', name: 'Nano Banana Fast', desc: '速度优先，适合批量出草图', sizes: [], refImages: true },
  { id: 'nano-banana-pro', name: 'Nano Banana Pro', desc: 'Pro 版，适合主图 / 海报终稿，可选 1K/2K/4K', sizes: ['1K', '2K', '4K'], refImages: true },
  { id: 'gpt-image-2', name: 'GPT Image 2', desc: 'GPT 图像模型，适合带文字的海报', sizes: [], refImages: true },
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', desc: '按像素值出图（1K/2K/4K），支持质量档位', sizes: ['1K', '2K', '4K'], refImages: true },
]

/**
 * 生视频模式：t2v 文生；first 首帧；reference 多图参考。
 * 官方文档里 agnes-video / minimax-h3 都只有 images（参考图）字段，没有首尾帧字段，所以不提供首尾帧
 */
export type GrsaiVideoMode = 't2v' | 'first' | 'reference'

export interface GrsaiVideoModel {
  id: string
  name: string
  desc: string
  ratios: VideoRatio[]
  resolutions: string[]
  defaultResolution: string
  /** 界面提供的时长档位（秒） */
  seconds: number[]
  /** 首帧 / 参考图最多张数 */
  maxImages: number
  modes: GrsaiVideoMode[]
}

export const GRSAI_VIDEO_MODELS: GrsaiVideoModel[] = [
  {
    id: 'agnes-video-2.5', name: 'Agnes Video 2.5', desc: '默认，文生 / 图生，竖屏 / 横屏 / 方形，720p~2k，4~12 秒',
    ratios: ['9:16', '16:9', '1:1'], resolutions: ['720p', '1080p', '2k'], defaultResolution: '720p', seconds: [4, 6, 8, 10, 12], maxImages: 5, modes: ['t2v', 'first', 'reference'],
  },
  {
    id: 'minimax-h3', name: 'MiniMax H3', desc: '仅横屏 / 竖屏，480p~1080p，最长 15 秒（1080p 最长 10 秒），生成约 4~12 分钟',
    ratios: ['9:16', '16:9'], resolutions: ['480p', '768p', '1080p'], defaultResolution: '768p', seconds: [3, 5, 10, 15], maxImages: 9, modes: ['t2v', 'first', 'reference'],
  },
]

export const DEFAULT_GRSAI_IMAGE_MODEL = GRSAI_IMAGE_MODELS[0].id
export const DEFAULT_GRSAI_VIDEO_MODEL = GRSAI_VIDEO_MODELS[0].id

export const isGrsaiVideoModel = (id?: string): id is string => !!id && GRSAI_VIDEO_MODELS.some((m) => m.id === id)

/** grsai 生图比例（nano-banana 全系支持）；宽高按 1K 档位估算，仅用于界面展示与素材元数据 */
export const GRSAI_RATIOS = [
  { l: '1:1', w: 1024, h: 1024 },
  { l: '3:4', w: 896, h: 1152 },
  { l: '9:16', w: 768, h: 1344 },
  { l: '16:9', w: 1344, h: 768 },
  { l: '4:3', w: 1152, h: 896 },
  { l: '2:3', w: 832, h: 1248 },
] as const

/** 宽高 → 最接近的比例字符串（AI 助手只传 width / height 时用） */
export function ratioOf(width?: number, height?: number): string {
  if (!width || !height) return '1:1'
  const preset = GRSAI_RATIOS.find((r) => r.w === width && r.h === height)
  if (preset) return preset.l
  const k = width / height
  const all = ['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '4:5', '5:4', '21:9']
  return all.reduce((best, r) => {
    const [a, b] = r.split(':').map(Number)
    const [c, d] = best.split(':').map(Number)
    return Math.abs(Math.log(a / b / k)) < Math.abs(Math.log(c / d / k)) ? r : best
  })
}
