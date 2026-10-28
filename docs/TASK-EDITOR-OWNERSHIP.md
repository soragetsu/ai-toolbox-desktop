# 任务书 · 把画面编排权还给剪辑师（不再由生成器替它决定）

> 状态：**待接** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：— ｜ 开始：— ｜ 完成：—

## 0. 一句话

老板原话：「我单用 dsh 的效果都比这个好」。原因是我们的三步流水线 + `svml.ts` 生成器**替智能体决定画面**：
只映射了 `caption`/`headline`/`sticker`，`graphic`/`broll`/`person` 全跳过，且全程零素材 —— 结果就是白底加字。
本单把编排权还给剪辑师：**它自己决定每段画面怎么画、用哪个工具**，我们只提供原料与校验。

> **重要前提（老板 2026-10-29 明确）**：交付形态是**白底**。
> 所以「复刻」= 复刻**动效与节奏**，不是复刻原片画面。
> 原片只作为**结构与节奏的参考**；画面元素用**文字 + 图形重绘**（色卡、圆框、卡片、箭头、贴纸、大字），
> **不要把原片实拍画面搬进来**。

## 1. 证据（真机 `task_mvsfid1b_1`，2026-10-29）

- 成片：`builds/white-v5/composite.mp4`（41s，3.06MB）—— **纯白底 + 大字 + 一行字幕**
- 原片：真人实拍 + 圆框裁切 + 色卡图卡 + 花朵实拍，四层叠加
- `template.json` 里实际有：`sys-caption 21`、`sys-graphic 12`、`sys-person 7`、`sys-broll 4`、`headline 4`、`sys-sticker 3`
- 但 `svml.ts` 的 `SKIP_V1` 直接跳过 `graphic/broll/person/circle-layout/motion/custom/transition` → 画面上只剩文字
- 读片侧其实已经够用：`checks = {passed:59, dropped:9, downgraded:1, unverified:10}`

**结论**：瓶颈不在读片，在「事件 → 画面」这一步被生成器锁死。

## 2. 要做什么

### 2.1 剪辑师的能力与提示词（`packages/office/src/employees.ts`）

- 提示词从「按 clone.* 步骤出片」改为「**按读片证据自己决定画面**」：明确写清可用原料与工具，并给出判断顺序：
  1. 先用读片结果里的事件清单（`template.json` 的 events + `at`）决定每段要什么**图形/文字**元素；
  2. 元素一律**重绘**（白底）：大字、字幕、色卡、圆框、卡片、箭头、贴纸、进度点等；
     读片里的 `graphic` / `broll` / `person` 事件**不是**让你搬原片画面，而是提示「这里有个视觉元素，用图形重画」；
  3. 需要图片素材 → `image.*`（白底或透明底）；**不要**导入原片画面；
  4. 声音 → `editor.tts`（白底片默认用我们的配音）；
  5. 组装 → `clone.buildViaHypit`（推荐，`text-fine` + `visual-track` 画图形）或 `editor.batchMix`；
  6. 出片后自检（见 2.3）。
- 明确禁止：**「只出一层文字」** —— 白底是对的，但画面不能只有字幕：若读片里存在 `graphic`/`broll`/`person` 事件，
  剪辑师必须为它们画出对应**图形元素**（色卡/圆框/卡片/贴纸…），并在步骤说明里写出每个元素对应哪条事件。

### 2.2 工具可达性

确认并补齐（缺什么补什么，别重写）：

| 需要 | 现状 |
| --- | --- |
| 图形绘制 | `text-fine`（大字/字幕）+ `visual-track`（形状/色卡/图片 clip）+ 我们 `render-kit` 的组件（可选复用） |
| 原片参考（只读，不搬画面） | `analyze.cut` / `analyze.frames`（用于**看**节奏与构图，不导入成片） |
| 生成图 | `image.*` 已有 |
| 配音 | `editor.tts` 已有 |
| 组装 | `clone.buildViaHypit`（新）/ `editor.batchMix`（已有） |
| 素材清单 | 需要剪辑师把「用了哪些片段/图」写进步骤 note（可复用 `Task.outputRecords`） |

**注意**：不要让 agent 直接拼 raw `ffmpeg -vf` —— 实测 Windows 下 filter 的引号、中文路径、`:` 转义全是坑（本次卡了 5 分钟）。
一律走封装工具或 `.svml`。

### 2.3 出片自检（新增，简单版）

出片后跑三个检查，结果写进任务 note / 产出记录：

1. 时长与目标时长差 ≤ 10%
2. 无长黑帧（>1.5s 全黑帧数 = 0）
3. 若有字幕事件：字幕条数 ≥ `caption` 事件数的 60%

不达标就在步骤里说明原因（不要静默）。

## 3. 不要做

- 不要重写 `svml.ts` 的事件映射规则（本单是「放开 agent」，不是「补全映射」）
- 不要动 `render-kit`（ADR-004 冻结）
- 不要放宽对外发送/付费/命令行审批
- 不要给 agent 开放 raw shell 拼 ffmpeg（见 2.2 注意）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/office test
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

单测：

| 用例 | 期望 |
| --- | --- |
| 剪辑师提示词快照 | 含「按读片证据决定画面」「禁止只出白底文字」「复刻优先用原片素材」 |
| 事件里有 graphic/broll/person 但产出无对应素材 | 步骤 note 出现解释（缺失说明） |
| 自检：时长偏差 >10% | 步骤 note 写原因，不静默 |

**真机（必须）**：跑一条复刻任务，要求成片**在白底上至少出现两种非文字图形元素**（例如色卡 + 圆框/卡片），
贴出：元素清单（每个图形对应哪条读片事件）、成片抽帧（与原片并排对比**节奏与元素位置**）、自检三项结果。
**注意**：验收看的是「白底上的图形是否复刻了原片的结构与节奏」，不是「画面长得像原片」。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(office): 画面编排权交给剪辑师（按读片证据选素材与工具），加出片自检`
- 更新 `docs/TASKS.md`、`docs/CLONE-HYPIT-BRIDGE.md`（补一节「编排归属」）
