import { defineTool, type ToolDefinition } from '@toolbox/plugin-sdk'
import type { LeadStore } from '../store'
import { getBrowserHost } from './host'
import { scoreVideo } from './relevance'
import { draftText } from './draft'
import { getMerchantProfile, recordFailure, recordFilled, saveMerchantProfile, today } from './daily'
import { ingestInbox } from './inbox'
import type { DraftInput, DraftTarget, MerchantProfile } from './types'

export function assistTools(store: () => LeadStore): ToolDefinition[] {
  return [
    defineTool<{ url?: string }, { ok: true }>({
      name: 'leads.browser.open', description: '打开内置抖音浏览器，由用户扫码登录并手动浏览',
      parameters: { type: 'object', properties: { url: { type: 'string' } } },
      async run(input) { await getBrowserHost().open(input.url); return { ok: true } },
    }),
    defineTool<Record<string, never>, { ok: true }>({
      name: 'leads.browser.close', description: '关闭内置抖音浏览器',
      parameters: { type: 'object', properties: {} },
      async run() { await getBrowserHost().close(); return { ok: true } },
    }),
    defineTool<Record<string, never>, { snapshot: Awaited<ReturnType<ReturnType<typeof getBrowserHost>['extract']>> }>({
      name: 'leads.browser.extract', description: '提取内置抖音浏览器当前页面已渲染的视频、评论和互动通知',
      parameters: { type: 'object', properties: {} },
      async run() { return { snapshot: await getBrowserHost().extract() } },
    }),
    defineTool<{ profile?: MerchantProfile }, { profile: MerchantProfile }>({
      name: 'leads.browser.profile', description: '读取或保存浏览器获客使用的行业、关键词和城市',
      parameters: { type: 'object', properties: { profile: { type: 'object' } } },
      async run(input) { return { profile: input.profile ? await saveMerchantProfile(input.profile) : getMerchantProfile() } },
    }),
    defineTool<{ video: DraftInput['video']; profile?: MerchantProfile }, { result: Awaited<ReturnType<typeof scoreVideo>> }>({
      name: 'leads.browser.score', description: '评估当前抖音视频与商户画像的相关度及是否同城',
      parameters: { type: 'object', properties: { video: { type: 'object' }, profile: { type: 'object' } }, required: ['video'] },
      async run(input, ctx) {
        if (!input.video) throw new Error('当前页面没有识别到视频')
        return { result: await scoreVideo(input.video, input.profile ?? getMerchantProfile(), ctx) }
      },
    }),
    defineTool<DraftInput, { draft: string }>({
      name: 'leads.browser.draft', description: '为当前视频、评论或已互动用户起草内容，只返回草稿，不发送',
      parameters: { type: 'object', properties: { target: { type: 'object' }, profile: { type: 'object' }, video: { type: 'object' }, comment: { type: 'object' }, inbox: { type: 'object' } }, required: ['target'] },
      async run(input, ctx) { return { draft: await draftText({ ...input, profile: input.profile ?? getMerchantProfile() }, ctx) } },
    }),
    defineTool<{ target: DraftTarget; text: string }, { result: Awaited<ReturnType<ReturnType<typeof getBrowserHost>['fill']>>; stats: ReturnType<typeof today> }>({
      name: 'leads.browser.fill', description: '把已确认的草稿填入抖音输入框，但绝不点击发送',
      parameters: { type: 'object', properties: { target: { type: 'object' }, text: { type: 'string' } }, required: ['target', 'text'] },
      async run(input) {
        const text = input.text.trim()
        if (!text) throw new Error('填入内容不能为空')
        const result = await getBrowserHost().fill(input.target, text)
        if (result.ok) await recordFilled(input.target.kind)
        else await recordFailure()
        return { result, stats: today() }
      },
    }),
    defineTool<Record<string, never>, Awaited<ReturnType<typeof ingestInbox>>>({
      name: 'leads.browser.inbox', description: '把当前消息或通知页里已互动的用户写入线索看板',
      parameters: { type: 'object', properties: {} },
      async run(_input, ctx) { return ingestInbox(store(), await getBrowserHost().extract(), ctx) },
    }),
    defineTool<Record<string, never>, { file: string }>({
      name: 'leads.browser.diagnose', description: '导出当前抖音页面的结构骨架到本机下载目录，用于校准识别规则',
      parameters: { type: 'object', properties: {} },
      async run() { return getBrowserHost().diagnose() },
    }),
    defineTool<Record<string, never>, { stats: ReturnType<typeof today>; profile: MerchantProfile }>({
      name: 'leads.browser.stats', description: '读取浏览器获客今日填入、发送、失败次数和商户画像',
      parameters: { type: 'object', properties: {} },
      async run() { return { stats: today(), profile: getMerchantProfile() } },
    }),
  ]
}