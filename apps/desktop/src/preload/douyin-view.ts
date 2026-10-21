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
type Target = { kind: 'comment' | 'reply' | 'dm'; awemeId?: string; cid?: string; userId?: string; hint?: { user?: string; text?: string } }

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

/** 元素是否指向该用户：data-user-id，或内部有 /user/<id> 主页链接 */
const isUser = (root: HTMLElement, userId: string) =>
  ownOrChildAttr(root, ['[data-user-id]'], 'data-user-id') === userId
  || [root, ...root.querySelectorAll('a[href*="/user/"]')].some((a) => (a.getAttribute('href') ?? '').split(/[/?#]/).includes(userId))

const squash = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, '')
/** 先按 cid 找；网络读到的 cid 页面元素上不一定有，再按 hint 的昵称 + 正文前缀匹配，多条命中不猜 */
function findComment(rules: Rules, target: Target) {
  const roots = all(document, rules.comments.root)
  const byCid = target.cid ? roots.find((root) => ownOrChildAttr(root, rules.comments.cid, 'data-comment-id') === target.cid) : undefined
  if (byCid) return byCid
  const user = squash(target.hint?.user)
  const text = squash(target.hint?.text).slice(0, 30)
  if (!text) return undefined
  const hits = roots.filter((root) => {
    const own = squash(one(root, rules.comments.text)?.textContent ?? root.textContent)
    return own.includes(text) && (!user || squash(one(root, rules.comments.user)?.textContent ?? root.textContent).includes(user))
  })
  // 楼中楼的条目嵌在父评论里，只留最内层
  const inner = hits.filter((root) => !hits.some((other) => other !== root && root.contains(other)))
  return inner.length === 1 ? inner[0] : undefined
}

/** 当前打开的私信会话是否是该用户 */
const isActivePeer = (rules: Rules, userId: string) => {
  const peer = one(document, rules.actions.dmActivePeer)
  return Boolean(peer && isUser(peer, userId))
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
  const userId = target.userId
  if (isActivePeer(rules, userId)) return ok()
  const item = await waitFor(() => all(document, rules.actions.dmConversation).find((root) => isUser(root, userId)), 4000)
  if (!item) return fail('not-found', '会话列表里没有该用户')
  item.click()
  const opened = await waitFor(() => isActivePeer(rules, userId), 4000)
  return opened ? ok() : fail('not-found', '未能打开该用户的私信会话')
}

/** 找到目标对应的输入框；reply 必须先点开该评论的回复框，dm 必须是目标用户的会话，都不回落到全局输入框 */
async function editableFor(rules: Rules, target: Target): Promise<HTMLElement | Result> {
  if (target.kind === 'dm') {
    if (!target.userId) return fail('not-found', '缺少私信对象 userId')
    if (!isActivePeer(rules, target.userId)) return fail('not-found', '当前打开的不是该用户的私信会话')
    return one(document, rules.actions.dmInput) ?? fail('not-found', '未找到私信输入框')
  }
  if (target.kind === 'reply') {
    const comment = findComment(rules, target)
    if (!comment) return fail('not-found', '页面上没有找到目标评论（或匹配到多条）')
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
    if (!isActivePeer(rules, target.userId)) return fail('not-found', '当前打开的不是该用户的私信会话')
    return one(document, rules.actions.dmSubmit) ?? fail('not-found', '未找到私信发送按钮')
  }
  if (target.kind === 'reply') {
    const comment = findComment(rules, target)
    if (!comment) return fail('not-found', '页面上没有找到目标评论（或匹配到多条）')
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
    // 抖音的评论 / 私信框是富文本编辑器（contenteditable），直接改 textContent 会被编辑器状态覆盖；
    // 先选中已有内容再走浏览器原生插入，编辑器才会同步状态
    const selection = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(element)
    selection?.removeAllRanges()
    selection?.addRange(range)
    if (document.execCommand('insertText', false, value) && (element.textContent ?? '').trim() === value.trim()) return
    element.textContent = value
  }
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

/**
 * 页面结构骨架，用于校准选择器：data-e2e 值与层级路径、规则命中情况、评论 / 输入框 / 通知 / 私信附近的标签 + class 骨架。
 * 不读 cookie / localStorage / 输入框的值；文本只留前 20 字，链接只留路径且数字替换为 {n}。
 */
const DIAG_TEXT = 20
const DIAG_MAX_NODES = 4000
const clip = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, DIAG_TEXT)
const maskPath = (href: string) => {
  try { return new URL(href, location.href).pathname.replace(/\d{4,}/g, '{n}').replace(/MS4w[\w-]+/g, '{sec}') } catch { return '' }
}
const sig = (el: Element) => {
  const classes = [...el.classList].slice(0, 4).join('.')
  return `${el.tagName.toLowerCase()}${el.id && !/\d{4,}/.test(el.id) ? `#${el.id}` : ''}${classes ? `.${classes}` : ''}`
}
const e2ePath = (el: Element) => {
  const chain: string[] = []
  for (let node: Element | null = el; node; node = node.parentElement) {
    const e2e = node.getAttribute('data-e2e')
    if (e2e) chain.unshift(e2e)
  }
  return chain.join(' > ')
}
const ownText = (el: Element) => clip([...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join(' '))
const DIAG_ATTRS = ['data-e2e', 'role', 'placeholder', 'contenteditable', 'aria-label', 'type', 'data-placeholder']

type DiagNode = { tag: string; attrs?: Record<string, string>; href?: string; text?: string; children?: DiagNode[]; more?: number }

function skeleton(el: Element, depth: number, budget: { left: number }): DiagNode {
  budget.left--
  const node: DiagNode = { tag: sig(el) }
  const attrs: Record<string, string> = {}
  for (const name of DIAG_ATTRS) {
    const value = el.getAttribute(name)
    if (value !== null) attrs[name] = name === 'placeholder' || name === 'aria-label' || name === 'data-placeholder' ? clip(value) : value.slice(0, 60)
  }
  if (Object.keys(attrs).length) node.attrs = attrs
  if (el instanceof HTMLAnchorElement && el.getAttribute('href')) node.href = maskPath(el.getAttribute('href')!)
  const text = ownText(el)
  if (text) node.text = text
  const kids = [...el.children].filter((c) => !['SCRIPT', 'STYLE', 'svg', 'SVG', 'NOSCRIPT', 'path'].includes(c.tagName))
  if (depth > 0 && kids.length) {
    const shown = kids.slice(0, 12)
    node.children = []
    for (const child of shown) {
      if (budget.left <= 0) break
      node.children.push(skeleton(child, depth - 1, budget))
    }
    if (kids.length > node.children.length) node.more = kids.length - node.children.length
  } else if (kids.length) node.more = kids.length
  return node
}

const DIAG_REGIONS: Record<string, string[]> = {
  comments: ['[data-e2e*="comment"]', '[class*="comment"]'],
  editors: ['[contenteditable="true"]', 'textarea', 'input:not([type="hidden"]):not([type="password"])'],
  notice: ['[data-e2e*="notice"]', '[data-e2e*="notification"]', '[class*="notice"]', '[class*="notification"]'],
  message: ['[data-e2e*="message"]', '[data-e2e*="conversation"]', '[data-e2e*="chat"]', '[class*="conversation"]', '[class*="chat"]', '[class*="im-"]'],
  video: ['[data-e2e*="video"]', '[data-e2e*="feed"]', 'video'],
  login: ['[data-e2e*="avatar"]', '[data-e2e*="login"]', '[class*="avatar"]', '[class*="login"]'],
  captcha: ['[class*="captcha"]', '[id*="captcha"]', 'iframe[src*="verify"]'],
}

/** 往上找 n 层祖先，让骨架包含区域周围的结构 */
const lift = (el: Element, n: number) => {
  let node = el
  for (let i = 0; i < n && node.parentElement && node.parentElement !== document.body; i++) node = node.parentElement
  return node
}

function diagnose(rules: Rules) {
  const e2e = new Map<string, { count: number; tag: string; paths: Set<string>; text?: string }>()
  for (const el of document.querySelectorAll('[data-e2e]')) {
    const key = el.getAttribute('data-e2e')!
    const entry = e2e.get(key) ?? { count: 0, tag: sig(el), paths: new Set<string>(), text: ownText(el) || undefined }
    entry.count++
    if (entry.paths.size < 3) entry.paths.add(e2ePath(el))
    e2e.set(key, entry)
  }
  const hits: Record<string, Record<string, { selector: string; index: number; count: number } | null>> = {}
  for (const [group, value] of Object.entries(rules)) {
    if (group === 'version' || typeof value !== 'object') continue
    hits[group] = {}
    for (const [key, selectors] of Object.entries(value as Record<string, string[]>)) {
      let hit: { selector: string; index: number; count: number } | null = null
      selectors.some((selector, index) => {
        try {
          const count = document.querySelectorAll(selector).length
          if (count) hit = { selector, index, count }
          return count > 0
        } catch { return false }
      })
      hits[group][key] = hit
    }
  }
  const budget = { left: DIAG_MAX_NODES }
  const regions: Record<string, { anchor: string; e2ePath: string; tree: DiagNode }[]> = {}
  for (const [name, selectors] of Object.entries(DIAG_REGIONS)) {
    const anchors = new Set<Element>()
    for (const selector of selectors) {
      try { for (const el of document.querySelectorAll(selector)) if (anchors.size < 4) anchors.add(lift(el, name === 'editors' ? 3 : 1)) } catch {}
    }
    // 同一区域里互相包含的锚点只留最外层
    const outer = [...anchors].filter((el) => ![...anchors].some((other) => other !== el && other.contains(el)))
    regions[name] = []
    for (const el of outer) if (budget.left > 0) regions[name].push({ anchor: sig(el), e2ePath: e2ePath(el), tree: skeleton(el, 6, budget) })
  }
  return {
    url: `${location.origin}${location.pathname.replace(/\d{4,}/g, '{n}')}`,
    hasModal: new URLSearchParams(location.search).has('modal_id'),
    title: clip(document.title),
    rulesVersion: rules.version,
    viewport: { width: innerWidth, height: innerHeight },
    at: Date.now(),
    e2e: Object.fromEntries([...e2e].sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => [key, { count: v.count, tag: v.tag, paths: [...v.paths], text: v.text }])),
    ruleHits: hits,
    regions,
    truncated: budget.left <= 0,
  }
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
    case 'diagnose': return diagnose(rules)
    default: return fail('error', '未知动作')
  }
}

ipcRenderer.on('douyin-view:request', (_event, request: Request) => {
  handle(request)
    .catch((error) => fail('error', error instanceof Error ? error.message : String(error)))
    .then((output) => ipcRenderer.send('douyin-view:response', request.id, output))
})
