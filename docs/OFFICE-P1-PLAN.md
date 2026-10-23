# 办公室 P1 实施路线（交接用）

> 2026-10-24。给接手开发的智能体看，自包含。总方案见 [OFFICE-PLAN.md](OFFICE-PLAN.md)，dsh 摸底结论见 PR #42 的 `docs/DSH.md`「P0 摸底结论」，场景与原型规格见 PR #41 的 [OFFICE-DEMO-BRIEF.md](OFFICE-DEMO-BRIEF.md)。

## 0. 前置条件

1. **先合并 #42（`spike/dsh-latest`）**，再合并 #41（`docs/office-plan-v2`）。P1 依赖 #42 的三样东西：dsh 0.2.1-rc.3、`/tools/invoke` 请求体里的 `sessionId` / `callId`、`agent:installDsh` 按需下载。
2. 所有 P1 分支都从合并后的 `origin/main` 拉，一人一个 worktree（见 CLAUDE.md）。
3. 原型以 #41 为准（用户 2026-10-24 确认）：`docs/OFFICE-DEMO-BRIEF.md` 的规格 + `docs/office-mockups/` 的 v3 示例图（及其中“已知问题”）。`feat/office-studio` 和 `feat/office-pixel` 以它为视觉参考。

## 1. 已定的约束（不要再讨论）

- **员工 = 会话，同一个 dsh 进程**（#42 §2 实测）。每个员工一个固定 `sessionId = office-<expertId>`；在 `toolbox-bridge` 插件的 `agent/created` 里按员工调用 `agent.ctx.tools.restrict({ allow })`；人设放进会话第一条提示。只有需要换模型或强隔离时才考虑员工 = 进程，P1 不做。
- **经理派活先走宿主**：由 TaskService 直接对员工会话发 `session/prompt`，更可控。dsh 的 spawn 子代理（`subagent.started/finished`）留到 P2 再用。
- **内置 bash / 文件 / 工作目录工具继续禁用**。`tools/pre-execute` 钩子只做兜底（一律拒绝，并记审计）。
- **审批只放在宿主**：dsh 侧在 `DshBridge.invokeTool`（`packages/agent/src/dsh/bridge.ts`，`tool.def.run` 之前，#42 已留注释）；Direct 侧在 `direct-adapter.ts` 的 `tool.run` 之前。两边调同一个 `ApprovalGate.check()`。不要用 dsh 的 `ask`：sdk-minimal 下它会直接变成拒绝。
- **积分先不算**（用户 2026-10-24 定）。CostRouter 只记录"走云端还是自用 API"和调用次数，`Quote` / `Spend` 的积分字段保留、先填 0，不要自己定价。
- **少儿模式不改计费和审批**，只隐藏工具入口。
- **保留 DirectAdapter 兜底**：dsh 没装、下载失败或是 mac 平台时，办公室要能用 Direct 跑完整流程。

## 2. 分期与分支

| 顺序 | 分支 | 内容 | 依赖 | 能否并行 |
| --- | --- | --- | --- | --- |
| P1-1 | `feat/office-core` | `packages/office`（类型 + TaskService + ApprovalGate + CostRouter + 员工注册表），纯 TS，不碰界面 | #42 合并 | 先做 |
| P1-2 | `feat/office-host` | 主进程接线：`office:*` IPC、preload、`lib/mock.ts`；DshBridge / DirectAdapter 接入 ApprovalGate；`toolbox-bridge` 插件按员工 restrict；plugin-sdk 新增 `requiresApproval` / `estimate` | P1-1 的类型定稿（可以先合 P1-1 的类型提交） | 类型定稿后可以和 P1-3 并行 |
| P1-3 | `feat/office-studio` | `components/office/`：共用组件（审批卡、操作窗口浮层、头顶气泡、任务进度）+ 成人版等距 2.5D 场景，接 `window.toolbox.office`；没有后端时用 mock | P1-1 类型 + #41 原型 | 可以和 P1-2 并行 |
| P2 | `feat/office-pixel` | 少儿版像素场景，复用 P1-3 的共用组件 | P1-3 | — |
| P3 | `feat/office-kid` | 少儿模式开关 + 家长周报 | P1-3 | 可以和 P2 并行 |
| 之后 | `feat/analyze`、`feat/clone` | 员工"爆款导演"，见 CLONE-PIPELINE.md | P1-2 | — |

每个分支做完就开 PR，不合并，并在 CLAUDE.md 分工表里登记（单独一个提交）。

## 3. P1-1 `feat/office-core` 细节

### 3.1 目录

```
packages/office/
  package.json          # @toolbox/office，只依赖 @toolbox/plugin-sdk
  src/
    types.ts            # OfficeState、Task、Step、Employee、OfficeEvent、Quote、Spend、ApprovalRequest
    employees.ts        # 员工注册表：expertId → { sessionId, tools[], persona, decor }，复用 packages/agent/src/experts.ts 的专家定义
    task-service.ts     # 任务状态机 + 持久化 + 恢复
    approval-gate.ts    # check() / resolve()，单次批准 / 本任务内同类都批准
    cost-router.ts      # 决定云端还是自用 API，记次数；积分先填 0
    state.ts            # 由事件归约出 OfficeState（纯函数，界面和测试共用）
    index.ts
  test/                 # node:test 或仓库现有的测试框架，全部离线
```

### 3.2 类型要点

- `Task` 沿用 OFFICE-PLAN §3.1 的定义；状态包括 `draft → quoted → running ⇄ waiting_approval → done / failed / canceled`。
- `OfficeEvent` 是界面唯一的数据来源，至少包括：`task.created`、`task.quoted`、`step.started`、`step.progress`、`step.output`、`step.failed`、`step.retry`、`approval.requested`、`approval.resolved`、`employee.status`（idle / walking / working / waiting_approval / handoff / celebrating）、`handoff`、`brief.ready`。**员工状态和原型的角色状态机一一对应**，字段名对照 OFFICE-DEMO-BRIEF.md §7 / §8。
- `state.ts` 的 `reduce(state, event)` 是纯函数；界面只订阅事件、自己归约，不直接调 TaskService 的内部方法。

### 3.3 TaskService

- 持久化在 `<userData>/office/tasks/<id>.json`，每次状态变化都原子写入（先写临时文件再 rename）。启动时加载未完成的任务，标成 `failed`（原因写"应用重启"），由用户点"继续"后从失败步骤重跑。
- 拆解：经理会话产出步骤列表（结构化 JSON），TaskService 校验后写进 `steps`，再进入 `quoted` 等老板确认。报价确认本身就是一次审批。
- 执行：按依赖派给员工会话；同一个员工串行，不同员工并行。
- 失败：自动重试最多 2 次，仍失败才提示老板。
- 取消：结束该员工会话（dsh 没有 cancel；进程内的 `agent.cancel()` #42 没有实测，P1 先不用），并把任务标成 `canceled`。

### 3.4 ApprovalGate

```ts
check(req: { tool: ToolDefinition; input: unknown; sessionId?: string; callId?: string; route: 'cloud' | 'byok' }): Promise<{ ok: true } | { ok: false; error: string }>
resolve(approvalId: string, decision: 'approve' | 'approve_same_kind' | 'reject'): void
```

- 只有 `requiresApproval` 为真（可以是函数，按 input 判断）的工具才停下来；其余直接放行。
- 通过 `sessionId` 找到员工和任务，发出 `approval.requested`，任务进入 `waiting_approval`，**只阻塞这一个员工**。
- 选"本任务内同类都批准"时，记住 `(taskId, tool.name)`，任务结束后清掉。
- 被拒绝时返回 `{ ok: false, error: '老板拒绝：…' }`。dsh 会把它记成 `isError` 的 tool/result，让模型自己找替代做法。

### 3.5 验收

- 单测覆盖：状态机的合法 / 非法转换；重启恢复；审批的单次批准、同类都批准、拒绝；并行员工互不阻塞；`reduce` 跑完原型同款脚本后得到预期的最终状态。
- `pnpm -r --no-bail typecheck && pnpm build` 通过。

## 4. P1-2 `feat/office-host` 细节

- plugin-sdk 的 `ToolDefinition` 新增两个可选字段：`requiresApproval?: boolean | ((input) => boolean)`、`estimate?: (input, route) => Quote`。不改已有字段。先给会扣费或对外发送的工具标上：`image.generate`、生视频、`editor` 的 ASR / TTS、`douyin.draftUpload`、获客自动回复。
- `DshBridge.invokeTool` 和 `DirectAdapter` 的 `tool.run` 之前各加一行 `await gate.check(...)`。
- `toolbox-bridge` 插件：在 `agent/created` 里按员工注册表 restrict 工具（未知工具名会让 `restrict` 抛错，要先过滤成已注册的工具）。
- IPC：`office:createTask`、`office:confirmQuote`、`office:resolveApproval`、`office:cancelTask`、`office:resumeTask`、`office:listTasks`，事件推送用 `office:event`。**同步更新 `lib/mock.ts`**，mock 里用一段假脚本回放事件，否则浏览器预览会白屏。
- 验收：用 #42 的 `dsh:probe` 假模型，端到端跑完"下任务 → 报价 → 审批 → 两员工并行 → 一步失败重试 → 简报"；dsh 不可用时 Direct 也能跑通同一条流程。

## 5. P1-3 `feat/office-studio` 细节

- 视觉以 #41 的原型为准（先读 OFFICE-DEMO-BRIEF.md 和 `docs/office-mockups/`），规格见 OFFICE-DEMO-BRIEF.md：等距 2.5D，Kenney Furniture Kit（CC0），角色是 B「小屏仔」。
- 执行信息放在场景里：头顶气泡（进度、花费）、点员工打开操作窗口浮层、老板门口的审批卡。**不做仪表盘**。
- 只消费 `office:event` 和 `reduce()`；共用组件放 `components/office/shared/`，P2 像素版直接复用。
- 现有五个工具页保留，作为"专业模式"入口，放在办公室之外（OFFICE-PLAN §9 的建议）。

## 6. 还没解决、需要用户的

- DeepSeek Key：真实模型和真实 Search API 都还没测过（#42 只用了假模型）。接法按 DeepSeek 官方文档实现（用户 2026-10-24 定），测试仍用假模型 / mock。
- 联网搜索单价和积分换算：等用户决定开始计费时再定，P1 不做。
- dsh 安装包上传 CDN、接 CI、mac 组件包：放进独立的发版任务，不阻塞 P1。
