import type { WebContents } from 'electron'
import type { CapturedData, PageSnapshot } from '@toolbox/plugin-leads'

type PageVideo = NonNullable<PageSnapshot['video']>
type PageComment = PageSnapshot['comments'][number]
type InboxItem = PageSnapshot['inbox'][number]

/**
 * 读取抖音页面自身的网络响应（作品详情、评论列表、通知、会话、登录态），分工见 docs/LEADS-BROWSER-V2-SPLIT.md。
 * 只读：经 webContents.debugger 监听 Network 事件并取已收到的响应体，不发请求、不改请求、不注入脚本。
 */
export interface DouyinCapture {
  snapshot(): CapturedData
  /** 诊断用：本次见到的接口及字段，不含字段值 */
  summary(): CaptureSummary
  dispose(): void
  /**
   * 拆片取片（analyze.fetchRef）用：页面自己请求到的 aweme/detail 原样；null = 接口明确说作品不存在 / 不可见；undefined = 还没见到
   */
  detail(awemeId: string): Record<string, any> | null | undefined
}

export interface CaptureSummary {
  endpoints: { path: string; count: number; fields: string[] }[]
}

const HOME = 'https://www.douyin.com/'
const MAX_BODY = 4 * 1024 * 1024
const MAX_COMMENTS = 500
const MAX_INBOX = 200
const MAX_VIDEOS = 300
/** 登录后抖音写入的会话 cookie；只判断是否存在，不读取、不导出值 */
const SESSION_COOKIES = ['sessionid_ss', 'sessionid', 'sid_guard']

type Json = Record<string, any>
type Kind = 'detail' | 'list' | 'comments' | 'notice' | 'imUsers' | 'self'

/** 只认抖音网页版自己的 JSON 接口；其他请求一律忽略 */
export function classifyUrl(raw: string): Kind | undefined {
  let url: URL
  try { url = new URL(raw) } catch { return undefined }
  if (!/(^|\.)douyin\.com$/.test(url.hostname)) return undefined
  const path = url.pathname
  if (/^\/aweme\/v1\/web\/aweme\/detail\/?$/.test(path)) return 'detail'
  if (/^\/aweme\/v\d\/web\/comment\/list(\/reply)?\/?$/.test(path)) return 'comments'
  if (/^\/aweme\/v1\/web\/notice\/?$/.test(path)) return 'notice'
  if (/^\/aweme\/v1\/web\/im\/user\/info\/?$/.test(path)) return 'imUsers'
  if (/^\/aweme\/v1\/web\/(user\/profile\/self|query\/user)\/?$/.test(path)) return 'self'
  if (/^\/aweme\/v\d\/web\/(tab\/feed|module\/feed|aweme\/post|aweme\/favorite|aweme\/listcollection|follow\/feed|general\/search\/single|search\/item|hot\/search\/list|mix\/aweme|related)\/?$/.test(path)) return 'list'
  return undefined
}

const str = (value: unknown) => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
const seconds = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : undefined
}
const ip = (value: unknown) => str(value).replace(/^IP属地[:：]?\s*/, '').trim() || undefined
/** 优先 sec_uid：它出现在 /user/<sec_uid> 主页链接里，DOM 侧可据此定位会话 / 评论 */
const userId = (user: Json | undefined) => str(user?.sec_uid) || str(user?.uid) || str(user?.user_id) || undefined
/** 页面地址里的作品 id：/video/、/note/ 或推荐流弹层的 modal_id */
export function awemeIdFromUrl(raw: string) {
  try {
    const url = new URL(raw)
    return /\/(?:video|note)\/(\d+)/.exec(url.pathname)?.[1] ?? url.searchParams.get('modal_id') ?? undefined
  } catch { return undefined }
}

export function parseVideo(aweme: Json | undefined): PageVideo | undefined {
  const awemeId = str(aweme?.aweme_id)
  if (!awemeId) return undefined
  const extra: Json[] = Array.isArray(aweme!.text_extra) ? aweme!.text_extra : []
  const hashtags = [...new Set(extra.map((x) => str(x?.hashtag_name)).filter(Boolean))]
  return {
    awemeId,
    title: str(aweme!.desc) || str(aweme!.preview_title) || str(aweme!.item_title),
    author: str(aweme!.author?.nickname) || '未知作者',
    authorId: userId(aweme!.author),
    ipLocation: ip(aweme!.ip_attribution ?? aweme!.ip_label ?? aweme!.item_ip_label),
    hashtags,
    url: `${HOME}video/${awemeId}`,
  }
}

function parseComment(item: Json | undefined, self: Set<string>): (PageComment & { awemeId?: string }) | undefined {
  const cid = str(item?.cid)
  const text = str(item?.text)
  if (!cid || !text) return undefined
  const uid = userId(item!.user)
  return {
    cid, text, awemeId: str(item!.aweme_id) || undefined,
    user: str(item!.user?.nickname) || '抖音用户',
    userId: uid,
    ipLocation: ip(item!.ip_label),
    time: seconds(item!.create_time),
    isMine: [str(item!.user?.uid), str(item!.user?.sec_uid)].some((id) => id && self.has(id)) || undefined,
  }
}

/** 通知接口的条目结构随类型变化：评论 / @ 归为 reply，点赞 like，关注 follow */
function parseNotice(item: Json): InboxItem | undefined {
  const comment = item.comment ?? item.at
  const digg = item.digg ?? item.like
  const follow = item.follow
  const first = (list: unknown) => Array.isArray(list) ? list[0] as Json | undefined : undefined
  const type: InboxItem['type'] | undefined = follow ? 'follow' : digg ? 'like' : comment ? 'reply' : undefined
  if (!type) return undefined
  const user: Json | undefined = type === 'follow' ? first(follow.from_user) ?? follow.user
    : type === 'like' ? first(digg.from_user) ?? digg.user
      : comment.comment?.user ?? comment.user ?? first(comment.from_user)
  const uid = userId(user) ?? userId(first(item.from_user))
  const name = str(user?.nickname) || str(first(item.from_user)?.nickname)
  if (!uid && !name) return undefined
  const aweme = comment?.aweme ?? digg?.aweme ?? item.aweme
  return {
    type, user: name || '抖音用户', userId: uid,
    text: type === 'reply' ? str(comment.comment?.text ?? comment.text) || undefined : undefined,
    awemeId: str(aweme?.aweme_id) || str(comment?.comment?.aweme_id) || undefined,
    time: seconds(item.create_time),
  }
}

const MAX_FIELDS = 120
/** 字段名骨架：嵌套用 a.b，数组取前几个元素记作 a[].b（通知等条目结构随类型变化）；只收键名，不收值 */
export function fieldNames(value: unknown, prefix = '', depth = 0, out = new Set<string>()) {
  if (out.size >= MAX_FIELDS || depth > 3 || !value || typeof value !== 'object') return out
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 5)) fieldNames(item, `${prefix}[]`, depth, out)
    return out
  }
  for (const [key, child] of Object.entries(value)) {
    if (out.size >= MAX_FIELDS) break
    const name = prefix ? `${prefix}.${key}` : key
    out.add(name)
    fieldNames(child, name, depth + 1, out)
  }
  return out
}

/** 网络响应解析与缓存，与 Electron 无关，便于用脱敏 fixture 单测 */
export function createCaptureState() {
  const videos = new Map<string, PageVideo>()
  const comments = new Map<string, Map<string, PageComment>>()
  const inbox = new Map<string, InboxItem>()
  /** 当前登录账号的 uid / sec_uid */
  const self = new Set<string>()
  let apiLoggedIn: boolean | undefined
  let cookieLoggedIn: boolean | undefined
  /** 推荐流地址里没有作品 id 时，以最近打开详情 / 评论的作品为当前视频 */
  let lastActive: string | undefined
  const seen = new Map<string, { count: number; fields: Set<string> }>()
  /** 作品详情原样（取片要 video.bit_rate / play_addr），只留最近 20 条 */
  const details = new Map<string, Json | null>()
  const keepDetail = (id: string, value: Json | null) => {
    details.delete(id)
    details.set(id, value)
    if (details.size > 20) details.delete(details.keys().next().value!)
  }

  const remember = (video: PageVideo | undefined) => {
    if (!video) return
    videos.delete(video.awemeId)
    videos.set(video.awemeId, video)
    if (videos.size > MAX_VIDEOS) videos.delete(videos.keys().next().value!)
  }
  const pushInbox = (item: InboxItem | undefined) => {
    if (!item || (item.userId && self.has(item.userId))) return
    const key = `${item.type}:${item.userId ?? item.user}:${item.awemeId ?? ''}:${item.time ?? 0}`
    inbox.delete(key)
    inbox.set(key, item)
    if (inbox.size > MAX_INBOX) inbox.delete(inbox.keys().next().value!)
  }

  return {
    ingest(rawUrl: string, body: Json) {
      const kind = classifyUrl(rawUrl)
      if (!kind || !body || typeof body !== 'object') return
      const query = new URL(rawUrl).searchParams
      const path = new URL(rawUrl).pathname
      const entry = seen.get(path) ?? { count: 0, fields: new Set<string>() }
      entry.count++
      if (entry.fields.size < MAX_FIELDS) fieldNames(body, '', 0, entry.fields)
      seen.set(path, entry)
      switch (kind) {
        case 'self': {
          const user = body.user ?? body
          const ids = [str(user?.uid), str(user?.sec_uid), str(user?.user_uid), str(body.user_uid)].filter(Boolean)
          if (ids.length) { self.clear(); ids.forEach((id) => self.add(id)); apiLoggedIn = true }
          else if (body.status_code === 8) apiLoggedIn = false
          return
        }
        case 'detail': {
          const video = parseVideo(body.aweme_detail)
          remember(video)
          if (video) lastActive = video.awemeId
          const asked = query.get('aweme_id') ?? ''
          if (video) keepDetail(video.awemeId, body.aweme_detail)
          else if (asked && (body.filter_detail || body.aweme_detail === null)) keepDetail(asked, null)
          return
        }
        case 'list': {
          const list: Json[] = Array.isArray(body.aweme_list) ? body.aweme_list
            : Array.isArray(body.data) ? body.data.map((x: Json) => x?.aweme_info ?? x?.aweme ?? x) : []
          for (const aweme of list) remember(parseVideo(aweme))
          return
        }
        case 'comments': {
          const list: Json[] = Array.isArray(body.comments) ? body.comments : []
          const awemeId = query.get('aweme_id') ?? list.map((x) => str(x?.aweme_id)).find(Boolean)
          if (!awemeId) return
          let bucket = comments.get(awemeId)
          if (!bucket) {
            bucket = new Map()
            comments.set(awemeId, bucket)
            if (comments.size > 20) comments.delete(comments.keys().next().value!)
          }
          // 滚动加载（cursor 递增）与楼中楼回复都累加到同一作品下，按 cid 去重
          for (const raw of list) {
            const parsed = parseComment(raw, self)
            if (!parsed) continue
            const { awemeId: _ignored, ...comment } = parsed
            bucket.set(comment.cid, comment)
          }
          while (bucket.size > MAX_COMMENTS) bucket.delete(bucket.keys().next().value!)
          if (!/\/reply\/?$/.test(new URL(rawUrl).pathname)) lastActive = awemeId
          return
        }
        case 'notice': {
          const list: Json[] = Array.isArray(body.notice_list_v2) ? body.notice_list_v2 : Array.isArray(body.notice_list) ? body.notice_list : []
          for (const item of list) if (item && typeof item === 'object') pushInbox(parseNotice(item))
          return
        }
        case 'imUsers': {
          // 私信会话列表展示对方头像昵称时由页面自己请求；消息正文走 IM 长连接（protobuf），这里不解析
          const list: Json[] = Array.isArray(body.data) ? body.data : Array.isArray(body.users) ? body.users : []
          for (const user of list) {
            const uid = userId(user)
            if (uid) pushInbox({ type: 'message', user: str(user.nickname) || '抖音用户', userId: uid })
          }
          return
        }
      }
    },
    setCookieLogin(value: boolean) {
      cookieLoggedIn = value
      if (!value) { apiLoggedIn = undefined; self.clear() }
    },
    detail: (awemeId: string) => details.get(awemeId),
    summary(): CaptureSummary {
      return { endpoints: [...seen].map(([path, v]) => ({ path, count: v.count, fields: [...v.fields].sort() })) }
    },
    snapshot(pageUrl: string): CapturedData {
      let path = ''
      try { path = new URL(pageUrl).pathname } catch {}
      const fromUrl = awemeIdFromUrl(pageUrl)
      const elsewhere = /^\/(notification|message|chat|user|follow\/?$)/.test(path)
      const awemeId = fromUrl ?? (elsewhere ? undefined : lastActive)
      const video = awemeId ? videos.get(awemeId) : undefined
      const list = awemeId ? [...(comments.get(awemeId)?.values() ?? [])] : []
      return {
        loggedIn: cookieLoggedIn === false ? false : apiLoggedIn ?? cookieLoggedIn,
        video,
        comments: list.map((c) => ({ ...c, isMine: c.isMine || Boolean(c.userId && self.has(c.userId)) || undefined })),
        inbox: [...inbox.values()].reverse(),
        at: Date.now(),
      }
    },
  }
}

export function attachCapture(contents: WebContents): DouyinCapture {
  const state = createCaptureState()
  const watched = new Map<string, string>()
  let disposed = false
  const dbg = contents.debugger

  const readBody = async (requestId: string, url: string) => {
    try {
      const { body, base64Encoded } = await dbg.sendCommand('Network.getResponseBody', { requestId })
      if (disposed || typeof body !== 'string' || body.length > MAX_BODY) return
      const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body
      if (!/^\s*[{[]/.test(text)) return
      state.ingest(url, JSON.parse(text))
    } catch {}
  }

  const onMessage = (_event: unknown, method: string, params: any) => {
    if (method === 'Network.responseReceived') {
      const url = params?.response?.url
      if (typeof url === 'string' && params.response.status === 200 && classifyUrl(url)) watched.set(params.requestId, url)
    } else if (method === 'Network.loadingFinished') {
      const url = watched.get(params?.requestId)
      if (url) { watched.delete(params.requestId); void readBody(params.requestId, url) }
    } else if (method === 'Network.loadingFailed') {
      watched.delete(params?.requestId)
    }
  }
  const onDetach = () => watched.clear()

  try {
    if (!dbg.isAttached()) dbg.attach('1.3')
    dbg.on('message', onMessage)
    dbg.on('detach', onDetach)
    void dbg.sendCommand('Network.enable', { maxPostDataSize: 0 }).catch(() => {})
  } catch {
    // 已被 DevTools 占用等情况：只用 cookie 与 DOM 识别
  }

  const cookies = contents.session.cookies
  const checkCookies = () => {
    void cookies.get({ url: HOME }).then((list) => {
      if (!disposed) state.setCookieLogin(list.some((c) => SESSION_COOKIES.includes(c.name) && Boolean(c.value)))
    }).catch(() => {})
  }
  const onCookie = (_event: unknown, cookie: Electron.Cookie) => {
    if (SESSION_COOKIES.includes(cookie.name) && /douyin\.com$/.test(cookie.domain ?? '')) checkCookies()
  }
  cookies.on('changed', onCookie)
  checkCookies()

  return {
    snapshot: () => state.snapshot(contents.isDestroyed() ? '' : contents.getURL()),
    summary: () => state.summary(),
    detail: (awemeId) => state.detail(awemeId),
    dispose() {
      if (disposed) return
      disposed = true
      watched.clear()
      cookies.removeListener('changed', onCookie)
      dbg.removeListener('message', onMessage)
      dbg.removeListener('detach', onDetach)
      try { if (!contents.isDestroyed() && dbg.isAttached()) dbg.detach() } catch {}
    },
  }
}

/** 网络数据优先，DOM 快照补缺 */
export function mergeSnapshot(dom: PageSnapshot, captured: CapturedData): PageSnapshot {
  const video = captured.video ?? dom.video
  return {
    ...dom,
    kind: video && (dom.kind === 'other' || dom.kind === 'feed') ? 'video' : dom.kind,
    loggedIn: captured.loggedIn ?? dom.loggedIn,
    video,
    comments: captured.comments.length ? captured.comments : dom.comments,
    inbox: captured.inbox.length ? captured.inbox : dom.inbox,
  }
}
