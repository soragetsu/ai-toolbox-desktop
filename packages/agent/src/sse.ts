/**
 * 极简 SSE 解析：把 `data: ...` 行逐条吐出（忽略注释 / event 行），遇到 `[DONE]` 结束。
 * 兼容 OpenAI / DeepSeek 的 chat.completions 流式格式。
 */
export async function* readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let data: string[] = []
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '')
        buf = buf.slice(nl + 1)
        if (line === '') {
          // 空行 = 一个事件结束
          if (data.length) {
            const payload = data.join('\n')
            data = []
            if (payload === '[DONE]') return
            yield payload
          }
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''))
        }
      }
      if (done) break
    }
    const tail = [...data, ...(buf.startsWith('data:') ? [buf.slice(5).trim()] : [])].join('\n')
    if (tail && tail !== '[DONE]') yield tail
  } finally {
    reader.releaseLock()
  }
}
