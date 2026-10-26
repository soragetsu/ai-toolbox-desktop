/**
 * 生图工作流模板库（纯数据 + 纯函数，无 node 依赖，渲染层与浏览器 mock 也直接引用）。
 * 一个模板 = 提示词骨架（{{变量}}）+ 推荐模型 / 比例 / 分辨率 / 张数 / 是否需要参考图。
 * 套用只做参数注入，不发起任何生成调用；真正出图仍走 image.generate（按张计费、需审批）。
 * ControlNet 等 ComfyUI 专属流程不在此库（依赖本地节点与模型），仍在 workflows.ts 维护。
 */
import { GRSAI_IMAGE_MODELS, GRSAI_RATIOS, type GrsaiImageSize } from './grsai-models'

export type TemplateCategory = '电商' | '海报' | '插画' | '图生图' | '多模型'
export const TEMPLATE_CATEGORIES: TemplateCategory[] = ['电商', '海报', '插画', '图生图', '多模型']

export interface TemplateVar {
  key: string
  label: string
  placeholder?: string
  /** 未填时使用的默认值；没有默认值且 required 时套用会报错 */
  default?: string
  required?: boolean
}

export interface ImageTemplate {
  id: string
  name: string
  category: TemplateCategory
  desc: string
  emoji: string
  /** 提示词骨架，用 {{key}} 引用变量 */
  prompt: string
  negative?: string
  vars: TemplateVar[]
  model: string
  ratio: string
  size?: GrsaiImageSize
  count: number
  /** 需要参考图（图生图 / 改图）；套用结果带 needsRef，调用方需补参考图 */
  needsRef?: boolean
  /** 多模型对比：套用结果展开成每个模型一份参数 */
  compareModels?: string[]
}

const NEG_COMMON = '低质量，模糊，水印，变形，多余的手指'
const NEG_TEXT = `${NEG_COMMON}，文字错误，乱码`

export const IMAGE_TEMPLATES: ImageTemplate[] = [
  {
    id: 'ecom-white', name: '电商白底主图', category: '电商', emoji: '🛍️',
    desc: '纯净白底、棚拍光、产品居中，适合平台主图',
    prompt: '电商产品主图，{{product}}，纯白背景，柔和棚拍光，产品居中，细节清晰，商业摄影{{extra}}',
    negative: NEG_TEXT,
    vars: [
      { key: 'product', label: '产品', placeholder: '如：银色保温杯', required: true },
      { key: 'extra', label: '补充要求', placeholder: '如：带轻微倒影', default: '' },
    ],
    model: 'nano-banana-pro', ratio: '1:1', size: '2K', count: 2,
  },
  {
    id: 'ecom-scene', name: '电商场景图', category: '电商', emoji: '🏞️',
    desc: '把产品放进生活场景，突出使用氛围',
    prompt: '{{product}}置于{{scene}}，自然光，生活方式摄影，浅景深，氛围温暖，产品是画面主体',
    negative: NEG_TEXT,
    vars: [
      { key: 'product', label: '产品', placeholder: '如：陶瓷咖啡杯', required: true },
      { key: 'scene', label: '场景', placeholder: '如：清晨的木质餐桌', default: '明亮的家居场景' },
    ],
    model: 'nano-banana-2', ratio: '4:3', size: '2K', count: 4,
  },
  {
    id: 'poster-minimal', name: '极简海报', category: '海报', emoji: '◻️',
    desc: '大面积留白，适合品牌 / 活动视觉',
    prompt: '极简主义海报设计，主题：{{theme}}，大面积留白，{{palette}}配色，构图干净，高级质感',
    negative: NEG_TEXT,
    vars: [
      { key: 'theme', label: '主题', placeholder: '如：夏日新品发布', required: true },
      { key: 'palette', label: '主色调', placeholder: '如：莫兰迪蓝灰', default: '低饱和' },
    ],
    model: 'nano-banana-2', ratio: '3:4', size: '2K', count: 2,
  },
  {
    id: 'poster-text', name: '带文字海报', category: '海报', emoji: '🔤',
    desc: '画面中需要准确文字时用，GPT Image 对文字更稳',
    prompt: '活动海报，主标题文字「{{title}}」，副标题「{{subtitle}}」，{{style}}风格，版式规整，文字清晰可读',
    negative: NEG_TEXT,
    vars: [
      { key: 'title', label: '主标题', placeholder: '如：双十一大促', required: true },
      { key: 'subtitle', label: '副标题', placeholder: '如：全场满 199 减 50', default: '' },
      { key: 'style', label: '风格', placeholder: '如：国潮', default: '简洁商业' },
    ],
    model: 'gpt-image-2', ratio: '3:4', count: 2,
  },
  {
    id: 'illus-guochao', name: '国潮插画', category: '插画', emoji: '🏮',
    desc: '传统纹样 + 朱红金色，适合节日营销',
    prompt: '国潮风格插画，{{subject}}，中国传统纹样，朱红与金色，祥云，扁平化，喜庆',
    negative: NEG_COMMON,
    vars: [{ key: 'subject', label: '主体', placeholder: '如：舞狮少年', required: true }],
    model: 'nano-banana-2', ratio: '1:1', size: '2K', count: 4,
  },
  {
    id: 'illus-3d', name: '3D 卡通角色', category: '插画', emoji: '🧸',
    desc: 'C4D 风格圆润造型，糖果色',
    prompt: '3D 卡通渲染，C4D，{{subject}}，圆润造型，糖果色，柔和阴影，可爱',
    negative: NEG_COMMON,
    vars: [{ key: 'subject', label: '角色', placeholder: '如：戴围巾的小熊', required: true }],
    model: 'nano-banana-2', ratio: '1:1', size: '1K', count: 4,
  },
  {
    id: 'i2i-restyle', name: '图生图 · 换风格', category: '图生图', emoji: '🎨',
    desc: '保留构图，把参考图改成指定风格',
    prompt: '保持参考图的主体与构图不变，整体改为{{style}}风格',
    negative: NEG_COMMON,
    vars: [{ key: 'style', label: '目标风格', placeholder: '如：水彩手绘', required: true }],
    model: 'nano-banana-2', ratio: '1:1', size: '2K', count: 2, needsRef: true,
  },
  {
    id: 'i2i-bg', name: '图生图 · 换背景', category: '图生图', emoji: '🖼️',
    desc: '保留产品，替换背景环境',
    prompt: '保持参考图中的{{subject}}不变，把背景换成{{background}}，光影与新背景自然融合',
    negative: NEG_COMMON,
    vars: [
      { key: 'subject', label: '保留主体', placeholder: '如：运动鞋', default: '主体' },
      { key: 'background', label: '新背景', placeholder: '如：城市夜景街头', required: true },
    ],
    model: 'nano-banana-pro', ratio: '1:1', size: '2K', count: 2, needsRef: true,
  },
  {
    id: 'multi-compare', name: '多模型对比', category: '多模型', emoji: '⚖️',
    desc: '同一提示词在多个模型各出 1 张，挑最合适的',
    prompt: '{{prompt}}',
    negative: NEG_COMMON,
    vars: [{ key: 'prompt', label: '画面描述', placeholder: '如：极简风咖啡店海报，暖色调', required: true }],
    model: 'nano-banana-2', ratio: '1:1', size: '1K', count: 1,
    compareModels: ['nano-banana-2', 'nano-banana-pro', 'gpt-image-2'],
  },
]

export interface TemplateParams {
  prompt: string
  negative?: string
  model: string
  ratio: string
  width: number
  height: number
  size?: GrsaiImageSize
  count: number
}

export interface AppliedTemplate {
  templateId: string
  needsRef: boolean
  /** 普通模板 1 份；多模型对比模板每个模型 1 份 */
  runs: TemplateParams[]
}

export const findTemplate = (id: string) => IMAGE_TEMPLATES.find((t) => t.id === id)

/** 把变量填进骨架；未填变量用默认值，缺必填项抛出可行动的错误 */
export function renderPrompt(tpl: ImageTemplate, vars: Record<string, string | undefined> = {}): string {
  const missing: string[] = []
  const values: Record<string, string> = {}
  for (const v of tpl.vars) {
    const given = vars[v.key]?.trim()
    if (given) values[v.key] = given
    else if (v.default !== undefined) values[v.key] = v.default
    else { values[v.key] = ''; if (v.required) missing.push(`${v.key}（${v.label}）`) }
  }
  if (missing.length) throw new Error(`模板「${tpl.name}」缺少必填变量：${missing.join('、')}`)
  return tpl.prompt
    .replace(/\{\{(\w+)\}\}/g, (_m, k: string) => {
      const val = values[k] ?? ''
      // 末尾可选补充项：有内容才加逗号衔接
      return k === 'extra' && val ? `，${val}` : val
    })
    .replace(/，{2,}/g, '，')
    .replace(/，(?=[」）])/g, '')
    .replace(/[，,]\s*$/, '')
    .trim()
}

/** 套用模板，只生成参数，不调用任何模型 */
export function applyTemplate(id: string, vars: Record<string, string | undefined> = {}, overrides: { count?: number } = {}): AppliedTemplate {
  const tpl = findTemplate(id)
  if (!tpl) throw new Error(`未找到模板「${id}」，可用：${IMAGE_TEMPLATES.map((t) => t.id).join(' / ')}`)
  const prompt = renderPrompt(tpl, vars)
  const r = GRSAI_RATIOS.find((x) => x.l === tpl.ratio) ?? GRSAI_RATIOS[0]
  const count = Math.max(1, Math.min(8, Math.round(overrides.count ?? tpl.count)))
  const models = tpl.compareModels ?? [tpl.model]
  const runs = models.map((model) => {
    const m = GRSAI_IMAGE_MODELS.find((x) => x.id === model)
    return {
      prompt, negative: tpl.negative, model, ratio: r.l, width: r.w, height: r.h, count,
      size: tpl.size && m?.sizes.includes(tpl.size) ? tpl.size : undefined,
    }
  })
  return { templateId: id, needsRef: !!tpl.needsRef, runs }
}
