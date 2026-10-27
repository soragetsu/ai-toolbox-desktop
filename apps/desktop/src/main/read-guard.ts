import { realpath } from 'node:fs/promises'
import { isInsideAny } from './asset-roots'

export const READ_OUTSIDE_ERROR = '只能读取素材库或任务工作区内的文件'

/** 根目录不存在时退回原路径（此时其内不会有任何文件，校验自然失败） */
const real = (p: string) => realpath(p).catch(() => p)

/**
 * 只读预览的路径围栏：先做字面校验（挡 `..`），再用 realpath 解开符号连结 / junction 后复核，
 * 返回真实路径；越界或不存在一律抛 READ_OUTSIDE_ERROR。
 */
export async function assertReadable(roots: string[], file: string): Promise<string> {
  if (!isInsideAny(roots, file)) throw new Error(READ_OUTSIDE_ERROR)
  const target = await realpath(file).catch(() => { throw new Error(READ_OUTSIDE_ERROR) })
  const realRoots = await Promise.all(roots.map(real))
  if (!isInsideAny(realRoots, target)) throw new Error(READ_OUTSIDE_ERROR)
  return target
}

/** 就绪前返回兜底值而不是抛错；就绪后行为完全不变 */
export function emptyUntilReady<A extends unknown[], R>(isReady: () => boolean, fn: (...a: A) => Promise<R>, fallback: R) {
  return (...a: A): Promise<R> => (isReady() ? fn(...a) : Promise.resolve(fallback))
}
