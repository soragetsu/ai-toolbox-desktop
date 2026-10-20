import { app } from 'electron'
import { join } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'

/** 用户可编辑的设置（持久化到 userData/settings.json） */
export interface UserSettings {
  /** 生图模式：本地 ComfyUI / 云端集群 */
  imageMode: 'local' | 'cloud'
  /** 本地 ComfyUI 地址 */
  comfyUrl: string
  /** 云端服务地址（账号积分、LLM 中转、云端生图） */
  cloudUrl: string
  /** 高级 Agent 模式（DeepSeek Harness）：需额外下载组件，未安装时自动走直连。重启后生效 */
  advancedAgent: boolean
  [key: string]: unknown
}

export const DEFAULT_SETTINGS: UserSettings = {
  imageMode: 'local',
  comfyUrl: 'http://127.0.0.1:8188',
  cloudUrl: process.env.TOOLBOX_SERVER_URL ?? 'http://127.0.0.1:8787',
  advancedAgent: false,
}

const file = () => join(app.getPath('userData'), 'settings.json')

export function loadSettings(): UserSettings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(readFileSync(file(), 'utf8')) }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

/** 先写临时文件再 rename，避免写一半断电导致设置损坏 */
export function saveSettings(s: UserSettings) {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const tmp = file() + '.tmp'
  writeFileSync(tmp, JSON.stringify(s, null, 2))
  renameSync(tmp, file())
}

const trimUrl = (u: unknown) => String(u ?? '').trim().replace(/\/+$/, '')

/** 校验并规整前端传来的补丁，只接受已知字段的合法值 */
export function sanitizePatch(patch: Record<string, unknown>): Partial<UserSettings> {
  const out: Partial<UserSettings> = {}
  if (patch.imageMode === 'local' || patch.imageMode === 'cloud') out.imageMode = patch.imageMode
  if (typeof patch.comfyUrl === 'string') out.comfyUrl = trimUrl(patch.comfyUrl) || DEFAULT_SETTINGS.comfyUrl
  if (typeof patch.cloudUrl === 'string') out.cloudUrl = trimUrl(patch.cloudUrl) || DEFAULT_SETTINGS.cloudUrl
  if (typeof patch.advancedAgent === 'boolean') out.advancedAgent = patch.advancedAgent
  return out
}
