import { useEffect, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { EMPLOYEE_CAPABILITIES, EMPLOYEE_COLORS, EMPLOYEE_LIMITS, EMPLOYEE_PROPS, type Employee, type EmployeeCapability, type EmployeeProp, type OfficeTool } from '@toolbox/office'
import { EASE } from '../../lib/motion'

/** dsh 内置能力（只在高级 Agent 模式下生效）：勾选时老板要看到风险说明 */
const CAPABILITY_LABEL: Record<EmployeeCapability, { name: string; risk: string }> = {
  writeFiles: { name: '读写任务工作区文件', risk: '可以在本任务的工作区目录里读、写、改文件（写代码 / 动效 / 配置），不能碰工作区以外的文件。' },
  shell: { name: '执行命令', risk: '可以在任务工作区里执行命令行，每条命令都先等你审批。还需要在「设置 → 命令行能力」打开总开关（默认关闭）才会生效；没开时员工需要命令会先弹卡问你。注意：Windows 沙箱只限制写文件，不限制读文件和联网，批准前请看清命令。' },
}

const PROP_LABEL: Record<EmployeeProp, string> = {
  bowtie: '领结', megaphone: '扩音器', glasses: '眼镜', beret: '贝雷帽', clapper: '场记板', magnifier: '放大镜', headset: '耳机',
}

export function EmployeeEditor({ draft, onCancel, onSaved }: { draft: Partial<Employee>; onCancel(): void; onSaved(e: Employee): void }) {
  const [f, setF] = useState(() => ({
    id: draft.id,
    name: draft.name ?? '',
    role: draft.role ?? '',
    duty: draft.duty ?? '',
    color: draft.color ?? EMPLOYEE_COLORS[0],
    prop: draft.prop && EMPLOYEE_PROPS.includes(draft.prop) ? draft.prop : 'bowtie' as EmployeeProp,
    tools: draft.tools ?? [],
    pro: draft.pro ?? false,
    capabilities: (draft.capabilities ?? []).filter((c) => EMPLOYEE_CAPABILITIES.includes(c)),
  }))
  const [tools, setTools] = useState<OfficeTool[]>([])
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))

  useEffect(() => { window.toolbox.office.tools().then(setTools).catch((e) => setErr(String(e))) }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onCancel() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  async function save() {
    setSaving(true); setErr('')
    try { onSaved(await window.toolbox.office.saveEmployee(f)) }
    catch (e: any) { setErr(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setSaving(false) }
  }

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.18, ease: EASE }}
      data-testid="employee-editor" className="absolute inset-0 z-30 grid grid-rows-[auto_minmax(0,1fr)_auto] bg-[var(--bg-app)]">
      <div className="flex items-center gap-3 border-b border-[var(--divider)] px-[18px] py-3.5">
        <button title="返回" aria-label="返回" onClick={onCancel} className="grid h-[34px] w-[34px] place-items-center rounded-full text-[var(--ink-3)] transition hover:bg-[var(--bg-hover)] hover:text-ink"><ChevronLeft size={18} /></button>
        <b className="text-[15px] text-ink">{f.id ? '编辑自建员工' : '新建自建员工'}</b>
        <span className="text-[12px] text-[var(--ink-3)]">保存后即可在对话里 @ 点名并直接派工，审批规则不变</span>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        <div className="mx-auto grid max-w-[720px] gap-5 px-[22px] py-5">
          <div className="grid grid-cols-2 gap-3">
            <Field htmlFor="emp-name" label="名字" hint={`${f.name.length}/${EMPLOYEE_LIMITS.name}`}>
              <input id="emp-name" className="field" maxLength={EMPLOYEE_LIMITS.name} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="如：复核员" />
            </Field>
            <Field htmlFor="emp-role" label="头衔" hint={`${f.role.length}/${EMPLOYEE_LIMITS.role}`}>
              <input id="emp-role" className="field" maxLength={EMPLOYEE_LIMITS.role} value={f.role} onChange={(e) => set('role', e.target.value)} placeholder="如：事实核查与引用审校" />
            </Field>
          </div>
          <Field htmlFor="emp-duty" label="职责" hint={`${f.duty.length}/${EMPLOYEE_LIMITS.duty}`}>
            <textarea id="emp-duty" className="field min-h-[128px] resize-y leading-relaxed" maxLength={EMPLOYEE_LIMITS.duty} value={f.duty}
              onChange={(e) => set('duty', e.target.value)} placeholder="TA 负责什么、怎样完成工作、哪些信息不能编造。" />
          </Field>
          <Field label="仓仓配色">
            <div className="flex flex-wrap gap-2">
              {EMPLOYEE_COLORS.map((color) => <button key={color} aria-label={`员工颜色 ${color}`} onClick={() => set('color', color)}
                className={clsx('h-8 w-8 rounded-full transition', f.color === color ? 'ring-2 ring-ink ring-offset-2 ring-offset-[var(--bg-app)]' : 'hover:scale-105')} style={{ background: color }} />)}
            </div>
          </Field>
          <Field label="仓仓配饰">
            <div className="flex flex-wrap gap-2">
              {EMPLOYEE_PROPS.map((prop) => <button key={prop} onClick={() => set('prop', prop)}
                className={clsx('pill !h-8 !px-3 !text-[12.5px]', f.prop === prop ? 'pill-dark' : 'pill-quiet ring-1 ring-inset ring-[var(--line)]')}>{PROP_LABEL[prop]}</button>)}
            </div>
          </Field>
          <Field label="可用业务工具" hint={tools.length ? '只列出当前已注册的业务工具' : '读取中…'}>
            <div className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto pr-1">
              {tools.map((tool) => {
                const on = f.tools.includes(tool.name)
                return <button key={tool.name} role="checkbox" aria-checked={on} title={tool.description} onClick={() => set('tools', on ? f.tools.filter((x) => x !== tool.name) : [...f.tools, tool.name])}
                  className={clsx('rounded-[10px] px-3 py-2 text-left transition', on ? 'bg-[var(--ink)] text-[var(--bg-app)]' : 'bg-[var(--bg-sunken)] text-[var(--ink-2)] hover:bg-[var(--bg-hover)]')}>
                  <span className="block text-[12px] font-medium">{tool.name}</span><span className={clsx('mt-0.5 block truncate text-[11px]', on ? 'text-[var(--bg-app)]/70' : 'text-[var(--ink-3)]')}>{tool.description}</span>
                </button>
              })}
            </div>
          </Field>
          <Field label="高级能力" hint="只在设置里开启「高级 Agent 模式」时生效，默认都不勾">
            <div className="grid gap-2">
              {EMPLOYEE_CAPABILITIES.map((cap) => {
                const on = f.capabilities.includes(cap)
                return <button key={cap} role="checkbox" aria-checked={on} data-testid={`employee-cap-${cap}`}
                  onClick={() => set('capabilities', on ? f.capabilities.filter((x) => x !== cap) : EMPLOYEE_CAPABILITIES.filter((c) => c === cap || f.capabilities.includes(c)))}
                  className="flex items-start gap-2 rounded-[10px] bg-[var(--bg-sunken)] px-3 py-2 text-left text-[12.5px] text-[var(--ink-2)]">
                  <span className={clsx('mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-[4px] border border-[var(--line-input)]', on && 'bg-[var(--ink)] text-[var(--bg-app)]')}>{on ? '✓' : ''}</span>
                  <span><span className="block font-medium text-ink">{CAPABILITY_LABEL[cap].name}</span><span className="mt-0.5 block text-[11.5px] text-[var(--ink-3)]">{CAPABILITY_LABEL[cap].risk}</span></span>
                </button>
              })}
            </div>
          </Field>
          <button role="checkbox" aria-checked={f.pro} onClick={() => set('pro', !f.pro)} className="flex w-fit items-center gap-2 rounded-[10px] bg-[var(--bg-sunken)] px-3 py-2 text-[12.5px] text-[var(--ink-2)]">
            <span className={clsx('grid h-4 w-4 place-items-center rounded-[4px] border border-[var(--line-input)]', f.pro && 'bg-[var(--ink)] text-[var(--bg-app)]')}>{f.pro ? '✓' : ''}</span>
            专业工具员工（少儿模式隐藏）
          </button>
        </div>
      </div>
      <div className="flex items-center gap-3 border-t border-[var(--divider)] px-[22px] py-3">
        {err && <span role="alert" className="text-[12.5px] text-danger">{err}</span>}
        <div className="flex-1" />
        <button onClick={onCancel} className="pill pill-quiet !h-9 !px-4">取消</button>
        <button onClick={() => void save()} disabled={saving} data-testid="employee-save" className="pill pill-dark !h-9 !px-4">{saving ? '保存中…' : '保存'}</button>
      </div>
    </motion.div>
  )
}

function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: React.ReactNode }) {
  return <div className="grid gap-1.5"><label htmlFor={htmlFor} className="flex items-baseline gap-2 text-[12.5px] font-semibold text-ink">{label}{hint && <span className="text-[11.5px] font-normal text-faint">{hint}</span>}</label>{children}</div>
}
