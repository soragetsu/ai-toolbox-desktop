import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import { buildClone, readBuildRecord, type BuildDeps, type BuildRecord, type BuildResult } from './build'
import type { ResolvedTimeline } from './resolve'
import type { Template, TemplateEvent } from './template'

export type ReviewInstruction =
  | { operation: 'set-event-text'; eventId: string; value: string }
  | { operation: 'upsert-headline'; slot: string; unit: number; value: string }

export interface ReviewComment {
  id: string
  atMs: number
  text: string
  status: 'open' | 'applied'
  instruction: ReviewInstruction
  createdAt: string
  appliedAt?: string
  buildId?: string
}

export interface ReviewRevision {
  id: string
  commentId: string
  parentBuildId: string
  buildId: string
  recordPath: string
  instruction: ReviewInstruction
  createdAt: string
}

export interface ReviewDocument {
  schemaVersion: 1
  kind: 'clone.review'
  comments: ReviewComment[]
  revisions: ReviewRevision[]
}

export interface ReviewResult {
  record: BuildRecord
  timeline: ResolvedTimeline
  comments: ReviewComment[]
  revisions: ReviewRevision[]
}

export interface CommentInput {
  build: string
  atMs: number
  text: string
  value?: string
  eventId?: string
  slot?: string
  unit?: number
}

const docPath = (build: string) => join(dirname(build), 'review.json')

async function readDoc(build: string): Promise<ReviewDocument> {
  const path = docPath(build)
  if (!existsSync(path)) return { schemaVersion: 1, kind: 'clone.review', comments: [], revisions: [] }
  const doc = JSON.parse(await readFile(path, 'utf8')) as ReviewDocument
  if (doc.kind !== 'clone.review' || !Array.isArray(doc.comments) || !Array.isArray(doc.revisions)) throw new Error('review.json 格式不正确')
  return doc
}

async function writeDoc(build: string, doc: ReviewDocument) {
  await writeFile(docPath(build), JSON.stringify(doc, null, 2), 'utf8')
}

export async function readReview(build: string): Promise<ReviewResult> {
  const record = await readBuildRecord(build)
  if (!record.artifacts.timeline) throw new Error('构建没有目标时间线，不能审阅')
  const timeline = JSON.parse(await readFile(record.artifacts.timeline, 'utf8')) as ResolvedTimeline
  const doc = await readDoc(build)
  return { record, timeline, comments: doc.comments, revisions: doc.revisions }
}

export async function addReviewComment(i: CommentInput): Promise<ReviewComment> {
  const { timeline } = await readReview(i.build)
  const atMs = Math.round(i.atMs)
  if (!(atMs >= 0 && atMs <= timeline.durationMs)) throw new Error('评论时间超出成片范围')
  const text = String(i.text ?? '').trim().slice(0, 1000)
  if (!text) throw new Error('请填写评论内容')
  const value = String(i.value ?? text).trim().slice(0, 200)
  if (!value) throw new Error('请填写修订后的文字')
  let instruction: ReviewInstruction
  if (i.eventId) {
    const event = timeline.events.find((e) => e.id === i.eventId)
    if (!event) throw new Error(`时间线里找不到事件 ${i.eventId}`)
    instruction = { operation: 'set-event-text', eventId: event.id, value }
  } else {
    const unit = timeline.units.find((u) => u.slot === i.slot && u.index === i.unit)
    if (!unit) throw new Error('请指定评论对应的词或事件')
    instruction = { operation: 'upsert-headline', slot: unit.slot, unit: unit.index, value }
  }
  const doc = await readDoc(i.build)
  const comment: ReviewComment = { id: `c-${randomUUID().slice(0, 8)}`, atMs, text, status: 'open', instruction, createdAt: new Date().toISOString() }
  doc.comments.push(comment)
  await writeDoc(i.build, doc)
  return comment
}

function applyInstruction(template: Template, comment: ReviewComment) {
  const instruction = comment.instruction
  if (instruction.operation === 'set-event-text') {
    const event = template.events.find((e) => e.id === instruction.eventId)
    if (!event) throw new Error(`模板里找不到事件 ${instruction.eventId}`)
    event.text = instruction.value
    return
  }
  const id = `review-${comment.id}`
  const existing = template.events.find((e) => e.id === id)
  if (existing) { existing.text = instruction.value; return }
  const event: TemplateEvent = {
    id, system: 'review', track: `review-${instruction.slot}`, kind: 'enter', component: 'headline',
    at: { cue: instruction.slot, word: instruction.unit, edge: 'start', offsetMs: 0 },
    until: { cue: instruction.slot, word: null, edge: 'end', offsetMs: 0 },
    text: instruction.value, style: { position: 'center', sizeTier: 'L', color: '#FFE14D', motion: 'pop' },
    serves: `审阅评论 ${comment.id}：${comment.text}`,
  }
  template.events.push(event)
}

export async function applyReviewRevision(i: { build: string; commentId: string }, ctx: PluginContext, deps: BuildDeps = {}): Promise<BuildResult> {
  const { record, comments } = await readReview(i.build)
  const comment = comments.find((c) => c.id === i.commentId)
  if (!comment) throw new Error(`找不到评论 ${i.commentId}`)
  if (comment.status === 'applied') throw new Error('这条评论已经生成过修订，请在修订后的构建里继续审阅')
  const template = JSON.parse(await readFile(record.snapshots.template, 'utf8')) as Template
  applyInstruction(template, comment)
  const buildId = `review-${comment.id}-${Date.now().toString(36)}`
  const result = await buildClone({ project: record.project, from: i.build, template, buildId }, ctx, deps)
  const doc = await readDoc(i.build)
  const current = doc.comments.find((c) => c.id === comment.id)!
  current.status = 'applied'
  current.appliedAt = new Date().toISOString()
  current.buildId = result.id
  doc.revisions.push({ id: `r-${randomUUID().slice(0, 8)}`, commentId: comment.id, parentBuildId: record.id, buildId: result.id, recordPath: result.recordPath, instruction: comment.instruction, createdAt: current.appliedAt })
  await writeDoc(i.build, doc)
  const derived = await readBuildRecord(result.recordPath)
  derived.revisionOf = { buildId: record.id, commentId: comment.id }
  await writeFile(result.recordPath, JSON.stringify(derived, null, 2), 'utf8')
  return result
}

export const reviewEstimate = () => quoteCalls('clone.review', 'local', 1, '本机审阅、评论与增量重渲，不扣积分；文案或配音变化需另行报价')
