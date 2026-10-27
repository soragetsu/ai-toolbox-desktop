import { basename } from 'node:path'

/**
 * 从工具结果里认出素材文件，最多 20 条、去重。
 * 成片优先：clone.build 的 { composite, layer, sfxTrack } 排在最前，其余沿用 { images / outputs / videos / path }
 */
export function outputsOf(output: unknown): { kind: 'image' | 'video' | 'audio' | 'file'; name: string; ref: string }[] {
  const o = output as any
  const paths: string[] = []
  for (const k of ['composite', 'layer', 'sfxTrack']) if (typeof o?.[k] === 'string') paths.push(o[k])
  for (const v of [o?.images, o?.outputs, o?.videos]) if (Array.isArray(v)) paths.push(...v.map((x: any) => (typeof x === 'string' ? x : x?.path)).filter((x: any) => typeof x === 'string'))
  if (typeof o?.path === 'string') paths.push(o.path)
  return [...new Set(paths)].slice(0, 20).map((ref) => {
    const ext = /\.(\w+)$/.exec(ref)?.[1]?.toLowerCase() ?? ''
    const kind = /^(png|jpe?g|webp|gif)$/.test(ext) ? 'image' : /^(mp4|mov|webm)$/.test(ext) ? 'video' : /^(mp3|wav|m4a|aac)$/.test(ext) ? 'audio' : 'file'
    return { kind, name: basename(ref), ref }
  })
}
