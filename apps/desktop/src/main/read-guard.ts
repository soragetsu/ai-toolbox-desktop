import { realpath } from 'node:fs/promises'
import { isInside, isSameOrInside } from './asset-roots'

export const READ_OUTSIDE_ERROR = '只能读取素材库或任务工作区内的文件'
/** 允许用户授权路径（文件选择框 / 拖入）的入口用这句：toolbox-media、打开 / 定位 / isDir */
export const ACCESS_OUTSIDE_ERROR = '只能访问素材库、任务工作区或你亲自选择过的文件'

/** 根目录不存在时退回原路径（此时其内不会有任何文件，校验自然失败） */
const real = (p: string) => realpath(p).catch(() => p)

export interface ReadableOptions {
  /** 用户亲自选择过的文件 / 文件夹（本身及其内均放行），见 read-grants.ts */
  granted?: string[]
  /** 拒绝时的报错文案，默认 READ_OUTSIDE_ERROR */
  error?: string
}

/**
 * 只读路径围栏：先做字面校验（挡 `..`、前缀伪装、跨盘 / UNC），再用 realpath 解开符号连结 / junction 后，
 * 对字面命中的那几个根复核，返回真实路径；越界、根本身（roots）或不存在一律抛同一句错（不泄露存在与否）。
 */
export async function assertReadable(roots: string[], file: string, opts: ReadableOptions = {}): Promise<string> {
  const fail = () => new Error(opts.error ?? READ_OUTSIDE_ERROR)
  if (typeof file !== 'string' || !file) throw fail()
  const granted = opts.granted ?? []
  const hitRoots = roots.filter((r) => isInside(r, file))
  const hitGrants = granted.filter((g) => isSameOrInside(g, file))
  if (!hitRoots.length && !hitGrants.length) throw fail()
  const target = await realpath(file).catch(() => { throw fail() })
  const [realRoots, realGrants] = await Promise.all([Promise.all(hitRoots.map(real)), Promise.all(hitGrants.map(real))])
  if (!realRoots.some((r) => isInside(r, target)) && !realGrants.some((g) => isSameOrInside(g, target))) throw fail()
  return target
}

/** 就绪前返回兜底值而不是抛错；就绪后行为完全不变 */
export function emptyUntilReady<A extends unknown[], R>(isReady: () => boolean, fn: (...a: A) => Promise<R>, fallback: R) {
  return (...a: A): Promise<R> => (isReady() ? fn(...a) : Promise.resolve(fallback))
}
