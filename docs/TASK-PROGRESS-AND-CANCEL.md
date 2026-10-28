# 任务书 · 进度条改「已用时间」+ 读片阶段上报（取消/交接已成立，无需改动）

> 状态：**已完成（代码与单测；真机待验）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude Sonnet 5.5 账号 A ｜ 开始：2026-10-29 ｜ 完成：2026-10-29

## 0. 一句话

任务卡那条 `0%` 进度条**永远不动**（读片 15 分钟还是 0%），改成「已用 12:34」这种时间记录，
并在下方显示当前阶段（细读 3/5 段 · 核对 4/8 批）。

> **2026-10-29 复核（DSH 实查代码）**：原 §2.3「取消/交接要走审批」**不成立，无需修改** ——
> `TaskService.cancelTask()` 是直接生效的（不经过 ApprovalGate），且已调用 `this.gate.clearTask(taskId)` 清掉 pending 审批。
> 本单**只做进度显示**，不要再去动审批相关代码。

## 1. 现状 / 证据

### ① 进度条误导

任务运行 15 分钟时：

```json
{ "id": "s1", "status": "running", "note": "", "progress": 0 }
```

但内部其实已经跑到 `R4-verify` 第 4/8 批（`read-rounds/` 里文件在 02:23–02:24 持续写入）。
`OfficeRail.tsx` / `TaskCard.tsx` 把 `progress` 画成进度条，而 `clone.read` **从不上报 progress** → 恒为 0。
读片这种「步数不可知」的步骤，百分比本来就算不出来。

### ② 取消/交接要审批

代码里 `office:cancelTask` 与 `TaskService.handoff()` **本身不走 ApprovalGate**（`approval-gate.ts` 只管工具调用）。
所以老板看到的审批一定来自别的路径。**执行者必须先复现定位**，不要盲改：

- 复现：起一个会 `waiting_approval` 的任务 → 点「取消任务」→ 看是否弹审批 / 是否点不动；
- 或：任务里触发一次员工交接（`handoff_to`）→ 看是否要审批；
- 定位后用 `file:line` + 截图/日志写进 commit message。

## 2. 要做什么

### 2.1 进度展示：改成「已用时间 + 当前阶段」

- `OfficeRail.tsx` 的 `Focus` 与 `TaskCard.tsx`：
  - **去掉百分比进度条**（`progress` 为 0 或该步骤标记为「不可知」时不画条）；
  - 显示 `已用 mm:ss`（前端用 `task.startedAt` 或步骤 `startedAt` 起算，每 5 秒刷新，纯前端计时器，不加 IPC）；
  - 有 `note` 时在下面显示一行阶段文字（读片修复见 2.2）。
- 任务卡列表里同样把 `0%` 换成 `已用 mm:ss`。

### 2.2 读片阶段上报（让上面那行有内容）

`plugins/clone/src/read.ts`：每完成一轮就更新步骤 `note`（通过现有事件/进度通道，不要新增 IPC）：

```
细读 3/5 段 · 核对 4/8 批 · 已用 12:34
```

至少要在这些点上报：R1 完成、每段 R2 完成、R3 完成、每批 R4 完成、R5 完成。
上报失败不能影响读数主流程（try/catch 包住，只 warn）。

### 2.3 ~~取消 / 交接不进审批~~（已成立，跳过）

**实测结论（2026-10-29）**：`cancelTask()` 直接 abort + `gate.clearTask(taskId)`，取消本来就即时生效、pending 审批也已被清。
所以本节**不做任何代码改动**；只需在 `approval-gate.ts` 顶部注释补一句规则说明（可选项，不改行为）：

> 审批只覆盖「对外发送 / 付费工具 / 命令行」；老板对任务的控制指令（取消、暂停、交接、继续）直接生效。

真正要做的只有 §2.1（已用时间）与 §2.2（读片阶段上报）。
- 「确认报价，开工」只在非免费模式的项目**首次开工前**问一次；免费模式不问，项目开工后的续拆 / 交接 / relay 也不再问（见 TASK-QUOTE-SKIP-FREE）。

## 3. 不要做

- 不要给读片加真实百分比（算不出来的就不要假装）
- 不要新增 IPC（用现有 note/事件通道）
- 不要放宽「对外发送 / 命令行 / 付费」的审批（那是安全边界）
- 不要动 `render-kit`、`hypit/*`

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/office test
pnpm --filter @toolbox/desktop test
pnpm build
```

单测：

| 用例 | 期望 |
| --- | --- |
| 任务 running 且有 `startedAt` | 渲染出「已用 mm:ss」，不出现 `0%` 进度条 |
| `note` 有内容 | 显示阶段文字 |
| 取消 `waiting_approval` 的任务（回归，非本单新增） | 任务变 `canceled`，`pendingApprovals` 为空 |

**真机**：起一条复刻任务 → 卡片显示「已用 00:15」并持续走、下方出现阶段文字；截图一张（运行中）贴进 commit message。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(office-ui): 进度条改已用时间 + 读片阶段上报；取消/交接不再走审批`
- 更新 `docs/TASKS.md`
