import { resolve, relative, isAbsolute, sep } from 'node:path'

/** p 是否严格位于 root 之内（不含 root 本身）；纯函数，不依赖 electron，便于单测 */
export function isInside(root: string, p: string) {
  const rel = relative(resolve(root), resolve(p))
  return rel !== '' && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)
}

/** p 是否位于任一根之内；用于只读预览的多根白名单 */
export function isInsideAny(roots: string[], p: string) {
  return typeof p === 'string' && roots.some((r) => isInside(r, p))
}

/** p 就是 base 本身，或位于 base 之内（用户亲自选择的文件 / 文件夹授权用：选中的文件夹本身也要能判断） */
export function isSameOrInside(base: string, p: string) {
  return typeof p === 'string' && (relative(resolve(base), resolve(p)) === '' || isInside(base, p))
}
