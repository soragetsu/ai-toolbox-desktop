# ADR-002 对话（专家团）改走 dsh 会话，不再自己拼 messages

## Status

**Accepted** — 2026-10-28。工单：[TASK-CHAT-DSH-ENGINE](../TASK-CHAT-DSH-ENGINE.md)。引擎侧已实现；真机（Electron + 真实模型）联调待做。
编号说明：`docs/adr/` 里已有 `ADR-002-artifact-read-fence.md`，本文件按工单指定的名字落盘，后续新 ADR 请从 003 起避开重号。

## Context

两条 agent 通道并存：

| 路径 | 引擎 | 结果 |
| --- | --- | --- |
| 办公室任务 | `DshAdapter` → 会话 `office-<employeeId>@<taskId>` | 落盘 `session.v4.jsonl`、`session/resume`、压缩、工具流水 |
| 对话（专家团） | `ExpertRunner` → `core.chat(messages)` 直连 | 每轮自己拼全量 messages，无会话、无落盘、无压缩 |

对话越长越吃亏：全量历史每轮重发、没有压缩、没有工具流水。另一张单（TASK-CHAT-PERSIST）已把对话 UI 数据落到 `userData/chat/threads.json`，那只解决「重启后还在」，不解决上面这些。

## Decision

1. **一条对话 = 一个 dsh 会话**，id 为 `chat-<conversationId>`（`chatSessionIdOf`，`packages/agent/src/dsh/session-ids.ts`，与办公室的 `taskSessionIdOf` 并列）。id 只允许字母 / 数字 / 下划线 / 连字符、≤80 字符，非法即拒绝。
   同一对话里的**私聊**是另一条独立历史，所以每位专家各一个会话：`chat-<id>_dm_<expert>`。
2. **默认走 dsh**；`ExpertRunner` 每轮先问会话引擎 `ready()`。没有引擎（高级模式没生效 / 已降级到兼容模式）、没带对话 id、id 非法、dsh 起不来（未安装 / 内核起不来 / 离线）都**回退直连**，并在该轮 `speaker` 事件上写 `engine: 'direct'` 与 `reason`；走 dsh 的轮次写 `engine: 'dsh'` 与 `sessionId`。同一对话前后换引擎一定留痕。
3. **生命周期**（`ChatSessionTracker`，可注入时钟）：闲置超过 **30 分钟**，或会话里已累计 **20 条**用户消息（第 21 条）时，下次使用前**重建**——换一个新 session id（`chat-<id>.<后缀>`），把此前历史折叠进新会话的第一条提示。旧会话由 dsh 持久化保留，重建只换会话不删历史；`speaker` 事件带 `rebuilt: 'idle' | 'length' | 'engine'`。
4. **与任务的关系**：任务仍用 `office-<emp>@<taskId>`，对话 session 不借给任务；对话里 @员工 派活由办公室任务承载。`chat-` 与 `office-` 前缀互斥，`baseSessionIdOf` / `taskSessionIdOf` 一行未动。
5. **工具**：dsh 的工具集在进程启动时由 patch 决定，没法按轮换。做法是：
   - patch 里对 `chat-` 会话只开放「对话可用桥接工具」的并集（排除办公室专用的 `handoff_to`、`request_shell`），内置读写 / 命令工具一个都没有；
   - **执行时**再由当前专家本轮的工具集收窄（`DshBridge.chatToolOf`）：不在当前专家工具集里的调用直接拒绝，「当前专家没有工具 X」。
   模型看到的 schema 因此比实际能用的多，被拒后会改道；这是 dsh 不支持按轮工具的代价。
6. **交接**：专家团群聊里的交接工具在 dsh 上叫 `expert_handoff`（`handoff_to` 已被办公室的「交给员工」占用，同名 schema 不同）。直连里交接后立即中止本段；dsh 没有取消，改为让本轮自然收尾。
7. **主进程**只在 `agent:chat` 里选引擎：`dsh` 在且内核没降级就把它当 `sessions` 注入；渲染层传来的同名字段一律覆盖。渲染层只多传一个 `conversationId`，不碰 dsh 协议。

## 被否决的方案：只做 `threads.json` 持久化

能存，也能重启后接着看，但：

- 模型侧仍然每轮重发全量历史，没有压缩——对话一长就撞上下文或烧 token；
- 没有工具流水（哪次工具调用返回了什么只存在于渲染层）；
- 要再写一遍「历史怎么截断 / 怎么摘要」的上下文管理，和 dsh 已有的重复，还会和任务侧的实现分叉。

持久化仍然需要（UI 要显示历史），但它是**展示层**的事；会话上下文交给 dsh。两者并存，不冲突。

## Consequences

- 长对话有压缩与落盘；对话与任务共用同一内核，行为一致。
- **直连期间的轮次不在 dsh 会话里**。因此直连后再回到 dsh 时必须重建会话（`rebuilt: 'engine'`），把历史折叠进新会话，否则 dsh 会悄悄少几轮上下文。
- **迁移**：旧对话只存在于内存（或已落盘到 `threads.json`），没有 dsh 会话。首次使用即新建 `chat-<id>`，渲染层随请求带的全量历史折叠进第一条提示；之后每轮只发新消息。不需要数据迁移。
- **应用重启后**内存里的跟踪器是空的：第一轮仍用 `chat-<id>`，dsh 里若已有这个会话会触发 `already exists` → `session/resume`（`promptSession` 已有处理），历史会被再折叠一次（重复一份上下文，无害但费 token），累计条数也从 0 重新数。接受这个代价，换来不引入新的持久化状态。
- 每段发言都带「本轮角色设定」（专家 system prompt）作为提示前缀，因为 dsh 会话只有一个全局人设；会话里会累积这些前缀，靠 dsh 的压缩兜底。
- 用户消息里的图片块（`parts`）暂不经 dsh 会话传递，只传文本。
- 取舍：回退直连会让该轮没有压缩与落盘（可见，有 `engine: 'direct'` 标记）；不为了「不丢」而阻塞用户发消息。
- 会话中途失败（已有产出）不会回退直连：重跑可能重复副作用，直接报错，与 `AgentCore` 对工具副作用的处理一致。
