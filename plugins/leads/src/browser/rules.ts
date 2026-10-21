import type { PluginContext } from '@toolbox/plugin-sdk'

export interface BrowserRules {
  version: string
  page: {
    video: string[]
    notice: string[]
    message: string[]
    captcha: string[]
    loggedIn: string[]
  }
  video: {
    root: string[]
    title: string[]
    author: string[]
    authorId: string[]
    ipLocation: string[]
    hashtags: string[]
    awemeId: string[]
  }
  comments: {
    root: string[]
    cid: string[]
    user: string[]
    userId: string[]
    text: string[]
    ipLocation: string[]
    mine: string[]
    input: string[]
    submit: string[]
  }
  inbox: {
    root: string[]
    type: string[]
    user: string[]
    userId: string[]
    text: string[]
    awemeId: string[]
  }
  actions: { dmInput: string[]; dmSubmit: string[]; next: string[] }
}

export const FALLBACK_BROWSER_RULES: BrowserRules = {
  version: 'fallback-2026-10-21',
  page: {
    video: ['[data-e2e="video-detail"]', '[data-aweme-id]', '.video-detail'],
    notice: ['[data-e2e="notice-list"]', '.notice-list'],
    message: ['[data-e2e="message-list"]', '.message-list'],
    captcha: ['[data-e2e="captcha"]', '.captcha_verify_container', '#captcha_container'],
    loggedIn: ['[data-e2e="user-avatar"]', '[data-e2e="nav-avatar"]', '.user-avatar'],
  },
  video: {
    root: ['[data-e2e="video-detail"]', '[data-aweme-id]', '.video-detail'],
    title: ['[data-e2e="video-desc"]', '[data-video-title]', '.video-title'],
    author: ['[data-e2e="video-author"]', '[data-author]', '.video-author'],
    authorId: ['[data-author-id]'],
    ipLocation: ['[data-e2e="video-ip"]', '[data-ip-location]', '.ip-location'],
    hashtags: ['[data-e2e="video-desc"] a[href*="/search/"]', '.hashtag'],
    awemeId: ['[data-aweme-id]'],
  },
  comments: {
    root: ['[data-e2e="comment-item"]', '[data-comment-id]', '.comment-item'],
    cid: ['[data-comment-id]'],
    user: ['[data-e2e="comment-user-name"]', '[data-comment-user]', '.comment-user'],
    userId: ['[data-user-id]'],
    text: ['[data-e2e="comment-level-1"]', '[data-comment-text]', '.comment-text'],
    ipLocation: ['[data-e2e="comment-ip"]', '[data-ip-location]', '.ip-location'],
    mine: ['[data-is-mine="true"]', '.is-mine'],
    input: ['[data-e2e="comment-input"]', 'textarea[placeholder*="评论"]', '[contenteditable="true"]'],
    submit: ['[data-e2e="comment-submit"]', 'button[type="submit"]'],
  },
  inbox: {
    root: ['[data-e2e="notice-item"]', '[data-inbox-item]', '.notice-item', '.message-item'],
    type: ['[data-interaction]'],
    user: ['[data-e2e="notice-user"]', '[data-inbox-user]', '.notice-user', '.message-user'],
    userId: ['[data-user-id]'],
    text: ['[data-e2e="notice-text"]', '[data-inbox-text]', '.notice-text', '.message-text'],
    awemeId: ['[data-aweme-id]'],
  },
  actions: {
    dmInput: ['[data-e2e="message-input"]', 'textarea[placeholder*="消息"]', '[contenteditable="true"]'],
    dmSubmit: ['[data-e2e="message-submit"]', 'button[type="submit"]'],
    next: ['[data-e2e="feed-next"]', 'button[aria-label*="下一个"]', '.feed-next'],
  },
}

let activeRules = FALLBACK_BROWSER_RULES

export function getBrowserRules() {
  return activeRules
}

function validRules(value: unknown): value is BrowserRules {
  const r = value as BrowserRules
  return Boolean(r && typeof r.version === 'string' && r.page && r.video && r.comments && r.inbox && r.actions)
}

export async function refreshBrowserRules(ctx: PluginContext) {
  if (!ctx.cloudFetch) return activeRules
  try {
    const response = await ctx.cloudFetch('/v1/leads/browser-rules', { method: 'GET' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const rules = await response.json()
    if (!validRules(rules)) throw new Error('规则格式无效')
    activeRules = rules
  } catch (error) {
    ctx.log('浏览器识别规则更新失败，使用内置规则', error)
  }
  return activeRules
}