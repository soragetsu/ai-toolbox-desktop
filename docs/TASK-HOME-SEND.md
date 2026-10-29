# 任务书 · 首页两个接线 bug：@成员跳回历史会话 / 发任务不直接发送

> 状态：**已完成（真机待验）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：子代理(Sonnet 5.5) ｜ 开始：2026-10-30 02:06 ｜ 完成：2026-10-30 02:09

## 0. 一句话

老板在首页点「@成员」会**跳回上次的对话**而不是打开成员选择；在首页输入任务点发送**只生成草稿不发送**。两个都是 `App.tsx` 的接线问题。

## 1. 现状与证据

### ① @成员 → 跳回历史会话

```tsx
// apps/desktop/src/renderer/src/App.tsx:133
<HomePage busy={anyBusy} onExperts={() => go('chat')} onDraft={…} />
```

`go('chat')` 只是切到聊天页；而 `useThreads` 加载时会从快照恢复上次的会话：

```ts
// apps/desktop/src/renderer/src/components/assistant/useThreads.ts:206
const wanted = snap?.active && merged.some((c) => c.id === snap.active) ? snap.active : merged[0].id
```

所以「点成员」实际效果 = 回到上一次那个对话。

### ② 发任务不直接发送

```tsx
// apps/desktop/src/renderer/src/App.tsx:133
onDraft={(next) => { reset(); setDraft(next); go('chat') }}
```

只建了草稿并跳页，**没有调用 `send`**。按钮文案自己写明了：

```tsx
// apps/desktop/src/renderer/src/pages/Home.tsx:86
title="进入对话草稿，不会直接发送"  aria-label="进入对话草稿"
```

而 `send` 已具备完整能力：

```ts
// useThreads.ts:231
const send = useCallback(async (tid: ThreadId, text: string, mentions: string[] = [], files: TaskFile[] = [], workDir?: string) => { … }
```

## 2. 要做什么

### 2.1 首页「成员」按钮 → 开新对话

`App.tsx`：

```tsx
onExperts={() => { reset(); go('chat') }}
```

要求：点完进到聊天页时是**新对话**（空），能看到成员列表 / 可以 @ 人；不再恢复上次会话。
（`reset()` 已实现「当前会话是空的就复用，否则新开一段」，直接用它。）

### 2.2 首页发送 → 直接发出去

`App.tsx`：

```tsx
onSend={(next) => { reset(); go('chat'); send('main', next.text, next.mentions ?? [], next.files, next.workDir) }}
```

（`tid` 用聊天页主线程的 id，与 `ExpertHall` 内现有调用保持一致，先照它现在的写法抄。）

`ChatDraft` 若没有 `mentions` 字段就不传；`@成员` 由 `send` 内部的 `resolveEmployee` / `resolveExpertMentions` 解析。

### 2.3 文案与可访问性

`pages/Home.tsx`：

- 发送按钮 `title` / `aria-label`：改成「发送任务」（去掉「不会直接发送」「进入对话草稿」）
- `data-testid="home-task-submit"` 保留
- Enter 键行为与点击一致（已是 `submit()`，确认走的是同一个发送路径）

### 2.4 模板卡保持原样

模板卡点击仍然是「填入输入框」不改 —— 这条不要动。

## 3. 不要做

- 不要改 `useThreads` 的会话恢复逻辑（别的地方依赖它）
- 不要改 `ExpertHall` 的内部结构
- 不要动 `office` / `plugins` / 后端
- 不要新增路由

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

单测（渲染层，按现有测试写法）：

| 用例 | 期望 |
| --- | --- |
| 点「成员」 | 调用 `reset()` + 导航到 chat（mock） |
| 在首页输入文字点发送 | 调用 `send('main', 文本, …)`，且只调用一次 |
| 空输入 | 发送按钮禁用，不调用 `send` |

**真机（必须）**：

1. 首页点「成员」→ 进到**空白新对话**（能看到成员），不是上次的对话
2. 首页输入「给新品扫地机做一套 618 主图」→ 点发送 → **立刻出现在对话里并开始执行**（不是只填了个草稿）
3. 两件事各截一张图贴进 commit message

## 5. 交付

- **在 worktree 里做**（共享 checkout 有过 stash 别人改动的事故）：
  ```bash
  git worktree add D:\dh\ai整合运行\wt-home-send -b wt-home-send fix/dsh-upstream-free-billing
  ```
  推 `wt-home-send`，由 DSH 合并
- 提交信息：`fix(desktop): 首页成员按钮开新对话、发送按钮直接发任务`
- 更新 `docs/TASKS.md`
