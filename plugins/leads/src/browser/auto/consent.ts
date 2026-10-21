import { DEFAULT_LIMITS, HARD_LIMITS } from './limits'

/**
 * 托管模式风险确认。文案只在这里维护（待负责人 / 法务过目）；改动措辞时升级版本号，用户需重新确认。
 */
export const CONSENT_VERSION = '2026-10-22.1'

export const CONSENT_TITLE = '开启浏览器托管前，请先了解以下风险'

export const CONSENT_ITEMS: string[] = [
  '浏览器托管不是抖音官方接口，而是在你本机的内置浏览器里代替你操作。平台可能因此限流、限制评论或私信，甚至封禁账号，相关风险由账号持有人自行承担。',
  '抖音网页改版期间，自动识别、填入或发送可能暂时失效，我们会尽快更新识别规则。',
  '评论和私信里不要留微信号、手机号等联系方式，也不要反复发相同或相似的内容；含联系方式的内容不能确认发送，相似度过高的会标红提醒。',
  `建议每天评论不超过 ${DEFAULT_LIMITS.comment} 条、私信不超过 ${DEFAULT_LIMITS.dm} 条（私信只发给与你互动过的人）；可以调高，但最多评论 ${HARD_LIMITS.comment} 条、私信 ${HARD_LIMITS.dm} 条。数量越多，被限流或封号的风险越高。`,
  '每条内容都要你确认后才会发出；出现验证码、连续发送失败、达到上限或窗口关闭时，托管会自动暂停。',
]

export const CONSENT_CHECKBOX = '我已了解上述风险，并自行承担使用托管模式的后果'

export interface ConsentRecord { version: string; at: number }

export const consentText = () => ({ version: CONSENT_VERSION, title: CONSENT_TITLE, items: CONSENT_ITEMS, checkbox: CONSENT_CHECKBOX })

export const hasConsent = (r: ConsentRecord | undefined): r is ConsentRecord => !!r && r.version === CONSENT_VERSION

export function assertConsent(r: ConsentRecord | undefined) {
  if (!hasConsent(r)) throw new Error('请先阅读并确认浏览器托管的风险说明')
}
