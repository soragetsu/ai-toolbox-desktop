import { ipcRenderer } from 'electron'

type Rules = {
  version: string
  page: Record<string, string[]>
  video: Record<string, string[]>
  comments: Record<string, string[]>
  inbox: Record<string, string[]>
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

function editableFor(target: Target, rules: Rules) {
  if (target.kind === 'dm') return one(document, rules.actions.dmInput)
  if (target.kind === 'reply' && target.cid) {
    const comment = all(document, rules.comments.root).find((x) => x.getAttribute('data-comment-id') === target.cid)
    const local = comment && one(comment, rules.comments.input)
    if (local) return local
  }
  return one(document, rules.comments.input)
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
const result = (ok: boolean, reason: 'not-found' | 'not-logged-in' | 'captcha' | 'blocked' | 'error' = 'error', detail?: string) =>
  ok ? { ok: true } : { ok: false, reason, detail }

ipcRenderer.on('douyin-view:request', (_event, request: { id: string; action: string; rules: Rules; target?: Target; text?: string }) => {
  let output: unknown
  try {
    if (request.action === 'extract') output = extract(request.rules)
    else if (request.action === 'fill') {
      if (one(document, request.rules.page.captcha)) output = result(false, 'captcha')
      else {
        const editable = editableFor(request.target!, request.rules)
        if (!editable) output = result(false, 'not-found', '未找到可填入的输入框')
        else { setEditable(editable, request.text ?? ''); output = result(true) }
      }
    } else if (request.action === 'submit') {
      const selectors = request.target?.kind === 'dm' ? request.rules.actions.dmSubmit : request.rules.comments.submit
      const button = one(document, selectors) as HTMLButtonElement | undefined
      if (!button) output = result(false, 'not-found', '未找到发送按钮')
      else if (button.disabled || button.getAttribute('aria-disabled') === 'true') output = result(false, 'blocked', '发送按钮不可用')
      else { button.click(); output = result(true) }
    } else if (request.action === 'next') {
      const button = one(document, request.rules.actions.next)
      if (!button) output = result(false, 'not-found', '未找到下一条按钮')
      else { button.click(); output = result(true) }
    } else output = result(false, 'error', '未知动作')
  } catch (error) {
    output = result(false, 'error', error instanceof Error ? error.message : String(error))
  }
  ipcRenderer.send('douyin-view:response', request.id, output)
})