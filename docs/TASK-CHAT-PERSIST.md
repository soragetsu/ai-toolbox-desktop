# 任务书 · 对话落盘 + 历史裁剪（重启不丢，长对话不炸）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude（账号 A） ｜ 开始：2026-10-28 18:00 ｜ 完成：2026-10-28（893ed9d）

## 0. 一句话

对话现在只活在一个 `useState` 里（`useThreads.ts:86`），**重启即清空**；而且每轮把整条 thread 全量重发（`toHistory` 无裁剪）。
要做两件：**落盘到 `<userData>/chat/threads.json`**、**发送时按窗口裁剪**（保留最近 N 条 + 更早的摘要占位）。

## 1. 现状（已核实）

```ts
// apps/desktop/src/renderer/src/components/assistant/useThreads.ts
const [convs, setConvs] = useState<Conversation[]>(() => [newConversation()])
...
const history = toHistory([...(conv?.threads[tid] ?? []), user])
await window.toolbox.agent.chat(history, onEvent, …)
```

- 没有任何 `localStorage` / 主进程存盘 / `<userData>/chat/*`
- `toHistory` 不做裁剪 → 长对话必然撞上下文
- 侧栏「最近」里看到的条目其实是**办公室任务**，不是对话

## 2. 目标

1. **落盘**：`<userData>/chat/threads.json`，启动加载、变更后 debounce 写（300–500ms），原子写（先写临时文件再 rename，参考 `packages/office/src/node.ts` 的做法）。
2. **恢复**：启动后恢复全部对话与当前激活的那条；侧栏「最近」里能出现**恢复回来的对话**（与办公室任务去重规则不变，`recentChats` 已按 `taskId` 去重）。
3. **裁剪**：`toHistory` 改成有上限 —— 保留最近 **24 条**消息；更早的部分折成一条 system/摘要占位（例如「（更早 N 条对话已省略）」），保证总字符数不超过一个常量（建议 24000 字符）。**不要**丢掉 `files` / `workDir` 上下文（`withFileContext` 的产出必须原样保留）。
4. **健壮**：`threads.json` 损坏 / 版本不认识时**不崩**，备份坏文件为 `.bad-<ts>` 后从空开始，并在控制台警告。
5. 与任务的关系保持现状：`linkTask` / `adoptTask` 的逻辑不改。

## 3. 不要做

- 不要动 `packages/agent`（另一张单在把对话接 dsh 会话，会碰 `main/index.ts` 的 `agent:chat`；你们只碰**不同行**，冲突由后合并者解决）
- 不要改 `ExpertRunner` / `CoreChatOptions`
- 不要动办公室任务存档（`office/tasks/*.json`）
- 不要把 `threads.json` 写进仓库或 `data/`（它是用户私有状态，放 `userData/chat/`）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

新增用例（`apps/desktop/src/renderer/src/**/*.test.ts`，test 脚本已收这个 glob）：

| 用例 | 期望 |
| --- | --- |
| 存 → 读 往返 | 对话 id、标题、消息、`taskId`、`files` 全等 |
| 空文件 / 坏 JSON | 不崩，从空开始，坏文件被改名 |
| 25 条消息的 thread | `toHistory` 返回 ≤24 条 + 1 条省略占位 |
| 超长单条消息 | 总字符仍 ≤ 上限（截断单条而不是整条丢） |
| 带 `files` 的消息 | `withFileContext` 的文件段完整保留 |

真机：发 2 轮对话 → 关闭 App → 重开 → 对话还在、能继续；`%APPDATA%\AI 工具箱\chat\threads.json` 存在且可读。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(chat): 对话落盘到 userData/chat 并在发送时裁剪历史`
- 更新 `docs/TASKS.md`
