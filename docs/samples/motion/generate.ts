import { app, BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { planLayer, renderHost, renderLayer, runFfmpeg, useElectronHost, type EventMotion } from '../../../plugins/render-kit/src/index'

const job = JSON.parse(process.env.RK_JOB ?? '{}') as { outDir: string; workDir: string; ffmpeg: string; ffprobe: string; fontPath: string }
const text = '三步看清 100 分'
const samples: { kind: EventMotion['kind']; component: string; params: Record<string, unknown>; motion: EventMotion }[] = [
  { kind: 'stagger', component: 'points', params: { title: text, items: ['逐个点亮', '逐字变红', '数字 100 分'] }, motion: { kind: 'stagger', target: 'items', staggerMs: 180, durationMs: 600, from: 'bottom' } },
  { kind: 'reveal', component: 'headline', params: { text, rotate: 0, motion: { in: 'none', out: 'none' } }, motion: { kind: 'reveal', target: 'words', staggerMs: 70, durationMs: 360 } },
  { kind: 'emphasis', component: 'headline', params: { text, rotate: 0, motion: { in: 'none', out: 'none' } }, motion: { kind: 'emphasis', target: 'words', durationMs: 700 } },
  { kind: 'transition', component: 'headline', params: { text, rotate: 0, motion: { in: 'none', out: 'none' } }, motion: { kind: 'transition', target: 'block', from: 'left', durationMs: 900 } },
  { kind: 'count', component: 'progress', params: { mode: 'counter', from: 0, to: 100, prefix: '得分 ', suffix: ' 分', label: '三步看清', countFrames: 90 }, motion: { kind: 'count', target: 'block', durationMs: 1400, easing: 'linear' } },
  { kind: 'follow', component: 'sticker', params: { text, icon: 'star', motion: { in: 'none', idle: 'none', out: 'none' } }, motion: { kind: 'follow', target: 'block', from: 'right', durationMs: 1400 } },
]

app.on('window-all-closed', () => {})

async function main() {
  await app.whenReady()
  useElectronHost({ BrowserWindow: BrowserWindow as any })
  mkdirSync(job.outDir, { recursive: true })
  mkdirSync(job.workDir, { recursive: true })
  for (const sample of samples) {
    const timeline = {
      fps: 30, totalFrames: 90, durationMs: 3000,
      slots: [{ id: 's', startFrame: 0, endFrame: 90, text }], units: [], marks: {}, warnings: [],
      events: [{ id: sample.kind, system: 'demo', track: 'demo', kind: 'enter', component: sample.component, startFrame: 0, endFrame: 90, startMs: 0, endMs: 3000, approx: false, text, params: sample.params, serves: '运动语义样片', motion: sample.motion }],
    } as any
    const plan = planLayer(timeline, { width: 540, height: 960, captions: false })
    const rendered = await renderLayer(plan, { outDir: join(job.workDir, sample.kind), host: renderHost()!, ffmpeg: job.ffmpeg, ffprobe: job.ffprobe, fontPath: job.fontPath, concurrency: 1 })
    const out = join(job.outDir, `${sample.kind}.mp4`)
    await runFfmpeg(job.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x111827:s=540x960:r=30:d=3', '-i', rendered.layer, '-filter_complex', '[0:v][1:v]overlay=0:0:shortest=1', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-t', '3', out])
  }
  writeFileSync(join(job.workDir, 'done.json'), JSON.stringify({ samples: samples.map((s) => `${s.kind}.mp4`) }))
}

main().then(() => app.exit(0), (e) => { writeFileSync(join(job.workDir, 'error.txt'), String(e?.stack ?? e)); app.exit(1) })
