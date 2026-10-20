import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * 客服渠道抽象：每个渠道负责「收消息 → 交给 ChannelManager → 把回复发回去」。
 * - local：本地模拟渠道，用于测试对话和演示，不依赖任何外部账号
 * - douyin / wecom：骨架。真实接入时由 server 接收抖音开放平台 / 企业微信回调（需公网 HTTPS + 验签），
 *   再通过长连接或轮询推给桌面端；发送消息同样经 server 调用平台 API（凭证不落在客户端）。
 */
export type ChannelKind = 'local' | 'douyin' | 'wecom'
export type ChannelState = 'running' | 'stopped' | 'unconfigured' | 'error'

export interface IncomingMessage {
  channelId: string
  conversationId: string
  userId: string
  userName?: string
  text: string
  at: number
}

export interface ChannelStatus { id: string; name: string; kind: ChannelKind; state: ChannelState; detail?: string }

export interface ServiceChannel {
  readonly id: string
  readonly name: string
  readonly kind: ChannelKind
  status(): ChannelStatus
  start(onMessage: (m: IncomingMessage) => Promise<void>): Promise<void>
  send(conversationId: string, text: string): Promise<void>
  stop(): Promise<void>
}

/** 本地模拟渠道：simulate() 注入一条客户消息；发出的回复记录在 outbox 里 */
export class LocalMockChannel implements ServiceChannel {
  readonly id = 'local'
  readonly name = '本地测试'
  readonly kind = 'local' as const
  private handler: ((m: IncomingMessage) => Promise<void>) | null = null
  readonly outbox: { conversationId: string; text: string; at: number }[] = []

  status(): ChannelStatus {
    return { id: this.id, name: this.name, kind: this.kind, state: this.handler ? 'running' : 'stopped', detail: '在客服页的对话窗口里模拟客户提问' }
  }
  async start(onMessage: (m: IncomingMessage) => Promise<void>) { this.handler = onMessage }
  async stop() { this.handler = null }
  async send(conversationId: string, text: string) {
    this.outbox.push({ conversationId, text, at: Date.now() })
    if (this.outbox.length > 200) this.outbox.splice(0, this.outbox.length - 200)
  }
  async simulate(m: Omit<IncomingMessage, 'channelId' | 'at'> & { at?: number }) {
    if (!this.handler) throw new Error('本地测试渠道未启动')
    await this.handler({ ...m, channelId: this.id, at: m.at ?? Date.now() })
  }
}

/** 第三方渠道骨架：读取设置判断是否配置；真正的收发待 server 侧 Webhook 中转实现 */
abstract class RemoteChannelSkeleton implements ServiceChannel {
  abstract readonly id: string
  abstract readonly name: string
  abstract readonly kind: ChannelKind
  protected abstract readonly requiredKeys: string[]
  protected abstract readonly docHint: string
  constructor(protected settings: () => Record<string, any>) {}

  protected conf(): Record<string, any> { return this.settings()?.serviceChannels?.[this.id] ?? {} }

  status(): ChannelStatus {
    const c = this.conf()
    const missing = this.requiredKeys.filter((k) => !c[k])
    if (!c.enabled || missing.length) {
      return { id: this.id, name: this.name, kind: this.kind, state: 'unconfigured', detail: missing.length ? `未配置：${missing.join('、')}。${this.docHint}` : '未启用' }
    }
    return { id: this.id, name: this.name, kind: this.kind, state: 'error', detail: '已配置，但消息中转尚未实现（TODO：server 侧 Webhook + 推送）' }
  }
  async start(_onMessage: (m: IncomingMessage) => Promise<void>) {
    // TODO: 连接 server 的消息推送（WebSocket / SSE），收到后调用 _onMessage
  }
  async send(_conversationId: string, _text: string): Promise<void> {
    throw new Error(`${this.name} 渠道尚未接入，无法发送消息`)
  }
  async stop() {}
}

/** 抖音企业号私信：抖音开放平台「私信」能力，需企业号 + 开发者应用（client_key/secret）+ 回调地址 */
export class DouyinChannel extends RemoteChannelSkeleton {
  readonly id = 'douyin'
  readonly name = '抖音企业号私信'
  readonly kind = 'douyin' as const
  protected readonly requiredKeys = ['clientKey', 'clientSecret']
  protected readonly docHint = '需在抖音开放平台创建应用并开通私信权限，回调地址指向 server。'
}

/** 企业微信：客服账号（微信客服）或应用消息，需 corpId / secret / token / encodingAESKey */
export class WecomChannel extends RemoteChannelSkeleton {
  readonly id = 'wecom'
  readonly name = '企业微信客服'
  readonly kind = 'wecom' as const
  protected readonly requiredKeys = ['corpId', 'secret', 'token', 'encodingAESKey']
  protected readonly docHint = '需在企业微信后台开通「微信客服」API，接收消息服务器指向 server。'
}

export type MsgRole = 'customer' | 'bot' | 'human' | 'system'
export interface ConvMessage {
  id: string
  role: MsgRole
  text: string
  at: number
  sources?: string[]
  handoff?: boolean
  mode?: string
}
export interface Conversation {
  id: string
  channelId: string
  userId: string
  userName?: string
  /** 已转人工：后续消息不再自动回复，直到人工结束 */
  handoff: boolean
  unread: number
  updatedAt: number
  messages: ConvMessage[]
}

export interface ReplyResult { answer: string; handoff: boolean; sources: string[]; mode?: string }
export type Replier = (question: string, history: { role: 'user' | 'assistant'; content: string }[]) => Promise<ReplyResult>

const MAX_CONVS = 200
const MAX_MSGS = 200

/** 渠道管理：启动渠道、维护会话、自动回复、转人工后暂停机器人 */
export class ChannelManager {
  readonly channels = new Map<string, ServiceChannel>()
  private convs = new Map<string, Conversation>()
  private saveTimer: NodeJS.Timeout | null = null
  constructor(
    private file: string,
    private replier: Replier,
    private opts: { autoReply: () => boolean; welcome: () => string; log?: (...a: unknown[]) => void },
  ) {}

  async load() {
    try {
      const list: Conversation[] = JSON.parse(await readFile(this.file, 'utf8'))
      this.convs = new Map(list.map((c) => [c.id, c]))
    } catch { this.convs.clear() }
  }

  async add(ch: ServiceChannel) {
    this.channels.set(ch.id, ch)
    try { await ch.start(async (m) => { await this.handle(m) }) } catch (e) { this.opts.log?.(`渠道 ${ch.name} 启动失败`, e) }
  }

  status() { return [...this.channels.values()].map((c) => c.status()) }

  list() {
    return [...this.convs.values()].sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ messages, ...c }) => ({ ...c, last: messages[messages.length - 1] }))
  }
  get(id: string) { return this.convs.get(id) }

  private key(channelId: string, conversationId: string) { return `${channelId}:${conversationId}` }

  private push(c: Conversation, m: Omit<ConvMessage, 'id' | 'at'> & { at?: number }) {
    const msg: ConvMessage = { id: randomUUID(), at: Date.now(), ...m }
    c.messages.push(msg)
    if (c.messages.length > MAX_MSGS) c.messages.splice(0, c.messages.length - MAX_MSGS)
    c.updatedAt = msg.at
    this.scheduleSave()
    return msg
  }

  /** 渠道收到客户消息的统一入口 */
  async handle(m: IncomingMessage): Promise<Conversation> {
    const id = this.key(m.channelId, m.conversationId)
    let c = this.convs.get(id)
    const ch = this.channels.get(m.channelId)
    if (!c) {
      c = { id, channelId: m.channelId, userId: m.userId, userName: m.userName, handoff: false, unread: 0, updatedAt: m.at, messages: [] }
      this.convs.set(id, c)
      this.trim()
      const welcome = this.opts.welcome()
      if (welcome) {
        this.push(c, { role: 'bot', text: welcome, at: m.at - 1, mode: 'welcome' })
        await ch?.send(m.conversationId, welcome).catch((e) => this.opts.log?.('发送欢迎语失败', e))
      }
    }
    if (m.userName) c.userName = m.userName
    this.push(c, { role: 'customer', text: m.text, at: m.at })
    c.unread++
    if (c.handoff || !this.opts.autoReply()) return c

    const history = c.messages.slice(-11, -1)
      .filter((x) => x.role === 'customer' || x.role === 'bot' || x.role === 'human')
      .map((x) => ({ role: x.role === 'customer' ? 'user' as const : 'assistant' as const, content: x.text }))
    let r: ReplyResult
    try { r = await this.replier(m.text, history) } catch (e) {
      this.push(c, { role: 'system', text: `自动回复失败：${(e as Error)?.message ?? e}` })
      return c
    }
    this.push(c, { role: 'bot', text: r.answer, sources: r.sources, handoff: r.handoff, mode: r.mode })
    if (r.handoff) {
      c.handoff = true
      this.push(c, { role: 'system', text: '已转人工，机器人暂停自动回复' })
    }
    await ch?.send(m.conversationId, r.answer).catch((e) => this.push(c!, { role: 'system', text: `回复发送失败：${(e as Error)?.message ?? e}` }))
    return c
  }

  /** 人工客服回复 / 结束人工接待 */
  async humanReply(id: string, text: string) {
    const c = this.must(id)
    this.push(c, { role: 'human', text })
    const [channelId, ...rest] = id.split(':')
    await this.channels.get(channelId)?.send(rest.join(':'), text)
    return c
  }
  setHandoff(id: string, handoff: boolean) {
    const c = this.must(id)
    if (c.handoff !== handoff) {
      c.handoff = handoff
      this.push(c, { role: 'system', text: handoff ? '已转人工，机器人暂停自动回复' : '人工接待结束，恢复自动回复' })
    }
    return c
  }
  markRead(id: string) { const c = this.must(id); c.unread = 0; this.scheduleSave(); return c }
  remove(id: string) { const ok = this.convs.delete(id); this.scheduleSave(); return ok }

  private must(id: string) {
    const c = this.convs.get(id)
    if (!c) throw new Error('会话不存在或已删除')
    return c
  }
  private trim() {
    if (this.convs.size <= MAX_CONVS) return
    const old = [...this.convs.values()].sort((a, b) => a.updatedAt - b.updatedAt).slice(0, this.convs.size - MAX_CONVS)
    old.forEach((c) => this.convs.delete(c.id))
  }
  private scheduleSave() {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => { this.saveTimer = null; void this.flush() }, 300)
    this.saveTimer.unref?.()
  }
  async flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null }
    try {
      await mkdir(dirname(this.file), { recursive: true })
      await writeFile(`${this.file}.tmp`, JSON.stringify([...this.convs.values()]))
      await rename(`${this.file}.tmp`, this.file)
    } catch (e) { this.opts.log?.('保存会话失败', e) }
  }
  async stop() {
    await Promise.all([...this.channels.values()].map((c) => c.stop().catch(() => {})))
    await this.flush()
  }
}
