# 任务书 · 对话落盘的缺口：全新用户第一次不写盘

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude（账号 A） ｜ 开始：2026-10-28 19:00 ｜ 完成：2026-10-28（c9a18ec）

## 0. 一句话

`useThreads` 的保存 effect 只在 `convs` / `active` **变更**时触发；全新配置下（只有一条空白对话，`isBlank` 过滤后为空）
effect 在 hydrate 完成前就跑过了 → **第一次不写盘**。结果是：新用户装了 App、没聊天就重启，看到的还是空会话（以为丢了）。

## 1. 现场（2026-10-28 18:40 实测）

- App 启动后等 12 秒，`%APPDATA%\AI 工具箱\chat\threads.json` **不存在**
- 在对话里发了一句之后才生成（`conversations=1`、3 条消息、`active=c-...`）
- 重启 App → 文件被正确读入并写回（mtime 更新、内容一致）→ 主链路没问题，**只是首启不落盘**

代码位置：`apps/desktop/src/renderer/src/components/assistant/useThreads.ts`

```ts
const hydrated = useRef(false)
useEffect(() => { … store.load().finally(() => { hydrated.current = true }) }, [commit])
useEffect(() => {
  if (!hydrated.current) return      // ← 首启时这次已经跑过，之后再不会跑
  const t = setTimeout(() => store.save({ active, conversations }), 400)
  …
}, [convs, active])
```

## 2. 目标

1. hydrate 完成后**强制保存一次**（哪怕 `conversations` 是空数组），保证 `<userData>/chat/threads.json` 在首启后存在。
2. 保存失败（IPC 不可用 / 磁盘只读）只在控制台警告，**不要阻塞界面**。
3. 不要引入额外轮询；仍保持 debounce。

## 3. 不要做

- 不要动 `main/chat-store.ts` 的格式（`version: 1`）与 `chat:load` / `chat:save` 的签名
- 不要动 `packages/agent`（另一张单在把对话接 dsh 会话）
- 不要顺手重排 `useThreads.ts` 的其它 effect（这个文件改的人多）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

新增/补充用例（`apps/desktop/src/renderer/src/components/assistant/useThreads.test.ts`）：

| 用例 | 期望 |
| --- | --- |
| hydrate 后无任何变更 | 调用了一次 `chat.save`，且 `conversations` 为 `[]` |
| hydrate 后连续两次变更 | 两次 debounce 合并成一次写（沿用现有行为） |
| `chat.save` 抛错 | 不崩、不阻塞界面，控制台有 warn |

真机：删掉 `%APPDATA%\AI 工具箱\chat\threads.json` → 启动 App（不聊天）→ 文件**已存在**且 `version=1`、`conversations: []`。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(chat): hydrate 完成后强制落盘一次，修全新用户首启不写盘`
- 更新 `docs/TASKS.md`
