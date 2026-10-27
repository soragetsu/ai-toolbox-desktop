// 改编声明见 plugins/render-kit/THIRD-PARTY-NOTICES.md（adu-motion-video 音效配方思路，MIT）
import { SYNTH_RATE } from './dsp'

/** 量化到 16-bit（四舍五入并限幅）；哈希与测试都在量化后的整数上做，避开浮点末位差异 */
export function quantize16(buf: Float32Array): Int16Array {
  const out = new Int16Array(buf.length)
  for (let i = 0; i < buf.length; i++) {
    const v = Math.round(buf[i] * 32767)
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v
  }
  return out
}

/** 单声道 16-bit PCM WAV */
export function encodeWav(buf: Float32Array, rate = SYNTH_RATE): Buffer {
  const pcm = quantize16(buf)
  const head = Buffer.alloc(44)
  const bytes = pcm.length * 2
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + bytes, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(bytes, 40)
  return Buffer.concat([head, Buffer.from(pcm.buffer, pcm.byteOffset, bytes)])
}
