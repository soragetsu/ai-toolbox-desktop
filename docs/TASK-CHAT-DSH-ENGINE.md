# 任务书 · 架构：对话（专家团）改走 dsh 会话，不再自己拼 messages

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude（账号 B） ｜ 开始：2026-10-28 20:03 ｜ 完成：2026-10-28 20:21（21241df）

## 0. 一句话（这不是补丁，是架构收口）

现在**两条 agent 通道并存**：任务走 dsh（有落盘 / 续接 / 压缩 / 工具流水），对话走 `ExpertRunner → AgentCore.chat(messages)` 的直连（什么都没有）。
要把对话也接到 dsh 会话上：**一条对话 = 一个 dsh session**，先写 ADR 再实现，含生命周期回收与无 dsh 时的回退。

## 1. 现状（已核实）

| 路径 | 引擎 | 结果 |
| --- | --- | --- |
| 办公室任务 | `DshAdapter` → session `office-<employeeId>@<taskId>` | 落盘 `session.v4.jsonl`、`session/resume`、压缩、工具流水 ✅ |
| 对话（专家团） | `ExpertRunner`（`packages/agent/src/experts-runner.ts:117`）→ `core.chat(convo)` | 每轮自己拼全量 messages，**无 session / 无落盘 / 无压缩** ❌ |

`useThreads.ts` 的对话也只是渲染层 `useState`（无持久化，重启即清空）。

## 2. 决策（已拍板，按这个写 ADR，不要再选）

1. **一条对话 = 一个 dsh session**，id 形如 `chat-<conversationId>`。
2. **默认都走 dsh**（不再区分「闲聊用直连」）；只有 dsh 不可用（未安装 / 内核起不来 / 离线）时回退到现有直连路径，并在事件里标 `engine: 'direct'`。
3. **生命周期**：对话 session 闲置 **30 分钟**或该对话超过 **20 条用户消息**时，下次使用前重建（旧内容由 dsh 持久化保留，重建只换 session，不丢历史）。
4. **与任务的关系**：任务仍用自己的 `office-<emp>@<taskId>`；对话里 @员工 派活时，派活这件事由办公室任务承载，**不把对话 session 借给任务**（避免两种上下文混写）。

## 3. 要交付

### 3.1 ADR

`docs/adr/ADR-002-chat-engine.md`（Nygard 五段），必须写清：
- 为什么对话要和任务用同一套内核（持久化 / 压缩 / 工具）
- 被否决的方案：只做 `threads.json` 持久化（能存，但仍无压缩与工具流水，且要再写一遍上下文管理）
- 生命周期与回退的取舍
- 迁移：旧对话（只存在于内存）在新架构下如何表现（首次使用即建 session，历史从内存迁入）

### 3.2 实现

- `ExpertRunner` / `CoreChatOptions`：把「拼 messages → core.chat」换成「确保 session → `session/prompt`」，事件流复用现有 `AgentEvent` 映射
- session 解析：`chatSessionIdOf(conversationId)`（纯函数，可单测），与 `office/` 的 `taskSessionIdOf` 并列，放 `packages/agent/src/` 或 `dsh/session-ids.ts`
- 回退：dsh 不可用时走老路径；**同一对话前后不能混用两种引擎而不留痕**（事件里带 `engine`）
- 重建策略：闲置 30 分钟 / 超过 20 条用户消息
- 主进程 `agent:chat` 只在**切换引擎的选择处**改（不要顺手重排这个 handler 的其它分支）

## 4. 不要做

- 不要动办公室任务的 session 命名与 `taskSessionIdOf`
- 不要动 `useThreads` 的 UI 数据结构（另一张单在做持久化；你们会同时碰 `main/index.ts` 的不同区域，冲突由后合并者解决）
- 不要把对话 session 复用给任务
- 不要在渲染层直接拼 dsh 协议（只能经主进程）

## 5. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/agent test
pnpm --filter @toolbox/desktop test
pnpm build
```

新增用例：

| 用例 | 期望 |
| --- | --- |
| `chatSessionIdOf('abc')` | `chat-abc`；非法 id 拒绝 |
| 同一对话连续三轮 | 用同一个 session id（可断言调用序列） |
| 第 21 条用户消息 | 触发重建（新 session id），历史仍在事件里可追溯 |
| dsh 不可用 | 回退直连，事件带 `engine: 'direct'` |
| 任务 session | 不受影响（回归） |

真机（Electron）：连发 3 轮对话 → 关闭 App → 重开 → 对话仍在、能继续（这一条依赖另一张持久化单，先把引擎侧做对，联调时一起验）。

## 6. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(agent): 对话改走 dsh 会话（ADR-002），含生命周期重建与直连回退`
- 更新 `docs/TASKS.md`；`docs/DSH.md` 补一节「对话也走 dsh」
