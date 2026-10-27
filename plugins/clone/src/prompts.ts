import { EVENT_KINDS, FRAMINGS, HOOK_MECHANISMS, SYSTEM_KINDS, TEXT_ROLES, formatsForPrompt } from './formats'

/**
 * 读片提示词（C1-C2-BRIEF §4.4 骨架，我们自己写）。改动提示词 / 词表 / Schema 时把版本号加一：它进缓存键，旧结果自动失效。
 */
export const PROMPT_VERSION = 'clone-read/2'

export const SYSTEM_PROMPT = [
  '你是短视频拆片师，为一位要「照着爆款做自己的片子」的老板工作。',
  '你只能根据给你的证据下结论：拼图（每格下方印着格号、源时间、此刻说的字）、逐字转写（每个字有 id 和时间）、指标。',
  '规则：',
  '1. 每条结论都要写证据 id（拼图页 id#格号，如 p-overview-01#3；帧文件名，如 evidence/t012.340.jpg；词 id，如 w12）。没有证据的不要写。',
  '2. 时间以证据上印的源时间为准（单位：秒），不要自己估算。',
  '3. 区分「看到 / 听到的事实」和「你的解读」，解读放在 serves / why / role 字段。',
  '4. 看不清、说不准的，放进 openQuestions，写清是哪个时刻、哪里不确定。',
  '5. 只输出符合要求的 JSON 对象，不要输出其他文字，不要用 Markdown。',
].join('\n')

export const r1Prompt = (n: number) => [
  `这是整条视频的概览拼图（共 ${n} 页）和逐字转写。请回答：`,
  '- format：它属于哪种格式（从格式列表选一个 id；都不像就写 custom，并在 def 里用一句话定义），给置信度 0–1 和理由；',
  '- thesis：一句话，观众为什么会看完；',
  `- hook：开头 3 秒用了什么手法让人停下（mechanism 从手法词表选，可多选，也可补充自己的说法），words 写起止两个字 id，visual 写画面上发生了什么，evidence 写格号；`,
  '- arc：整条片分几个阶段，每段 phase（阶段名）、start / end（秒）、words（起止字 id，无口播可省略）、detail（这段值不值得放大细看）、why（为什么）；',
  `- systems：片中有哪些持续存在的「系统」，id 用 sys-英文短名，kind 优先从 ${SYSTEM_KINDS.join(' / ')} 选（榜单用 ranking，转场用 transition，数据图表用 chart，小动效 / 装饰动画用 motion，片内界面用 overlay-ui；词表里真没有才写自己的词），role 写它负责什么，behavior 写它怎么表现；`,
  '- textMoments：画面上出现大字 / 花字 / 贴纸的时刻（秒），供下一轮逐格读字；',
  '- pacingNote：一句话说节奏特点；',
  '- openQuestions：拿不准的地方。',
].join('\n')

export const R1_SHAPE = `{"format":{"id":"listicle","confidence":0.8,"why":"…"},"thesis":"…","hook":{"mechanism":["否定式断言"],"words":["w1","w9"],"visual":"…","evidence":["p-overview-01#1"]},"arc":[{"phase":"反常识开场","start":0,"end":3.2,"words":["w1","w14"],"detail":true,"why":"…"}],"systems":[{"id":"sys-caption","kind":"caption","role":"念白同步","behavior":"…","evidence":["p-overview-01#2"]}],"textMoments":[0.4,5.1],"pacingNote":"…","openQuestions":[{"q":"…","at":9.1,"evidence":["p-overview-02#4"]}]}`

export const r2Prompt = (phase: string, start: string, end: string) => [
  `这是「${phase}」这一段（${start}–${end}）的细拼图和这段的逐字转写。`,
  `请列出这段里每个系统的每一次变化（events）：system 写系统 id（可用已知系统，也可新起 sys-英文短名），kind 从 ${EVENT_KINDS.join(' / ')} 选，at / until 写源时间（秒），word 写它落在哪个字上（字 id，无口播时为 null），edge 写落在该字的 start 还是 end，serves 写它在为哪句话 / 哪个意思服务，detail 写画面位置、大小（S/M/L/XL）、颜色、怎么动、上面的文字，evidence 写格号。`,
  `同时给这段涉及的每个镜头（shots，用镜头 id）标：framing（${FRAMINGS.join(' / ')}，即特写 / 近景 / 中景 / 全景 / 其他）、face（有没有人脸）、subjectPos（人物在画面哪侧）。`,
].join('\n')

export const R2_SHAPE = `{"events":[{"system":"sys-caption","kind":"enter","at":0.4,"until":1.9,"word":"w1","edge":"start","serves":"首句就否定，制造停留","detail":{"position":"中下","sizeTier":"L","color":"#FFE14D","motion":"pop","text":"三种人千万别做短视频"},"evidence":["p-t1-01#2"]}],"shots":[{"id":"s1","framing":"medium-close","face":true,"subjectPos":"center"}],"openQuestions":[]}`

export const R3_PROMPT = [
  '逐格读出画面上的文字（不包括视频平台自己的按钮和界面水印）。每条给：text（原文）、role（caption 念白字幕 / headline 独立大字 / sticker 贴纸 / ui 片内界面）、at / until（源时间，秒）、box（相对画面的 x,y,w,h，0–1）、style（sizeTier S/M/L/XL、color、stroke 是否描边）、evidence（格号）。',
  '读不清的字用「□」代替，不要猜。同一条文字在相邻格里持续出现只写一条，用 at / until 表示持续时间。',
].join('\n')

export const R3_SHAPE = `{"texts":[{"text":"三种人千万别做短视频","role":"headline","at":0.4,"until":1.9,"box":[0.08,0.62,0.84,0.12],"style":{"sizeTier":"L","color":"#FFE14D","stroke":true},"evidence":["p-read-01#2"]}],"openQuestions":[]}`

export const R4_PROMPT = [
  '下面是之前得出的结论，每条附有它引用的证据（图在后面，按页 id 标注）。逐条检查：证据里确实能看到 / 听到这件事吗？时间和字对得上吗？',
  '对每条输出 verdict：keep（对）、fix（大体对但细节要改，在 fix 里给出改后的 text / serves / behavior / at / until）或 drop（证据不支持），并写一句 reason。没有列出的条目不要编。',
].join('\n')

export const R4_SHAPE = `{"verdicts":[{"id":"c1","verdict":"keep","reason":"第 2 格可见黄色大字，时间吻合"},{"id":"c2","verdict":"fix","reason":"实际在 1.2 秒出现","fix":{"at":1.2}},{"id":"c3","verdict":"drop","reason":"证据格里没有贴纸"}]}`

export const R5_PROMPT = [
  '老板要用自己的产品 / 人物重做这条片。根据前面的分析，列出：',
  '- transferable：必须保留的关系（例：每念到一个名词就翻一张卡，停留越来越短）；',
  '- notTransferable：必须重做的部分（例：原作者的个人经历梗，要换成老板产品的真实卖点）；',
  '- payoff：揭晓点在哪几个字上（words 写起止字 id），用的什么手法（mechanism）；没有就写 null；',
  '- cta：结尾号召的原话（text）和起止字 id（words）；没有就写 null。',
  '不要编造老板产品的任何事实。',
].join('\n')

export const R5_SHAPE = `{"transferable":["…"],"notTransferable":["…"],"payoff":{"mechanism":"反转排名","words":["w120","w131"]},"cta":{"text":"关注我…","words":["w140","w152"]}}`

export const vocabForPrompt = () => [
  '格式列表：', formatsForPrompt(),
  `开场手法词表：${HOOK_MECHANISMS.join('、')}`,
  `系统种类：${SYSTEM_KINDS.join(' / ')}；事件种类：${EVENT_KINDS.join(' / ')}；画面文字角色：${TEXT_ROLES.join(' / ')}`,
].join('\n')

export const shapeHint = (shape: string) => `只输出一个 JSON 对象，字段与下面示例一致（示例里的值只是格式示意，不是答案）：\n${shape}`

export const retryPrompt = (errors: string[]) => `上次的输出不符合要求：\n${errors.slice(0, 10).map((e) => `- ${e}`).join('\n')}\n请修正后重新输出完整的 JSON 对象，不要输出其他文字。`
