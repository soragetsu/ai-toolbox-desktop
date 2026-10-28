# 任务书 · 办公室三个「点不进去」：产出打不开 / 找不到原始对话 / 最近任务不聚焦

> 状态：**已完成（未真机点击验证）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude Sonnet 5.5（本会话，2026-10-28 15:37 开始） ｜ 开始：2026-10-28 15:37 ｜ 完成：2026-10-28（功能提交 9397e80）

## 0. 一句话

老板在办公室页卡住了三件事：**产出卡点了没反应**、**回不到任务最初的对话**、**侧栏「最近」点任务只是回到办公室但没聚焦到那条任务**。
三件都要在 dev 里用真实任务复现后修掉，验收以真机点击为准。

## 1. 现象（2026-10-28 早，`task_mvr8kr83_1`）

1. 右侧数据栏「产出」里的卡片点下去没有任何反应（不弹预览、不报错）。
2. 找不到任何入口回到「创建这条任务的那个对话」——对话页里只有新建的会话列表，任务卡上没有回链。
3. 侧栏「最近」点一条办公室任务，页面只是停在/回到办公室，右侧并没有显示那条任务的步骤与产出。

### 1.1 老板 15:2x 复现补充（截图佐证）

- 右侧「产出」已经能列出 **17 条**（说明产出持久化已生效），可见的有 `structure.json` / `analysis.json` / `timeline.json` / `拆片报告.md` / `template.json` 等。
- **只有 json 点得开**：点 `analysis.json` 会弹窗，视频 / 图片 / 其它类型点了没有窗。
- 点侧栏「最近」那条任务，右侧确实显示了一张任务卡（有「← 全部任务」和标题），但**不是刚点的那一条**——停在原来的活动任务上。

所以两个怀疑要写进日志验证：

1. `outputPreviewKind(out)` 对不同 `kind` 的分支：`video` / `image` 走 `setViewer(true)` → `OutputViewer`；`other` 走 `openInFolder`（直接开资源管理器，不弹窗）。若 `kind` 判成 `other`，表现就是「点了没窗」；若判成 `text` 才能弹（json/md 正是 text）。
2. 「最近」聚焦：`OfficePage.tsx` 的 `autoTask` ref 只在 `q` 变化时同步，且聚焦 effect 里 `if (id && state.tasks[id])` 才 `setFocus`；要确认点击后 `q.get('task')` 是否真是被点的那条 id（可能 `officeTaskQuery` 没被 `go()` 拼进 hash，或被 `recentChats` 分支抢走）。

**复现请开控制台**：点「最近」打印 `location.hash`，点产出打印 `out.kind` 与 `outputPreviewKind(out)`，把结果写进 commit message。
## 2. 代码定位（逐个查，不要凭猜）

### A 产出卡点击

- 卡片：`components/office/shared/OfficeRail.tsx:196` → `onClick={() => act.openOutput(o.id)}`
- 动作：`components/office/OfficePage.tsx:231`
  ```ts
  openOutput: (id) => { const s = store.get(); const n = s.outputs.findIndex((o) => o.id === id); if (n >= 0) setOpen({ kind: 'output', id, slot: n + 1 }) }
  ```
- 弹层：`OfficePage.tsx:210-212`
  ```ts
  } else if (open.kind === 'output') {
    const o = state.outputs.find((x) => x.id === open.id)
    if (o) overlay = box(o.name, <OutputPreview .../>, 320, 'done', '成果墙')
  }
  ```
  **注意 `if (o)`：找不到记录就静默什么都不画** —— 这就是「没反应」的典型形态。
- 预览：`components/office/shared/overlays.tsx:299` `OutputPreview` → 点击 `setViewer(true)` → `OutputViewer`。

要查的三条：
1. 点击时 `store.get().outputs` 里到底有没有这条 id（加临时日志或断点）；没有的话是 `restore`/`addOutput` 的问题（见 `packages/office/src/{state,task-service}.ts` 的 `outputRecords`）。
2. `open` 设了但 `state.outputs` 里找不到 → 补一条「记录已过期，点「在文件夹中显示」」的可见提示，而不是静默。
3. `OutputViewer` 对 `kind: 'video'` 的渲染是否会因 `ref` 为空/协议 404 而空白（`assets.ts` 的白名单已含 `workspaces/`）。

### B 回到原始对话

- 任务的对话在 `recentChats`（`Sidebar.tsx:104` 有 `chat.taskId` 关联）；`App.tsx:109` 有 `openChat(id)`。
- 需求：任务卡（`OfficeRail.tsx` 的 `Focus`）加一个「回到对话」按钮：
  - 有 `chat.taskId === task.id` 的会话 → `openChat(chat.id)`（跳 `#/chat` 并选中该会话）
  - 没有 → 按钮显示为不可用并给 tooltip「这条任务是从办公室直接下达的」
- 需要把 `openChat` 通过 `RailActions` 或新回调传进 `OfficeRail`（注意 `OfficePage` 目前拿不到 App 的 `openChat`，可能要经 `App.tsx` 传 prop 或在 office 内部用 `location.hash` 触发）。

### C 最近任务不聚焦

- `Sidebar.tsx:107` → `onChange('office', officeTaskQuery(task.id))`（`task=<id>`，`lib/office-navigation.ts`）
- `App.tsx:94-97` `go()`：`history.replaceState(...)` + `notifyRouteQueryChanged()` + `setPage(p)`
- `OfficePage.tsx:26-30`：`useState(() => routeQuery(location))` + `subscribeRouteQuery(window, …)`
- `OfficePage.tsx:78-80`：`autoTask = useRef(q.get('task'))`，effect 里 **消费一次后置 null**

要查的三条：
1. 已经在 `#/office` 上再点「最近」时，`replaceState` 之后组件是否真的重渲染并读到新 `q`（`notifyRouteQueryChanged` 是否在 `go()` 执行到）。
2. 同一任务连点两次，`autoTask.current` 已被置空 → 第二次没反应；应改成「每次 query 变化都重新消费」。
3. 右栏在小窗口（<1200px）默认折叠，聚焦后是否需要 `setRailOpen(true)` 才看得见。

## 3. 不要做

- 不要改 `outputsOf()` / `toolbox-asset://` 白名单（刚修好）
- 不要动 `packages/office` 的持久化结构（`outputRecords` 刚落地）
- 不要重排办公室布局或改视觉，只修「点不进去」
- 不要为了「有反应」而伪造产出卡片

## 4. 验收（必须真机过一遍）

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/office test
pnpm --filter @toolbox/desktop test
pnpm build
```

人工（用 `task_mvr8kr83_1` 或新跑一条）：
1. 点右侧「产出」里的视频卡 → **弹出预览并能播**；找不到记录时给明确提示，不再静默
2. 任务卡上有「回到对话」，点了能打开当初下任务的会话；没有会话时明确置灰
3. 在对话页点侧栏「最近」里那条办公室任务 → 右侧直接显示它的步骤与产出（连点两次也一样）

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(office-ui): 产出卡点击兜底、任务卡回到对话、最近任务每次都能聚焦`
- 更新 `docs/TASKS.md`；真机验收结果写进提交信息（哪一条、点了之后看到什么）
