import { resolveCustomLayerGate } from '@toolbox/plugin-render-kit'

export const CREATIVE_CUSTOM_LAYER_KEY = 'creative.customLayer'

/**
 * 自定义动效层开关的值（纯逻辑，不依赖 electron，便于离线测试）。
 * 三态：未设置（跟随环境默认：非打包开、打包关）/ true / false；任何非严格布尔的值按「未设置」处理。
 */
export class CustomLayerSwitch {
  private value: boolean | undefined
  constructor(private readonly packaged: () => boolean) {}
  /** 启动时从 settings.json 读一次（只认严格 true / false） */
  init(raw: unknown) {
    this.value = raw === true || raw === false ? raw : undefined
  }
  set(on: boolean) {
    this.value = on
  }
  enabled(): boolean {
    try {
      return resolveCustomLayerGate(this.value, this.packaged())
    } catch {
      return false
    }
  }
  isDefault() {
    return this.value === undefined
  }
}
