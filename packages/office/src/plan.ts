/** 经理拆解：提示词 + 解析校验结构化 JSON（纯函数） */
import { emptySpend } from './cost-router'
import { MANAGER_ID } from './employees'
import type { Employee, PlanInput, PlanStepInput, Route, Step } from './types'

export const MAX_STEPS = 20

export function planPrompt(goal: string, employees: Employee[]): string {
  const team = employees.map((e) => `- ${e.id}（${e.name} · ${e.role}）工具：${e.tools.join(', ') || '无'}`).join('\n')
  return [
    '老板下达了一个任务，请拆成步骤并派给同事。',
    `任务：${goal}`,
    '可派的同事（expert 填 id）：',
    team,
    '要求：每步只派给一位同事；needs 写依赖的前面步骤 id；同一位同事的步骤会依次执行，不同同事可以并行；calls 写预计调用付费工具的次数；最后一步通常由 butler 汇总。',
    '只输出一个 ```json 代码块，格式：',
    '```json',
    '{"title":"任务短标题","steps":[{"id":"s1","title":"步骤标题","expert":"writer","tools":["editor.copywrite"],"needs":[],"brief":"具体要求","calls":1}]}',
    '```',
  ].join('\n')
}

/** 取最后一个 ```json 代码块；没有代码块时取第一个 { 到最后一个 } */
export function extractJson(text: string): unknown {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n?([\s\S]*?)```/gi)]
  const raw = blocks.length ? blocks[blocks.length - 1][1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  if (!raw.trim()) throw new Error('拆解结果里没有 JSON')
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error('拆解结果的 JSON 解析失败')
  }
}

/** 校验拆解结果：1–20 步、员工已注册、needs 只引用前面的步骤、工具过滤成该员工允许的 */
export function parsePlan(text: string, employees: Employee[]): PlanInput {
  const data = extractJson(text) as Partial<PlanInput> | null
  if (!data || !Array.isArray(data.steps)) throw new Error('拆解结果缺少 steps')
  if (!data.steps.length) throw new Error('拆解结果没有步骤')
  if (data.steps.length > MAX_STEPS) throw new Error(`步骤太多（${data.steps.length}），最多 ${MAX_STEPS} 步`)
  const byId = new Map(employees.map((e) => [e.id, e]))
  const seen = new Set<string>()
  const steps: PlanStepInput[] = data.steps.map((raw, i) => {
    const r = (raw ?? {}) as Partial<PlanStepInput>
    const title = typeof r.title === 'string' ? r.title.trim().slice(0, 80) : ''
    if (!title) throw new Error(`第 ${i + 1} 步缺少标题`)
    const emp = typeof r.expert === 'string' ? byId.get(r.expert) : undefined
    if (!emp) throw new Error(`第 ${i + 1} 步的负责人「${String(r.expert)}」不在团队里`)
    let id = typeof r.id === 'string' && /^[\w-]{1,32}$/.test(r.id) ? r.id : `s${i + 1}`
    if (seen.has(id)) id = `s${i + 1}_${i}`
    if (seen.has(id)) throw new Error(`第 ${i + 1} 步的 id 重复`)
    const needs = Array.isArray(r.needs) ? r.needs.filter((n): n is string => typeof n === 'string') : []
    for (const n of needs) if (!seen.has(n)) throw new Error(`第 ${i + 1} 步依赖的「${n}」不是前面的步骤`)
    seen.add(id)
    const tools = Array.isArray(r.tools) ? r.tools.filter((t): t is string => typeof t === 'string' && emp.tools.includes(t)) : []
    const calls = typeof r.calls === 'number' && r.calls >= 0 ? Math.min(100, Math.round(r.calls)) : undefined
    return { id, title, expert: emp.id, tools, needs: [...new Set(needs)], brief: typeof r.brief === 'string' ? r.brief.slice(0, 1000) : undefined, calls }
  })
  return { title: typeof data.title === 'string' ? data.title.trim().slice(0, 40) || undefined : undefined, steps }
}

export function toSteps(plan: PlanInput, routeOf: (tools: string[]) => Route): Step[] {
  return plan.steps.map((p, i) => ({
    id: p.id ?? `s${i + 1}`,
    title: p.title,
    expert: p.expert,
    tools: p.tools ?? [],
    route: routeOf(p.tools ?? []),
    needs: p.needs ?? [],
    brief: p.brief,
    status: 'pending',
    progress: 0,
    note: '',
    error: null,
    retries: 0,
    outputs: [],
    spent: emptySpend(),
  }))
}

export const isManager = (id: string) => id === MANAGER_ID
