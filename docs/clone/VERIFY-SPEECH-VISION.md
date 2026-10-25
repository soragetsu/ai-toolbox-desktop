# 语音词级时间与 DeepSeek 读图：接口核实（C0 ② ③）

> 状态：C0 研究产物，2026-10-25，分支 `spike/clone-research`，**待用户过目**。
> 网络条件：本沙箱**连不上**火山引擎文档站（`www.volcengine.com` / `docs.volcengine.com` 页面为前端渲染，抓取为空；直连超时）、**连不上** DeepSeek 文档站（`api-docs.deepseek.com` 连接被拒），OpenAI 文档站 403。以下每条都标明来源等级：
> - **【一手】** 官方文档或官方 SDK 源码；
> - **【一手镜像】** 第三方仓库里整份转存的官方文档（内容与官方一致的可能性高，但不是官方站点）；
> - **【二手】** 第三方代码 / 文章 / 搜索摘要。
> **只有【一手】算「已核实」**，其余都写「未能在官方站核实」，需要在能上官方站的机器上、或真机调用一次确认。

---

## 1. 火山录音文件识别·极速版：`utterances[].words`

### 1.1 结论

| 问题 | 结论 | 来源等级 |
| --- | --- | --- |
| 返回体里有没有词级 | 有：`result.utterances[]` 每一句下有 `words[]`，每个词 `{ text, start_time, end_time }`（毫秒，整数），标准版文档还有 `blank_duration`（与上一词之间的空白毫秒）；中文是**逐字**一个 word，**不带标点**（标点只在句级 `text` 里） | 【二手】：SmartSub（`main/service/asr/volcengineUtils.ts`）、TanStack/ai（`packages/ai-byteplus/src/audio/transcription-provider-options.ts`）、搜索摘要转述的标准版文档 |
| 要不要开关 | 要：`request.show_utterances: true`。标准版文档写明「仅当开启 `show_utterances` 时才返回 utterances」；极速版「请求字段与标准版基本相同」 | 【二手】（标准版文档的搜索摘要 + 多个开源实现都显式传 `true`） |
| 置信度 | 句级 / 词级 `confidence` **未见可靠说明**，按可选字段处理 | 未能核实 |
| 说话人 | `request.enable_speaker_info: true` 时句级带说话人标签 | 【二手】（TanStack/ai） |
| 语义顺滑 | `request.enable_ddc`（去口头禅 / 重复）。**取证时应关闭**，否则词与实际发音对不上 | 【二手】（SmartSub 注释、pyvideotrans） |
| 接口 / 资源 ID | 地址 `POST {base}/api/v3/auc/bigmodel/recognize/flash`；旧版控制台资源 `volc.bigasr.auc_turbo`。我们 API Key 路径默认用 `volc.seedasr.sauc.duration`（代码里已有），该资源 ID 是否就是极速版 2.0 的正式 ID **未能在官方站核实**，以账号控制台显示为准 | 【二手】 |

### 1.2 一个值得注意的现状

我们现在的请求体（`plugins/editor/src/speech-client.ts` 两处、`server/src/speech.ts` 一处）**没有传 `show_utterances`**，但 `parseVolcAsr` 只读 `utterances`。如果极速版真像标准版那样「不开就不返回 utterances」，现在的字幕识别应该拿不到段落；剪辑模块已经真机跑过字幕，说明**极速版很可能默认返回 utterances**（或资源默认开）。无论哪种，**显式传 `show_utterances: true` 都无害**，C1 改动里一并加上。

### 1.3 需要怎么改（方案，不改代码）

两处都改（`speech-client.ts` 的 V3 API Key 路径与旧版 AppID 路径、`server/src/speech.ts` 的 `VolcSpeech`），且**两边字段映射保持一致**（文件头已有这条约定）：

1. 请求：`request` 加 `show_utterances: true`；新增可选 `opts.words?: boolean`（取证时 `true`），为 `true` 时同时 `enable_ddc: false`（显式关）。剪辑字幕路径不传 `words`，行为不变。
2. 类型：

   ```ts
   export interface AsrWord { text: string; start: number; end: number; confidence?: number }
   export interface AsrSegment { start: number; end: number; text: string; words?: AsrWord[]; speaker?: string }
   export interface AsrResult { segments: AsrSegment[]; duration: number; wordLevel: 'exact' | 'approx' | 'none' }
   ```

   `words` 挂在段下（不另起平铺数组），保持现有 `segments` 的消费者零改动。
3. 解析 `parseVolcAsr`：每个 utterance 的 `words[]` → `AsrWord`（毫秒 → 秒，过滤空文本 / 非有限数 / `end < start`；`end == start` 时 `end = start + 0.02`）；有任一段带词 → `wordLevel: 'exact'`。
4. 兜底（CLONE-PLAN T2 / R6）：某段没有 `words` → 用段文本按字切分（规则同 SPEC Q2 的分词：汉字逐字、数字串 / 拉丁词整体、标点附着），段时长按**字数权重**线性切给每个字，标 `wordLevel: 'approx'`。这段逻辑放 `plugins/analyze`（取证专用），不放剪辑插件。
5. server `/v1/asr/transcribe`：响应原样带出 `segments[].words` 与 `wordLevel`；计费不变（按时长）。请求体加可选 `words: boolean` 透传。
6. 测试：`speech-client` 与 server 各加一条「带 words 的返回体 → 解析出逐字时间」的离线用例，返回体用**我们自己构造的**样例 JSON（字段名按上表），另加「无 words → approx 插值」用例。

---

## 2. 火山 TTS 大模型：字 / 词级时间戳

### 2.1 结论

| 问题 | 结论 | 来源等级 |
| --- | --- | --- |
| 2.0 音色（`seed-tts-2.0`，我们 API Key 路径在用）能否返回字级时间 | **能**：`req_params.audio_params.enable_subtitle: true`（默认 false）。只支持中、英文；传 SSML、或开启 LaTeX 转读时不返回 | 【一手镜像】：`coderzc/open-xiaoai-bridge` 仓库 `docs/doubao-tts-api.md`（官方 V3 文档整份转存）；【二手】搜索摘要与 `alchaincyf/huashu-design` 的 `scripts/cloud/tts-doubao.mjs` 一致 |
| 1.0 音色 | 另一个参数 `req_params.audio_params.enable_timestamp: true`（**仅 TTS 1.0 支持**），时间戳跟在「句结束」事件里 | 【一手镜像】 |
| 返回结构 | 每句一个字幕对象：`{ text: 原句, words: [{ word, startTime, endTime, confidence }], phonemes: [] }`，**时间单位是秒（小数）**，并且是**相对整次合成会话开头**的绝对位置（第二句的 startTime 接着第一句往后算）。标点附在前一个字上（如 `"日，"`）。2.0 的 `word` 是**原文**（「2019」整体一个），1.0 是 TN 后文本（「二零一九」逐字） | 【一手镜像】；二手实现（huashu-design）注释说 2.0 也是 TN 文本，与镜像文档冲突 → **以真机为准** |
| 在哪个事件里返回 | WebSocket：2.0 是独立的 `TTSSubtitle` 事件，可能多次、且**可能晚于下一句的音频帧**（字幕识别不阻塞合成）。HTTP Chunked：每行一个 JSON，字幕在该行的 `sentence` 字段（`sentence.words[]`）。**SSE（我们在用的 `/api/v3/tts/unidirectional/sse`）里字幕的确切位置未能核实**，推测同为 `data:` 行 JSON 的 `sentence` 字段 | WebSocket：【一手镜像】；Chunked：【二手】（huashu-design 实测代码）；SSE：未能核实 |
| 旧版 V1 HTTP 非流式（`/api/v1/tts`，旧控制台 AppID 路径、server 在用） | 文档写的是返回 `addition.duration`；V1 是否有字级时间（如 `with_frontend` / `frontend_type` 一类参数）**未能核实** | 未能核实 |

### 2.2 推论

- 「字级时间戳」其实是服务端**对合成音频再做一次识别对齐**（文档里有置信度、且「字幕识别完成后才返回」），所以它和「我们自己对 TTS 音频跑一次词级 ASR」本质相同，只是省一次调用、省一次计费。
- 因为是对齐结果，`word` 可能与我们喂进去的字**不完全一一对应**（数字整体 / 逐字、标点附着），仍需要 SPEC Q3 的对齐器把它映射回我们的脚本单元。所以 **C1 的对齐器是刚需**，与用哪家 TTS 无关。

### 2.3 需要怎么改（方案）

1. `TtsSentence` 扩展：`{ text, start, end, words?: { text: string; start: number; end: number; confidence?: number }[] }`；`TtsResult` 加 `wordLevel: 'exact' | 'approx' | 'none'`。
2. `volcApiKeyClient.synthesize`（SSE，2.0）：
   - `audio_params` 加 `enable_subtitle: true`（新增可选 `opts.words`，为真才开，避免影响剪辑配音的延迟）；
   - 解析 `data:` 行时，除 `data`（音频）外，若 JSON 带 `sentence.words` 则收集；兼容字段位于 `j.sentence` 或 `j.data` 为对象两种形态（未核实，宽松解析）；
   - 我们是**逐句分别请求**再拼接（`synthesizeSentences`），所以每次请求内的时间是相对该句开头的：拼接时把每句的词时间**加上该句的累计起点**。
3. 旧版 V1 路径（`/api/v1/tts`，server 用的就是这条）：拿不到字级时 → 对合成出的整段 mp3 跑一次 `transcribe({ words: true })`（这是对真实音频的实测，标 `'exact'`），再用对齐器映射回脚本；ASR 也不可用时按字数插值，标 `approx`。
4. server `/v1/tts/synthesize`：请求加可选 `words: boolean`；响应 `sentences[].words`。若 server 侧仍是 V1，按第 3 条在 server 内做「合成后识别」并**额外按 ASR 时长计费**（报价里写清楚）。
5. 测试：离线构造 SSE 文本（含音频行、字幕行、结束行），断言词时间被正确平移拼接。

---

## 3. OpenAI 兼容 `/audio/transcriptions` 的词级

| 问题 | 结论 | 来源等级 |
| --- | --- | --- |
| 参数 | `timestamp_granularities[]` 可取 `word`、`segment`，可同时传两个；**必须** `response_format=verbose_json` | 【一手】OpenAI 官方 Node SDK `openai/openai-node`，`src/resources/audio/transcriptions.ts`（main，2026-10-24 提交 `d8931e7`） |
| 哪些模型支持 | `verbose_json` 只有 `whisper-1` 支持；`gpt-4o-transcribe` / `gpt-4o-mini-transcribe` **只支持 `json`**（即拿不到时间）；`gpt-4o-transcribe-diarize` 不支持时间粒度 | 【一手】同上 |
| 返回结构 | 顶层 `words: [{ word, start, end }]`（秒），与 `segments` 并列；不按段嵌套 | 【一手】同上（`TranscriptionVerbose.words`、`TranscriptionWord`） |
| 代价 | 段级时间不增加延迟，词级时间**会增加延迟** | 【一手】同上 |
| 兼容服务（Groq、SiliconFlow、自建 whisper 等） | 各家是否实现 `word` 粒度不一，**未逐家核实** | — |

**怎么改**：`speech-client.ts` 与 `server/src/speech.ts` 的 OpenAI 路径在 `opts.words` 为真时再追加一条 `timestamp_granularities[]=word`（保留 `segment`）；`parseOpenAiAsr` 读顶层 `words[]`，按时间区间分配到所属 segment 的 `words`（`start` 落在段内即归该段）；没有 `words` 时走第 1.3 节第 4 条的插值兜底。设置页「剪辑 · 语音」的 ASR 模型若填的是 `gpt-4o-*-transcribe`，取证时提示「该模型不返回时间，拆片请改用 whisper-1」。

---

## 4. DeepSeek 读图

### 4.1 结论（**官方站连不上，以下全部未能在官方站核实**）

| 问题 | 二手来源给出的答案 | 来源与可信度 |
| --- | --- | --- |
| 是否支持图片输入 | 支持。2026-08 以实验模型 `deepseek-v4-flash-vision-exp` 上线；之后并入正式 Flash 模型，现行模型名为 **`deepseek-flash`**（据称指向 V4.1-Flash），旧的 `-exp` 名仍可用、按 Flash 计价。`deepseek-v4-pro` 不支持图片 | DeepSeek 官方 X 账号公告（搜索摘要）、官方站 `news/news260821` 与 `guides/vision` 页的**搜索摘要**（未能打开原页）、codepick.dev 指南。可信度：模型名中等（多源一致，但版本更替快） |
| 是否 OpenAI 兼容 | 是。Chat Completions：`messages[].content` 为数组，图片块 `{ "type": "image_url", "image_url": { "url": "<data URL 或 http(s) 链接>" } }`；另支持 Files API 的 `file_id`；**图片只能放在 `user` 消息里**（放 system / assistant 返回 400）。也支持 Anthropic Messages 兼容接口（`/anthropic`，图片块 `image`）和 Responses 接口（`input_image`） | 同上。可信度：中高（与 OpenAI 格式一致是多源共识） |
| base64 | 支持 `data:image/jpeg;base64,...` | 同上 |
| 单次图片数量 | 最多 600 张 | 二手（codepick、搜索摘要），可信度中 |
| 大小 / 尺寸 | 请求体 ≤ 48 MiB；单图（base64 或 URL）≤ 32 MiB；单边 ≤ 8192 px，**一次请求 ≥ 15 张图时单边 ≤ 4096 px**；外链 ≤ 8192 字符、60 秒内下完；格式 JPEG / PNG / GIF / WebP | 二手，可信度中 |
| 计费 | 图片按 token 计、按 Flash 输入价。**每图 token 上限两种说法冲突**：384（官方 X 公告摘要、多篇文章）vs 1024（codepick 称「缩放到约 1300×1300 像素当量后上限 1024」） | 冲突，**必须真机看 `usage.prompt_tokens`** |
| 单价 | 说法不一：一说输入未命中缓存 $0.15 / 百万 token（闲时，忙时翻倍）、输出 $0.60；另一说 $0.22 / $0.66（闲时）。存在闲时 / 忙时两档 | 冲突，以官方定价页为准 |

### 4.2 对我们的影响

- **拼图比单帧划算得多**：若每图有 token 上限（384 或 1024），一张 3×3 拼图和一张单帧花同样的钱，但信息量是 9 倍——这正是 hypit「印时间的拼图」在成本上的意义。但也意味着服务端会**缩图**：拼图过密会被压糊，格子里的字读不清。C1 的拼图规格（C1-C2-BRIEF §3）按「整图长边 ≤ 1536、格内画面短边 ≥ 240」设计，留余量。
- 粗算：30 秒片子粗读 4 页 + 细读 12 页 + 读字 8 页 ≈ 24 张图，每张 ≤ 1024 token ≈ 2.5 万输入 token，加文本与输出，单条拆片的读图费用在 **0.01 美元量级**（按任一价格口径）。CLONE-PLAN §8「取证 + 读解免费或极低」成立，但仍按 R4 设每日上限。

### 4.3 在 `llmFeatures` 体系里接 `clone.vision`（方案）

现状（已读代码）：

- `packages/agent/src/llm/presets.ts`：`LlmFeature = 'assistant' | 'service' | 'leads' | 'editor'`，`LLM_FEATURES` 决定设置页的板块列表；`resolveLlmSelection` 按「细分 → 统一 → 官方云端」回退。
- `apps/desktop/src/main/llm.ts`：`llmCall(host, feature, req)` 是插件 `ctx.llm(feature, req)` 的实现；**消息 `content` 只能是字符串**（`packages/plugin-sdk` 的 `LlmCallRequest`、`packages/agent` 的 `ChatMessage` 都是 `content: string`）。
- `server/src/routes/proxy.ts` 的 `/v1/llm/chat` 原样转发到 `DEEPSEEK_BASE_URL/chat/completions`；`server/src/billing.ts` 的 `estimateChatTokens` 遇到非字符串 content 会 `JSON.stringify` 后按字符估 token——**base64 图片会被估成几十万 token，预扣金额爆表**。

改法（C2 实施，分三层，全部「只追加」）：

1. **类型**（`packages/plugin-sdk`、`packages/agent`）：
   - `LlmCallRequest.messages[].content: string | LlmContentPart[]`，`LlmContentPart = { type: 'text'; text: string } | { type: 'image'; mime: 'image/jpeg' | 'image/png'; data: string /* base64，不含前缀 */ }`。
   - 新增 `LlmFeature` 成员 `'clone.vision'`（板块 id 带点，`isLlmFeature` / `normalizeFeatureSelections` 都按列表判断，无需改逻辑），`LLM_FEATURES` 追加 `{ id: 'clone.vision', name: '拆片 · 读图', desc: '爆款拆片时看拼图、读画面文字（需支持图片输入的模型）' }`。
   - `LlmFeature` 的默认值：`'clone.vision'` **不跟随统一模型**。统一模型可能是不支持图片的 `deepseek-chat`。`resolveLlmSelection` 对 `clone.vision` 的回退改为「细分 → 官方云端读图模型」，并在 `CLOUD_*` 旁新增 `CLOUD_VISION_MODEL = 'deepseek-flash'`（真机确认后定）。
2. **各协议适配器**（`packages/agent/src/llm/{openai,anthropic,gemini,cloud}.ts`）：把 `LlmContentPart[]` 转成各家格式——OpenAI 兼容：`image_url` + data URL；Anthropic：`{ type: 'image', source: { type: 'base64', media_type, data } }`；Gemini：`inlineData`。纯字符串 content 走原路径，零回归。`llmCall` 去 `<think>` 等后处理不变。
3. **server 中转**（`server/src/routes/proxy.ts` 不动路由，`billing.ts` 改估算）：
   - `estimateChatTokens` 对数组 content：文本块按现有规则估；图片块**按固定值**估（先取 1024 / 张，真机确认后改常量），不再 `stringify` base64。
   - 请求体上限：base64 拼图单张约 200–400 KB，一次请求 ≤ 6 张，`/v1/llm/chat` 需单独设 `bodyLimit` 约 8 MB（现在走 `app.ts` 的全局 2 MB）。
   - 结算仍按上游 `usage.total_tokens` 多退少补，图片 token 自然计入。
   - 官方云端用的模型名由桌面端在请求体 `model` 里带 `deepseek-flash`；server 不改模型白名单的话无需动（当前是原样转发）。
4. **设置页**（`components/ModelSettings.tsx`）：板块列表自动多一行「拆片 · 读图」；该行下拉旁加一句提示「需选支持图片输入的模型，如 DeepSeek deepseek-flash、通义 qwen-vl 系列、GPT-4o 系列」。`LLM_PRESETS` 的 DeepSeek 模板 `models` 追加 `deepseek-flash`（只追加）。
5. **`lib/mock.ts`**：`ctx.llm('clone.vision')` 的预览分支返回一段固定的结构化 JSON，保证浏览器预览不白屏。
6. **测试**：适配器三种协议的图片块转换单测；`estimateChatTokens` 对带图请求的估算单测（断言不随 base64 长度线性增长）。

### 4.4 需要真机确认的清单（C2 开工第一件事）

1. `deepseek-flash` 是否为当前读图模型名；`deepseek-chat` 带图是否报错。
2. 一张 1536×1536 拼图的 `usage.prompt_tokens`（判定 384 / 1024 哪个对）。
3. 一次请求放 6 张拼图是否正常；单边 4096 限制何时触发。
4. 官方定价页的图片计价与闲时 / 忙时时段。

---

### 4.5 C2 补充核实（2026-10-25，`feat/clone-read`）

官方文档这次能打开（<https://api-docs.deepseek.com/guides/vision/>、价格页），§4.1 的结论更新为：

- 模型名：`deepseek-flash` 支持读图；旧名 `deepseek-v4-flash-vision-exp` 仍可用。官方云端「拆片 · 读图」默认用 `deepseek-flash`（`CLOUD_VISION_MODEL`）。
- 每张图最多按 **1024 token** 计（约 1300×1300 像素当量），server 预扣按每图 1024 估（`IMAGE_TOKENS`）。
- 图片只能放在 **user** 消息里（适配器只对 user 消息转图片块）。
- 上限：请求体 48 MiB、单图 32 MiB、≤ 600 张；≥ 15 张时单边 ≤ 4096。`detail` 可选 low / high / original / auto（我们不传，用默认）。
- 价格（flash）：输入未命中 $0.15 / M（闲时）、$0.3 / M（忙时）；输出 $0.6 / $1.2；忙时为工作日 UTC 01–04、06–10。
- flash 默认开思考模式（耗时会长一些，C2 没有关）。

仍需真机确认：`deepseek-chat` 带图是报错还是忽略图片；真实 `usage.prompt_tokens` 与 1024 / 图 的偏差；思考模式下一次读片（full 约 7 次带图调用）的总耗时；server 读图请求体 8 MB 上限是否够（拼图 jpg 一张约 100–300 KB，单次 ≤ 6 张）。

## 5. 未能核实项汇总

| # | 项 | 当前取值 | 怎么确认 |
| --- | --- | --- | --- |
| U1 | 极速版 `show_utterances` 是否必须、默认值 | 显式传 `true` | 真机调一次，对比传 / 不传 |
| U2 | 极速版词级 `confidence` 是否存在 | 按可选处理 | 同上 |
| U3 | `volc.seedasr.sauc.duration` 是否为极速版 2.0 的正式资源 ID | 沿用现有代码 | 控制台 |
| U4 | SSE 接口里字幕所在字段 | 宽松解析 `sentence.words` | 真机抓一次 SSE 原文 |
| U5 | 2.0 字幕的 `word` 是原文还是 TN 文本 | 两种都兼容（对齐器处理） | 真机 |
| U6 | V1 HTTP（server 在用）能否拿字级时间 | 按不能处理，走 ASR 回测 | 官方 V1 文档 |
| U7 | DeepSeek 读图模型名、每图 token、价格、数量 / 尺寸上限 | 见 §4.1 | 官方站 / 真机 |
| U8 | OpenAI 兼容第三方（SiliconFlow 等）是否支持 `word` 粒度 | 不保证 | 逐家试 |

## 来源

- 火山 V3 TTS 文档转存：<https://github.com/coderzc/open-xiaoai-bridge/blob/main/docs/doubao-tts-api.md>
- 火山极速版官方页（未能打开）：<https://www.volcengine.com/docs/6561/1631584>；SSE 单向流式：<https://docs.volcengine.com/docs/6561/1598757?lang=zh>（未能打开）
- 开源实现：SmartSub `main/service/asr/volcengineUtils.ts`；TanStack/ai `packages/ai-byteplus/src/audio/transcription-provider-options.ts`；pyvideotrans `videotrans/recognition/_zijierecognmodel.py`；huashu-design `scripts/cloud/tts-doubao.mjs`
- OpenAI 官方 SDK：<https://github.com/openai/openai-node/blob/main/src/resources/audio/transcriptions.ts>
- DeepSeek（均未能打开原页）：<https://api-docs.deepseek.com/guides/vision/>、<https://api-docs.deepseek.com/news/news260821/>、官方 X 公告 <https://x.com/deepseek_ai/status/2090730039973392531>；第三方：<https://codepick.dev/en/guides/deepseek-v4-flash-vision-guide/>、<https://ofox.ai/blog/deepseek-v4-flash-vision-exp-image-tokens-2026/>
