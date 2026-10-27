import { DEFAULT_PRICING, type Pricing } from './billing'

export interface DouyinConfig {
  clientKey: string
  clientSecret: string
  /** OAuth 回调地址，必须与开放平台控制台配置一致，例如 https://api.example.com/oauth/douyin/callback */
  redirectUri: string
  scopes: string
  /** 开放平台 OpenAPI 根地址（测试时可指向本地 mock） */
  apiBase: string
  /** 每个已授权账号每分钟最多发送多少条回复 / 私信 */
  sendPerMinute: number
  /** 关键词获客：每个账号 24 小时内最多回复多少条他人视频评论 */
  searchReplyPerDay: number
  /** 失败重试的退避间隔（毫秒），数组长度即重试次数 */
  retryDelaysMs: number[]
}

/** 剪辑 ASR 字幕 / TTS 配音中转（见 src/speech.ts） */
export interface SpeechConfig {
  asrVendor: '' | 'volc' | 'openai'
  ttsVendor: '' | 'volc' | 'openai'
  volcAppId: string
  volcAccessToken: string
  volcAsrResourceId: string
  volcTtsCluster: string
  volcApiBase: string
  openaiBaseUrl: string
  openaiKey: string
  openaiAsrModel: string
  openaiTtsModel: string
  /** 覆盖默认音色列表（JSON 数组） */
  voicesJson: string
}

export interface Config {
  production: boolean
  dbPath: string
  jwtSecret: string
  jwtTtlSec: number
  adminToken: string
  /** 每个账号默认可绑定的设备数 */
  maxDevices: number
  /** 新注册赠送积分 */
  signupBonus: number
  /** 注册必须带有效卡密（REQUIRE_LICENSE_TO_REGISTER）；未设置时生产环境默认开启，其他环境默认关闭 */
  requireLicenseToRegister: boolean
  deepseekUrl: string
  deepseekKey: string
  /** DeepSeek Search / Fetch 接口根（…/v1/tools），默认由 DEEPSEEK_BASE_URL 推出，Key 复用 DEEPSEEK_API_KEY */
  deepseekToolsUrl: string
  /** 读图（带图片的 /v1/llm/chat）每账号每 24 小时上限，0 = 不限；默认 50（CLONE-PLAN R4） */
  visionDailyLimit: number
  imageApiUrl: string
  imageApiKey: string
  videoApiUrl: string
  videoApiKey: string
  /** 异步型视频厂商（/v1/video/submit + status）；留空且配置了 GRSAI_API_KEY 时使用 grsai */
  videoVendor: string
  videoApiBase: string
  videoCreditsPerSecond: number
  /** grsai 生图 / 生视频（默认通道，见 grsai.ts） */
  grsaiApiKey: string
  /** https://grsaiapi.com（全球节点）或 https://grsai.dakka.com.cn（国内节点） */
  grsaiBaseUrl: string
  /** 参考图 / 首帧的传法：dataUrl（data:image/png;base64,...，默认）或 base64（去掉前缀） */
  grsaiImageFormat: 'dataUrl' | 'base64'
  /** 云端 ComfyUI 集群地址（/v1/comfy/* 中转），为空则返回 503 */
  comfyCloudUrl: string
  pricing: Pricing
  /**
   * 计费模式：metered（默认，按 pricing 扣积分）| free（全局免费，不扣积分、不写账本）。
   * 环境变量 BILLING_MODE=free 打开；去掉或设 metered 即恢复收费。见 docs/DEPLOY.md。
   */
  billingMode: 'metered' | 'free'
  douyin: DouyinConfig
  /** 后台定时刷新抖音 token 的间隔，0 表示关闭 */
  tokenRefreshIntervalMs: number
  fetch: typeof fetch
  logger: boolean
  speech: SpeechConfig
}

const num = (v: string | undefined, d: number) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v))
/** 1 / true 开启，0 / false 关闭，未设置或其他值用默认值 */
const flag = (v: string | undefined, d: boolean) => {
  const s = (v ?? '').trim().toLowerCase()
  return s === '1' || s === 'true' ? true : s === '0' || s === 'false' ? false : d
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const production = env.NODE_ENV === 'production'
  const pricing: Pricing = { ...DEFAULT_PRICING, ...(env.PRICING_JSON ? JSON.parse(env.PRICING_JSON) : {}) }
  const cfg: Config = {
    production,
    dbPath: env.DB_PATH ?? './data/toolbox.db',
    jwtSecret: env.JWT_SECRET ?? 'change-me',
    jwtTtlSec: num(env.JWT_TTL_SEC, 30 * 24 * 3600),
    adminToken: env.ADMIN_TOKEN ?? '',
    maxDevices: num(env.MAX_DEVICES, 2),
    signupBonus: num(env.SIGNUP_BONUS, 0),
    requireLicenseToRegister: flag(env.REQUIRE_LICENSE_TO_REGISTER, production),
    deepseekUrl: (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, ''),
    deepseekKey: env.DEEPSEEK_API_KEY ?? '',
    deepseekToolsUrl: (env.DEEPSEEK_TOOLS_URL || `${(env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '').replace(/\/v1$/, '')}/v1/tools`).replace(/\/+$/, ''),
    visionDailyLimit: num(env.VISION_DAILY_LIMIT, 50),
    imageApiUrl: env.IMAGE_API_URL ?? '',
    imageApiKey: env.IMAGE_API_KEY ?? '',
    videoApiUrl: env.VIDEO_API_URL ?? '',
    videoApiKey: env.VIDEO_API_KEY ?? '',
    videoVendor: env.VIDEO_VENDOR ?? '',
    videoApiBase: (env.VIDEO_API_BASE ?? '').replace(/\/+$/, ''),
    videoCreditsPerSecond: num(env.VIDEO_CREDITS_PER_SECOND, 10),
    grsaiApiKey: env.GRSAI_API_KEY ?? '',
    grsaiBaseUrl: (env.GRSAI_BASE_URL || 'https://grsaiapi.com').replace(/\/+$/, ''),
    grsaiImageFormat: env.GRSAI_IMAGE_FORMAT === 'base64' ? 'base64' : 'dataUrl',
    comfyCloudUrl: (env.COMFY_CLOUD_URL ?? '').replace(/\/+$/, ''),
    pricing,
    billingMode: (env.BILLING_MODE ?? '').trim().toLowerCase() === 'free' ? 'free' : 'metered',
    douyin: {
      clientKey: env.DOUYIN_CLIENT_KEY ?? '',
      clientSecret: env.DOUYIN_CLIENT_SECRET ?? '',
      redirectUri: env.DOUYIN_REDIRECT_URI ?? '',
      scopes: env.DOUYIN_SCOPES ?? 'user_info,item.comment,im.direct_message',
      apiBase: env.DOUYIN_API_BASE ?? 'https://open.douyin.com',
      sendPerMinute: num(env.DOUYIN_SEND_PER_MINUTE, 20),
      searchReplyPerDay: num(env.DOUYIN_SEARCH_REPLY_PER_DAY, 100),
      retryDelaysMs: [500, 1500, 4000],
    },
    tokenRefreshIntervalMs: num(env.DOUYIN_TOKEN_REFRESH_MS, 30 * 60 * 1000),
    fetch: globalThis.fetch,
    logger: true,
    speech: loadSpeechConfig(env),
    ...overrides,
  }
  if (cfg.production && (cfg.jwtSecret === 'change-me' || cfg.jwtSecret.length < 32)) {
    throw new Error('生产环境必须设置 JWT_SECRET（至少 32 个字符）')
  }
  return cfg
}

const vendor = (v: string | undefined, fallback: '' | 'volc' | 'openai'): '' | 'volc' | 'openai' =>
  v === 'volc' || v === 'openai' ? v : v ? '' : fallback

export function loadSpeechConfig(env: NodeJS.ProcessEnv = process.env): SpeechConfig {
  // 未显式指定服务商时：填了火山凭据默认 volc，否则填了 OpenAI Key 默认 openai
  const auto = env.VOLC_APP_ID && env.VOLC_ACCESS_TOKEN ? 'volc' : env.OPENAI_SPEECH_KEY ? 'openai' : ''
  return {
    asrVendor: vendor(env.ASR_VENDOR, auto),
    ttsVendor: vendor(env.TTS_VENDOR, auto),
    volcAppId: env.VOLC_APP_ID ?? '',
    volcAccessToken: env.VOLC_ACCESS_TOKEN ?? '',
    volcAsrResourceId: env.VOLC_ASR_RESOURCE_ID || 'volc.bigasr.auc_turbo',
    volcTtsCluster: env.VOLC_TTS_CLUSTER || 'volcano_tts',
    volcApiBase: (env.VOLC_API_BASE || 'https://openspeech.bytedance.com').replace(/\/+$/, ''),
    openaiBaseUrl: (env.OPENAI_SPEECH_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    openaiKey: env.OPENAI_SPEECH_KEY ?? '',
    openaiAsrModel: env.OPENAI_ASR_MODEL || 'whisper-1',
    openaiTtsModel: env.OPENAI_TTS_MODEL || 'tts-1',
    voicesJson: env.TTS_VOICES_JSON ?? '',
  }
}
