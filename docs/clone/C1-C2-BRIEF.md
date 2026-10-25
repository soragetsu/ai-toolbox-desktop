# C1 / C2 实现输入（拆片模块）

> 状态：C0 研究产物，2026-10-25，分支 `spike/clone-research`，**待用户过目**。
> 读者：C1（`feat/analyze-v2`，L0 取证增强）与 C2（`feat/clone-read`，L1 多轮读解 + 拆片报告）的实现代理。
> 依据：[CLONE-PLAN.md](../CLONE-PLAN.md) §4.1 §4.2 §11、[SPEC-HYPIT-BEHAVIOR.md](SPEC-HYPIT-BEHAVIOR.md)（洁净室规格，**不要去读 hypit 源码**）、[VERIFY-SPEECH-VISION.md](VERIFY-SPEECH-VISION.md)。
> 用户已定：评测集**不做**（用户拉分支实测）；视频内字体用**得意黑**（Smiley Sans，OFL 1.1）；**支持抖音链接取片**（走审批、只做本机分析）。
> 交付目标（CLONE-PLAN P5）：C1 + C2 合起来 = 「丢一个抖音链接或本机视频 → 免费出拆片报告」。

---

## 0. 研究期发现对 C1 / C2 范围的影响

| # | 发现 | 影响 |
| --- | --- | --- |
| F1 | 火山极速版返回体本来就有逐字 `words`（需 `show_utterances`），只是我们没解析 | C1 词级时间 = **改解析 + 加一个请求字段**，不换服务；工作量小 |
| F2 | 火山 TTS 2.0 有字级时间（`enable_subtitle`），但本质是服务端对齐结果，字与脚本不一定一一对应 | C1 要做一个**通用对齐器**（脚本字串 ↔ ASR 词），C5 配音直接复用 |
| F3 | hypit 没有 reflow，目标时间来自目标配音对齐 | C2 的 `timeline.json` 只记**源片时间作证据** + 「服务哪句话的哪个意思」；不要试图产出可直接搬到目标片的时间 |
| F4 | DeepSeek 读图按图计 token，每图有上限，服务端会缩图 | 拼图每页 ≤ 9 格、整图长边 ≤ 1536；格子里要能读清花字 |
| F5 | `ctx.llm` 只收字符串 content；server 估 token 会把 base64 当文本 | C2 必须先改 `LlmCallRequest` 支持图片块 + 改 `estimateChatTokens`（跨 `packages/agent`、`plugin-sdk`、`server/src/billing.ts`，PR 里说明） |
| F6 | 抖音窗口的网络识别已经能拿到 `aweme/detail` 响应 | `analyze.fetchRef` 可以复用 `douyin-capture`，不引 yt-dlp |
| F7 | DeepSeek 读图模型名 / 价格未能在官方站核实 | C2 开工第一步真机确认（VERIFY §4.4），`clone.vision` 不跟随统一模型 |

---

## 1. C1 `feat/analyze-v2`：实现清单

范围：`plugins/analyze`（主）、`plugins/editor/src/speech-client.ts` 与 `server/src/speech.ts` 的 ASR 词级（**改了剪辑插件和 server，PR 里写明**，跑 `plugin-editor test` 与 `server test`）、`apps/desktop/src/main/douyin-browser.ts` / `douyin-capture.ts` 的取片接口（追加，不改已有行为）。

### 1.1 词级时间（VERIFY §1.3、§3）

- [ ] `AsrResult` 加 `segments[].words?`、`wordLevel`；`transcribe(…, { words: true })` 时火山传 `show_utterances: true` + `enable_ddc: false`，OpenAI 兼容追加 `timestamp_granularities[]=word`。
- [ ] `parseVolcAsr` / `parseOpenAiAsr` 解析词；两份实现（桌面 / server）字段映射一致。
- [ ] `plugins/analyze/src/words.ts`（新）：
  - `lexicalUnits(text)`：分词规则见 SPEC Q2（汉字逐字、数字串整体、拉丁词整体、标点附着前词 / 开引号附着后词）。
  - `interpolateWords(segment)`：段无词时按字数权重切时长，`approx: true`。
  - `alignUnits(scriptUnits, asrWords)`：SPEC Q3 的对齐器（规范化 → 快速路径 → 有界 DP k≤4 → 字符级二次对齐 → 字数加权补洞），**代价常数我们自定并写进单测**。C1 用它把「ASR 带标点的段文本」切出的显示单元对到逐字时间上（因为火山 `words` 不带标点，字幕要带标点）。
- [ ] `structure.json` 写 `speech.words`、`speech.wordLevel`（见 §2）。

### 1.2 画面证据

- [ ] `media.ts` 加 `diffScores(path, { fps: 10 })`：缩到 32×32 RGB 的 rawvideo 管道，算相邻帧平均绝对差 / 255，输出**全部**采样点分数（不只是超阈值的）；`structure.json` 存为 `visual.diff`（`{ fps, scores: number[] }`，3 位小数）。现有 `scene` 切点保留，作为 `shots`（给人看的合并视图）。
- [ ] `shots[].candidates`：并入 diff 峰值（≥ 0.08 且为局部极大）作为「值得看一眼」的候选，宁多勿漏（CLONE-PLAN §4.1 召回 > 95%）。
- [ ] 音频节奏（T6）：`ebur128` 每 100 ms 的短时响度 → `audio.loudness`；`silencedetect=n=-35dB:d=0.25` → `audio.silences`；起音点近似 = 响度一阶差分峰值 → `audio.onsets`。BGM 有无：口播区间外的平均响度 > −40 LUFS 记 `audio.music.present = true`（粗判，标 `approx`）。

### 1.3 新工具（命名沿用 `插件.动作`）

| 工具 | 输入 | 输出 | 审批 |
| --- | --- | --- | --- |
| `analyze.tiles` | `{ taskId, start?, end?, every?, frames?, around?, occurrence?, padding?, columns?, rows?, cell? }`（`around` 需要该任务已有词级转写） | `{ pages: [{ path, start, end, samples: [{ atMs, words: [...] }] }] }` | 否（本机） |
| `analyze.frames` | `{ taskId, at: number[] }` 或 `{ every, start, end }` | 单帧 jpg，文件名 `t012.340.jpg`，右下角烧时间码 | 否 |
| `analyze.cut` | `{ taskId, start, end, labelTime? }` | mp4 片段，可烧时间码 | 否 |
| `analyze.fetchRef` | `{ url }`（抖音分享链接 / 短链 / 视频页） | `{ path, awemeId, title, author, durationMs }` | **是**（对外请求；R2） |

- `around` 规则（SPEC 附 A）：去标点 / 空白 / 大小写后，在逐字序列里找连续拼接恰好相等的位置；多处匹配且没给 `occurrence` → 报错并列出每处时间；`padding` 默认 0.3 秒。
- 不传 `every` / `frames` 时：按时长自动取 4–9 格，取各子区间中点（与 SPEC 附 A 同思路）。
- 产物都放 `ctx.dataDir/assets/<taskId>/evidence/`，文件名带时间，便于读片时引用（证据 id = 相对路径）。

### 1.4 `analyze.fetchRef`（抖音取片）

- 只在**用户自己的抖音窗口登录态**下工作：主进程打开（或复用）抖音窗口导航到视频页 → `douyin-capture` 已识别的 `detail` 响应里取 `aweme_detail.video` 的播放地址列表（优先无水印、最高码率中 ≤ 1080p 的一条）→ 用**同一 session** 下载到 `dataDir/refs/<awemeId>.mp4`。
- 新增主进程函数 `fetchDouyinVideo(url): Promise<{ path, … }>`，经 `BrowserHost` 暴露给插件（只追加接口）；不发额外请求、不改请求头以外的东西；下载大小上限 300 MB、时长上限 30 分钟（与 `MAX_DURATION_SECONDS` 一致）。
- `requiresApproval: () => true`，审批文案：「将用你的抖音登录态打开该视频并保存到本机，仅用于本机拆片，不上传、不二次分发」。
- 失败分类：未登录 / 视频不可见（私密、已删）/ 拿不到播放地址（页面结构变化，提示用户手动下载后给本机路径）。
- `analyze.video` 继续**拒绝 http 链接**（现有行为），由导演先调 `fetchRef` 再调 `video`。
- 不做批量、不做搜索结果批量下载；**评测集不做，不收集任何视频**。

### 1.5 测试要点（离线，`pnpm --filter @toolbox/plugin-analyze test`）

- 分词：`"3种人千万别做短视频！"`、`"iPhone 16 Pro只要¥5,999"`、`"「真的」吗？"` 的单元与标点附着。
- 对齐器：完全一致走快速路径；ASR 漏一个字（插值补洞、单调）；多一个字；品牌名拆成两词（合并组）；所有 Token ≥ 1 帧、不越段界。
- 插值：段无词 → 逐字时间覆盖整段、按字数权重。
- 解析：自造的火山 / OpenAI 返回体（含 `words`、不含 `words` 两种）。
- `diffScores`：用 `test/sample.ts` 已有的合成视频（色块切换）断言在切换处出现峰值。
- `around`：多处匹配报错信息含各处时间；`occurrence` 越界报错。
- 拼图：输出尺寸符合 §3；标签区高度固定；同一输入跑两次 md5 一致（确定性）。
- `fetchRef`：用假 `BrowserHost`（返回固定 detail JSON + 本地 http 文件）测选码率与落盘；真实抖音只在用户实测时跑。
- 回归：#68 的 `analyze.test.ts`、`office-e2e.test.ts` 全过；`structure.json` v1 消费者（导演提示）不报错。

---

## 2. 数据契约（字段定稿草案）

全部毫秒整数、坐标为相对画面的 0–1 比例。`id` 稳定可引用（证据 id）。

### 2.1 `structure.json` v2（C1 产出，L0 证据，**机器写、不含判断**）

向后兼容 v1：v1 已有字段全部保留、含义不变；新增字段都可缺省。

```jsonc
{
  "schemaVersion": 2,
  "tool": "analyze.video",
  "createdAt": "2026-10-26T08:00:00.000Z",
  "source": {                               // v1 原样 + 来源
    "path": "…/refs/7300000000000000000.mp4",
    "durationMs": 26480, "width": 1080, "height": 1920, "fps": 30, "hasAudio": true, "aspect": "9:16",
    "origin": { "kind": "douyin", "awemeId": "7300000000000000000", "title": "…", "author": "…" }  // 或 { "kind": "file" }
  },
  "shots": [                                // v1 原样（给人看的合并视图）+ candidates
    { "id": "s1", "startMs": 0, "endMs": 2140, "changeScore": 0, "frame": "frames/f001.jpg", "speech": "…",
      "candidates": [ { "atMs": 1520, "score": 0.11 } ] }
  ],
  "visual": {
    "diff": { "fps": 10, "scores": [0.012, 0.009, 0.31 /* … */] }   // 全量，不截断
  },
  "speech": {
    "status": "ok", "language": "zh",
    "segments": [ { "id": "u1", "startMs": 320, "endMs": 3980, "text": "三种人千万别做短视频！", "speaker": "1" } ],
    "words": [                              // 显示单元（带标点），已对齐到逐字时间
      { "id": "w1", "seg": "u1", "text": "三", "startMs": 320, "endMs": 470 },
      { "id": "w6", "seg": "u1", "text": "做", "startMs": 1210, "endMs": 1330, "approx": true }
    ],
    "wordLevel": "exact",                   // exact | approx | none（v1 的 false ≙ none）
    "note": "…"
  },
  "audio": {
    "loudness": { "stepMs": 100, "lufs": [-23.1, -22.8 /* … */] },
    "silences": [ { "startMs": 3980, "endMs": 4310 } ],
    "onsets": [ 4320, 6110 ],
    "music": { "present": true, "approx": true }
  },
  "subtitles": [ /* v1 原样 */ ],
  "transcript": "…",                        // v1 原样
  "timeline": [ /* v1 原样 */ ],
  "metrics": { /* v1 原样 */ },
  "evidence": {
    "frames": ["frames/f001.jpg"],
    "grids": ["frames/grid_01.jpg"],        // v1 关键帧拼图（保留）
    "pages": [                              // v2：按时间印词的拼图（§3），粗读默认生成
      { "id": "p-overview-01", "path": "evidence/overview-01.jpg", "startMs": 0, "endMs": 9000,
        "samples": [ { "atMs": 500, "wordIds": ["w1"] } ] }
    ],
    "srt": "subtitles.srt"
  },
  "warnings": []
}
```

### 2.2 `analysis.json`（C2 产出，整片为什么有效，**不含秒**，只引用证据 id）

```jsonc
{
  "schemaVersion": 1,
  "structure": "structure.json",
  "format": { "id": "listicle", "confidence": 0.8, "why": "…" },   // 格式库 id，见 §4.3
  "thesis": "一句话：这条片靠什么让人看完",
  "hook": {
    "mechanism": ["否定式断言", "具体数字"],                       // 从受控词表选，可补自由文本
    "words": ["w1", "w9"],                                          // 起止词 id
    "visual": "开场 0.4 秒内出现黄色大字，人物正对镜头",
    "evidence": ["p-overview-01#1", "frames/t000.400.jpg"]
  },
  "systems": [                                                      // 跨镜头存在的「系统」
    { "id": "sys-caption", "kind": "caption", "role": "念白同步",
      "behavior": "逐字出现，关键词换黄色并放大", "evidence": ["p-s2-01#3"] },
    { "id": "sys-board", "kind": "graphic", "role": "累积证据",
      "behavior": "每念到一个名词翻一张卡，停留越来越短", "evidence": ["p-s3-02"] }
  ],
  "arc": [ { "phase": "反常识开场", "words": ["w1", "w14"] }, { "phase": "逐条论证", "words": ["w15", "w88"] } ],
  "payoff": { "mechanism": "反转排名", "words": ["w120", "w131"] },
  "cta": { "text": "关注我…", "words": ["w140", "w152"] },
  "pacing": { "avgShotMs": 1800, "cutsInHook": 2, "charsPerSecond": 5.4, "note": "后半段节奏明显加快" },
  "transferable": ["否定式钩子", "逐条累积 + 停留递减", "反转收口"],
  "notTransferable": ["原作者的个人经历梗——换成老板产品的真实卖点"],
  "openQuestions": [ { "q": "第二个论点前为何有 0.3 秒黑场", "atMs": 9120, "evidence": ["frames/t009.120.jpg"] } ],
  "checks": { "passed": 14, "dropped": 2, "downgraded": 1 }         // 核对轮统计
}
```

### 2.3 `timeline.json`（C2 产出，按源时间分段的实现记录）

```jsonc
{
  "schemaVersion": 1,
  "sections": [
    {
      "id": "t1", "startMs": 0, "endMs": 6067, "phase": "反常识开场",
      "words": ["w1", "w22"],
      "events": [
        {
          "id": "e1",
          "system": "sys-caption",                 // 引用 analysis.systems[].id
          "kind": "enter",                         // enter | change | hold | exit
          "atMs": 400, "untilMs": 1900,            // 源片时间：只作证据
          "anchor": { "word": "w1", "edge": "start" },  // 服务的词（L2 转成目标脚本标记的依据）
          "serves": "首句就否定，制造停留",
          "detail": { "position": "中下", "sizeTier": "L", "color": "#FFE14D", "motion": "pop", "text": "三种人千万别做短视频" },
          "evidence": ["p-t1-01#2", "frames/t000.400.jpg"],
          "confidence": "checked"                  // checked（核对轮通过）| unverified
        }
      ],
      "onScreenText": [                            // T4 读字结果（只在本段出现的）
        { "id": "ot1", "text": "三种人千万别做短视频", "role": "headline",   // caption | headline | sticker | ui
          "startMs": 400, "endMs": 1900, "box": [0.08, 0.62, 0.84, 0.12],
          "style": { "sizeTier": "L", "color": "#FFE14D", "stroke": true },
          "evidence": ["p-t1-01#2"] }
      ],
      "shots": [ { "id": "s1", "framing": "medium-close", "face": true, "subjectPos": "center" } ],  // T5
      "openQuestions": []
    }
  ]
}
```

规则：
- 每个 `event` / `onScreenText` **必须**有 `evidence`，且 id 能在任务目录里找到（拼图页可带 `#格号`），否则校验失败。
- `anchor.word` 必须是 `structure.speech.words` 里存在的 id；无口播的事件用 `anchor: { "atMs": … }` 并在 `serves` 写清是跟动作 / 画面。
- `sections` 可以重叠；持续系统（字幕、BGM）在 `analysis.systems` 描述一次，`timeline` 只记变化。
- 拆片报告 `拆片报告.md` 由这两份 JSON **渲染**（不让模型直接写 Markdown）。

---

## 3. 拼图规格（`analyze.tiles` 默认值）

目标：读图模型一次看清「这几格里屏幕上是什么、此刻在说哪个字」；单张图过服务端缩放后格内花字仍可读（VERIFY §4.2）。

| 项 | 竖屏 9:16（默认） | 横屏 16:9 |
| --- | --- | --- |
| 每页格数 | 3 列 × 3 行 = 9 格 | 3 列 × 3 行 |
| 格内画面 | 宽 320，高按比例 ≈ 569 | 宽 448，高 252 |
| 每格标签区 | 画面**下方**，固定高 72（不压原片字幕 / 花字） | 同 |
| 格间距 / 外边距 | 6 / 12，底色 `#111111` | 同 |
| 整页尺寸 | ≈ 1008 × 1965 → 超长边限制，**等比缩到长边 1536**（格内画面约 246 宽） | 1392 × 1008 |
| 格式 | JPEG q≈85，单页约 200–350 KB | 同 |

- **粗读页**：全片均匀 9 格 / 页（≤ 30 秒片子约 3–4 页，即每格约 1 秒）。
- **细读页**：某段 0.5 秒一格；**读字页**：只取有花字的时刻，改 2 列 × 2 行、格宽 540（花字小时用）。
- **标签版式**（每格下方，得意黑，白字深底）：
  ```
  ┌──────────────────────────┐
  │ #3   00:02.50            │  ← 第 1 行：格号（与证据 id 的 #n 对应）+ 源时间码，字号 22
  │ 此刻：千 万              │  ← 第 2 行：此刻正在说的字（该时刻落在 [start,end) 的词），黄色 #FFD84D，字号 26
  │ …三种人 [千万] 别做短视频 │  ← 第 3 行：前后各 4 个词的上下文，当前词方括号 + 黄色，其余灰白，字号 18
  └──────────────────────────┘
  ```
  - 此刻无口播：第 2 行写「（无口播）」灰色；词级为 `approx` 的字后加 `≈`。
  - 词太长截断加「…」，不折行（标签高度固定，保证确定性）。
- 每页另存一个同名 `.json`：`{ id, startMs, endMs, cells: [{ n, atMs, wordIds }] }`，供证据 id 解析和报告点图跳转。
- 渲染方式：ffmpeg 抽帧 + 我们自己画标签（得意黑需要**随包**，C1 把字体文件放进 `apps/desktop/resources/fonts/SmileySans-Oblique.ttf`，附 OFL 许可证文本；ffmpeg `drawtext fontfile=` 指向它）。不引 sharp。
- 风险：内置 ffmpeg 是否编译了 `drawtext`（libfreetype）要先查（`ffmpeg -hide_banner -filters` 里有无 `drawtext`）；没有时改为离屏 `BrowserWindow` 用得意黑画标签条 PNG，再用 `vstack` 拼到格子下方。
- 确定性：同输入同参数两次 md5 一致（固定字体文件、固定 JPEG 质量、按帧号而非时间戳 seek 取帧：`-ss` 放 `-i` 之后精确 seek，慢但准；粗读页可先 `-ss` 前置快 seek 再精确补偿）。

---

## 4. C2 `feat/clone-read`：实现清单

范围：`plugins/clone`（新，先只有 `clone.read`）、`clone.vision` 模型板块（`packages/agent/src/llm/presets.ts` 只追加 + 适配器图片块、`packages/plugin-sdk` 的 `LlmCallRequest`、`server/src/billing.ts` 估算、`/v1/llm/chat` 的 bodyLimit、`components/ModelSettings.tsx` 提示、`lib/mock.ts`）、`packages/office` 爆款导演的工具清单追加 `clone.read`。跨目录较多，PR 里逐条说明。

### 4.1 清单

- [ ] **先真机**：VERIFY §4.4 四项，结果写回 VERIFY 文档再动代码。
- [ ] `clone.vision` 板块与图片块（VERIFY §4.3 全部 6 条）。
- [ ] `clone.read({ taskId | structurePath, depth?: 'quick' | 'full' })`：读 `structure.json` v2 → 多轮（§4.2）→ 写 `analysis.json`、`timeline.json`、`拆片报告.md`。`quick` 只做粗读 + 核对（约 4–6 张图），`full` 全流程。
- [ ] 每轮输出用 JSON Schema 校验（自写校验函数，不加依赖），失败带错误信息重试一次，仍失败则该轮结果降级进 `openQuestions` 并继续。
- [ ] 证据 id 校验（§2.3 规则）；核对轮删掉 / 降级的条目计入 `analysis.checks`。
- [ ] 缓存：同一 `structure.json` 哈希 + 同模型 + 同提示词版本 → 直接返回上次结果（R4）。
- [ ] 每日上限：读图调用次数按账号计（云端模式在 server 侧计，自用 Key 只在本机计数提示），默认 50 次 / 天，可在设置里改。
- [ ] 报价：`estimate` 按「预计图片张数 × 每图 token + 文本」估，自用 Key 显示「本机直连 · 不扣积分」。
- [ ] `拆片报告.md` 渲染：标题、一句话结论、钩子（配开场拼图）、结构弧线、各系统、分段时间线（每段配 1 张拼图缩略图，图片链接带 `#t=秒` 以便审阅页跳转）、可迁移 / 不可迁移、待确认问题。
- [ ] 格式库（§4.3）：`plugins/clone/src/formats.ts`，**自己写**。
- [ ] 导演员工：粗读前先 `analyze.video`（若没有）、链接则先 `analyze.fetchRef`（审批）；`clone.read` 完成后把报告挂成步骤产出。

### 4.2 多轮读片流程

| 轮 | 输入 | 输出（结构化） | 图片数（30 秒片） |
| --- | --- | --- | --- |
| R1 粗读 | 全片粗读页 + 全文逐字转写（带词 id 与时间）+ metrics | `format`、`thesis`、`arc`、`hook` 草稿、`systems` 草稿、需要细读的段落列表（每段给理由） | 3–4 |
| R2 细读（逐段） | 该段细读页（0.5 秒 / 格）+ 该段词 | 该段 `events`、`shots` 标签 | 每段 2–3，共 ≤ 12 |
| R3 读字 | 有花字时刻的读字页 | `onScreenText`（文字、位置框、字号档、颜色、角色） | ≤ 6 |
| R4 核对 | 每条结论 + 它引用的证据（单帧 / 小拼图） | 每条 `keep / fix / drop` + 理由 | ≤ 6（多条结论共用一页） |
| R5 迁移 | 前四轮的 JSON（无图） | `transferable` / `notTransferable` / `payoff` / `cta` | 0 |

总计 ≤ 30 张图、5 + 段数 次调用。R2 / R3 可并发（上限 3）。

### 4.3 格式库（自写，7 类，每类：一句定义 + 典型槽位 + 读片时重点看什么）

`talking-head 口播`、`listicle 榜单 / 盘点`、`story 剧情 / 反转`、`review 测评 / 对比`、`street 街访`、`montage 混剪 / 卡点`、`commerce 带货`。每类 5–10 行，C2 自己起草，**不参考 hypit 的 playbooks**；用户可在 PR 评审时补充。

### 4.4 读片提示词骨架（我们自己写；C2 在此基础上细化，版本号写进缓存键）

**通用系统提示（所有轮共用）**

```
你是短视频拆片师，为一位要「照着爆款做自己的片子」的老板工作。
你只能根据给你的证据下结论：拼图（每格下方印着格号、源时间、此刻说的字）、逐字转写（每个字有 id 和时间）、指标。
规则：
1. 每条结论都要写证据 id（拼图页 id#格号、帧文件名、词 id）。没有证据的不要写。
2. 时间以证据上印的源时间为准，不要自己估算。
3. 区分「看到 / 听到的事实」和「你的解读」，解读放在 serves / why 字段。
4. 看不清、说不准的，放进 openQuestions，写清是哪个时刻、哪里不确定。
5. 只输出符合给定 JSON Schema 的 JSON，不要输出其他文字。
```

**R1 粗读（用户提示要点）**
```
这是整条视频的概览拼图（共 N 页）和逐字转写。请回答：
- 它属于哪种格式（从给定列表选一个，给置信度和理由）；
- 一句话：观众为什么会看完；
- 开头 3 秒用了什么手法让人停下（从手法词表选，可多选，并指出对应的字 id 和格号）；
- 整条片分几个阶段，每段从哪个字到哪个字；
- 片中有哪些持续存在的「系统」（字幕、大字、贴纸、图表、人物、B-roll、音效、音乐），每个系统负责什么；
- 哪几段需要放大细看，为什么。
```

**R2 细读（每段）**
```
这是第 X 段（{start}–{end}）的细拼图，每 0.5 秒一格，和这段的逐字转写。
请列出这段里每个系统的每一次变化：哪个系统、进入 / 变化 / 停留 / 退出、发生在哪个字上（字 id 与 start/end 边界）、在画面哪里、多大、什么颜色、怎么动，以及它在为哪句话服务。
同时给每个镜头标：景别（特写 / 近景 / 中景 / 全景）、有没有人脸、人物在画面哪侧。
```

**R3 读字**
```
逐格读出画面上的文字（不包括视频平台自己的按钮和界面）。每条给：文字原文、格号、位置框（相对画面的 x,y,w,h）、字号档（S/M/L/XL）、颜色、是否描边、是念白字幕还是独立大字 / 贴纸。
读不清的字用「□」代替，不要猜。
```

**R4 核对**
```
下面是之前得出的结论，每条附有它引用的证据图。逐条检查：证据里确实能看到 / 听到这件事吗？时间和字对得上吗？
对每条输出 keep（对）、fix（大体对但细节要改，给出改法）或 drop（证据不支持），并写一句理由。
```

**R5 迁移**
```
老板要用自己的产品 / 人物重做这条片。根据前面的分析，列出：
- 必须保留的关系（例：每念到一个名词就翻一张卡，停留越来越短）；
- 必须重做的部分（例：原作者的个人经历梗，要换成老板产品的真实卖点）；
- 揭晓点和结尾号召分别在哪几个字上，用的什么手法。
不要编造老板产品的任何事实。
```

（手法词表、格式列表、JSON Schema 由 C2 在代码里维护，提示里只引用。）

### 4.5 测试要点（离线）

- 假 `ctx.llm`：按轮返回固定 JSON（含一条引用不存在证据 id 的 → 断言被删并计入 `checks.dropped`；一条 schema 不合法的 → 断言重试一次后降级）。
- 图片块：三种协议适配器转换单测；`estimateChatTokens` 带图请求断言估算与 base64 长度无关。
- 缓存命中：同输入第二次不调用 `ctx.llm`。
- 报告渲染：给定 `analysis.json` + `timeline.json` → `拆片报告.md` 快照测试。
- 每日上限：第 51 次返回中文提示错误。
- mock 预览：`lib/mock.ts` 的 `clone.vision` 分支能让浏览器预览跑通导演步骤。
- 不做评测集；**效果由用户拉分支实测**。PR 里附「用户实测时建议看的 5 个点」：格式判断、钩子手法、事件定位（抽 5 个回原片对）、读字准确、可迁移建议是否靠谱。

---

## 5. 时间表建议

| 步骤 | 内容 | 预计 |
| --- | --- | --- |
| C1-a | ASR 词级 + 分词 + 对齐器 + 插值（§1.1） | 1.5 天 |
| C1-b | diff 分数 + 音频节奏 + 拼图 / 单帧 / 截片工具（§1.2–1.3） | 2 天 |
| C1-c | `fetchRef`（§1.4） | 1 天 |
| C2-a | 真机确认 + `clone.vision` + 图片块 + 计费估算 | 1.5 天 |
| C2-b | 多轮读片 + 校验 + 核对 + 缓存 | 2.5 天 |
| C2-c | 报告渲染 + 导演接线 + 格式库 | 1.5 天 |

C1-a 与 C2-a 互不依赖，可以并行（CLONE-PLAN §6「C1 与 C2 前半并行」）；但按用户要求「子代理一次一个」，默认顺序执行。
