/**
 * 浏览器预览：window.toolbox.office 的 mock —— 回放 @toolbox/office 的原型同款假脚本（demo-script.ts 的 DemoRunner），
 * 审批 / 报价确认会真的卡住脚本，等界面调 resolveApproval / confirmQuote 才继续。
 * URL 参数 ?officeSpeed=4 加速回放；?officeAuto=1 自动批准所有审批（截图用）。
 */
// 只从包入口引入（纯 TS，无 Node 依赖）；@toolbox/office/node 只给主进程用
import { DemoRunner, DEMO_TASK_ID, EMPLOYEE_LIMITS, buildDemoScript, emptySpend, initialState, isCustomEmployee, mergeEmployees, reduce, sanitizeEmployee, type ApprovalDecision, type DemoItem, type Employee, type OfficeApi, type OfficeEvent, type OfficeState, type OfficeTool, type Task, type TaskFile } from '@toolbox/office'

const CUSTOM_KEY = 'toolbox:office-employees'
const readCustom = (): unknown => { try { return JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? '[]') } catch { return [] } }
const writeCustom = (custom: Employee[]) => { try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom)) } catch {} }
const businessTools = (employees: Employee[]): OfficeTool[] => [...new Set(employees.flatMap((e) => e.tools))].map((name) => ({ name, description: name }))

export function createOfficeMock(): Required<OfficeApi> {
  const q = new URLSearchParams(location.search)
  const speed = Math.max(0.1, Number(q.get('officeSpeed')) || 1)
  const auto = q.get('officeAuto') === '1'
  const subs = new Set<(ev: OfficeEvent) => void>()
  let employees = mergeEmployees(readCustom())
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
  const pendingQuote = (taskId: string) =>
    state.inbox.find((i) => i.type === 'approval' && i.taskId === taskId && i.kind === 'quote' && i.state === 'pending')

  const api: Required<OfficeApi> = {
    employees: async () => employees.map((e) => ({ ...e, tools: [...e.tools] })),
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
  const step = { id: 's1', title: task.title, expert: employee.id, tools: employee.tools, route: 'local' as const, needs: [], status: 'pending' as const, progress: 0, note: '', error: null, retries: 0, outputs: [], spent: emptySpend() }
  const quote = { items: [], totalCredits: 0, ownCalls: 0, cloudCalls: 0 }
  const output = { id: 'o-dispatch', kind: 'text' as const, name: '任务说明', taskId: task.id, stepId: step.id, employeeId: employee.id, preview: `${employee.name}已收到任务${files.length ? `和 ${files.length} 个附件` : ''}。`, at: now }
  return [
    { lane: 'main', wait: 0, ev: { type: 'task.created', task } },
    { lane: 'main', wait: 200, ev: { type: 'task.planned', taskId: task.id, steps: [step] } },
    { lane: 'main', wait: 200, ev: { type: 'task.quoted', taskId: task.id, quote } },
    {
      lane: 'main', wait: 200,
      approval: { id: 'quote-dispatch', taskId: task.id, employeeId: 'butler', kind: 'quote', cls: 'quote', batch: false, blockAll: true, title: '确认报价，开工', credits: 0 },
      onApprove: [
        { lane: 'main', wait: 100, ev: { type: 'task.status', taskId: task.id, status: 'running' } },
        { lane: employee.id, wait: 200, ev: { type: 'step.started', taskId: task.id, stepId: step.id, employeeId: employee.id } },
        { lane: employee.id, wait: 500, ev: { type: 'log', employeeId: employee.id, entry: { at: now, kind: 'think', text: `老板点名由我处理。${files.length ? `\n本机文件：\n${files.map((file) => `${file.name}（${file.path}）`).join('\n')}` : ''}${workDir ? `\n项目文件夹：${workDir}；产出优先保存到这里。` : ''}`, taskId: task.id, stepId: step.id } } },
        { lane: employee.id, wait: 300, ev: { type: 'step.output', taskId: task.id, stepId: step.id, output } },
        { lane: employee.id, wait: 100, ev: { type: 'step.done', taskId: task.id, stepId: step.id } },
        { lane: 'main', wait: 100, ev: { type: 'task.status', taskId: task.id, status: 'done' } },
        { lane: 'main', wait: 0, brief: '任务已完成' },
      ],
      onReject: [{ lane: 'main', wait: 0, ev: { type: 'task.status', taskId: task.id, status: 'canceled', reason: '老板取消报价' } }],
    },
  ]
}
