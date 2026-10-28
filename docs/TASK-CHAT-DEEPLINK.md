# 任务书 · `#/chat?task=<id>` 在已处于对话页时不触发 adoptTask（深链限制）

> 状态：**已完成（未真机验证）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude Sonnet 5.5（本会话，2026-10-28 17:05 开始） ｜ 开始：2026-10-28 17:05 ｜ 完成：2026-10-28（982ac25，未真机验证）

## 0. 一句话

从办公室点「回到对话」已经修好（`d150000`）；但**同一个机制的另一个入口**还坏着：
在**已经处于 `#/chat` 页**时，`#/chat?task=<id>` 不会触发 `adoptTask`，等于「带任务 id 打开对话」第二次起无效。

## 1. 证据

`d150000` 的实测记录（Electron 真窗口）：

- 修复后：`go()` 前 `{page:'office', hash:'#/office?rail=open'}` → `go()` 后 `{page:'chat', hash:'#/chat'}`，跨页正常。
- 同一机制实测到的另一个入口：**「`#/chat?task=` 在已处于 chat 页时不触发 adoptTask」**。
  即：`go('chat', 'task=xxx')` 只在「从别的页切到 chat」时生效，同页改 query 无效。

## 2. 目标

1. 在对话页内，query 的 `task=` 变化也要重新消费（与 BACKTOCCHAT 里「按 query 对象记录已消费」同一思路）。
2. 深链 `#/chat?task=<id>` 从任何页面打开都能 work；重复点同一条也要 work。
3. 不改变「没有 task 参数时正常打开最近会话」的行为。

## 3. 不要做

- 不要动办公室页的 `?task=` 聚焦逻辑（`lib/office-focus.ts` 已稳定）
- 不要动 `openTaskChat` 的接线（`d150000` 刚修好）
- 不要改成轮询 / 定时器

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

人工（Electron 真窗口）：
1. 在对话页手动改 hash 为 `#/chat?task=<已有任务的 id>` → 能切到该任务的会话（或按既有规则预填）
2. 同一条连做两次都有效
3. 不带 `task=` 时行为不变

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(chat): #/chat?task= 在对话页内也重新消费`
- 更新 `docs/TASKS.md`