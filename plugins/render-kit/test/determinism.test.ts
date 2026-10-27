/**
 * 确定性硬规则的静态检查（CLONE-PLAN §4.5）：组件与快照代码里不许出现时钟、随机数、网络、定时器。
 * 运行时还有 withDeterminismGuard（Node 侧）与页面里的 shim + CSP（截图侧）兜底。
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const SRC = join(import.meta.dirname, '..', 'src')
const FILES = [
  ...readdirSync(join(SRC, 'components')).map((f) => join(SRC, 'components', f)),
  join(SRC, 'html.ts'), join(SRC, 'params.ts'), join(SRC, 'types.ts'), join(SRC, 'easing.ts'),
]
const FORBIDDEN: [RegExp, string][] = [
  [/\bDate\.now\b|\bnew Date\b|\bDate\(\)/, '时钟'],
  [/\bperformance\.now\b|process\.hrtime/, '时钟'],
  [/Math\.random|crypto\.random|getRandomValues|randomUUID/, '随机数'],
  [/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|node:https?\b|node:net\b/, '网络'],
  [/\bsetTimeout\b|\bsetInterval\b|requestAnimationFrame|setImmediate/, '定时器（只能 seek 驱动）'],
  [/@keyframes|\b(animation|transition)\s*:\s*['"`]/, 'CSS 动画（只能由帧号求值）'],
]

test('组件源码不含时钟 / 随机数 / 网络 / 定时器 / CSS 动画', () => {
  const hits: string[] = []
  for (const f of FILES) {
    const lines = readFileSync(f, 'utf8').split('\n')
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '')
      for (const [re, what] of FORBIDDEN) if (re.test(code)) hits.push(`${f}:${i + 1} ${what}：${line.trim()}`)
    })
  }
  assert.deepEqual(hits, [])
})
