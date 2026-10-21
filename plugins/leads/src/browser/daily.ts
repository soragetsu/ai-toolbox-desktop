import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DailyStats, DraftKind, MerchantProfile } from './types'

type DailyFile = { version: 1; profile: MerchantProfile; days: DailyStats[] }
const emptyProfile = (): MerchantProfile => ({ industry: '', keywords: [] })
let filePath = ''
let state: DailyFile = { version: 1, profile: emptyProfile(), days: [] }
let writeQueue = Promise.resolve()

const localDate = (now = new Date()) => {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}
const counts = (): Record<DraftKind, number> => ({ comment: 0, reply: 0, dm: 0 })

export async function initDaily(dataDir: string, explicitPath?: string) {
  filePath = explicitPath ?? join(dataDir, 'leads-browser.json')
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8'))
    state = { version: 1, profile: { ...emptyProfile(), ...(parsed.profile ?? {}) }, days: Array.isArray(parsed.days) ? parsed.days : [] }
  } catch {
    state = { version: 1, profile: emptyProfile(), days: [] }
  }
}

function getDay(date = localDate()) {
  let day = state.days.find((x) => x.date === date)
  if (!day) {
    day = { date, filled: counts(), sent: counts(), failures: 0 }
    state.days.push(day)
    state.days = state.days.slice(-31)
  }
  return day
}

async function save() {
  if (!filePath) throw new Error('每日计数尚未初始化')
  writeQueue = writeQueue.then(async () => {
    await mkdir(dirname(filePath), { recursive: true })
    await writeFile(filePath, JSON.stringify(state), 'utf8')
  })
  await writeQueue
}

export function today() {
  return structuredClone(getDay())
}
export function getMerchantProfile() {
  return structuredClone(state.profile)
}
export async function saveMerchantProfile(profile: MerchantProfile) {
  state.profile = {
    industry: String(profile.industry ?? '').trim(),
    keywords: [...new Set((profile.keywords ?? []).map((x) => String(x).trim()).filter(Boolean))].slice(0, 20),
    city: String(profile.city ?? '').trim() || undefined,
  }
  await save()
  return getMerchantProfile()
}
export async function recordFilled(kind: DraftKind) {
  getDay().filled[kind]++
  await save()
  return today()
}
export async function recordSent(kind: DraftKind) {
  getDay().sent[kind]++
  await save()
  return today()
}
export async function recordFailure() {
  getDay().failures++
  await save()
  return today()
}