// 把 examples/custom/<name>/ 与 skills/render-custom-layer/SKILL.md 内嵌成 src/custom-examples.gen.ts
// （桌面端打包后插件目录不在磁盘上，工具从内嵌副本取；test/custom.test.ts 校验两边一致）。
// 用法：node scripts/gen-custom-examples.mjs [--check]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lf = (s) => s.replace(/\r\n/g, '\n')

export function generate() {
  const exDir = join(root, 'examples', 'custom')
  const examples = readdirSync(exDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().map((name) => {
    const files = Object.fromEntries(readdirSync(join(exDir, name)).sort().map((f) => [f, lf(readFileSync(join(exDir, name, f), 'utf8'))]))
    const manifest = JSON.parse(files['layer.json'])
    return { name, title: manifest.name, description: manifest.description ?? '', files }
  })
  const guide = lf(readFileSync(join(root, 'skills', 'render-custom-layer', 'SKILL.md'), 'utf8'))
  return `// 由 scripts/gen-custom-examples.mjs 生成，不要手改；改 examples/custom/ 或 skills/ 后重新生成
export const CUSTOM_GUIDE_NAME = 'render-custom-layer'
export const CUSTOM_GUIDE: string = ${JSON.stringify(guide)}
export const CUSTOM_EXAMPLES: { name: string; title: string; description: string; files: Record<string, string> }[] = ${JSON.stringify(examples, null, 2)}
`
}

const out = join(root, 'src', 'custom-examples.gen.ts')
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = generate()
  if (process.argv.includes('--check')) {
    if (lf(readFileSync(out, 'utf8')) !== text) { console.error('custom-examples.gen.ts 过期：运行 node scripts/gen-custom-examples.mjs'); process.exit(1) }
  } else writeFileSync(out, text, 'utf8')
}
