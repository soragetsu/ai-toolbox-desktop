import clsx from 'clsx'
import { motion } from 'framer-motion'
import { useAppearance } from '../../lib/appearance'
import { EASE } from '../../lib/motion'
import idleLight from '../../assets/cangcang/state-idle-light.svg'
import idleDark from '../../assets/cangcang/state-idle-dark.svg'
import thinkLight from '../../assets/cangcang/state-think-light.svg'
import thinkDark from '../../assets/cangcang/state-think-dark.svg'
import workLight from '../../assets/cangcang/state-work-light.svg'
import workDark from '../../assets/cangcang/state-work-dark.svg'
import doneLight from '../../assets/cangcang/state-done-light.svg'
import doneDark from '../../assets/cangcang/state-done-dark.svg'
import guanLight from '../../assets/cangcang/expert-guan-light.svg'
import guanDark from '../../assets/cangcang/expert-guan-dark.svg'
import yaLight from '../../assets/cangcang/expert-ya-light.svg'
import yaDark from '../../assets/cangcang/expert-ya-dark.svg'
import jianLight from '../../assets/cangcang/expert-jian-light.svg'
import jianDark from '../../assets/cangcang/expert-jian-dark.svg'
import nuanLight from '../../assets/cangcang/expert-nuan-light.svg'
import nuanDark from '../../assets/cangcang/expert-nuan-dark.svg'
import tuoLight from '../../assets/cangcang/expert-tuo-light.svg'
import tuoDark from '../../assets/cangcang/expert-tuo-dark.svg'

export type CangcangState = 'idle' | 'think' | 'work' | 'done'
export type CangcangExpert = 'guan' | 'ya' | 'jian' | 'nuan' | 'tuo'

const STATES = {
  idle: { light: idleLight, dark: idleDark },
  think: { light: thinkLight, dark: thinkDark },
  work: { light: workLight, dark: workDark },
  done: { light: doneLight, dark: doneDark },
}
const EXPERTS = {
  guan: { light: guanLight, dark: guanDark },
  ya: { light: yaLight, dark: yaDark },
  jian: { light: jianLight, dark: jianDark },
  nuan: { light: nuanLight, dark: nuanDark },
  tuo: { light: tuoLight, dark: tuoDark },
}

export function Cangcang({ state = 'idle', expert, size = 96, className }: { state?: CangcangState; expert?: CangcangExpert; size?: number; className?: string }) {
  const { resolved } = useAppearance()
  const source = expert ? EXPERTS[expert] : STATES[state]
  return <motion.img key={source[resolved]} src={source[resolved]} width={size} height={size} alt="" draggable={false}
    initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15, ease: EASE }}
    className={clsx('cangcang shrink-0', className)} />
}
