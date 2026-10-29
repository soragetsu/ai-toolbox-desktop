# 任务书 · 人才市场（二）：上架第一张真实岗位卡「小红书文案」

> 状态：**待接（等 TASK-MARKET-CORE 合并后开工）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：— ｜ 开始：— ｜ 完成：—

## 0. 一句话

在人才市场里上架第一张真卡「小红书文案」，并把「看到卡 → 招聘 → 坐到工位 → 派活 → 产出正文」这条链路真机跑通。**这张卡同时是对招聘机制本身的验收。**

## 1. 现状与证据

| # | 事实 | 证据 |
| --- | --- | --- |
| 1 | 市场界面不存在，成员页签里只有「新建成员」（自建员工）入口 | `components/office/OfficePage.tsx:295`、`components/office/EmployeeEditor.tsx` |
| 2 | 员工职责上限 2000 字，方法论正文装不进去 | `packages/office/src/employees.ts:174` `EMPLOYEE_LIMITS = { count: 20, name: 12, role: 24, duty: 2000 }` |
| 3 | 「只读 skill 目录」目前硬编码只给剪辑师（hypit），换员工要改这里 | `employees.ts:26-28` `HYPIT_SKILL_READER` / `hypitSkillReadRootsFor` |
| 4 | 自定义动效层在打包版默认关闭，**不能**把渲染依赖压在它上面 | `docs/AGENT-DRIVEN-CREATION.md`（`creative.customLayer` 三态）；`plugins/render-kit/src/custom-gate.ts` |
| 5 | 素材来源：`JuneYaooo/xhs-writer-skill`，**Apache-2.0**，可随包分发，须署名 + 说明改动 | 该仓库 `SKILL.md`（8 步流程）、`references/xiaohongshu-viral-methodology.md`（爆款方法论）、`references/humanizer-zh.md`（去 AI 化） |
| 6 | 前置：岗位卡类型、roster、`office:hire` 等都在 `TASK-MARKET-CORE` 里 | `docs/TASK-MARKET-CORE.md` |

## 2. 要做什么

### 2.1 市场界面（办公室内）

- 入口：办公室页签加「人才市场」（或 `#/office?view=market`），照 `TALENT-MARKET-PLAN.md` §2 的四步：逛市场 → 看卡 → 招聘 → 上岗
- 卡列表 + 详情：一句话、能做什么 3–5 条、用哪些工具（路由 + 是否要审批，用 `JobCardView` 现算）、示例任务、**缺工具时卡片变灰并写清原因**
- 招聘确认小卡（工位号 + 会用到哪些付费工具）→ 确认后员工出现在空工位
- 在岗 → 「停用 / 解雇」；工位映射走 `TALENT-MARKET-PLAN.md` §7.2（座位招聘时定、解雇才释放）
- 同步改 `lib/office-mock.ts`（宿主没实现时界面要隐藏入口，照 `assignStep?` 的写法），预览参数 `?market=offline`、`?roster=full`

### 2.2 第一张卡 `xhs-writer`（把占位卡换成真卡）

- `name`「小红书文案」、`role`「笔记 · 卡片文案」
- `duty` ≤ 2000 字，写流程骨架（不写方法论细节，细节在 SOP 文件里）：
  1. 一次问全：主题 / 目标读者 / 核心观点 / 图文还是视频 / 有没有素材 / 风格 / 卡片数量
  2. 卖点打分（稀缺性 × 实用性 × 可感知），选 Top 1–2 当核心卖点
  3. 写 2000–4000 字长文原稿（不写 H1）
  4. 去 AI 化（读 SOP 里的反模式清单）
  5. 拆 3–9 张卡：cover + content… + ending，**每张 ≤ 80 字**（代码点数，靠工具校验不靠模型自查）
  6. 标题 5 公式 + caption 100–300 字 + 5–8 个标签，只进 `meta.json`，不粘进正文
  7. 落盘 `output/小红书/{YYYY-MM-DD}/{短标题}_{时间戳}/`，长文 `.md` + `meta.json`
- `tools` 只给本单真能跑通的：`editor.copywrite`、`image.generate`、`image.models`、`image.templates`、`image.applyTemplate`
  - **不要给 `render.layer`**：打包版自定义层默认关闭，给了等于给一个必然失败的入口
- `examples`：「给扫地机器人写 3 篇小红书笔记」「把这段口播改成小红书笔记」「按这个产品做一套 5 张卡」

### 2.3 SOP 外置 + 只读放行（本单的关键设计）

- 新增 `packages/office/src/market/cards/xhs-writer.md`，**≤ 8 KB**，内容：
  - 5 条爆款原则（真实素材优先 / 聚焦核心卖点 / 素人感 / 痛点导向 / 快速迭代）
  - 8 步流程的操作细节（哪步产什么、什么算没做完）
  - 去 AI 化反模式清单（从 `humanizer-zh.md` 提炼，≤ 40 条）
  - 卡片与文案的硬约束（≤80 字/卡、标题 5 公式、标签 5–8、禁 `#生活` 这类泛标签）
  - 文件头写来源与改动说明（Apache-2.0，原仓库链接，本节为提炼改写）
- 新增 `docs/THIRD-PARTY-NOTICES.md` 记录来源与改动（现在只有 `plugins/render-kit/THIRD-PARTY-NOTICES.md` 这个局部先例）
- 只读放行泛化：`hypitSkillReadRootsFor` → `readRootsFor(employeeId, dirs)`，让 `xhs-writer` 能 `read` 自己的卡目录
  - **剪辑师行为必须逐字不变**（现有 `packages/agent/test/artifact-read.test.ts` 那几条断言要照样过；新增用例覆盖新员工，且验证别的员工读不到）

### 2.4 产出校验（别只靠模型自觉）

- 卡片字数、标签数量、`meta.json` 必填字段，在工具侧或产出落盘后做一次确定性校验，超限直接报可行动的中文错误（照 `plugins/clone` 里「可行动报错」的写法）
- 长文不许出现 `【插入图片：…】` 占位符、不许在文末写「参考来源」

## 3. 不要做什么

- **不做字体子集，也不做竖版卡片渲染模板**（另开一单：Noto Sans SC 子集 + render-kit 内置 3:4 文字卡，因为打包版自定义层关着，只能走内置模板）
- 不做服务器下发卡目录（本单内置卡，链路跑通即可）
- 不改 DEFS 的 7 位既有员工、不动他们的人设
- 不做卡片图的视觉调优（本单只要求文案与结构合规）
- 不要把原仓库的 Python 脚本或 `gpt-image-2` 依赖带进来（出图走 `image.generate`，参考图用它的 `images` 字段）

## 4. 验收命令

```bash
git worktree add D:\dh\ai整合运行\wt-market-xhs -b wt-market-xhs wt-market-core
cd D:\dh\ai整合运行\wt-market-xhs
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/office test
pnpm --filter @toolbox/agent test
pnpm build
```

真机动作（少一步都不算完成，截图/产出路径写进 PR）：

1. 市场里看到「小红书文案」卡，工具列表、审批项、示例任务都对
2. 招聘 → 工位出现 → 停用 / 解雇 / 再招聘都不串位
3. 派「给扫地机器人写 3 篇小红书笔记（图文，5 张卡）」→ 产出 3 篇正文 + `meta.json`
4. 复核：每张卡 ≤80 字、标签 5–8 个、**没有调用 `render.layer`**、没有越权工具
5. 产出确实落在任务工作区 `output/小红书/` 下

## 5. 已知取舍（照做，不要自己改）

| 取舍 | 理由 |
| --- | --- |
| 做成「招聘卡」而不是加进 DEFS | 老板 2026-10-25 的决定（`TALENT-MARKET-PLAN.md:4`）：新增能力一律走市场招聘。加 DEFS 等于变成内置第 8 人，招聘机制没被测到 |
| 方法论放 md、duty 只写骨架 | `EMPLOYEE_LIMITS.duty` 上限 2000 字；细节靠只读 skill 目录给模型读（照剪辑师读 hypit 的先例） |
| 不给 `render.layer` | 打包版自定义层默认关，给了就是必然失败的工具 |
| 第一版只出文案 + 卡片文案，不出卡图 | 卡图要内置模板 + 字体，单独一单做，不然这单会变成三个单 |
