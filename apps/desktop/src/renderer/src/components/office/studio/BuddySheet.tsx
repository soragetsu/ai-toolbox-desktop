/** 仓仓姿势 × 员工一览（截图与评审用：#/office?sheet=buddy） */
import { EMPLOYEES } from '@toolbox/office'
import { POSES, cangSvg } from './cangcang'

const svg = (inner: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${inner}</svg>`)}`

export function BuddySheet() {
  return (
    <div className="h-full overflow-auto rounded-[18px] border border-[var(--line)] bg-[#FAFAF8] p-8 text-[#0B0B0C]">
      <div className="text-[20px] font-semibold">仓仓 · 姿势 × 员工</div>
      <div className="mt-1 text-[13px] text-[#6E7178]">同一只仓仓，靠灰阶道具区分岗位；姿势与 docs/ui-calm/mascot-cangcang 同源，场景里按此栅格化成立牌。</div>
      <table className="mt-6 border-separate border-spacing-2">
        <thead>
          <tr>
            <th />
            {POSES.map((p) => <th key={p.pose} className="text-[12px] font-medium text-[#6E7178]">{p.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {EMPLOYEES.map((e) => (
            <tr key={e.id}>
              <td className="pr-2 text-right text-[13px] font-medium">{e.name}<div className="text-[11px] font-normal text-[#A3A6AD]">{e.prop}</div></td>
              {POSES.map((p) => (
                <td key={p.pose} className="rounded-xl bg-white p-1 shadow-[0_0_0_.5px_rgba(15,17,21,.07),0_1px_2px_rgba(15,17,21,.04)]">
                  <img src={svg(cangSvg(e.prop, p.pose, 0))} width={72} height={72} alt={`${e.name} ${p.label}`} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
