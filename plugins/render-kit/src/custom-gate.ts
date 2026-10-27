/**
 * 自定义层总闸（设置 creative.customLayer，三态：未设置 → 跟随环境默认；true；false）。
 *
 * 开关值只在宿主主进程里（apps/desktop/src/main/creative-custom-layer.ts），这里只持有一个「查询函数」，
 * 由宿主启动时注入；工具 / 模型 / 插件都只能读，不能改。查询出错一律按关闭处理（fail closed）。
 * 没有注入查询函数（只有离线单测 / 纯库使用，没有桌面宿主）时视为开启——桌面宿主启动时一定会注入。
 */
let provider: (() => boolean) | undefined

/** 宿主注入；传 undefined 清除（测试用） */
export function setCustomLayerGate(fn: (() => boolean) | undefined) {
  provider = fn
}

/** 自定义层当前是否可用（查询抛错 / 返回非 true → 关闭） */
export function customLayerEnabled(): boolean {
  if (!provider) return true
  try {
    return provider() === true
  } catch {
    return false
  }
}

export const CUSTOM_LAYER_OFF_HINT = '自定义动效层当前未开启（设置 → 自定义动效层，由用户在设置页手动打开；打包版默认关闭）。这是产品开关，不要尝试绕过或换别的路径执行自定义代码；请改用内置组件（render.templates 的 components），或请用户在设置里开启后重试。'

/** 关闭时给智能体看的中文错误 */
export function customLayerOffError(what: string): Error {
  return new Error(`${what}：${CUSTOM_LAYER_OFF_HINT}`)
}

/** 入口断言：关闭时抛中文错误 */
export function assertCustomLayerEnabled(what: string) {
  if (!customLayerEnabled()) throw customLayerOffError(what)
}

/**
 * 设置值 + 环境 → 最终开关。未设置 / 非严格布尔（损坏的设置）一律跟随环境默认：
 * 开发 / 测试默认开，打包版默认关——所以打包版上设置损坏也只会是关闭，不会误开。
 */
export function resolveCustomLayerGate(setting: unknown, isPackaged: boolean): boolean {
  if (setting === true) return true
  if (setting === false) return false
  return !isPackaged
}
