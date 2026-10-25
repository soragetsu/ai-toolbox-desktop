/** 分词 / 插值 / 对齐器 / 按短语定位：纯函数单测（离线，不需要 ffmpeg） */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALIGN_COST, alignUnits, findPhrase, interpolateWords, joinUnits, lexicalUnits, numberReadings, type AlignedUnit, type TimedWord } from '../src/words'

const texts = (s: string) => lexicalUnits(s).map((u) => u.text)
/** 逐字假词：每字 100ms，从 startMs 起，可跳过 / 插入 */
const charWords = (s: string, startMs = 0, step = 100): TimedWord[] => [...s].map((c, i) => ({ text: c, startMs: startMs + i * step, endMs: startMs + (i + 1) * step }))
const spans = (r: AlignedUnit[]) => r.map((u) => [u.text, u.startMs, u.endMs])

/** 性质：时间单调不减、不重叠、不越段界、每个单元至少 min */
function checkProps(r: AlignedUnit[], lo: number, hi: number, min: number) {
  for (const [i, u] of r.entries()) {
    assert.ok(u.startMs >= lo && u.endMs <= hi, `${u.text} 越界 ${u.startMs}-${u.endMs}`)
    assert.ok(u.endMs - u.startMs >= min - 1, `${u.text} 太短 ${u.startMs}-${u.endMs}`)
    assert.ok(Number.isInteger(u.startMs) && Number.isInteger(u.endMs))
    if (i) assert.ok(u.startMs >= r[i - 1].endMs, `${u.text} 与前一个重叠`)
  }
}

test('lexicalUnits：汉字逐字、标点附着前词', () => {
  assert.deepEqual(texts('3种人千万别做短视频！'), ['3', '种', '人', '千', '万', '别', '做', '短', '视', '频！'])
  const u = lexicalUnits('3种人千万别做短视频！')
  assert.equal(u[9].core, '频')
  assert.equal(u[9].norm, '频')
})

test('lexicalUnits：中英混排、数字串整体、前置货币附着后词', () => {
  const u = lexicalUnits('iPhone 16 Pro只要¥5,999')
  assert.deepEqual(u.map((x) => x.text), ['iPhone', '16', 'Pro', '只', '要', '¥5,999'])
  assert.deepEqual(u.map((x) => x.norm), ['iphone', '16', 'pro', '只', '要', '5999'])
  assert.deepEqual(u.map((x) => Boolean(x.space)), [false, true, true, false, false, false])
  assert.equal(u[5].core, '5,999')
  assert.equal(u[5].weight, 4)
  assert.equal(joinUnits(u), 'iPhone 16 Pro只要¥5,999')
  assert.deepEqual(texts('3.5折，2-3天到 Wi-Fi don\'t e.g.'), ['3.5', '折，', '2-3', '天', '到', 'Wi-Fi', "don't", 'e.g.'])
})

test('lexicalUnits：开引号附着后词、闭引号附着前词、开头标点附着第一个词', () => {
  assert.deepEqual(texts('「真的」吗？'), ['「真', '的」', '吗？'])
  assert.deepEqual(texts('……好吧'), ['……好', '吧'])
  assert.deepEqual(texts('他说"OK"了'), ['他', '说', '"OK"', '了'])
  assert.deepEqual(texts('！？'), [])
})

test('numberReadings：按位 / 按数值 / 两', () => {
  assert.deepEqual(numberReadings('3'), ['三'])
  assert.ok(numberReadings('1999').includes('一千九百九十九'))
  assert.ok(numberReadings('2026').includes('二零二六'))
  assert.ok(numberReadings('2000').includes('两千'))
  assert.ok(numberReadings('10').includes('十'))
  assert.ok(numberReadings('105').includes('一百零五'))
  assert.ok(numberReadings('5,999').includes('五千九百九十九'))
  assert.ok(numberReadings('3.5').includes('三点五'))
  assert.deepEqual(numberReadings('abc'), [])
})

test('alignUnits：完全一致走快速路径，时间与 ASR 词一致', () => {
  const units = lexicalUnits('三种人千万别做短视频！')
  const r = alignUnits(units, charWords('三种人千万别做短视频', 300), { startMs: 300, endMs: 1400 })
  assert.equal(r.fast, true)
  assert.deepEqual(spans(r.units).slice(0, 2), [['三', 300, 400], ['种', 400, 500]])
  assert.deepEqual(spans(r.units)[9], ['频！', 1200, 1300])
  assert.ok(r.units.every((u) => !u.approx && u.relation === 'exact'))
  // 快速路径与 DP 结果一致（同输入关掉快速路径的等价情况：maxGroup=1 不影响 1:1）
  const dp = alignUnits(units, charWords('三种人千万别做短视频', 300), { startMs: 300, endMs: 1400, maxGroup: 1 })
  assert.deepEqual(spans(dp.units), spans(r.units))
})

test('alignUnits：ASR 漏一个字 → 插值补洞，单调', () => {
  const words = charWords('三种人千万别做短视频', 0).filter((w) => w.text !== '别')
  const r = alignUnits(lexicalUnits('三种人千万别做短视频'), words, { startMs: 0, endMs: 1000 })
  const bie = r.units[5]
  assert.equal(bie.relation, 'missing')
  assert.equal(bie.approx, true)
  assert.deepEqual([bie.startMs, bie.endMs], [500, 600]) // 左邻「万」止点 500 到右邻「做」起点 600
  checkProps(r.units, 0, 1000, 20)
})

test('alignUnits：漏读紧挨着、没有空隙时仍至少 minMs、不重叠', () => {
  const words: TimedWord[] = [{ text: '你', startMs: 0, endMs: 300 }, { text: '好', startMs: 300, endMs: 600 }]
  const r = alignUnits(lexicalUnits('你真好'), words, { startMs: 0, endMs: 600 })
  assert.equal(r.units[1].relation, 'missing')
  checkProps(r.units, 0, 600, 20)
})

test('alignUnits：ASR 多一个字（口头禅）→ 多读组，不占脚本单元', () => {
  const words = charWords('三种嗯人千万', 0)
  const r = alignUnits(lexicalUnits('三种人千万'), words, { startMs: 0, endMs: 600 })
  assert.ok(r.groups.some((g) => g.relation === 'extra' && g.words[0] === 2))
  assert.deepEqual(spans(r.units), [['三', 0, 100], ['种', 100, 200], ['人', 300, 400], ['千', 400, 500], ['万', 500, 600]])
})

test('alignUnits：错字走替换（不当成漏读 + 多读）', () => {
  const r = alignUnits(lexicalUnits('千万别做'), charWords('千万别作'), { startMs: 0, endMs: 400 })
  assert.equal(r.units[3].relation, 'sub')
  assert.deepEqual([r.units[3].startMs, r.units[3].endMs], [300, 400])
  // 替换代价 = 编辑距离 1 + 边界罚分，小于漏读 + 多读
  assert.ok(1 + ALIGN_COST.boundary < ALIGN_COST.missing + ALIGN_COST.extra)
})

test('alignUnits：品牌名被识别拆成两词 → 拆分组；脚本拆开而识别合成一词 → 合并组', () => {
  const words: TimedWord[] = [{ text: '买', startMs: 0, endMs: 200 }, { text: 'i', startMs: 200, endMs: 300 }, { text: 'Phone', startMs: 300, endMs: 700 }]
  const r = alignUnits(lexicalUnits('买iPhone'), words, { startMs: 0, endMs: 700 })
  assert.equal(r.units[1].relation, 'split')
  assert.deepEqual([r.units[1].startMs, r.units[1].endMs], [200, 700])
  assert.equal(r.units[1].approx, false)

  const merged: TimedWord[] = [{ text: '苹果', startMs: 0, endMs: 400 }, { text: '手机', startMs: 400, endMs: 800 }]
  const m = alignUnits(lexicalUnits('苹果手机'), merged, { startMs: 0, endMs: 800 })
  assert.deepEqual(m.units.map((u) => u.relation), ['merge', 'merge', 'merge', 'merge'])
  assert.deepEqual(spans(m.units), [['苹', 0, 200], ['果', 200, 400], ['手', 400, 600], ['机', 600, 800]])
  assert.deepEqual(m.units.map((u) => u.approx), [true, true, true, true]) // 边界在识别词内部，是按字切出来的
})

test('alignUnits：数字读法（脚本 3 / ASR 三，脚本 1999 / ASR 逐字读出）', () => {
  const r = alignUnits(lexicalUnits('3种人'), charWords('三种人'), { startMs: 0, endMs: 300 })
  assert.deepEqual(spans(r.units), [['3', 0, 100], ['种', 100, 200], ['人', 200, 300]])
  assert.equal(r.units[0].relation, 'exact')
  const y = alignUnits(lexicalUnits('只要1999元'), charWords('只要一千九百九十九元'), { startMs: 0, endMs: 1000 })
  assert.deepEqual(spans(y.units), [['只', 0, 100], ['要', 100, 200], ['1999', 200, 900], ['元', 900, 1000]])
  assert.equal(y.units[2].relation, 'split')
  assert.ok(!y.groups.some((g) => g.relation === 'extra' || g.relation === 'missing'))
})

test('alignUnits：重复短语（口吃重说）只对上一处，另一处记多读', () => {
  const r = alignUnits(lexicalUnits('千万别做短视频'), charWords('千万别千万别做短视频'), { startMs: 0, endMs: 1000 })
  assert.equal(r.groups.filter((g) => g.relation === 'extra').reduce((n, g) => n + g.words[1] - g.words[0], 0), 3)
  assert.ok(r.units.every((u) => u.relation === 'exact'))
  checkProps(r.units, 0, 1000, 20)
  // 对上的是后一遍还是前一遍都可，但必须单调
  assert.equal(r.units[6].endMs, 1000)
})

test('alignUnits：落到帧（每单元至少 1 帧、起点向下止点向上取整、不越段界）', () => {
  const words: TimedWord[] = [{ text: '你', startMs: 10, endMs: 12 }, { text: '好', startMs: 12, endMs: 13 }, { text: '呀', startMs: 50, endMs: 95 }]
  const f = 1000 / 30
  const r = alignUnits(lexicalUnits('你好呀'), words, { startMs: 0, endMs: 100, frameMs: f })
  checkProps(r.units, 0, 100, Math.floor(f))
  for (const u of r.units) {
    const fs = u.startMs / f
    const fe = u.endMs / f
    assert.ok(Math.abs(fs - Math.round(fs)) < 0.02 && Math.abs(fe - Math.round(fe)) < 0.02, `${u.text} 不在帧上`)
  }
})

test('alignUnits：段太短 / 全空 / 两边都空', () => {
  assert.deepEqual(alignUnits([], charWords('你好')).units, [])
  const r = alignUnits(lexicalUnits('你好'), [], { startMs: 1000, endMs: 1400 })
  assert.deepEqual(spans(r.units), [['你', 1000, 1200], ['好', 1200, 1400]])
  assert.ok(r.units.every((u) => u.approx))
})

test('alignUnits：性质测试（随机漏读 / 多读 / 错字，结果始终单调、不越界、≥ 1 帧）', () => {
  let seed = 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
  const pool = '三种人千万别做短视频今晚下单送滤网扫地机还在绕圈'
  for (let t = 0; t < 60; t++) {
    const script = Array.from({ length: 5 + Math.floor(rnd() * 20) }, () => pool[Math.floor(rnd() * pool.length)]).join('')
    let asr = ''
    for (const c of script) {
      const r = rnd()
      if (r < 0.1) continue
      asr += r < 0.2 ? pool[Math.floor(rnd() * pool.length)] : c
      if (rnd() < 0.08) asr += '嗯'
    }
    const words = charWords(asr, 200, 90)
    const hi = 200 + asr.length * 90 + 300
    const r = alignUnits(lexicalUnits(script), words, { startMs: 100, endMs: hi, frameMs: 1000 / 25 })
    assert.equal(r.units.length, [...script].length)
    checkProps(r.units, 100, hi, 39)
  }
})

test('interpolateWords：段无词 → 按字数权重切满整段', () => {
  const r = interpolateWords({ startMs: 1000, endMs: 2000, text: '买iPhone 16！' })
  assert.deepEqual(r.map((u) => u.text), ['买', 'iPhone', '16！'])
  // 权重 1 / 2（6 个字母）/ 2（两位数字）→ 200 / 400 / 400
  assert.deepEqual(spans(r), [['买', 1000, 1200], ['iPhone', 1200, 1600], ['16！', 1600, 2000]])
  assert.ok(r.every((u) => u.approx))
})

test('findPhrase：去标点 / 空白 / 大小写，按词边界匹配全部位置', () => {
  const ws = [...'千万别做，千万别信iPhone'].length && [
    ...charWords('千万别做', 0), ...charWords('千万别信', 1000), { text: 'iPhone', startMs: 2000, endMs: 2500 },
  ]
  const hits = findPhrase(ws as TimedWord[], '千万，别')
  assert.deepEqual(hits.map((h) => [h.from, h.to, h.startMs, h.endMs]), [[0, 3, 0, 300], [4, 7, 1000, 1300]])
  assert.deepEqual(findPhrase(ws as TimedWord[], 'IPHONE').map((h) => h.from), [8])
  assert.deepEqual(findPhrase(ws as TimedWord[], 'Phone'), []) // 不切开词
  assert.deepEqual(findPhrase(ws as TimedWord[], '！'), [])
})
