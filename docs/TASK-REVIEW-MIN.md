# 任务书 · 交付审阅最小版：逐帧步进 + 时间点评论

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：DeepSeek（另一窗口） ｜ 模型：**deepseek-flash** ｜ 接手人：DeepSeek（deepseek-flash，本会话） ｜ 开始：2026-10-28 22:35 ｜ 完成：2026-10-28 22:45

## 0. 一句话

客户看完成片说「第 12 秒字幕太快」时，我们只能靠他转述。要做两件最小的事：
**逐帧步进预览** + **在某一帧留一条评论**（存进任务，交付时可见）。设计见 [CLONE-HYPIT-BRIDGE](./CLONE-HYPIT-BRIDGE.md) §6。

## 1. 现状

- `components/OutputViewer.tsx` 能窗内播视频，但没有帧步进、没有时间码；
- `packages/office` 的 `Task` 没有评论结构；
- 客户反馈只能落在聊天里（而聊天是另一条线）。

## 2. 要做什么

### 2.1 数据：`Task.comments[]`

`packages/office/src/types.ts`：

```ts
export interface TaskComment {
  id: string
  atMs: number        // 时间点（毫秒）
  text: string
  by: 'boss' | 'employee' | 'client'
  createdAt: string   // ISO
  outputId?: string   // 针对哪个产出（可选）
}
// Task 增加 comments?: TaskComment[]
```
`packages/office/src/task-service.ts` 增加 `addComment(taskId, input)` / `removeComment(taskId, id)`，持久化随任务存档（`FileTaskStore` 已有原子写）。

### 2.2 预览：逐帧步进

`OutputViewer.tsx` 的视频播放器增加：

- `←` / `→` 一帧（1/fps 秒），`Shift+←/→` 十帧；
- 顶部显示时间码 `00:12.400 / 00:39.000`（毫秒三位）；
- 底部一条时间轴，点击可跳转，评论点用竖线标在时间轴上。

### 2.3 评论

- 在预览里按 `C`（或点按钮）→ 在当前时间点写一条评论；
- 右侧列出该任务所有评论（按时间升序），点击跳转到对应帧；
- 交付卡（`TaskCard` / 成果墙）显示评论条数；悬停可看最新一条。

## 3. 不要做

- 不要动 `plugins/*`（另三张单在改 `plugins/clone` 与 `plugins/render-kit`）
- 不要做多轨时间线 / 拖拽剪辑（那是 Studio 级别，不在本单）
- 不要改现有产出记录格式（`outputRecords`）
- 不要新增第三方依赖

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/office test
pnpm --filter @toolbox/desktop test
pnpm build
```

新增单测：

| 用例 | 期望 |
| --- | --- |
| `addComment` → 存档 → 重新 `init()` | 评论仍在，顺序正确 |
| 删除评论 | 只剩其它条，任务其它字段不变 |
| `atMs` 超视频时长 | 拒绝并给可读错误 |
| 时间码格式化（纯函数） | `12400` → `00:12.400` |

**真机**（Electron）：打开一条产出的 mp4 → 按 `→` 逐帧前进、时间码变化；在 3.2s 留评论 → 关掉重开 → 评论仍在、能跳回。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(office): 交付审阅最小版（逐帧步进 + 时间点评论）`
- 更新 `docs/TASKS.md`；在 `CLONE-HYPIT-BRIDGE.md` §6 补「已实现」与真机截图路径

## 6. 结果（2026-10-28 22:45，DeepSeek / deepseek-flash）

改了什么：

- `packages/office/src/types.ts`：`TaskComment` / `AddCommentInput`，`Task.comments?`，`OfficeApi.addComment?` / `removeComment?`
- `packages/office/src/task-service.ts`：`addComment` / `removeComment`
  - 按 `atMs` 升序；随 `FileTaskStore` 原子写存档；发 `task.snapshot`，界面立即拿到新评论
  - 空文本 / 非法时间点 / `atMs` 超出传入的 `durationMs` 一律拒绝，错误里带「39.5 秒 / 39.0 秒」这类可读数字
  - 不碰 `updatedAt`（评论不改变任务排序，删除后任务其它字段保持原样）
- `apps/desktop/src/renderer/src/lib/review.ts`（新，纯函数）+ `review.test.ts`：`formatTimecode` / `stepFrame` / `progressOf` / `timeAtRatio`
- `OutputViewer.tsx`：视频预览
  - `←` / `→` 一帧（30fps，落在整帧边界）、`Shift` 十帧
  - 时间码 `00:12.400 / 00:39.000`
  - 时间轴点击跳转，评论点按 `atMs` 标成竖线
  - `C`（或按钮）在当前帧留评论，Enter 保存、Shift+Enter 换行；右侧按时间升序列出，点击跳回，可删除
- `TaskCard.tsx` / `office/shared/overlays.tsx`：交付卡与成果墙显示「评论 N」，悬停看最新一条
- 为了让评论真的落到任务存档（而不只是界面内存）：`main/office.ts` 增加 `office:addComment` / `office:removeComment` 两个 IPC，`preload/index.ts` 暴露，`lib/office-mock.ts` 浏览器预览同步实现。
  **这是本单字面清单外唯一扩的一处**：`TaskService.addComment` 不加 IPC，渲染层够不到主进程的 TaskService，验收里的「关掉重开仍在」就不可能成立。

验收（本机）：

- `pnpm -r --no-bail typecheck` ✅
- `pnpm --filter @toolbox/office test` ✅ 75 tests（新增 3：存档重载顺序 / 删除 / 超时长拒绝）
- `pnpm --filter @toolbox/desktop test` ✅ 65 tests / 64 pass / 1 skip（新增 4：时间码 / 逐帧 / 时间轴）
- `pnpm build` ✅

真机（Electron 43.8.1 + Playwright，隔离 APPDATA；脚本 `D:\dh\ai整合运行\.tmp-review-e2e\check-review.mjs`，不入库）：

```text
PASS 按 → 一帧：00:00.000 / 00:05.000 → 00:00.033 / 00:05.000
PASS Shift+→ 十帧：00:00.033 / 00:05.000 → 00:00.367 / 00:05.000
PASS 按 ← 回退一帧：00:00.333 / 00:05.000
PASS 时间轴点击跳转：00:02.500 / 00:05.000
PASS 定位到 3.2s：00:03.200 / 00:05.000
PASS 3.2s 留评论：右侧 1 条、时间轴 1 个标记
PASS 点评论跳回：video.currentTime=3.200
PASS 存档：task.comments[0].atMs=3200，outputId=out_review
PASS 重开仍在：右侧「1 条」
PASS 重开后点击跳回：video.currentTime=3.200
PASS 成果墙显示评论数：· 评论 1
```

截图：[留评论](./screenshots/review-min/review-comment.png)、[重开后仍能跳回](./screenshots/review-min/review-relaunch.png)。

已知限制（如实写）：

- 浏览器拿不到真实帧率，逐帧按 30fps 走；25fps 成片每次步进仍约一帧，时间码以 `currentTime` 为准，不受影响。
- 评论存了 `outputId`，但右侧按本单 §2.3 列「该任务所有评论」；同一任务多条成片时暂未按产出分组。
- 浏览器预览（`lib/mock.ts`）的评论只在内存里，刷新丢失；真机走主进程存档。

