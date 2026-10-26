/**
 * 并发与分片（纯函数）：按 CPU 核数一半起步，上限取「核数 − 2」与「内存一半 ÷ 每窗口约 1 GB」的小者（SPEC Q6，先不做在线调节）；
 * 帧按连续的短批次切开（约每秒一批），空闲窗口领下一批，批内顺序渲。
 */

export const WINDOW_MEMORY = 1024 ** 3

export function defaultConcurrency(cpus: number, totalMemBytes: number): number {
  const cap = Math.max(1, Math.min(cpus - 2, Math.floor(totalMemBytes / 2 / WINDOW_MEMORY)))
  const start = Math.max(1, Math.floor(cpus / 2))
  return Math.max(1, Math.min(start, cap))
}

/** [起, 止) 的连续批次 */
export function frameBatches(count: number, batchSize: number): [number, number][] {
  const size = Math.max(1, Math.floor(batchSize))
  const out: [number, number][] = []
  for (let a = 0; a < count; a += size) out.push([a, Math.min(count, a + size)])
  return out
}

/** 实际开几个窗口：不超过批次数 */
export const shardCount = (concurrency: number, batches: number) => Math.max(1, Math.min(Math.floor(concurrency), batches))

/**
 * 按批次跑：workers 个并发，每个 worker 顺序领下一批（领取顺序确定，结果按批次号落盘，与哪个 worker 渲无关）。
 */
export async function runBatches<W>(
  batches: [number, number][],
  workers: number,
  open: (worker: number) => Promise<W>,
  work: (w: W, batch: [number, number], index: number) => Promise<void>,
  close: (w: W) => Promise<void>,
  o: { retries?: number } = {},
): Promise<void> {
  let next = 0
  let failed: unknown
  const run = async (id: number) => {
    let w: W | undefined
    try {
      w = await open(id)
      while (!failed && next < batches.length) {
        const k = next++
        for (let attempt = 0; ; attempt++) {
          try {
            await work(w!, batches[k], k)
            break
          } catch (e) {
            // 渲染失败只重试这一段：换一个新窗口再来
            if (attempt >= (o.retries ?? 1)) throw e
            const old = w!
            w = undefined
            await close(old).catch(() => {})
            w = await open(id)
          }
        }
      }
    } catch (e) {
      failed ??= e
    } finally {
      if (w !== undefined) await close(w).catch(() => {})
    }
  }
  await Promise.all(Array.from({ length: workers }, (_, i) => run(i)))
  if (failed) throw failed
}
