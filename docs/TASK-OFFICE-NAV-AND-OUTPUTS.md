# 任务书 · 侧栏「最近」点任务没反应 + 已完成任务的产出栏一直为空

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：**K3.1 Pro** ｜ 接手人：Kimi ｜ 开始：2026-10-28 05:28 ｜ 完成：2026-10-28 05:51

## 0. 一句话

两个「点进去看不到东西」的 bug：① 侧栏「最近」里点一条办公室任务，界面毫无反应，打不开任务卡；
② 已完成的任务，右侧栏「产出」一直写「还没有产出」，明明有 18 条产出记录。

## 1. 证据与定位

### Bug 1：点「最近」没反应

`apps/desktop/src/renderer/src/components/Sidebar.tsx:106`：

```tsx
{officeOnly.slice(...).map((task) => <RecentItem ... onClick={() => onChange('office', `open=${encodeURIComponent(task.id)}`)} />)}
```

但 `OfficePage` 的 `open=` 只认这几种取值（`components/office/OfficePage.tsx:4` 的注释与 73–78 行）：

```
?open=board|chalk|inbox|dispatch|brief|approval|ops:<id>
?tab=team        ?task=<id>|active        ?rail=open|close
```

**聚焦某条任务用的是 `?task=<id>`**，不是 `open=<id>`。传进去的 `open=<taskId>` 不是已知取值 → 什么都不发生（而且用户本来就在办公室页，页面也不会换）。

### Bug 2：产出栏为空

`components/office/shared/OfficeRail.tsx:192` 的 `outs` 为空时显示「还没有产出，做完的会挂上成果墙」。

产出对象（`OutputRef`）只存在内存状态里：`packages/office/src/state.ts:128` 把 `o` push 进 `s.outputs`；
`state.ts:126-127` 只把 `o.id` 写进 step / task 的 `outputs`。
而任务持久化（`packages/office/src/node.ts` 的 `FileTaskStore`，写 `<userData>/office/tasks/<id>.json`）保存的是 `Task`，
其中的 `outputs` 是 **id 数组**。重启应用后内存态重建，`state.outputs` 里没有对应记录 → 按 id 取不到 → 产出栏空。
（任务存档里能看到 `outputs: ["out_…", …]` 共 18 条，界面上却是 0 条。）

## 2. 目标

1. 点「最近」里的某条办公室任务 → 跳到办公室页并**聚焦打开那条任务卡**（与 `?task=<id>` 的行为一致）。
2. 产出在重启后仍然可见：`state.outputs` 能从持久化数据还原，或把 `OutputRef` 一并持久化。
3. 两个 bug 都要有回归断言（能在 CI 里跑，不依赖 Electron 窗口）。

## 3. 设计

### 3.1 点「最近」

- `Sidebar.tsx` 改成 `onChange('office', \`task=${encodeURIComponent(task.id)}\`)`（与 `OfficePage` 的约定对齐）。
- **兼容**：`OfficePage` 读到 `open=<值>` 且该值能在 `state.tasks` 里命中时，按 `task=<值>` 处理（外部深链 / 旧入口不炸）。

### 3.2 产出持久化

二选一，说明理由（写进提交信息即可）：

- **A（推荐）**：`FileTaskStore` 存 `Task` 时附带 `outputs: OutputRef[]` 的完整记录（或单独 `outputs.json`），启动时把它们灌回 `state.outputs`；
- **B**：`state` 初始化时按 `task.outputs` 的 id 反查（需要另一个 id→ref 的持久化来源），不推荐（等于再多一层索引）。

要求：旧存档（只有 id、没有记录）**不能崩**，显示为空或按「产出记录已过期」降级，不要抛错。

## 4. 不要做

- 不要改 `packages/agent`（另一张单在做事件流水与取消噪音）
- 不要改 `plugins/*`
- 不要动 `toolbox-asset://` 的白名单与 `outputsOf()`（刚由 OUTPUT-PREVIEW 修好，见 `main/office-outputs.ts`）
- 不要为了「看起来有产出」而伪造占位卡片

## 5. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/office test
pnpm --filter @toolbox/desktop test
pnpm build
```

人工（必须做，这条 bug 就是真机点出来的）：

1. 重启应用 → 打开办公室 → 点侧栏「最近」里任意一条已完成任务 → 右侧应当显示那条任务的「概览」与「产出」
2. 再重启一次 → 产出仍在（验证持久化）
3. 打开一条**修复前**就已经完成的老任务 → 不报错（允许显示为空，但要有可理解的文案）

## 6. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(office-ui): 侧栏任务改为 task= 聚焦；产出记录随任务持久化`
- 更新 `docs/KNOWN-ISSUES-CLONE.md`（新增两条并标已修）+ `docs/TASKS.md` 状态
