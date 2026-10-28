/**
 * 浏览器预览：window.toolbox.office 的 mock —— 回放 @toolbox/office 的原型同款假脚本（demo-script.ts 的 DemoRunner），
 * 审批 / 报价确认会真的卡住脚本，等界面调 resolveApproval / confirmQuote 才继续。
 * URL 参数 ?officeSpeed=4 加速回放；?officeAuto=1 自动批准所有审批（截图用）；
 * ?officeShell=1 在第一步开始时弹一张「需要开启命令行能力」提示卡（预览用）。
 */
// 只从包入口引入（纯 TS，无 Node 依赖）；@toolbox/office/node 只给主进程用
import { DemoRunner, DEMO_TASK_ID, EMPLOYEE_LIMITS, buildDemoScript, emptySpend, initialState, isCustomEmployee, mergeEmployees, reduce, sanitizeEmployee, type ApprovalDecision, type DemoItem, type Employee, type OfficeApi, type OfficeEvent, type OfficeState, type OfficeTool, type Task, type TaskComment, type TaskFile } from '@toolbox/office'

const CUSTOM_KEY = 'toolbox:office-employees'
const readCustom = (): unknown => { try { return JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? '[]') } catch { return [] } }
const writeCustom = (custom: Employee[]) => { try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom)) } catch {} }
const businessTools = (employees: Employee[]): OfficeTool[] => [...new Set(employees.flatMap((e) => e.tools))].map((name) => ({ name, description: name }))

export function createOfficeMock(): Required<OfficeApi> {
  const q = new URLSearchParams(location.search)
  const speed = Math.max(0.1, Number(q.get('officeSpeed')) || 1)
  const auto = q.get('officeAuto') === '1'
  const shellDemo = q.get('officeShell') === '1'
  let shellShown = false
  const subs = new Set<(ev: OfficeEvent) => void>()
  let employees = mergeEmployees(readCustom())
  let state: OfficeState = initialState(employees)
  let runner: DemoRunner | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const emit = (ev: OfficeEvent) => {
    state = reduce(state, ev, employees)
    subs.forEach((f) => f(ev))
    if (shellDemo && !shellShown && ev.type === 'step.started') {
      shellShown = true
      emit({ type: 'shell.request', at: Date.now(), taskId: ev.taskId, employeeId: ev.employeeId, purpose: '用 ffprobe 读出素材的时长和分辨率，决定怎么切片' })
    }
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
  const pendingQuote = (taskId: string) =>
    state.inbox.find((i) => i.type === 'approval' && i.taskId === taskId && i.kind === 'quote' && i.state === 'pending')

  const api: Required<OfficeApi> = {
    // capabilities（dsh 内置能力）经 sanitizeEmployee 校验，与主进程一致；预览里只展示勾选，不会真的执行
    employees: async () => employees.map((e) => ({ ...e, tools: [...e.tools], ...(e.capabilities ? { capabilities: [...e.capabilities] } : {}) })),
    tools: async () => businessTools(employees),
    async saveEmployee(input) {
      const custom = employees.filter(isCustomEmployee)
      const id = (input as Partial<Employee> | null)?.id
      if (!custom.some((e) => e.id === id) && custom.length >= EMPLOYEE_LIMITS.count) throw new Error(`最多创建 ${EMPLOYEE_LIMITS.count} 位自建员工`)
      const saved = sanitizeEmployee(input, employees, businessTools(employees).map((t) => t.name))
      const i = custom.findIndex((e) => e.id === saved.id)
      const nextCustom = i >= 0 ? custom.map((e, j) => (j === i ? saved : e)) : [...custom, saved]
      writeCustom(nextCustom)
      employees = mergeEmployees(nextCustom)
      emit({ type: 'employees.changed', at: Date.now(), employees })
      return saved
    },
    async deleteEmployee(id) {
      const target = employees.find((e) => e.id === id)
      if (target && !isCustomEmployee(target)) throw new Error('内置员工不能删除')
      const nextCustom = employees.filter(isCustomEmployee).filter((e) => e.id !== id)
      writeCustom(nextCustom)
      employees = mergeEmployees(nextCustom)
      emit({ type: 'employees.changed', at: Date.now(), employees })
      return employees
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
      if (!employees.some((e) => e.id === employeeId) || s.expert === employeeId) return
      emit({ type: 'step.assigned', at: Date.now(), taskId, stepId, from: s.expert, to: employeeId })
    },
    /** 浏览器预览：只收起提示卡（没有真实的命令行能力） */
    async shellAccess(taskId, choice) {
      if (!state.shellPrompts?.[taskId]) return
      emit({ type: 'shell.resolved', at: Date.now(), taskId, choice })
    },
    /** 交付审阅：预览里也存进内存 state（刷新页面会没，真机走主进程存档） */
    async addComment(taskId, input) {
      const t = state.tasks[taskId]
      if (!t) throw new Error('任务不存在')
      const text = String(input?.text ?? '').trim()
      if (!text) throw new Error('评论内容不能为空')
      const atMs = Number(input?.atMs)
      if (!Number.isFinite(atMs) || atMs < 0) throw new Error('评论时间点无效')
      const duration = Number(input?.durationMs)
      if (Number.isFinite(duration) && duration > 0 && atMs > duration + 1) {
        throw new Error(`评论时间 ${(atMs / 1000).toFixed(1)} 秒超出视频时长 ${(duration / 1000).toFixed(1)} 秒，请拖到片长以内再留`)
      }
      const comment: TaskComment = {
        id: `cm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        atMs: Math.round(atMs),
        text,
        by: input?.by === 'employee' || input?.by === 'client' ? input.by : 'boss',
        createdAt: new Date().toISOString(),
        ...(input?.outputId ? { outputId: String(input.outputId) } : {}),
      }
      const next: Task = { ...t, comments: [...(t.comments ?? []), comment].sort((a, b) => a.atMs - b.atMs) }
      emit({ type: 'task.snapshot', at: Date.now(), task: structuredClone(next) })
      return structuredClone(comment)
    },
    async removeComment(taskId, id) {
      const t = state.tasks[taskId]
      if (!t) throw new Error('任务不存在')
      const before = t.comments ?? []
      const next = before.filter((c) => c.id !== id)
      if (next.length === before.length) throw new Error('评论不存在，可能已被删除')
      emit({ type: 'task.snapshot', at: Date.now(), task: structuredClone({ ...t, comments: next }) })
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
