import clsx from 'clsx'
import { BrandMark } from '../BrandMark'

export function Windmill({ size = 16, spinning = false, className, label }: { size?: number; spinning?: boolean; className?: string; label?: string }) {
  return (
    <span role={label ? 'img' : undefined} aria-label={label} className={clsx('inline-grid shrink-0 place-items-center', className)}>
      <BrandMark size={size} className={clsx('windmill', spinning && 'windmill-spinning')} />
    </span>
  )
}
