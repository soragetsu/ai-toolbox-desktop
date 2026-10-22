# 剪辑 · 素材文件夹 + AI 文案 + 模型统一 / 细分 分工

> 背景：自动混剪目前只能逐个选文件导入；每个版本用全部片段、只换顺序；配音比画面长时会被截断（`ffmpeg.ts` 配音轨 `atrim=0:${total}`）；没有写文案的能力。
> 模型设置目前只有「AI 助手」「智能客服 · 获客」两项，剪辑、获客等板块没法单独选模型，也没有一键统一的入口。
> 共享契约见下文「契约」一节（类型签名、工具名、settings 字段、功能 ID）。改契约要先在对方的分支 / PR 里说明。

## 目标

1. **素材文件夹**：用户选一个本地文件夹，自动扫描出片段 / 片头 / 片尾 / BGM / 字幕，直接混剪。子目录约定**可选**：按约定放能自动归类，不按约定全部当片段；页面上原有的逐个添加入口保留。
2. **AI 文案**：填产品信息 → 生成多条口播文案 → 选一条进配音 → 自动出字幕。
3. **一键批量**：文件夹 + N 条文案 → 每个版本不同文案 / 配音 / 字幕 / 片段，画面长度按配音时长自动配齐。
4. **模型统一 + 细分**：设置 →「模型」最上面一个「统一模型」，下面可展开「按板块细分」，每个板块默认「跟随统一设置」，也可单独指定。AI 文案先用统一模型（未细分前沿用「智能客服 · 获客」的选择）。

## 分支与依赖

```
main
├─ feat/editor-folder      F：素材文件夹扫描与导入
├─ feat/editor-copywrite   C：AI 文案
├─ feat/editor-mix-v2      M：batchMix 抽片 / 按配音配片 / 每版本配音字幕轮换
└─ feat/llm-per-feature    L：模型统一 + 按板块细分
```

```bash
git fetch
git worktree add ../ai-toolbox-editor-folder    -b feat/editor-folder    origin/main
git worktree add ../ai-toolbox-editor-copywrite -b feat/editor-copywrite origin/main
git worktree add ../ai-toolbox-editor-mix-v2    -b feat/editor-mix-v2    origin/main
git worktree add ../ai-toolbox-llm-per-feature  -b feat/llm-per-feature  origin/main
```

- F、C、M、L 都从 main 开，**可同时开工**，接口按下文契约先写死。
- M 的「每版本不同文案」界面要用 C 的组件：M 先做引擎和参数（不依赖 C），界面接线等 C 合并后 rebase 再做（M2）。
- C 调 `ctx.llm('editor', …)`：L 合并前宿主把非 `assistant` 的功能都映射到「智能客服 · 获客」的选择，所以 C 不等 L。
- 合并顺序建议：F → C → M → L（L 只碰设置和 main 进程，跟另外三条基本不冲突，早合晚合都行）。

## 文件归属（避免冲突）

`pages/Editor.tsx` 三条线都会改，按区域分：

| 区域 | 归属 |
| --- | --- |
| 「导入素材」步骤卡片、`importFiles` / `probeClip` 及新增的文件夹状态 | F |
| 配音面板里的「AI 写文案」入口（`components/editor-speech.tsx` 的 `VoiceoverPanel`） | C |
| 「批量导出」参数区、`run()` 传给 `editor.batchMix` 的参数、`Params` / `DEFAULTS` | M |

`plugins/editor/src/index.ts` 的 `tools` 数组只追加；`batchMix` 的 `run` 只归 M 改。`lib/mock.ts` 各自在剪辑 mock 段落末尾追加，不改别人的行。

---

## F：素材文件夹（`feat/editor-folder`）

| 文件 | 内容 |
| --- | --- |
| `plugins/editor/src/folder.ts`（新） | `scanFolder()`：读目录、按扩展名分类、子目录约定、自然排序、上限、跳过规则（见契约） |
| `plugins/editor/src/index.ts` | 注册工具 `editor.scanFolder`；`editor.probe` 改为并发上限 4（现在是 `Promise.all` 全部同时起 ffprobe，几百个文件会卡死） |
| `pages/Editor.tsx` 导入区 | 「选择素材文件夹」按钮（用现有 `files.pickDir`）；扫描结果按类填入：片段追加到片段列表、片头 / 片尾为空时填入、BGM 去重追加、字幕走现有 `importSubtitle`；显示「来自：<文件夹名> · N 个片段 · M 首 BGM」+「重新扫描」（重新扫描只替换上次来自该文件夹的条目，手动加的保留）；记住上次文件夹（localStorage `editor.folder`） |
| `pages/Editor.tsx` 拖放 | 拖入的是文件夹时按文件夹扫描（主进程侧判断是否目录，见下行） |
| `main/media.ts` + `preload/index.ts` | 仅当拖放需要：新增 `files:isDir(path)`，同步 `lib/mock.ts` |
| `lib/mock.ts` | `editor.scanFolder` mock：返回 3 个示例片段 + 1 首 BGM |
| `plugins/editor/test/run.mjs` | 用临时目录造文件测：分类、子目录约定（中英文名、大小写）、不按约定、隐藏文件 / 导出目录跳过、自然排序、上限 |

验收：选一个含 `片头/ BGM/` 和散放视频的文件夹，一次点击后能直接「开始批量混剪」；选一个只有散放视频的文件夹也能用；500 个文件扫描 + 探测不卡界面。

## C：AI 文案（`feat/editor-copywrite`）

| 文件 | 内容 |
| --- | --- |
| `plugins/editor/src/copywrite.ts`（新） | 提示词构造 + 结果解析：要求模型只输出 JSON；解析时取第一段花括号（自定义模型可能包 \`\`\`json）；解析失败按空行拆成纯文本条目兜底；按每秒约 4 字（语速 1）估算时长，超出目标时长 30% 的在结果里标出 |
| `plugins/editor/src/index.ts` | 注册工具 `editor.copywrite`：有 `ctx.llm` 时 `ctx.llm('editor', …)`，否则 `ctx.cloud('/v1/llm/chat', …)`（写法参考 `plugins/leads/src/intent.ts`） |
| `components/editor-copywrite.tsx`（新） | 「AI 写文案」面板：产品 / 服务、卖点（多行）、目标人群、风格（口播 / 种草 / 痛点 / 剧情 / 促销）、目标时长（15 / 30 / 60 秒）、条数（1–5）、补充要求；可勾选「参考素材」（带上片段文件名与已识别的片段字幕）；结果卡片显示 钩子 / 正文 / 结尾 + 字数 + 预估时长，按钮「用这条」「复制」「再来几条」；产品信息记在 localStorage `editor.copywrite.profile` |
| `components/editor-speech.tsx` | `VoiceoverPanel` 文案框旁加「AI 写文案」按钮，选中后填入 `vo.text`；对外导出 `CopywritePanel` 的多选模式（`onPickMany`），供 M2 用 |
| `lib/mock.ts` | `editor.copywrite` mock：按条数返回示例文案 |
| `plugins/editor/test/run.mjs` | 用假的 `ctx.llm` 测：正常 JSON、带 \`\`\`json、非 JSON 兜底、条数截断、时长估算 |

验收：不填 Key 时走云端并扣积分；设置里给「智能客服 · 获客」选了自定义模型时走自定义模型（L 合并后改为跟「AI 文案」那一项）；生成 → 用这条 → 生成配音 → 字幕自动出来，整条链路不需要离开剪辑页。

## M：混剪引擎 v2（`feat/editor-mix-v2`）

**M1（不依赖 C，可立即开工）**

| 文件 | 内容 |
| --- | --- |
| `plugins/editor/src/index.ts` 的 `batchMix` | 新增参数（见契约）：`pick` 抽片、`fitTo: 'voiceover'` 按配音配片、`voiceovers` 按版本轮换（每项可带自己的字幕）；旧参数行为不变 |
| `plugins/editor/src/plan.ts`（新） | 纯函数 `planVariant()`：给定片段时长、版本序号、随机种子、抽片 / 配片规则，返回本版本用哪些片段、顺序、每段裁剪；方便单测，不碰 ffmpeg |
| `plugins/editor/src/ffmpeg.ts` | 只在需要时改：最后一段按剩余时长裁剪已可用 `ClipInput.duration` 表达，尽量不改滤镜图 |
| `pages/Editor.tsx` 导出参数区 | 「每个版本用多少素材」：全部（现状）/ 随机抽取（目标时长 15 / 30 / 60 秒或自定义）；有配音时「画面长度跟随配音」开关（默认开） |
| `plugins/editor/test/run.mjs` | `planVariant` 单测（抽片时长误差、版本间去重、素材不够时循环、种子可复现）；ffmpeg 集成测一条：配音 20s、片段共 12s → 成片 20s 且配音不被截断 |

规则：
- 抽片：洗牌后依次取，直到累计时长 ≥ 目标；最后一段裁到正好对齐（图片直接改停留时长）。版本间尽量不重复同一组合（沿用 `makeOrders` 的去重思路）。
- 按配音配片：目标时长 = 本版本配音时长（减去片头时长不算，配音从片头结束开始，现状如此）。素材总长不够时按洗牌顺序循环使用并在结果里返回 `warning`。
- `voiceovers` 与旧的 `voiceover` 同时给时以 `voiceovers` 为准；每项的 `cues` 优先于整片字幕 `subtitleCues`，但低于按片段字幕 `clipCues`（按片段字幕和每版本不同文案同时开没有意义，界面上互斥）。

**M2（C 合并后）**：配音区加「每个版本不同文案」：用 C 的面板多选 N 条 → 逐条 TTS（显示进度，失败的可重试）→ 以 `voiceovers` 传给 `batchMix`；版本数自动等于选中的文案数（可再调大，文案轮换）。

验收：文件夹里 40 个片段，3 条文案，导出 3 个版本：每版时长等于各自配音，片段组合不同，字幕与配音对齐。

## L：模型统一 + 按板块细分（`feat/llm-per-feature`）

| 文件 | 内容 |
| --- | --- |
| `packages/agent/src/llm/presets.ts` | `LlmFeature` 扩为 `'assistant' \| 'service' \| 'leads' \| 'editor'`；导出 `LLM_FEATURES`（ID + 中文名 + 说明，界面和主进程共用） |
| `apps/desktop/src/main/settings.ts` | 新字段 `llmDefault`、`llmFeatures`（见契约）；加载时迁移；`sanitizePatch` 校验新字段；旧字段 `llmAssistant` / `llmService` 不删、不再写入（降级回旧版时还能读） |
| `apps/desktop/src/main/llm.ts` | `llmTarget(host, feature)` 按 细分 → 统一 → 官方云端 解析；`llmCall` 直接传 feature，不再把非 assistant 映射成 service；未知 feature 用统一模型 |
| `apps/desktop/src/main/index.ts` | `llmTarget(llmHost, 'assistant')` 的几处调用不变（签名不变） |
| `components/ModelSettings.tsx` | 最上面「统一模型」选择（说明：所有板块默认使用）；下面可折叠「按板块细分」：每个板块一行，下拉第一项「跟随统一设置（当前：xxx）」，其余同现在的提供方 / 模型选择；已细分的板块显示标记，并有「全部恢复跟随」；删除提供方时引用它的板块回到跟随统一 |
| `preload/index.ts`、`lib/mock.ts` | `Settings` 类型与 mock 设置同步新字段 |
| 测试 | `settings.ts` 迁移与 `llmTarget` 解析的单测（放在 agent 包或主进程可离线跑的测试里，跟随现有测试位置） |

迁移规则（首次加载、`llmDefault` 不存在时）：
- `llmDefault = llmAssistant`；
- `llmService` 与 `llmAssistant` 不同时：`llmFeatures.service = llmFeatures.leads = llmFeatures.editor = llmService`（保持升级前客服 / 获客用的模型不变，AI 文案在 L 之前也是跟着它走的）；
- 相同时 `llmFeatures` 为空（全部跟随统一）。

验收：老用户升级后各板块实际用的模型不变；新用户只改「统一模型」一处全部生效；给「剪辑 · AI 文案」单独选一个模型后，只有文案生成走它。

后续可扩展（本次不做）：专家团按专家选模型、板块下再细分（如获客的「意向识别」与「回复起草」分开）。

---

## 契约

### 工具 `editor.scanFolder`（F 实现，M2 / 一键流程使用）

```ts
interface ScanFolderInput {
  dir: string
  /** 默认 true；只认第一层子目录的约定名，更深的子目录按普通片段递归 */
  recursive?: boolean
  /** 默认 500，超出截断并在 truncated 里标出 */
  maxFiles?: number
}
interface ScanFolderResult {
  dir: string
  clips: string[]           // 视频 + 图片，自然排序
  intros: string[]          // 子目录 片头 / intro
  outros: string[]          // 子目录 片尾 / outro
  bgms: string[]            // 子目录 BGM / bgm / 音乐 / music；以及散放的音频
  subtitles: string[]       // 子目录 字幕 / subtitles；以及散放的 .srt / .ass
  skipped: number           // 不支持的扩展名
  truncated: boolean
}
```

- 约定目录名不区分大小写；不按约定放时 `intros` / `outros` 为空，其余照常。
- 跳过：以 `.` 开头的文件 / 目录、`Thumbs.db`、`desktop.ini`、本工具的导出目录（数据目录 `exports` 及当前设置的导出目录）。
- 扩展名沿用 `Editor.tsx` 现有的 `VIDEO_EXT` / `AUDIO_EXT` / `SUB_EXT`（F 把它们移到 `plugins/editor/src/folder.ts` 导出，页面改为引用）。
- 片头 / 片尾多个文件时页面取第一个，其余忽略并提示。

### 工具 `editor.copywrite`（C 实现）

```ts
type CopyStyle = 'talk' | 'seed' | 'pain' | 'story' | 'promo'   // 口播 / 种草 / 痛点 / 剧情 / 促销
interface CopywriteInput {
  product: string
  sellingPoints?: string[]
  audience?: string
  style?: CopyStyle          // 默认 talk
  seconds?: number           // 目标时长，默认 30
  count?: number             // 1–5，默认 3
  extra?: string
  /** 参考素材：片段文件名、已识别的字幕文本，截断到 2000 字 */
  context?: string
}
interface CopyScript {
  title: string              // 一句话概括，列表里显示
  hook: string
  body: string
  cta: string
  text: string               // hook + body + cta 拼好的完整配音文案
  chars: number
  estSeconds: number
}
interface CopywriteResult { scripts: CopyScript[]; model: string }
```

LLM 功能 ID 固定为 `'editor'`。

### `editor.batchMix` 新增参数（M 实现，旧参数不变）

```ts
interface BatchMixInput {
  // ……现有字段
  /** 不传 = 每个版本用全部片段（现状） */
  pick?: { seconds: number }
  /** 'voiceover'：每个版本的画面长度跟随该版本配音（优先于 pick） */
  fitTo?: 'clips' | 'voiceover'
  /** 按版本轮换的配音，优先于 voiceover */
  voiceovers?: { path: string; duration: number; cues?: Cue[] }[]
}
interface MixResult {
  // ……现有字段
  clips?: number[]           // 本版本实际用到的片段下标（取代 order 的含义扩展；order 保留为同值）
  voiceover?: string
  warning?: string           // 如「素材不够，已循环使用」
}
```

### settings 字段（L 实现）

```ts
interface UserSettings {
  // ……现有字段（llmAssistant / llmService 保留只读，用于迁移）
  /** 统一模型：所有板块默认使用 */
  llmDefault: LlmSelection
  /** 按板块细分；没有的键 = 跟随统一 */
  llmFeatures: Partial<Record<LlmFeature, LlmSelection>>
}
```

板块（`LLM_FEATURES`）：

| ID | 名称 | 现有调用处 |
| --- | --- | --- |
| `assistant` | AI 助手 · 专家团 | `main/index.ts`（`DirectAdapter`、状态显示） |
| `service` | 智能客服 | `plugins/service` |
| `leads` | 获客（意向识别 / 相关度 / 回复起草） | `plugins/leads`（`intent.ts`、`browser/relevance.ts`、`browser/draft.ts`） |
| `editor` | 剪辑 · AI 文案 | `plugins/editor`（C 新增） |

## 合并前检查

按 CLAUDE.md：`pnpm -r --no-bail typecheck && pnpm build`；F / C / M 跑 `pnpm --filter @toolbox/plugin-editor test`（需要 ffmpeg）；L 跑相关单测。每条线开工和完成时更新 CLAUDE.md 分工表。
