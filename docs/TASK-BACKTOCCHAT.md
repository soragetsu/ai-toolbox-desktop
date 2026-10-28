# 任务书 · 「回到对话」点了仍然没反应

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：DeepSeek（另一个窗口） ｜ 模型：**deepseek-flash（同模型，独立会话）** ｜ 接手人：DeepSeek（deepseek-flash，本会话） ｜ 开始：2026-10-28 16:08 ｜ 完成：2026-10-28 16:26（`d150000`）

## 0. 一句话

任务卡上的「回到对话」按下去，界面**没有任何可见变化**。要修到：点下去一定看得见「跳到了对话页」，并把任务目标作为草稿准备好（有链接会话时则选中那个会话）。

## 1. 已经改过什么（`86b91db`，别重复）

- 原按钮在产出区之后，且 `disabled={!chatId}` —— 无链接会话时点不动（**这是第一版没反应的原因，已修**）。
- 现在按钮在**标题下方**，永远可点，`onClick` → `act.openChatFor(task)` → `OfficePage` 的 `openChatFor` → App 传入的 `openTaskChat`。
- `openTaskChat`（`apps/desktop/src/renderer/src/App.tsx`）逻辑：
  ```ts
  const c = recentChats.find((x) => x.taskId === task.id)
  if (c) { switchTo(c.id); go('chat'); return }
  reset()
  setDraft({ text: task.goal || task.title, files: [] })
  go('chat')
  ```

**老板实测：仍然没反应。** 说明上面这条链里至少有一环没通。

## 2. 要查的四条（每条都要在控制台打日志确认）

| # | 可能断点 | 怎么确认 |
| --- | --- | --- |
| 1 | 按钮渲染的不是新版本（UI 没刷新 / 拿了旧 bundle） | 控制台看按钮 `data-testid="rail-back-to-chat"` 是否 `disabled`；顶部还是底部 |
| 2 | `act.openChatFor` 是 undefined（`OfficePage` 的 `RailActions` 里没接上） | 点击处 `console.log(typeof act.openChatFor, typeof openTaskChat)` |
| 3 | `openTaskChat` 被调用但 `go('chat')` 在「已经在 chat 页」时不触发重渲染（`page` 未变） | 打 `page` 前后值；打 `location.hash` |
| 4 | 已经跳到 chat，但 `reset()` + `setDraft(...)` 之后 `ExpertHall` 渲染成空页（草稿没被消费） | 打 `draft` 是否有值、`onDraftConsumed` 是否立刻被调用 |

## 3. 修法方向（按查到的断点选一个，不要全都改）

- 若断点在 3：`go()` 里除了 `setPage(p)`，再发一次「页面刷新信号」（例如把 `key` 加上一个自增序号，或在 `chat` 页监听一个 `openTaskChat` 事件），保证同页也能重渲染。
- 若断点在 4：`setDraft` 之后再 `go('chat')`，并确保 `ExpertHall` 在 `draft` 非空时优先显示草稿；`reset()` 放到渲染之后（或改成 `useEffect` 里清）。
- 若断点在 2：补 `RailActions.openChatFor` 的实现（`OfficePage.tsx` 238 行附近的对象里）。
- 若断点在 1：说明构建没生效，重新 `pnpm --filter @toolbox/desktop build` 再 `electron .`（**不要回退代码**）。

## 4. 验收（必须真机，不接受只跑测试）

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

人工，三条都要过：

1. 点「回到对话」→ **画面切到对话页**（能看到对话输入框），且输入框里出现这条任务的目标文字。
2. 若该任务有链接会话（侧栏「最近」里显示为对话的那条）→ 点进去是**那个会话**，不是新会话。
3. 从对话页再回办公室、再点一次「回到对话」→ 仍然有效（不能只第一次有效）。

## 5. 不要做

- 不要动产出预览 / `toolbox-media` / `toolbox-asset` 白名单
- 不要动 `packages/office` 持久化结构
- 不要为了「有反应」而伪造会话数据
- 不要在控制台留下 `console.log`（查完删掉）

## 6. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(office-ui): 回到对话确保跳转并预填任务目标`
- commit message 里写清：断点在哪一环、实际打出来的值是什么、怎么修的
- 更新 `docs/TASKS.md` 状态

## 7. 结论（2026-10-28，`d150000`）

**断点在第 2 环。** 真机（Electron 真窗口 + 隔离 APPDATA，Playwright 点
`[data-testid=rail-back-to-chat]`）用临时日志打出来的实际值：

| # | 实际值 | 判定 |
| --- | --- | --- |
| 1 按钮版本 | `{disabled: false, chatId: null, taskId: 'task_b2c_loose'}` | 通：已是新版按钮（标题下方、可点） |
| 2 回调接线 | App 侧 `{openChat: 'function', openTaskChat: 'function'}`；Office 侧 `{openChatFor: 'function', openTaskChat: 'undefined'}` | **断**：86b91db 在 App 里写了 `openTaskChat`，却没传给 `<OfficePage>` |
| 3 跳转 | 修复前一条 `go()` 日志都没有；修复后 `{'page: office, hash: #/office?rail=open'}` → `{'page: chat, hash: #/chat'}` | 通：跨页切换正常触发重渲染 |
| 4 草稿 | `{text: '把这条任务的目标填进对话输入框', files: []}`，`onDraftConsumed` 随后立即被调用 | 通 |

修法：只补接线 —— `App.tsx` 的 `<OfficePage … openTaskChat={openTaskChat} />`；`OfficePage.tsx`
的 props 注释改成「三个回调缺一不可，按钮始终可点，漏传只会静默没反应」。`go()` 与草稿链路未动。

附带记录（本次不改）：`#/chat?task=<id>` 的 `adoptTask` 只在 ExpertHall 挂载时跑一次，
已经处于 chat 页时再设同一个 hash 不会重渲染，因此那条深链在「已在 chat 页」时不生效 ——
这是 ?task= 路由自己的限制，与「回到对话」按钮无关（按钮只在办公室页可用，page 一定不是 chat）。

