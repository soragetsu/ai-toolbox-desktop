# 任务书 · 交付审阅最小版：逐帧步进 + 时间点评论

> 状态：**正在做** ｜ 派发：**子代理执行** ｜ 执行者：DeepSeek（另一窗口） ｜ 模型：**deepseek-flash** ｜ 接手人：DeepSeek（deepseek-flash，本会话） ｜ 开始：2026-10-28 22:35 ｜ 完成：—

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
