import assert from 'node:assert/strict'
import test from 'node:test'
import { buildColorBaseCommand, voiceBgmMixFilters } from '../src/build'

const base = { color: '#000000', width: 1080, height: 1920, fps: 30, duration: 10, out: 'o.mp4' }
const fc = (a: string[]) => a[a.indexOf('-filter_complex') + 1]

test('配音 + BGM：人声侧链压低 BGM，末级 alimiter + loudnorm', () => {
  const f = fc(buildColorBaseCommand({ ...base, voiceover: 'v.wav', bgm: 'b.mp3' }))
  assert.match(f, /\[vo\]asplit=2\[vomix\]\[vosc\]/)
  assert.match(f, /\[bg\]\[vosc\]sidechaincompress=threshold=0\.05:ratio=3:attack=30:release=450\[bd\]/)
  assert.match(f, /\[vomix\]\[bd\]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0\.92:level=disabled,loudnorm=I=-15\.5:TP=-1\.2:LRA=9,aresample=48000\[a\]/)
  assert.match(f, /volume=0\.3,/)
  assert.equal(voiceBgmMixFilters().length, 3)
})

test('只有配音 / 只有 BGM / 都没有：保持原路径，不出现侧链与响度归一', () => {
  for (const spec of [{ voiceover: 'v.wav' }, { bgm: 'b.mp3' }, {}]) {
    const f = fc(buildColorBaseCommand({ ...base, ...spec }))
    assert.doesNotMatch(f, /sidechaincompress|loudnorm|alimiter/)
  }
  assert.match(fc(buildColorBaseCommand({ ...base, bgm: 'b.mp3' })), /volume=0\.6,/)
  assert.match(fc(buildColorBaseCommand({ ...base })), /anullsrc/)
})
