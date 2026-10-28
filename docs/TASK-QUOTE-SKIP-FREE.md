# 任务书 · 免费模式下不再弹「确认报价」（项目开始后整条流程默认同意）

> 状态：**已完成**（真机截图待验） ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude Sonnet 5.5 账号 A ｜ 开始：2026-10-29 ｜ 完成：2026-10-29

## 0. 一句话

每建一个任务，管家拆完步骤就**卡在「確認報價，開工」**（`blockAll: true`），老板必须点一次才动。
现在计费是**全局免费**（`BILLING_MODE=free` + `billingFree: true`），这个门没有任何意义 —— 免费模式下**直接跳过报价审批**，任务一路跑到完。

## 1. 现状（代码定位）

`packages/office/src/task-service.ts`：

- `L287` / `L376` / `L507`：`planAndQuote()` → 拆完步骤 → `await this.askQuote(t)`
- `L544` `askQuote()`：
  - `L552` `setStatus(t, 'quoted')`
  - `L558` `this.gate.request({ kind: 'quote', cls: 'quote', batch: false, blockAll: true, title: '确认报价，开工', … })`
  - `L566` 拒绝则整任务取消
- 另外 `L377–379`：若步骤都是 `pending`（报价被打断），会**再次**问一次

老板截图即此卡：「管家把任务拆成了 2 步，开工前请确认报价」+「确认报价，开工 / 取消任务」。

## 2. 要做什么

### 2.1 免费模式：不请求报价审批，直接跑

`askQuote()` 开头加分支：

```ts
if (this.freeMode?.()) {
  const quote = this.router.quote(...)      // 仍然计算，供界面显示
  t.quote = quote; for (const s of t.steps) s.estimate = ...
  this.emit({ type: 'task.quoted', ... })   // 让界面仍能看到拆解与预估
  this.emit({ type: 'say', ..., text: '老板，任务拆好了：N 步（免费模式，直接开工）' })
  await this.save(t)
  this.setStatus(t, 'running')
  return
}
```

要点：
- **不调用** `gate.request`（不产生 `ApprovalRequest`，不进 `pendingApprovals`）
- 状态流转 `draft → running`（**跳过** `quoted`），但要保留 `t.quote` 数据供 UI 显示
- `L377–379` 那条「报价被打断重问」在免费模式下同样跳过

### 2.2 计费恢复后的行为（写进注释，不实现）

- 非免费：**首次**任务创建时问一次报价（现状）；
- **任务开始后（已 `running` 过）的续做 / 交接 / relay 不再问报价** —— 老板说的「项目开始之后默认整个流程都同意了」。
- 在 `askQuote` 上方写清这两条规则，避免以后又加回来。

### 2.3 界面

- `OfficeRail` / `TaskCard`：`tasks.quote` 有值时照旧显示「约 N 积分」（免费模式显示「积分暂不计」，已有逻辑）；
- 不再出现「确认报价，开工」的阻塞卡（因为根本不产生请求）。

## 3. 不要做

- 不要放宽 **对外发送（douyin/leads/service）/ 付费工具 / 命令行** 的审批 —— 那是安全边界，与报价无关
- 不要删除 `quote` 的计算与展示（老板要看拆解与预估）
- 不要动 `approval-gate.ts` 的 `approvalKindOf`（它只管工具）
- 不要动 `plugins/*`

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/office test
pnpm --filter @toolbox/desktop test
pnpm build
```

单测（`packages/office/src/task-service.test.ts`）：

| 用例 | 期望 |
| --- | --- |
| 免费模式创建任务 | 不产生 `kind: 'quote'` 的 ApprovalRequest；状态从 `draft` 直接进 `running`；`task.quoted` 事件仍然发出 |
| 免费模式 + 步骤重建（原 L377 分支） | 同样不问报价 |
| 非免费模式 | 仍然问一次（保持现状，回归） |
| 免费模式 relay / 续做 | 不问报价 |

**真机**：新建一条复刻任务 → 拆完步骤**直接开始跑**，不出现「确认报价，开工」卡；截图（步骤区 + 运行中状态）贴进 commit message。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(office): 免费模式下跳过报价确认，任务拆完直接开工`
- 更新 `docs/TASKS.md`；在 `docs/TASK-PROGRESS-AND-CANCEL.md` §2.3 加一句「报价门见本单」
