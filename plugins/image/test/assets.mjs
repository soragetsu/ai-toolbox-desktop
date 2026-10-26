import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listAssets } from '../src/index.ts'

const root = await mkdtemp(join(tmpdir(), 'toolbox-assets-test-'))
try {
  const assetDir = join(root, 'assets', 'task-image')
  await mkdir(assetDir, { recursive: true })
  await writeFile(join(assetDir, 'image.png'), 'image')
  await writeFile(join(assetDir, 'meta.json'), JSON.stringify({ prompt: '测试图片' }))

  const exportDir = join(root, 'exports', 'nested', 'deep')
  await mkdir(exportDir, { recursive: true })
  await writeFile(join(exportDir, '剪辑成片.MP4'), 'video')
  await writeFile(join(exportDir, '忽略.webm'), 'video')

  const renderDir = join(root, 'render', 'task-render')
  await mkdir(renderDir, { recursive: true })
  await writeFile(join(renderDir, 'composite.mp4'), 'video')
  await writeFile(join(renderDir, 'layer.mov'), 'video')

  const past = new Date(Date.now() - 60_000)
  await utimes(join(assetDir, 'image.png'), past, past)
  const items = await listAssets(root)
  assert.equal(items.length, 3)
  assert.deepEqual(items.map((item) => item.source).sort(), ['assets', 'exports', 'render'])
  assert.equal(items[0].source, 'render')
  assert.equal(items.at(-1).source, 'assets')
  assert.equal(items.at(-1).meta.prompt, '测试图片')
  assert.ok(items.every((item) => item.name !== 'layer.mov' && item.name !== '忽略.webm'))

  const images = await listAssets(root, { kind: 'image' })
  assert.equal(images.length, 1)
  assert.equal(images[0].source, 'assets')
  assert.equal((await listAssets(root, { limit: 2 })).length, 2)

  const deepRoot = join(root, 'depth')
  let deepDir = join(deepRoot, 'exports')
  for (let depth = 1; depth <= 5; depth++) {
    deepDir = join(deepDir, String(depth))
    await mkdir(deepDir, { recursive: true })
    await writeFile(join(deepDir, `${depth}.mp4`), 'video')
  }
  const deepItems = await listAssets(deepRoot)
  assert.deepEqual(deepItems.map((item) => item.name).sort(), ['1.mp4', '2.mp4', '3.mp4', '4.mp4'])

  const limitRoot = join(root, 'limit')
  await mkdir(join(limitRoot, 'exports'), { recursive: true })
  for (let i = 0; i < 505; i++) await writeFile(join(limitRoot, 'exports', `${i}.mp4`), 'video')
  assert.equal((await listAssets(limitRoot)).length, 500)
  console.log('  ✓ 素材库聚合剪辑 / 复刻成片，并限制扫描深度与数量')
} finally {
  await rm(root, { recursive: true, force: true })
}
