/**
 * 办公室名单（TALENT-MARKET-PLAN §4、§6.1、§7.2）：settings['office.roster'] 的读写（容错）、招聘 / 停用 / 解雇 / 更新卡、
 * 座位分配，以及「谁在岗、谁能用哪个工具」的判断。纯函数，无 Node / DOM 依赖。
 *
 * - 没有名单 = 默认名单（7 名内置 + 已有的自建员工全招），不做一次性写入；第一次招聘 / 解雇时才写。
 * - butler（经理）必招、0 号座位、不能停用 / 解雇。
 * - 座位招聘时定、之后不变；停用不释放座位，解雇才释放。
 */
import { BUILTIN_EMPLOYEE_IDS, MANAGER_ID, SESSION_PREFIX, buildEmployees, builtinRequiredTools, composePersona, employeeBySession, isCustomEmployee, sessionIdOf, type ExpertLike } from './employees'
import { HANDOFF_TOOL } from './handoff'
import { BUILTIN_CARD_VERSION, requiredToolsOf, sanitizeCard } from './market'
import type { ApprovalResult, Employee, JobCard, RosterState } from './types'

/** settings 键：只经 office:* IPC 写，settings:set / sanitizePatch 不接受 */
export const ROSTER_KEY = 'office.roster'
/** 档 A：8 座（Q2，12 座扩建放进 feat/talent-market） */
export const SEAT_COUNT = 8
export const ALUMNI_LIMIT = 50
/** 目录卡员工的主色（OFFICE-CALM §3：不新增彩色） */
export const CARD_EMPLOYEE_COLOR = '#8E8E8E'

export interface RosterHire {
  /** = JobCard.id = Employee.id */
  id: string
  state: RosterState
  /** 座位槽序号 0..SEAT_COUNT-1 */
  seat: number
  /** 招聘时间 */
  at: number
  /** 招聘时的卡快照：只有目录卡（skill / plugin）存；内置按 id 取，自建员工按 id 取 office.customEmployees */
  card?: JobCard
}
export interface Alumnus { id: string; name: string; role: string; at: number }
export interface RosterFile {
  v: 1
  hired: RosterHire[]
  /** 离职快照（历史任务里的名字），最多 ALUMNI_LIMIT 条 */
  alumni: Alumnus[]
}

const isBuiltin = (id: string) => BUILTIN_EMPLOYEE_IDS.includes(id)
const isCustomId = (id: string) => isCustomEmployee({ id } as Employee)
/** 内置员工默认座位 = 原序号（老用户打开办公室，画面和现在一样） */
export const defaultSeatOf = (id: string) => { const i = BUILTIN_EMPLOYEE_IDS.indexOf(id); return i >= 0 && i < SEAT_COUNT ? i : undefined }

/** 默认名单：7 名内置 + 已有的自建员工（按顺序坐空位，坐满为止） */
export function defaultRoster(custom: readonly Employee[] = []): RosterFile {
  let r: RosterFile = { v: 1, hired: BUILTIN_EMPLOYEE_IDS.map((id, seat) => ({ id, state: 'active' as const, seat, at: 0 })), alumni: [] }
  for (const c of custom) {
    if (!isCustomEmployee(c) || r.hired.length >= SEAT_COUNT) continue
    r = { ...r, hired: [...r.hired, { id: c.id, state: 'active', seat: freeSeat(r)!, at: 0 }] }
  }
  return r
}

/** 最小空座位；preferred 空着时优先（招回来的内置员工回原座位） */
export function freeSeat(r: Pick<RosterFile, 'hired'>, preferred?: number): number | undefined {
  const taken = new Set(r.hired.map((h) => h.seat))
  if (preferred !== undefined && preferred >= 0 && preferred < SEAT_COUNT && !taken.has(preferred)) return preferred
  for (let i = 0; i < SEAT_COUNT; i++) if (!taken.has(i)) return i
  return undefined
}

export const seatsOf = (r: Pick<RosterFile, 'hired'>) => ({ used: r.hired.length, max: SEAT_COUNT })

/**
 * 读名单（容错）：坏条目跳过；缺 butler 自动补回（0 号、在岗）；同 id 只留第一个；
 * 座位冲突 / 越界的改坐最小空位，坐不下才丢；自建员工已被删除的条目丢掉；目录卡快照重新过 sanitizeCard。
 * custom = 当前全部自建员工（mergeEmployees 的结果里 isCustomEmployee 的那些）。
 */
export function rosterOf(raw: unknown, custom: readonly Employee[] = []): RosterFile {
  const p = raw as Partial<RosterFile> | null
  if (!p || typeof p !== 'object' || p.v !== 1 || !Array.isArray(p.hired)) return defaultRoster(custom)
  const customIds = new Set(custom.filter(isCustomEmployee).map((e) => e.id))
  const seen = new Set<string>()
  const entries: (RosterHire & { want?: number })[] = []
  for (const h of p.hired) {
    if (!h || typeof h !== 'object' || typeof h.id !== 'string' || seen.has(h.id)) continue
    const id = h.id
    let card: JobCard | undefined
    if (isBuiltin(id)) card = undefined
    else if (isCustomId(id)) { if (!customIds.has(id)) continue }
    else {
      try { card = sanitizeCard(h.card) } catch { continue }
      if (card.id !== id) continue
    }
    seen.add(id)
    const want = Number.isInteger(h.seat) && h.seat >= 0 && h.seat < SEAT_COUNT ? h.seat : undefined
    entries.push({ id, state: h.state === 'paused' ? 'paused' : 'active', seat: -1, at: Number.isFinite(h.at) ? Number(h.at) : 0, ...(card ? { card } : {}), want })
  }
  // butler 永远在岗、永远 0 号
  let mgr = entries.find((e) => e.id === MANAGER_ID)
  if (!mgr) entries.unshift(mgr = { id: MANAGER_ID, state: 'active', seat: -1, at: 0 })
  mgr.state = 'active'
  mgr.want = 0
  const taken = new Set<number>([0])
  mgr.seat = 0
  const rest = entries.filter((e) => e !== mgr)
  for (const e of rest) if (e.want !== undefined && !taken.has(e.want)) { e.seat = e.want; taken.add(e.want) }
  for (const e of rest) {
    if (e.seat >= 0) continue
    let s = 0
    while (s < SEAT_COUNT && taken.has(s)) s++
    if (s < SEAT_COUNT) { e.seat = s; taken.add(s) }
  }
  const hired = entries.filter((e) => e.seat >= 0).map(({ want: _want, ...e }) => e)
  const alumni = (Array.isArray(p.alumni) ? p.alumni : [])
    .filter((a): a is Alumnus => !!a && typeof a === 'object' && typeof a.id === 'string' && typeof a.name === 'string' && typeof a.role === 'string')
    .map((a) => ({ id: a.id, name: a.name.slice(0, 24), role: a.role.slice(0, 24), at: Number.isFinite(a.at) ? Number(a.at) : 0 }))
    .slice(-ALUMNI_LIMIT)
  return { v: 1, hired, alumni }
}

/** 目录卡 → 员工（人设 = 固定前缀 + duty + sop + RULES；工具 = 卡里声明的全部，宿主再按已注册过滤） */
export function employeeFromCard(card: JobCard, expert?: ExpertLike): Employee {
  return {
    id: card.id, name: card.name, role: card.role, duty: card.duty, sessionId: sessionIdOf(card.id),
    tools: card.tools.map((t) => t.name), persona: composePersona(card, expert), color: CARD_EMPLOYEE_COLOR,
    prop: card.prop, icon: card.icon, desk: 0, pro: card.pro,
    ...(card.expertId ? { expertId: card.expertId } : {}),
  }
}

export interface RosterContext {
  /** 专家团专家（内置员工复用偏好提示词） */
  experts?: ExpertLike[]
  /** 全部自建员工（mergeEmployees 的结果，多传内置员工也没关系） */
  custom?: readonly Employee[]
  /** 已注册的工具：传了才计算 missing（缺必需工具 = 待上岗） */
  registered?: Iterable<string>
  /** 目录里已下架的卡 id：已招的人自动停用（S9） */
  revoked?: Iterable<string>
}

/** 名单 → 在岗名单（含休假，按座位排）；Employee 带 state / seat / cardVersion / kind / missing */
export function rosterEmployees(roster: RosterFile, ctx: RosterContext = {}): Employee[] {
  const builtins = new Map(buildEmployees(ctx.experts).map((e) => [e.id, e]))
  const custom = new Map((ctx.custom ?? []).filter(isCustomEmployee).map((e) => [e.id, e]))
  const experts = new Map((ctx.experts ?? []).map((e) => [e.id, e]))
  const reg = ctx.registered ? new Set(ctx.registered) : undefined
  const revoked = new Set(ctx.revoked ?? [])
  const out: Employee[] = []
  for (const h of [...roster.hired].sort((a, b) => a.seat - b.seat)) {
    const builtin = builtins.get(h.id)
    const base = builtin ?? custom.get(h.id) ?? (h.card ? employeeFromCard(h.card, h.card.expertId ? experts.get(h.card.expertId) : undefined) : undefined)
    if (!base) continue
    const kind = builtin ? 'builtin' : h.card ? h.card.kind : 'custom'
    const required = builtin ? builtinRequiredTools(h.id) : h.card ? requiredToolsOf(h.card) : []
    const missing = reg ? required.filter((t) => !reg.has(t)) : []
    out.push({
      ...base, tools: [...base.tools], desk: h.seat, seat: h.seat,
      state: revoked.has(h.id) && h.id !== MANAGER_ID ? 'paused' : h.state,
      kind, cardVersion: builtin ? BUILTIN_CARD_VERSION : h.card?.version,
      ...(missing.length ? { missing } : {}),
    })
  }
  return out
}

// ───── 招聘 / 停用 / 解雇 / 更新（纯函数：返回新名单，不合规抛错） ─────

const hiredOf = (r: RosterFile, id: string) => r.hired.find((h) => h.id === id)

/** 招聘：内置 / 自建按 id；目录卡要传卡（存快照）。座位：内置回原座位（空着时），否则最小空号 */
export function hireInRoster(r: RosterFile, id: string, opts: { card?: JobCard; at: number }): RosterFile {
  if (hiredOf(r, id)) throw new Error('已经在岗了')
  const builtin = isBuiltin(id)
  if (!builtin && !isCustomId(id) && (!opts.card || opts.card.id !== id)) throw new Error('没有这张岗位卡')
  const seat = freeSeat(r, builtin ? defaultSeatOf(id) : undefined)
  if (seat === undefined) throw new Error(`工位已满（${SEAT_COUNT}/${SEAT_COUNT}）：停用不腾工位，解雇后可招新人`)
  const hire: RosterHire = { id, state: 'active', seat, at: opts.at, ...(!builtin && !isCustomId(id) && opts.card ? { card: opts.card } : {}) }
  return { ...r, hired: [...r.hired, hire], alumni: r.alumni.filter((a) => a.id !== id) }
}

export function pauseInRoster(r: RosterFile, id: string, paused: boolean): RosterFile {
  if (id === MANAGER_ID) throw new Error('经理固定在岗，不能停用')
  if (!hiredOf(r, id)) throw new Error('这位员工不在名单里')
  return { ...r, hired: r.hired.map((h) => (h.id === id ? { ...h, state: paused ? 'paused' : 'active' } : h)) }
}

/** 解雇：释放座位、写离职快照（历史任务显示名字用） */
export function fireInRoster(r: RosterFile, id: string, snapshot: { name: string; role: string }, at: number): RosterFile {
  if (id === MANAGER_ID) throw new Error('经理不能解雇')
  if (!hiredOf(r, id)) throw new Error('这位员工不在名单里')
  const alumni = [...r.alumni.filter((a) => a.id !== id), { id, name: snapshot.name, role: snapshot.role, at }].slice(-ALUMNI_LIMIT)
  return { ...r, hired: r.hired.filter((h) => h.id !== id), alumni }
}

/** 换成目录里的新版卡（只有目录卡有快照；内置卡随版本自动更新，Q5） */
export function updateHireInRoster(r: RosterFile, id: string, card: JobCard): RosterFile {
  const h = hiredOf(r, id)
  if (!h) throw new Error('这位员工不在名单里')
  if (!h.card) throw new Error('内置 / 自建员工不需要手动更新')
  if (card.id !== id) throw new Error('岗位卡不匹配')
  return { ...r, hired: r.hired.map((x) => (x.id === id ? { ...x, card } : x)) }
}

// ───── 在岗判断与工具权限 ─────

/** 在岗 = 没有停用 且 不缺必需工具；没有名单字段的旧员工算在岗 */
export const isOnDuty = (e: Pick<Employee, 'state' | 'missing'>) => (e.state ?? 'active') === 'active' && !e.missing?.length
export const onDuty = <T extends Pick<Employee, 'state' | 'missing'>>(list: readonly T[]) => list.filter(isOnDuty)

/** 不能派活的原因（在岗时返回 undefined） */
export function dutyError(e: Pick<Employee, 'name' | 'state' | 'missing'>): string | undefined {
  if ((e.state ?? 'active') === 'paused') return `「${e.name}」休假中，不能派活`
  if (e.missing?.length) return `「${e.name}」缺少工具（${e.missing.join('、')}），暂不能上岗`
  return undefined
}

/** 离职员工的只读影子：历史任务显示名字用，不能再派活 */
export const alumnusEmployee = (a: Alumnus): Employee => ({
  id: a.id, name: a.name, role: a.role, sessionId: sessionIdOf(a.id), tools: [], persona: '', color: CARD_EMPLOYEE_COLOR,
  prop: 'bowtie', icon: 'list', desk: -1, pro: false, state: 'paused',
})

/**
 * 宿主硬校验（TALENT-MARKET-PLAN §6.3 / S5）：office-* 会话只能调该员工声明的工具（+ 宿主工具 handoff_to）。
 * 不在名单里的会话（已解雇）、休假中的员工一律拒绝；非办公室会话（AI 助手 / 专家团）不管。
 * 两条引擎（dsh / Direct）的工具调用都经过宿主 gate，这是「不能越权」的最后一道关。
 */
export function checkSessionTool(team: readonly Employee[], sessionId: string | undefined, tool: string, extra: readonly string[] = [HANDOFF_TOOL]): ApprovalResult {
  if (!sessionId || !sessionId.startsWith(SESSION_PREFIX)) return { ok: true }
  const e = employeeBySession(team as Employee[], sessionId)
  if (!e) return { ok: false, error: '该员工已不在办公室，不能再调用工具' }
  if ((e.state ?? 'active') === 'paused') return { ok: false, error: `「${e.name}」休假中，不能调用工具` }
  if (!e.tools.includes(tool) && !extra.includes(tool)) return { ok: false, error: `该员工没有这个工具的权限：${tool}` }
  return { ok: true }
}
