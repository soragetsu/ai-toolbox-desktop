# 任务书 · 让员工用 hypit skill 写 `.svml`（组件编排交给 skill，不写进我们代码）

> 状态：**已完成（代码与单测；真机待验）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude Opus 5.5（账号 B） ｜ 开始：2026-10-29 01:21 ｜ 完成：2026-10-29（commit `f83aee3`）

## 0. 一句话

按 [ADR-004](./adr/ADR-004-render-ownership.md)（含「Skill 结合方式」一节）：**组件知识与 `.svml` 编排由 hypit 的 skill 提供，员工照着写**。
我们只提供「读片结果 + 素材 + 脚手架」，不再把组件/motion 逻辑硬编码进生成器。

## 1. 现状

- hypit skill 已装：`%USERPROFILE%\.agents\skills\hypit`（SKILL.md 28.7KB + references），**已出现在 agent 技能目录里**
- `clone.buildViaHypit` 已能出片（真机验证过 `ok:true`、本地零费用）
- `svml.ts` 目前**自己生成** `typo:Flow` 等组件实例 —— 这就是「把组件知识写进我们代码」的错误位置

## 2. 要做什么

### 2.1 分工调整：生成器只出「脚手架」

`plugins/clone/src/hypit/svml.ts` 改为产出**骨架**（组件实例让员工填）：

- 已有：`package.json` / `hypit.runtime.json`（仅 html.local + media.local）/ `look.svs`（静态高对比样式）/ `film.svrun`
- 骨架 `film.svml` 只含：imports、`time:Clock`、`time:Timeline` + 每段的 `time:Window`、`space:Canvas` + `safe`/`f-headline`/`f-caption` 三个 `space:Frame`、`media:Font`、`typo:Style`，
  以及**一段带注释的占位区**：`<!-- 在这里按 hypit skill 的组件词汇补 typo:Flow / 其他组件 -->`
- 保留一个小工具 `scaffoldSvml(input)` 供测试与「没装 skill 时」兜底

### 2.2 员工侧：把 skill 与脚手架接进任务

- 在剪辑师（`editor`）的提示词/步骤里加一条：**先读 hypit skill 的 `references/production/` 相关页与 `hypit vocabulary`，再写 `.svml`**；
- 任务工作区约定：`<workspace>/hypit/` 放骨架 → 员工编辑 `film.svml` → 调 `hypit check` 自检 → `clone.buildViaHypit`（或直接 CLI）出片；
- **skill 不在时**：明确降级到「脚手架静态版」（`scaffoldSvml` 直接出片），并在步骤日志里说明「未装 skill，动效缺失」。

### 2.3 记录

- `docs/DSH.md` 补一句：复刻任务的组件编排由 hypit skill 指导，代码不内置组件知识；
- `docs/CLONE-HYPIT-BRIDGE.md` §3 表格标注「组件选择 = 员工 + skill」。

### 2.4 必须顺手修掉：不要生成 `typo:Stroke`

实测证据（2026-10-29）：`<typo:Stroke color="#111111" width="4" placement="outside"/>` 会**吞掉字形填充** ——
同一条片，只删掉 Stroke，文字就从「深灰看不清」变成「金黃/白色清晰」。所以：

- 脚手架与 `scaffoldSvml` **不输出 `typo:Stroke`**；
- 需要描边时（例如深色实拍底），用 `look.svs` 里的 `stroke-width`/`stroke-color`（Recipe 层）而不是 Style 子元素，
  并在工单末尾写清验证方法。

## 3. 不要做

- 不要修改 hypit skill 的内容（官方维护，我们只读）
- 不要在我们代码里新增组件类型/动效参数的映射表
- 不要动 `plugins/render-kit`（ADR-004 冻结）
- 不要动 `read.ts`
- 不要打包 hypit（ADR-003 红线）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

单测：

| 用例 | 期望 |
| --- | --- |
| `scaffoldSvml()` 输出 | 含 Window / Frame / Style，**不含任何组件实例**，含占位注释 |
| 输入 3 段文案 | 生成 3 个 `time:Window`，帧数与 `slots` 一致 |
| skill 不存在 | `buildViaHypit` 走静态兜底仍能出片（可 mock） |

**真机（必须）**：一条复刻任务里，由员工（或你手动模拟）读 skill → 在骨架里补 2–3 个组件实例 → `hypit check` 通过 → 出片；
贴出**员工写的 `film.svml` 片段**与成片抽帧图。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(clone): .svml 改为脚手架，组件编排交由 hypit skill 指导`
- 更新 `docs/TASKS.md`

## 6. 交付记录（2026-10-29）

- commit `f83aee3`：`svml.ts`（`scaffoldSvml` 骨架 + `buildSvml` 脚手架静态版，均不出 `typo:Stroke` / motion）、`run.ts`（员工的 `hypit/film.svml` 原样用；没有则静态版兜底并注明；骨架另存 `film.scaffold.svml`）、剪辑师 duty 与 `clone.buildViaHypit` 描述、`svml.test.ts`、`DSH.md`、`CLONE-HYPIT-BRIDGE.md` §3。
- 验收：`pnpm -r --no-bail typecheck` 通过；`pnpm --filter @toolbox/plugin-clone test` 88/88；`pnpm build` 通过。
  注意 plugin-clone 的 `test` 脚本只跑 `test/*.test.ts`，`src/hypit/svml.test.ts` 需单独跑：`cd plugins/clone && node --import tsx --test src/hypit/svml.test.ts`（10/10）。
- **真机未做**：执行机（Linux）没有 hypit CLI、没有 `~/.agents/skills/hypit`、没有 `task_mvs2v6kg_1` 数据。

### §2.4 验证方法（真机补做时照此执行）

1. 跑一次 `clone.buildViaHypit`（或已有任务工作区），`grep -c "typo:Stroke" <工作区>/hypit/film.svml film.scaffold.svml` 应为 0；
2. `hypit check` → 出片后抽帧：`ffmpeg -ss 1 -i <工作区>/hypit/final.mp4 -frames:v 1 frame.png`，字幕应为清晰白字、大字为黄色（不是深灰）；
3. 需要描边（深色实拍底）时：在 `look.svs` 对应 recipe 加 `stroke-width: 4; stroke-color: #111111;`（不要在 `typo:Style` 里加 `typo:Stroke` 子元素），重复第 2 步确认填充仍正常；
4. 员工稿：剪辑师读 skill 后在 `film.scaffold.svml` 的占位处补 2–3 个组件实例存为 `film.svml`，`hypit check` 通过后再出片，`build.log` 第一行应为「使用员工编写的 film.svml」。
