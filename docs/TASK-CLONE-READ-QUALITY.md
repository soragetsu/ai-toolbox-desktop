# 任务书 · 读片「画面文字」核对全部降级（复刻看不出动效的根）

> 状态：**已完成（待真机复核）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：Opus 5.5 ｜ 接手人：Claude Sonnet 5.5（本会话，2026-10-28 05:06 开始） ｜ 开始：2026-10-28 05:06 ｜ 完成：ace4112

## 0. 一句话

读片能认出画面大字 / 贴纸（7 条），但核对阶段**全部降级**（`passed: 0`），于是模板没有事件、成片只剩字幕。
要做的是：先让中间结果落盘，再判断到底是「门槛太严」还是「证据不足」，然后把通过率拉回正常，判断理由写成 ADR。

## 1. 现状与证据

任务 `task_mvr3ptut_1`（2026-10-28），读片成功（`data/assets/ref_motion/analysis.json` 的 meta：`depth: full / calls: 12 / images: 31`），
但质量统计是：

```json
"checks": {"passed": 0, "dropped": 0, "downgraded": 7, "unverified": 9}
```

而 `analysis.json` 的 `systems` 里明明有内容（例：`sys-headline`「把关键词从字幕里拎出来做视觉重音」，
`evidence: ["p-overview-01#1", …]`，`confidence: "unverified"`）。

后果链：7 条全降级 → `clone.template` 的 `events` 为空 →（已由降级模板解除硬失败）→ 成片只有字幕没有动效。

## 2. 目标（可验收）

1. 读片的每一轮（R1..R5）原始输出落盘，出问题时能直接看：
   `data/assets/<taskId>/read-rounds/R4-<phase>.json`、`R5-verify.json`（含每条的 schema 校验结果与证据页 id）。
2. `downgrade()` 带**结构化原因码**：`no-evidence` / `word-missing` / `out-of-range` / `unverifiable` / `conflict`，写进 `checks.reasons` 与报告。
3. 用 `ref_motion` 素材重跑后，`checks.passed > 0`，或者能明确解释「为什么这些观测定性为不可迁移」并写进 ADR。
4. 报告（`拆片报告.md`）里每条画面文字都显示 `confidence` 与降级理由，不再只有汇总数字。

## 3. 设计方向（自行判断，但要写 ADR）

- `plugins/clone/src/read.ts`：`ask()` 返回后把 `value` + 校验错误 + 用到的页 id 落盘；`downgrade()` 收原因码。
- 核对策略至少覆盖三种可能，选一种并用数据支撑：
  - **门槛太严**：单条观测要求 ≥N 页证据 / 要求同一帧两次一致 → 放宽到「1 页证据 + 标注 low confidence」
  - **证据不足**：拼图分辨率不够 → 提高 `analyze.tiles` 的 frames 或按需重拍局部帧
  - **模型判别保守**：R5 提示词要求「不确定就降级」→ 改成「不确定也保留，但标 unverified 并给出不确定点」
- 下游配合：模板生成可以把 `confidence: low` 的事件默认排除（但**保留在 analysis 里**，供智能体自己判断）。

**决策写 `docs/adr/ADR-001-read-verification.md`**（Nygard 五段：Status / Context / Decision / Consequences），说明选了什么、否决了什么、为什么。

## 4. 不要做

- 不要动 dsh 读图能力（`input: ['text','image']` 已修）
- 不要恢复「0 事件直接报错」（已改成降级模板，见 `f515fd1`）
- 不要改 `packages/agent/src/shell-rules.ts`（另一张单在做）
- 不要改 `apps/desktop/src/main/office.ts` / `assets.ts`（OUTPUT-PREVIEW 在改）
- 不要为了通过率放宽 schema 校验字段本身

## 5. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

人工：用 `ref_motion` 的 `structure.json` 重跑 `clone.read`（如果原素材还在），或造一份等价 fixture，
确认 `checks` 分布变化 + 报告里有逐条理由 + `read-rounds/` 有落盘文件。

## 6. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(clone): 读片核对原因码与中间结果落盘，修正画面文字全量降级`
- 更新 `docs/KNOWN-ISSUES-CLONE.md`（新增本条目并标已修）+ `docs/TASKS.md` 状态
