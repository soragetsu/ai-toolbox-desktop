import type { FastifyInstance } from 'fastify'

/** 只包含选择器和版本号，不包含脚本；客户端会校验结构，拉取失败时使用内置规则。 */
export const leadsBrowserRules = {
  version: '2026-10-22.2',
  page: {
    video: ['[data-e2e="video-detail"]', '[data-aweme-id]', '[data-e2e="feed-active-video"]', '.video-detail'],
    notice: ['[data-e2e="notice-list"]', '.notice-list'],
    message: ['[data-e2e="message-list"]', '.message-list'],
    captcha: ['[data-e2e="captcha"]', '.captcha_verify_container', '#captcha_container'],
    loggedIn: ['[data-e2e="user-avatar"]', '[data-e2e="nav-avatar"]', '.user-avatar'],
  },
  video: {
    root: ['[data-e2e="video-detail"]', '[data-aweme-id]', '[data-e2e="feed-active-video"]', '.video-detail'],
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
    input: ['[data-e2e="comment-input"]', 'textarea[placeholder*="评论"]', '[data-e2e="comment-input"] [contenteditable="true"]', '.comment-input-inner-container [contenteditable="true"]', '.public-DraftEditor-content[contenteditable="true"]', '[contenteditable="true"]'],
    submit: ['[data-e2e="comment-submit"]', 'button[type="submit"]'],
    replyButton: ['[data-e2e="comment-reply-btn"]', '[data-comment-reply]', '.comment-reply-btn'],
    replyInput: ['[data-e2e="comment-reply-input"]', 'textarea[placeholder*="回复"]', '.public-DraftEditor-content[contenteditable="true"]', '[contenteditable="true"]'],
    replySubmit: ['[data-e2e="comment-reply-submit"]', 'button[type="submit"]'],
  },
  search: {
    videoLink: ['[data-e2e="search-result"] a[href*="/video/"]', '[data-e2e="scroll-list"] a[href*="/video/"]', 'a[href*="/video/"]'],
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
    dmInput: ['[data-e2e="message-input"]', 'textarea[placeholder*="消息"]', '.public-DraftEditor-content[contenteditable="true"]', '[contenteditable="true"]'],
    dmSubmit: ['[data-e2e="message-submit"]', 'button[type="submit"]'],
    next: ['[data-e2e="feed-next"]', 'button[aria-label*="下一个"]', '.feed-next'],
    dmConversation: ['[data-e2e="conversation-item"]', '[data-conversation-user]', '.conversation-item'],
    dmActivePeer: ['[data-e2e="chat-peer"]', '[data-chat-peer]', '.chat-peer'],
  },
} as const

export function leadsBrowserRulesRoutes(app: FastifyInstance) {
  app.get('/v1/leads/browser-rules', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=300, stale-while-revalidate=86400')
    return leadsBrowserRules
  })
}