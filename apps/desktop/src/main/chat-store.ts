import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** <userData>/chat/threads.json 的内容；对话结构由渲染进程定义，这里只管存取，不解读 */
export interface ChatSnapshot {
  version: 1
  active?: string
  conversations: unknown[]
}

const VERSION = 1

/** 读取；文件不存在 / 损坏 / 版本不认识时返回 null（坏文件改名为 .bad-<ts>，不崩） */
export async function loadChat(file: string): Promise<ChatSnapshot | null> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (e: any) {
    if (e?.code !== 'ENOENT') console.warn('[chat-store] 读取失败：', e)
    return null
  }
  try {
    const data = JSON.parse(raw)
    if (data?.version !== VERSION || !Array.isArray(data.conversations)) throw new Error(`不认识的格式（version=${data?.version}）`)
    return { version: VERSION, active: typeof data.active === 'string' ? data.active : undefined, conversations: data.conversations }
  } catch (e) {
    const bad = `${file}.bad-${Date.now()}`
    console.warn(`[chat-store] ${file} 已损坏，备份为 ${bad} 并从空开始：`, e)
    await rename(file, bad).catch(() => {})
    return null
  }
}

/** 原子写：先写临时文件再 rename */
export async function saveChat(file: string, snapshot: { active?: string; conversations: unknown[] }) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  const body: ChatSnapshot = { version: VERSION, active: snapshot.active, conversations: snapshot.conversations }
  await writeFile(tmp, JSON.stringify(body), 'utf8')
  await rename(tmp, file)
}
