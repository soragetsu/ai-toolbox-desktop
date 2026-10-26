/**
 * 浏览器预览：window.toolbox.office 的 mock —— 回放 @toolbox/office 的原型同款假脚本（demo-script.ts 的 DemoRunner），
 * 审批 / 报价确认会真的卡住脚本，等界面调 resolveApproval / confirmQuote 才继续。
 * URL 参数 ?officeSpeed=4 加速回放；?officeAuto=1 自动批准所有审批（截图用）；
 * ?roster=full 8 个工位坐满（多一位演示用自建员工，不落盘，截图用）。名单存 localStorage（同主进程 office.roster 的规则）。
 */
// 只从包入口引入（纯 TS，无 Node 依赖）；@toolbox/office/node 只给主进程用
import {
  BUILTIN_CARD_VERSION, DemoRunner, DEMO_TASK_ID, EMPLOYEES, EMPLOYEE_LIMITS, SEAT_COUNT, buildDemoScript, defaultRoster, emptySpend, fireInRoster, freeSeat, hireInRoster, initialState,
  isCustomEmployee, mergeCatalog, mergeEmployees, pauseInRoster, reduce, rosterEmployees, rosterOf, sanitizeEmployee, seatsOf, updateHireInRoster, viewOf,
  type ApprovalDecision, type DemoItem, type Employee, type OfficeApi, type OfficeEvent, type OfficeMarket, type OfficeState, type OfficeTool, type RosterFile, type Task, type TaskFile,
} from '@toolbox/office'

const CUSTOM_KEY = 'toolbox:office-employees'
const ROSTER_LS = 'toolbox:office-roster'
const readJson = (key: string, fallback: unknown): unknown => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback } catch { return fallback } }
const writeJson = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)) } catch {} }
const readCustom = (): unknown => readJson(CUSTOM_KEY, [])
const writeCustom = (custom: Employee[]) => writeJson(CUSTOM_KEY, custom)
/** 浏览器预览里内置员工的工具都当作已注册（导演不显示「待上岗」） */
const REGISTERED = [...new Set(EMPLOYEES.flatMap((e) => e.tools))]
const businessTools = (employees: Employee[]): OfficeTool[] => [...new Set([...REGISTERED, ...employees.flatMap((e) => e.tools)])].map((name) => ({ name, description: name }))
const DEMO_CUSTOM = { id: 'cust-demo01', name: '复核员', role: '事实核查', duty: '检查事实与引用，不编造数据。', tools: ['web.search'], prop: 'glasses' }
const SEATS_FULL = `工位已满（${SEAT_COUNT}/${SEAT_COUNT}）：停用不腾工位，解雇一位后再招`

export function createOfficeMock(): Required<OfficeApi> {
  const q = new URLSearchParams(location.search)
  const speed = Math.max(0.1, Number(q.get('officeSpeed')) || 1)
  const auto = q.get('officeAuto') === '1'
  const full = q.get('roster') === 'full'
  const subs = new Set<(ev: OfficeEvent) => void>()
  const customsOf = (raw: unknown) => mergeEmployees(raw, [], REGISTERED).filter(isCustomEmployee)
  const stored = readCustom()
  let custom = customsOf(full ? [...(Array.isArray(stored) ? stored : []), DEMO_CUSTOM] : stored)
  let roster: RosterFile = full ? defaultRoster(custom) : rosterOf(readJson(ROSTER_LS, undefined), custom)
  const teamOf = () => rosterEmployees(roster, { custom, registered: REGISTERED })
  let employees = teamOf()
  let state: OfficeState = initialState(employees)
  let runner: DemoRunner | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const emit = (ev: OfficeEvent) => {
    state = reduce(state, ev, employees)
    subs.forEach((f) => f(ev))
  }
  const stop = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = undefined
  }
  const pump = () => {
    timer = undefined
    if (!runner || stopped) return
    const r = runner.next()
    if (!r) return // 等审批（resolveApproval 后继续）或已播完
    emit(r.ev)
    if (auto && r.ev.type === 'approval.requested' && !r.ev.auto) {
      const id = r.ev.approval.id
      timer = setTimeout(() => void api.resolveApproval(id, 'approve'), 600 / speed)
      return
    }
    timer = setTimeout(pump, Math.max(0, r.wait) / speed)
  }
  /** 名单变了：落盘（?roster=full 不落盘）→ 重算在岗名单 → 发 employees.changed */
  const applyRoster = (next: RosterFile) => {
    roster = next
    if (!full) writeJson(ROSTER_LS, roster)
    employees = teamOf()
    emit({ type: 'employees.changed', at: Date.now(), employees })
    return employees.map((e) => ({ ...e, tools: [...e.tools] }))
  }
  const assertIdle = (id: string, what: string) => {
    const open = Object.values(state.tasks).filter((t) => ['draft', 'quoted', 'running', 'waiting_approval'].includes(t.status))
      .flatMap((t) => t.steps.filter((s) => s.expert === id && ['pending', 'running', 'waiting_approval'].includes(s.status)))
    if (open.length) throw new Error(`这位员工还有 ${open.length} 个没做完的步骤，先完成或取消相关任务再${what}`)
  }
  const market = (): OfficeMarket => {
    const hired = new Map(roster.hired.map((h) => [h.id, { state: h.state, version: h.card?.version ?? BUILTIN_CARD_VERSION }]))
    const ctx = { registered: REGISTERED, hired, seatsFree: SEAT_COUNT - roster.hired.length }
    return { cards: mergeCatalog().map((c) => viewOf(c, ctx)), source: 'builtin', seats: seatsOf(roster) }
  }
  const pendingQuote = (taskId: string) =>
    state.inbox.find((i) => i.type === 'approval' && i.taskId === taskId && i.kind === 'quote' && i.state === 'pending')

  const api: Required<OfficeApi> = {
    employees: async () => employees.map((e) => ({ ...e, tools: [...e.tools] })),
    tools: async () => businessTools(employees),
    async saveEmployee(input) {
      const id = (input as Partial<Employee> | null)?.id
      const existing = custom.some((e) => e.id === id)
      if (!existing && custom.length >= EMPLOYEE_LIMITS.count) throw new Error(`最多创建 ${EMPLOYEE_LIMITS.count} 位自建员工`)
      if (!existing && freeSeat(roster) === undefined) throw new Error(SEATS_FULL)
      const saved = sanitizeEmployee(input, mergeEmployees(custom, [], REGISTERED), businessTools(employees).map((t) => t.name))
      const i = custom.findIndex((e) => e.id === saved.id)
      custom = i >= 0 ? custom.map((e, j) => (j === i ? saved : e)) : [...custom, saved]
      writeCustom(custom.filter((e) => e.id !== DEMO_CUSTOM.id))
      const next = applyRoster(roster.hired.some((h) => h.id === saved.id) ? roster : hireInRoster(roster, saved.id, { at: Date.now() }))
      return next.find((e) => e.id === saved.id) ?? saved
    },
    async deleteEmployee(id) {
      const target = custom.find((e) => e.id === id)
      if (!target) {
        if (employees.some((e) => e.id === id)) throw new Error('内置员工不能删除')
        return employees
      }
      const hired = roster.hired.some((h) => h.id === id)
      if (hired) assertIdle(id, '删除')
      custom = custom.filter((e) => e.id !== id)
      writeCustom(custom.filter((e) => e.id !== DEMO_CUSTOM.id))
      return applyRoster(hired ? fireInRoster(roster, id, target, Date.now()) : roster)
    },
    market: async () => market(),
    async hire(cardId) {
      if (isCustomEmployee({ id: cardId } as Employee)) {
        if (!custom.some((e) => e.id === cardId)) throw new Error('没有这位自建员工')
        return applyRoster(hireInRoster(roster, cardId, { at: Date.now() }))
      }
      const view = market().cards.find((c) => c.id === cardId)
      if (!view) throw new Error('没有这张岗位卡')
      if (view.status !== 'hireable') throw new Error(view.status === 'seats_full' ? SEATS_FULL : `现在不能招聘（${view.status}）`)
      const card = mergeCatalog().find((c) => c.id === cardId)!
      return applyRoster(hireInRoster(roster, cardId, { card: card.kind === 'builtin' ? undefined : card, at: Date.now() }))
    },
    async pause(employeeId, paused) {
      const next = pauseInRoster(roster, employeeId, paused)
      if (paused) assertIdle(employeeId, '停用')
      return applyRoster(next)
    },
    async fire(employeeId) {
      const target = employees.find((e) => e.id === employeeId)
      if (!target) throw new Error('这位员工不在名单里')
      const next = fireInRoster(roster, employeeId, target, Date.now())
      assertIdle(employeeId, '解雇')
      return applyRoster(next)
    },
    async updateHire(employeeId) {
      const card = mergeCatalog().find((c) => c.id === employeeId)
      if (!card || card.kind === 'builtin') throw new Error('内置员工随版本自动更新，不需要手动更新')
      return applyRoster(updateHireInRoster(roster, employeeId, card))
    },
    listTasks: async () => Object.values(state.tasks).map((t) => structuredClone(t)),
    async createTask({ goal, assignTo, files, workDir }) {
      stop()
      // 假脚本只有一条任务（id 固定 t1）：重新下任务时从头回放
      state = initialState(employees)
      runner = new DemoRunner(assignTo || files?.length || workDir ? buildDispatchDemoScript(goal, assignTo, files, workDir, employees) : buildDemoScript(goal?.trim() || undefined), employees)
      stopped = false
      pump()
      return structuredClone(state.tasks[DEMO_TASK_ID] as Task)
    },
    async confirmQuote(taskId, accept) {
      const a = pendingQuote(taskId)
      if (a) await api.resolveApproval(a.id, accept ? 'approve' : 'reject')
    },
    async resolveApproval(approvalId: string, decision: ApprovalDecision) {
      const ev = runner?.resolve(approvalId, decision)
      if (!ev) return
      emit(ev)
      if (!timer && !stopped) pump()
    },
    async cancelTask(taskId) {
      if (!state.tasks[taskId]) return
      stop()
      emit({ type: 'task.status', at: Date.now(), taskId, status: 'canceled', reason: '老板取消' })
    },
    async resumeTask(taskId) {
      const t = state.tasks[taskId]
      if (!t || (t.status !== 'failed' && t.status !== 'canceled') || !runner) return
      emit({ type: 'task.status', at: Date.now(), taskId, status: 'running' })
      stopped = false
      pump()
    },
    /** 假脚本的步骤负责人是写死的：这里只校验并发 step.assigned，后续回放仍按原脚本 */
    async assignStep({ taskId, stepId, employeeId }) {
      const s = state.tasks[taskId]?.steps.find((x) => x.id === stepId)
      if (!s) throw new Error('步骤不存在')
      if (s.status !== 'pending') throw new Error('只能改派还没开始的步骤')
      const to = employees.find((e) => e.id === employeeId)
      if (to?.state === 'paused') throw new Error(`「${to.name}」休假中，不能派活`)
      if (!to || s.expert === employeeId) return
      emit({ type: 'step.assigned', at: Date.now(), taskId, stepId, from: s.expert, to: employeeId })
    },
    onEvent(cb) {
      subs.add(cb)
      return () => {
        subs.delete(cb)
      }
    },
  }
  return api
}

function buildDispatchDemoScript(goal: string, assignTo?: string, files: TaskFile[] = [], workDir?: string, employees: Employee[] = []): DemoItem[] {
  const employee = employees.find((item) => item.id === assignTo) ?? employees[0]
  const now = Date.now()
  const task: Task = {
    id: DEMO_TASK_ID, title: goal.slice(0, 24), goal, assignTo: employee.id, files, workDir,
    owner: 'butler', status: 'draft', steps: [], spent: emptySpend(), outputs: [], createdAt: now, updatedAt: now,
  }
  const employeeOf = (id: string) => employees.find((item) => item.id === id)
  const step = (id: string, title: string, expert: string, tools: string[], needs: string[] = []) => ({
    id, title, expert, tools, route: 'local' as const, needs, status: 'pending' as const, progress: 0, note: '', error: null, retries: 0, outputs: [], spent: emptySpend(),
  })
  const first = step('s1', task.title, employee.id, employee.tools)
  // 员工交接后 / 管家续拆出来的后续步骤：文案改写 → 配音 → 合成出片
  const next = [
    step('s2', '按模板改写口播文案', 'writer', employeeOf('writer')?.tools ?? ['clone.script'], ['s1']),
    step('s3', '按槽位配音并出目标时间线', 'editor', employeeOf('editor')?.tools ?? ['clone.voice'], ['s2']),
    step('s4', '合成成片', 'editor', employeeOf('editor')?.tools ?? ['clone.build'], ['s3']),
  ]
  const quote = { items: [], totalCredits: 0, ownCalls: 0, cloudCalls: 0 }
  const nextQuote = { items: [], totalCredits: 0, ownCalls: 2, cloudCalls: 1 }
  const dir = (workDir || 'C:\\Users\\预览\\Documents\\扫地机复刻').replace(/\\+$/, '')
  const output = { id: 'o-dispatch', kind: 'text' as const, name: '任务说明', taskId: task.id, stepId: first.id, employeeId: employee.id, preview: `${employee.name}已收到任务${files.length ? `和 ${files.length} 个附件` : ''}。`, at: now }
  // 复刻类产出：JSON / Markdown / 视频都在项目文件夹里（浏览器预览点开时由 files.readText / mediaUrl 回放）
  const fileOut = (id: string, kind: 'file' | 'video' | 'audio', name: string, stepId: string, employeeId: string, preview?: string) =>
    ({ id, kind, name, taskId: task.id, stepId, employeeId, ref: `${dir}\\${name}`, preview, at: now })
  const stepFiles = [
    fileOut('o-structure', 'file', 'structure.json', first.id, employee.id),
    fileOut('o-analysis', 'file', 'analysis.json', first.id, employee.id),
    fileOut('o-template', 'file', 'template.json', first.id, employee.id),
    fileOut('o-report', 'file', '拆片报告.md', first.id, employee.id),
  ]
  const runStep = (s: typeof first, summary: string, wait = 600): DemoItem[] => [
    { lane: s.expert, wait: 100, ev: { type: 'step.started', taskId: task.id, stepId: s.id, employeeId: s.expert } },
    { lane: s.expert, wait, ev: { type: 'log', employeeId: s.expert, entry: { at: now, kind: 'think', text: summary, taskId: task.id, stepId: s.id } } },
    { lane: s.expert, wait: 100, ev: { type: 'step.done', taskId: task.id, stepId: s.id, summary } },
  ]
  return [
    { lane: 'main', wait: 0, ev: { type: 'task.created', task } },
    { lane: 'main', wait: 200, ev: { type: 'task.planned', taskId: task.id, steps: [first] } },
    { lane: 'main', wait: 200, ev: { type: 'task.quoted', taskId: task.id, quote } },
    {
      lane: 'main', wait: 200,
      approval: { id: 'quote-dispatch', taskId: task.id, employeeId: 'butler', kind: 'quote', cls: 'quote', batch: false, blockAll: true, title: '确认报价，开工', credits: 0 },
      onApprove: [
        { lane: 'main', wait: 100, ev: { type: 'task.status', taskId: task.id, status: 'running' } },
        { lane: employee.id, wait: 200, ev: { type: 'step.started', taskId: task.id, stepId: first.id, employeeId: employee.id } },
        { lane: employee.id, wait: 500, ev: { type: 'log', employeeId: employee.id, entry: { at: now, kind: 'think', text: `老板点名由我处理。${files.length ? `\n本机文件：\n${files.map((file) => `${file.name}（${file.path}）`).join('\n')}` : ''}${workDir ? `\n项目文件夹：${workDir}；产出优先保存到这里。` : ''}`, taskId: task.id, stepId: first.id } } },
        { lane: employee.id, wait: 300, ev: { type: 'step.output', taskId: task.id, stepId: first.id, output } },
        ...stepFiles.map((o) => ({ lane: employee.id, wait: 120, ev: { type: 'step.output' as const, taskId: task.id, stepId: first.id, output: o } })),
        { lane: employee.id, wait: 100, ev: { type: 'step.done', taskId: task.id, stepId: first.id, summary: '拆片和模板完成：structure.json / analysis.json / timeline.json / template.json 已存到项目文件夹。' } },
        // 第一棒做完不结束：管家接着拆后续步骤（真实宿主里由 packages/office 的接力逻辑发出）
        // 追加的步骤先报价，老板确认后才写进任务并接着做
        { lane: 'main', wait: 200, ev: { type: 'task.quoted', taskId: task.id, quote: nextQuote } },
        {
          lane: 'main', wait: 200,
          approval: { id: 'quote-continue', taskId: task.id, employeeId: 'butler', kind: 'quote', cls: 'quote', batch: false, blockAll: true, title: '确认后续步骤，接着做', credits: 0, items: next.map((s) => ({ name: s.title, credits: 0 })) },
          onApprove: [
            { lane: 'main', wait: 100, ev: { type: 'task.status', taskId: task.id, status: 'running' } },
            { lane: 'main', wait: 100, ev: { type: 'task.continued', taskId: task.id, steps: [{ ...first, status: 'done' as const, progress: 100, outputs: [output.id, ...stepFiles.map((o) => o.id)], summary: '拆片和模板完成。' }, ...next], round: 1 } },
            { lane: 'main', wait: 100, ev: { type: 'say', taskId: task.id, from: 'butler', text: '接着往下做：文案·按模板改写 → 剪辑师·配音 → 剪辑师·合成出片。' } },
            ...runStep(next[0], '已按模板 3 个槽位改写，保留 {reveal} 标记，只写了老板给的产品事实。'),
            ...runStep(next[1], '12 句按槽位出词级时间线，目标时长 28.6 秒。'),
            { lane: 'editor', wait: 200, ev: { type: 'step.output', taskId: task.id, stepId: next[2].id, output: fileOut('o-video', 'video', '复刻成片.mp4', next[2].id, 'editor') } },
            ...runStep(next[2], '主轨拼接 + 动画层 overlay 完成，已存到项目文件夹。', 300),
            { lane: 'main', wait: 100, ev: { type: 'task.status', taskId: task.id, status: 'done' } },
            { lane: 'main', wait: 0, brief: task.id },
          ],
          onReject: [{ lane: 'main', wait: 0, ev: { type: 'task.status', taskId: task.id, status: 'failed', reason: '老板没确认后续报价，任务停在当前进度；点「继续」可以再问一次。' } }],
        },
      ],
      onReject: [{ lane: 'main', wait: 0, ev: { type: 'task.status', taskId: task.id, status: 'canceled', reason: '老板取消报价' } }],
    },
  ]
}
