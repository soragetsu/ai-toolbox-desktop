# 任务书 · 对话 dsh 通道没接上：主进程没把 `sessions` 注入 `agent:chat`

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude（账号 A） ｜ 开始：2026-10-28 19:20 ｜ 完成：2026-10-28 19:5x（代码 `eaae86d`；真机三条由 DSH 在本机补验）

## 结论与真机证据

`eaae86d` 只改 7 行：抽出 `chatSessions()`（`chatDsh && core.status.mode === 'native'` 才返回），`agent:chat` 用它注入 `sessions`，`agentStatus` 加 `chatEngine`。引擎实现一行未动。

| # | 检查 | 结果 |
| --- | --- | --- |
| 1 | 发一句后出现 `chat-<对话 id>` 会话 | ✅ `dsh/sessions/…/chat-c-4f7e8n311bs`，与 `chat/threads.json` 的 `active` 一致 |
| 2 | 再发一句仍是同一会话 | ✅ 仍只有 1 个 `chat-` 目录；`session.v4.jsonl` 51.7 KB → 60.6 KB（19:53:33） |
| 3 | dsh 不可用时回退直连 | ✅ 临时把 `settings.json` 的 `advancedAgent` 置 false（dsh 进程 0）→ 正常对话（消息 3→7），且该会话文件**大小与时间戳完全不变**，证明没走 dsh；测完已恢复并重启 |

办公室任务未受影响（`office-*` 目录时间戳全不变）。

**回退测试的正确手段**：改 `settings.json` 的 `advancedAgent`，不要改名 `resources/bin/dsh` ——
dev 模式实际跑的是 `node_modules/@deepseek-ai/dsh/lib/bin.js`（`dshRuntimeDirs()` 的 hoisted 逻辑）。

## 0. 一句话

`21241df` 把「对话走 dsh 会话」的**引擎层**做完了（ADR-002、`chat-<id>` 命名、生命周期、`DshAdapter.ready/promptChat`），
但**主进程从没把 `sessions` 传给 `ExpertRunner`** —— 所以每一轮仍然落在 `direct` 车道，架构改动目前是「装上但没通电」。

## 1. 证据

三条链路对照：

- 渲染层：**已传** —— `useThreads.ts:282` `window.toolbox.agent.chat(history, onEvent, { conversationId: cid, … })`
- 引擎层：**已就绪** —— `experts-runner.ts` 的 `ExpertChatOptions.sessions?: ChatSessionEngine`，`Lane.engine` 只有 `sessions` 存在时才选 `'dsh'`
- 主进程：**没接** —— `apps/desktop/src/main/index.ts:327`
  ```ts
  await experts.chat(messages, …, { ...opts, ...(roster.length ? { roster } : {}) })
  ```
  `opts` 只有渲染层能传的字段，**`sessions` 是函数对象、只能主进程注入**，而这里没有 → `sessions === undefined` → 永远 `direct`。

`DshAdapter` 已经实现了 `ready()` / `promptChat()`（`dsh-adapter.ts`），只差把它作为 `sessions` 传进去。

## 2. 目标

1. `agent:chat` 里按 dsh 可用性注入：
   - dsh 组件存在时（沿用现有 `advancedAgent` / `dshInstalled` / adapter 实例的判断，不要新造开关）→ `sessions: dshAdapter`
   - 组件不在 / 初始化失败 → 不传（自然回退直连，保持现在的行为）
2. **不要提前 `ready()`**：让 `ExpertRunner` 自己调用（它已经处理 false 回退），避免每轮聊天都去启动内核。
3. `agentStatus`（IPC 已有）里补一个字段，说明对话当前走哪条车道（`chatEngine: 'dsh' | 'direct'`），方便界面/排查；取当前值即可，不要为此轮询。
4. 同一段对话连续多轮必须落到**同一个** `chat-<conversationId>`（引擎层已保证，这里只验证没接错 id）。

## 3. 不要做

- 不要动 `packages/agent` 的引擎实现（`session-ids.ts` / `experts-runner.ts` / `dsh-adapter.ts` 都不要改；如果发现非改不可，先停下来报告）
- 不要动办公室任务的 `office-<emp>@<taskId>`
- 不要为了让对话走 dsh 而忽略「未安装」的情况
- 不要动渲染层

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/agent test
pnpm --filter @toolbox/desktop test
pnpm build
```

真机（必须有，这是接线问题）：

1. 启动 App → 对话里发一句 → 检查 `%APPDATA%\AI 工具箱\dsh\sessions\` 下出现 `…-chat-<conversationId>` 目录（说明真的走了 dsh），且**没有**新建 `chat-` 以外的怪名字
2. 再发两句 → 仍是同一个 session 目录
3. 关掉 dsh（或临时把 `resources/bin/dsh` 改名）→ 再发一句 → 不崩、能回答（回退直连），`agentStatus.chatEngine === 'direct'`

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(desktop): 主进程把 DshAdapter 注入对话会话，打通 chat-* 车道`
- commit message 里写清三条真机结果；更新 `docs/TASKS.md` 与 `docs/DSH.md`（对话车道的开关点在哪一行）
