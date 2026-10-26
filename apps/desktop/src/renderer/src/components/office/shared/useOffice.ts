/**
 * 办公室的数据层：只消费 OfficeApi（window.toolbox.office 或离线假脚本）的事件流 + reduce()，
 * 场景（成人版 / 将来的像素版）只读这里给出的 state 和 director，不含业务逻辑。
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { EMPLOYEES, cuesFor, initialState, reduce, type Employee, type OfficeEvent, type OfficeState } from '@toolbox/office'
import { getOfficeSource, RESET_TASK, type OfficeSource } from '../demo/source'
import { Director } from './actors'

export interface OfficeStore {
  src: OfficeSource
  director: Director
  employees: Employee[]
  /** 最新状态（渲染循环每帧读取，不触发 React 更新） */
  get(): OfficeState
  subscribe(cb: () => void): () => void
}

function createStore(): OfficeStore {
  const src = getOfficeSource()
  let employees = EMPLOYEES
  let state = initialState(employees)
  const director = new Director(employees)
  const subs = new Set<() => void>()
  const notify = () => subs.forEach((f) => f())
  src.employees().then((list) => {
    if (!list?.length) return
    employees = list
    store.employees = list
    director.setEmployees(list)
    state = initialState(list)
    notify()
  }).catch(() => {})
  src.listTasks().then((tasks) => {
    for (const task of tasks) apply({ type: 'task.snapshot', at: Date.now(), task })
  }).catch(() => {})
  const apply = (ev: OfficeEvent) => {
    if (ev.type === 'employees.changed') {
      employees = ev.employees
      store.employees = employees
      director.setEmployees(employees)
      const fresh = initialState(employees).employees
      state = { ...state, employees: Object.fromEntries(employees.map((e) => [e.id, state.employees[e.id] ?? fresh[e.id]])) }
      notify()
      return
    }
    if (ev.type === 'task.status' && ev.taskId === RESET_TASK) {
      state = initialState(employees)
      director.setEmployees(employees)
      for (const a of director.actors.values()) { a.script = []; a.deliveries = []; a.hint = null; a.prop = null }
      notify()
      return
    }
    const next = reduce(state, ev, employees)
    if (next === state) return
    const cues = cuesFor(state, ev, next, employees)
    director.handle(ev, cues, next, performance.now())
    state = next
    notify()
  }
  src.onEvent(apply)
  const store: OfficeStore = {
    src, director, employees,
    get: () => state,
    subscribe: (cb) => { subs.add(cb); return () => { subs.delete(cb) } },
  }
  return store
}

let shared: OfficeStore | null = null
/** 整个应用只建一份（切页面再回来，进度、员工位置都保留） */
export const officeStore = () => (shared ??= createStore())

export function useOffice() {
  const store = useMemo(officeStore, [])
  const state = useSyncExternalStore(store.subscribe, store.get)
  const demo = store.src.demo
  const [, force] = useState(0)
  useEffect(() => demo?.onChange(() => force((n) => n + 1)), [demo])
  return { store, state, demo }
}

/**
 * 员工列表：随 employees() 初始加载与 employees.changed 更新；快照是 store.employees 本身，
 * 没有员工变动时不触发重渲染。对话页的 @ 派活与专家团名册都读这里。
 */
export function useEmployees(): Employee[] {
  const store = useMemo(officeStore, [])
  return useSyncExternalStore(store.subscribe, () => store.employees)
}

/** 订阅 prefers-reduced-motion */
export function usePrefersReduced() {
  const q = useRef(typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null)
  const [v, set] = useState(() => !!q.current?.matches)
  useEffect(() => { const m = q.current; if (!m) return; const f = () => set(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  return v
}
