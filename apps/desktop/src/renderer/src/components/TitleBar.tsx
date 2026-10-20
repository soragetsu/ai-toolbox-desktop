import { Minus, Square, X, Sparkles } from 'lucide-react'

export function TitleBar() {
  const b = 'no-drag grid h-8 w-10 place-items-center rounded-md text-zinc-400 transition hover:bg-white/10 hover:text-white'
  return (
    <div className="drag relative flex h-11 items-center justify-between px-4">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <div className="grid h-6 w-6 place-items-center rounded-lg bg-gradient-to-br from-brand to-brand-2">
          <Sparkles size={14} />
        </div>
        <span>AI 工具箱</span>
      </div>
      <div className="flex gap-1">
        <button className={b} onClick={() => window.toolbox.win.minimize()}><Minus size={14} /></button>
        <button className={b} onClick={() => window.toolbox.win.maximize()}><Square size={12} /></button>
        <button className={b + ' hover:!bg-red-500'} onClick={() => window.toolbox.win.close()}><X size={14} /></button>
      </div>
    </div>
  )
}
