import { ipcRenderer } from 'electron'

type Rules = {
  version: string
  page: Record<string, string[]>
  video: Record<string, string[]>
  comments: Record<string, string[]>
  inbox: Record<string, string[]>
  search: Record<string, string[]>
  actions: Record<string, string[]>
}
type Target = { kind: 'comment' | 'reply' | 'dm'; awemeId?: string; cid?: string; userId?: string }

const one = (root: ParentNode, selectors: string[] = []) => {
  for (const selector of selectors) {
    try {
      const found = root.querySelector(selector)
      if (found) return found as HTMLElement
    } catch {}
  }
}
const all = (root: ParentNode, selectors: string[] = []) => {
  for (const selector of selectors) {
    try {
      const found = [...root.querySelectorAll(selector)] as HTMLElement[]
      if (found.length) return found
    } catch {}
  }
  return []
}
const text = (root: ParentNode, selectors: string[] = []) => one(root, selectors)?.textContent?.trim() ?? ''
const attr = (root: ParentNode, selectors: string[] = [], name: string) => one(root, selectors)?.getAttribute(name) ?? undefined
const numberAttr = (root: ParentNode, selectors: string[], name: string) => {
  const value = Number(attr(root, selectors, name))
  return Number.isFinite(value) && value > 0 ? value : undefined
}
const idFromUrl = (url: string) => /\/video\/(\d+)/.exec(url)?.[1] ?? ''
const inferredType = (element: HTMLElement): 'like' | 'reply' | 'message' | 'follow' => {
  const raw = `${element.dataset.interaction ?? ''} ${element.textContent ?? ''}`.toLowerCase()
  if (/message|私信|消息/.test(raw)) return 'message'
  if (/reply|回复/.test(raw)) return 'reply'
  if (/follow|关注/.test(raw)) return 'follow'
  return 'like'
}

function extract(rules: Rules) {
  const url = location.href
  const videoRoot = one(document, rules.video.root) ?? document.body
  const title = text(videoRoot, rules.video.title)
  const awemeId = attr(videoRoot, rules.video.awemeId, 'data-aweme-id') ?? idFromUrl(url)
  const comments = all(document, rules.comments.root).map((root, index) => ({
    cid: root.getAttribute('data-comment-id') ?? attr(root, rules.comments.cid, 'data-comment-id') ?? `rendered-${index}`,
    user: text(root, rules.comments.user) || '抖音用户',
    userId: root.getAttribute('data-user-id') ?? attr(root, rules.comments.userId, 'data-user-id'),
    text: text(root, rules.comments.text),
    ipLocation: text(root, rules.comments.ipLocation).replace(/^IP属地[:：]?\s*/, '') || undefined,
    time: numberAttr(root, ['[data-time]'], 'data-time'),
    isMine: Boolean(one(root, rules.comments.mine)) || root.getAttribute('data-is-mine') === 'true',
  })).filter((item) => item.text)
  const inbox = all(document, rules.inbox.root).map((root) => ({
    type: inferredType(root),
    user: text(root, rules.inbox.user) || '抖音用户',
    userId: root.getAttribute('data-user-id') ?? attr(root, rules.inbox.userId, 'data-user-id'),
    text: text(root, rules.inbox.text) || undefined,
    awemeId: root.getAttribute('data-aweme-id') ?? attr(root, rules.inbox.awemeId, 'data-aweme-id'),
    time: numberAttr(root, ['[data-time]'], 'data-time'),
  }))
  const kind = one(document, rules.page.notice) ? 'notice'
    : one(document, rules.page.message) ? 'message'
      : title || awemeId ? 'video'
        : /search/.test(url) ? 'search'
          : /douyin\.com\/?(?:\?|$)/.test(url) ? 'feed' : 'other'
  return {
    kind, url,
    video: title || awemeId ? {
      awemeId, title, author: text(videoRoot, rules.video.author) || '未知作者',
      authorId: attr(videoRoot, rules.video.authorId, 'data-author-id'),
      ipLocation: text(videoRoot, rules.video.ipLocation).replace(/^IP属地[:：]?\s*/, '') || undefined,
      hashtags: all(videoRoot, rules.video.hashtags).map((x) => (x.textContent ?? '').trim().replace(/^#/, '')).filter(Boolean),
      url,
    } : undefined,
    comments, inbox,
    loggedIn: Boolean(one(document, rules.page.loggedIn)),
    captcha: Boolean(one(document, rules.page.captcha)),
    rulesVersion: rules.version,
    at: Date.now(),
  }
}

type Failure = 'not-found' | 'not-logged-in' | 'captcha' | 'blocked' | 'error'
type Result = { ok: true } | { ok: false; reason: Failure; detail?: string }
const ok = (): Result => ({ ok: true })
const fail = (reason: Failure, detail?: string): Result => ({ ok: false, reason, detail })

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** 页面是 SPA，元素会晚于 load 事件出现；轮询到出现或超时 */
async function waitFor<T>(probe: () => T | undefined | null | false, timeout = 4000, step = 100): Promise<T | undefined> {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() >= deadline) return undefined
    await sleep(step)
  }
}

const ownOrChildAttr = (root: HTMLElement, selectors: string[], name: string) =>
  root.getAttribute(name) ?? attr(root, selectors, name)

function findComment(rules: Rules, cid?: string) {
  if (!cid) return undefined
  return all(document, rules.comments.root).find((root) => ownOrChildAttr(root, rules.comments.cid, 'data-comment-id') === cid)
}

/** 当前打开的私信会话对方 userId；没有打开会话返回 undefined */
function activePeer(rules: Rules) {
  const peer = one(document, rules.actions.dmActivePeer)
  return peer ? ownOrChildAttr(peer, ['[data-user-id]'], 'data-user-id') ?? undefined : undefined
}

const pageSelectors = (rules: Rules, expect: string) =>
  expect === 'video' || expect === 'feed' ? rules.page.video
    : expect === 'notice' ? rules.page.notice
      : expect === 'message' ? rules.page.message
        : expect === 'search' ? rules.search.videoLink
          : []

/** 等页面渲染出目标区域；出现验证码立即返回 */
async function ready(rules: Rules, expect: string, timeout: number): Promise<Result> {
  const selectors = pageSelectors(rules, expect)
  const hit = await waitFor(() => {
    if (one(document, rules.page.captcha)) return 'captcha'
    if (document.readyState !== 'loading' && (!selectors.length || one(document, selectors))) return 'ready'
    return undefined
  }, timeout)
  if (hit === 'captcha') return fail('captcha', '页面出现验证码')
  return hit ? ok() : fail('not-found', '页面渲染超时，未识别到目标内容')
}

/** 搜索结果页里的视频链接，按页面顺序去重 */
async function searchResults(rules: Rules) {
  await waitFor(() => all(document, rules.search.videoLink).length > 0, 8000)
  const seen = new Set<string>()
  const ids: string[] = []
  for (const link of all(document, rules.search.videoLink)) {
    const id = idFromUrl(link.getAttribute('href') ?? '')
    if (id && !seen.has(id)) { seen.add(id); ids.push(id) }
  }
  return ids
}

/** 在私信页按 userId 打开并定位会话；找不到对应会话返回 not-found */
async function openDm(rules: Rules, target: Target): Promise<Result> {
  if (!target.userId) return fail('not-found', '缺少私信对象 userId')
  if (activePeer(rules) === target.userId) return ok()
  const item = await waitFor(() => all(document, rules.actions.dmConversation)
    .find((root) => ownOrChildAttr(root, ['[data-user-id]'], 'data-user-id') === target.userId), 4000)
  if (!item) return fail('not-found', '会话列表里没有该用户')
  item.click()
  const opened = await waitFor(() => activePeer(rules) === target.userId, 4000)
  return opened ? ok() : fail('not-found', '未能打开该用户的私信会话')
}

/** 找到目标对应的输入框；reply 必须先点开该评论的回复框，dm 必须是目标用户的会话，都不回落到全局输入框 */
async function editableFor(rules: Rules, target: Target): Promise<HTMLElement | Result> {
  if (target.kind === 'dm') {
    if (!target.userId) return fail('not-found', '缺少私信对象 userId')
    if (activePeer(rules) !== target.userId) return fail('not-found', '当前打开的不是该用户的私信会话')
    return one(document, rules.actions.dmInput) ?? fail('not-found', '未找到私信输入框')
  }
  if (target.kind === 'reply') {
    const comment = findComment(rules, target.cid)
    if (!comment) return fail('not-found', '页面上没有找到目标评论')
    let input = one(comment, rules.comments.replyInput)
    if (!input) {
      const button = one(comment, rules.comments.replyButton)
      if (!button) return fail('not-found', '目标评论没有回复按钮')
      button.click()
      input = await waitFor(() => one(comment, rules.comments.replyInput), 3000)
    }
    return input ?? fail('not-found', '未能打开目标评论的回复框')
  }
  return one(document, rules.comments.input) ?? fail('not-found', '未找到评论输入框')
}

function submitButton(rules: Rules, target: Target): HTMLElement | Result {
  if (target.kind === 'dm') {
    if (!target.userId) return fail('not-found', '缺少私信对象 userId')
    if (activePeer(rules) !== target.userId) return fail('not-found', '当前打开的不是该用户的私信会话')
    return one(document, rules.actions.dmSubmit) ?? fail('not-found', '未找到私信发送按钮')
  }
  if (target.kind === 'reply') {
    const comment = findComment(rules, target.cid)
    if (!comment) return fail('not-found', '页面上没有找到目标评论')
    if (!one(comment, rules.comments.replyInput)) return fail('not-found', '目标评论的回复框未打开')
    return one(comment, rules.comments.replySubmit) ?? fail('not-found', '未找到目标评论的回复发送按钮')
  }
  return one(document, rules.comments.submit) ?? fail('not-found', '未找到评论发送按钮')
}

function setEditable(element: HTMLElement, value: string) {
  element.focus()
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value)
  } else {
    element.textContent = value
  }
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

type Request = { id: string; action: string; rules: Rules; target?: Target; text?: string; expect?: string; timeout?: number }

async function handle(request: Request): Promise<unknown> {
  const { rules } = request
  switch (request.action) {
    case 'extract': return extract(rules)
    case 'ready': return ready(rules, request.expect ?? 'other', request.timeout ?? 8000)
    case 'searchResults': return searchResults(rules)
    case 'openDm': return openDm(rules, request.target!)
    case 'fill': {
      if (one(document, rules.page.captcha)) return fail('captcha')
      const editable = await editableFor(rules, request.target!)
      if (!(editable instanceof HTMLElement)) return editable
      setEditable(editable, request.text ?? '')
      return ok()
    }
    case 'submit': {
      if (one(document, rules.page.captcha)) return fail('captcha')
      const button = submitButton(rules, request.target!)
      if (!(button instanceof HTMLElement)) return button
      if ((button as HTMLButtonElement).disabled || button.getAttribute('aria-disabled') === 'true') return fail('blocked', '发送按钮不可用')
      button.click()
      return ok()
    }
    case 'next': {
      const button = one(document, rules.actions.next)
      if (!button) return fail('not-found', '未找到下一条按钮')
      button.click()
      return ok()
    }
    // 识别线（douyin-capture / 选择器校准）替换为完整的结构骨架导出
    case 'diagnose': return { url: location.href, title: document.title, rulesVersion: rules.version, at: Date.now() }
    default: return fail('error', '未知动作')
  }
}

ipcRenderer.on('douyin-view:request', (_event, request: Request) => {
  handle(request)
    .catch((error) => fail('error', error instanceof Error ? error.message : String(error)))
    .then((output) => ipcRenderer.send('douyin-view:response', request.id, output))
})
