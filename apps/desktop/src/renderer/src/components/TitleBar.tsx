import { Minus, Square, X, PanelRight, Zap } from 'lucide-react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { THEMES, themeSwatch, useAppearance } from '../lib/appearance'
import { SPRING } from '../lib/motion'

/**
 * 无边框窗口的标题栏：整条可拖拽，右侧为主题快速切换、AI 助手开关与窗口控制（逻辑沿用 win.minimize / maximize / close）。
 * brand：登录页等没有侧边栏的场景显示 Logo。
 */
export function TitleBar({ brand, assistant }: { brand?: boolean; assistant?: { open: boolean; toggle: () => void } }) {
  return (
    <div className="drag relative z-10 flex h-9 shrink-0 items-center gap-2 pl-1">
      {brand && (
        <div className="flex items-center gap-2.5 text-[13px] font-semibold text-ink">
          <span className="logo-tile grid h-7 w-7 place-items-center rounded-[9px]"><Zap size={14} fill="currentColor" strokeWidth={0} /></span>
          AI 工具箱
        </div>
      )}
      <div className="ml-auto flex items-center gap-2">
        <ThemeDots />
        {assistant && (
          <button title={assistant.open ? '收起 AI 助手' : '打开 AI 助手'} onClick={assistant.toggle} data-testid="toggle-assistant"
            className={clsx('no-drag grid h-8 w-8 place-items-center rounded-[10px] transition active:scale-95', assistant.open ? 'bg-fg/[0.1] text-ink' : 'text-sub-2 hover:bg-fg/[0.07] hover:text-ink')}>
            <PanelRight size={16} strokeWidth={1.7} />
          </button>
        )}
        <WindowControls />
      </div>
    </div>
  )
}

function WindowControls() {
  const b = 'no-drag grid h-8 w-8 place-items-center rounded-full text-sub-2 transition hover:bg-fg/[0.08] hover:text-ink active:scale-90'
  return (
    <div className="flex items-center gap-0.5">
      <button title="最小化" className={b} onClick={() => window.toolbox.win.minimize()}><Minus size={15} strokeWidth={1.7} /></button>
      <button title="最大化" className={b} onClick={() => window.toolbox.win.maximize()}><Square size={12} strokeWidth={1.8} /></button>
      <button title="关闭" className={clsx(b, 'hover:!bg-[#FF5F57] hover:!text-[#fff]')} onClick={() => window.toolbox.win.close()}><X size={15} strokeWidth={1.7} /></button>
    </div>
  )
}

/** 主题快速切换（设计稿 .tsw）：五个色点，完整选项在 设置 → 外观 */
export function ThemeDots() {
  const { resolved, theme, update } = useAppearance()
  return (
    <div className="no-drag flex h-8 items-center gap-1.5 rounded-xl px-2" style={{ background: 'var(--fill)' }} title="主题（更多选项见 设置 → 外观）">
      {THEMES.map((t) => {
        const on = theme !== 'system' && resolved === t.id
        return (
          <motion.button key={t.id} title={t.name} aria-label={`主题：${t.name}`} onClick={() => update({ theme: t.id })}
            whileHover={{ scale: 1.15 }} whileTap={{ scale: 0.9 }} transition={SPRING}
            className="relative h-[18px] w-[18px] rounded-full" style={{ background: themeSwatch(t), boxShadow: on ? '0 0 0 2px rgb(var(--c-canvas)), 0 0 0 3.5px rgb(var(--c-ink))' : 'inset 0 0 0 1px rgba(0,0,0,.08)' }} />
        )
      })}
    </div>
  )
}
