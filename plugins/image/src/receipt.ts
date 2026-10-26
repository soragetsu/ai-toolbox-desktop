/**
 * 付费提交回执（SPEC Q13：没有回执绝不自动重提；有回执就续取，不重新生成）。
 *
 * 调用方给一个回执路径（如 clone 的 assets/cache/<hash>.pending.json）时：
 *   提交前写 state: submitting → 提交成功立刻写 submitted + 远端任务 id → 轮询 → 下载后写 collected + 本地文件；
 *   调用方把结果记进自己的缓存后删掉回执。
 * 重跑时：
 *   submitted → 用回执续轮询 / 下载，不再提交；collected 且文件还在 → 直接返回；
 *   submitting / unconfirmed（提交途中崩溃、或提交请求结果不明）→ 报错「可能已扣费，请核对」，不自动重提。
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { GrsaiError } from './grsai-direct'

export interface GrsaiReceipt {
  schemaVersion: 1
  kind: 'grsai.receipt'
  media: 'image' | 'video'
  state: 'submitting' | 'unconfirmed' | 'submitted' | 'collected'
  channel: 'cloud' | 'own-key'
  startedAt: string
  submittedAt?: string
  /** server 中转的任务 id；直连时为本机素材目录 id */
  taskId?: string
  /** 直连 grsai 的远端任务 id */
  remoteIds?: string[]
  model?: string
  seconds?: number
  resolution?: string
  /** collected：已下载到本机的文件 */
  files?: string[]
  error?: string
}

export const CHARGE_CHECK_NOTE = '可能已经扣费，请到素材库 / 服务商后台核对'

/** 回执处于「提交了但没拿到任务 id」：不自动重提 */
export class UnconfirmedSubmitError extends Error {
  fatal = true
  constructor(readonly receiptPath: string, detail?: string) {
    super(`上次提交没有拿到任务回执${detail ? `（${detail.slice(0, 200)}）` : ''}，${CHARGE_CHECK_NOTE}。为避免重复扣费不会自动重新提交；确认没有扣费、要重新生成时，删除回执文件 ${receiptPath} 再重跑`)
  }
}

export async function readReceipt(path: string): Promise<GrsaiReceipt | undefined> {
  if (!existsSync(path)) return undefined
  try {
    const r = JSON.parse(await readFile(path, 'utf8')) as GrsaiReceipt
    return r?.kind === 'grsai.receipt' ? r : { schemaVersion: 1, kind: 'grsai.receipt', media: 'image', state: 'unconfirmed', channel: 'cloud', startedAt: '', error: '回执文件内容不认识' }
  } catch {
    // 回执写到一半（崩溃）也按「不确定」处理
    return { schemaVersion: 1, kind: 'grsai.receipt', media: 'image', state: 'unconfirmed', channel: 'cloud', startedAt: '', error: '回执文件损坏' }
  }
}

export async function writeReceipt(path: string, r: GrsaiReceipt) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(r, null, 2), 'utf8')
}

export const clearReceipt = (path: string) => rm(path, { force: true })

/** 服务端明确拒绝（4xx / grsai 任务级拒绝）：请求没被受理，不会扣费，可以清掉回执 */
export function isDefinitiveRejection(e: unknown): boolean {
  if (e instanceof GrsaiError && e.status >= 400 && e.status < 500) return true
  const msg = String((e as any)?.message ?? e)
  return /拒绝生成/.test(msg) || /云端错误 4\d\d\b/.test(msg)
}

/** 回执里能续取的状态；submitting / unconfirmed 抛 UnconfirmedSubmitError */
export function resumable(path: string, r: GrsaiReceipt | undefined, media: GrsaiReceipt['media']): GrsaiReceipt | undefined {
  if (!r) return undefined
  if (r.state === 'submitting' || r.state === 'unconfirmed') throw new UnconfirmedSubmitError(path, r.error)
  if (r.media !== media) throw new Error(`回执 ${path} 是${r.media === 'video' ? '生视频' : '生图'}任务，和这次请求对不上；请核对后删除它再重跑`)
  if (r.state === 'submitted' && !r.taskId) throw new UnconfirmedSubmitError(path, '回执里没有任务 id')
  return r
}

/**
 * 包住一次付费提交：先写 submitting，成功后写 submitted；失败时明确拒绝的清掉回执，结果不明的改成 unconfirmed 并抛 UnconfirmedSubmitError。
 */
export async function submitWithReceipt<T>(
  path: string | undefined, base: Pick<GrsaiReceipt, 'media' | 'channel'>, submit: () => Promise<T>, done: (v: T) => Partial<GrsaiReceipt>,
): Promise<{ value: T; receipt?: GrsaiReceipt }> {
  if (!path) return { value: await submit() }
  const startedAt = new Date().toISOString()
  const head: GrsaiReceipt = { schemaVersion: 1, kind: 'grsai.receipt', ...base, state: 'submitting', startedAt }
  await writeReceipt(path, head)
  let value: T
  try {
    value = await submit()
  } catch (e: any) {
    if (isDefinitiveRejection(e)) await clearReceipt(path)
    else {
      const error = String(e?.message ?? e).slice(0, 300)
      await writeReceipt(path, { ...head, state: 'unconfirmed', error })
      throw new UnconfirmedSubmitError(path, error)
    }
    throw e
  }
  const receipt: GrsaiReceipt = { ...head, state: 'submitted', submittedAt: new Date().toISOString(), ...done(value) }
  if (!receipt.taskId) {
    await writeReceipt(path, { ...receipt, state: 'unconfirmed', error: '提交返回里没有任务 id' })
    throw new UnconfirmedSubmitError(path, '提交返回里没有任务 id')
  }
  await writeReceipt(path, receipt)
  return { value, receipt }
}
