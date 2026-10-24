# UI 重做接续开发交接（按 PR55 示例图验收）

> 2026-10-24。本文用于换一个开发工具 / 智能体后继续，不需要重新讨论方向。
> 核心原则：**PR55 的示例图是界面目标，实际页面截图是必要验收物。类型检查和构建通过不代表 UI 完成。**

## 1. 当前真实状态

- GitHub：`https://github.com/soragetsu/ai-toolbox-desktop`
- 当前 `main`：`13edf45`（合并 PR #56）。
- PR #55：UI 重做第一期示例图 v3，源提交 `8644a80`。
- PR #56：已把 PR55 的 v3 图、办公室方案和统一设计基线带入 `main`。
- PR1 分支 `feat/ui-calm`：**只在用户本机，未 push、未开 PR、未合并**。
  - worktree：`D:/dh/ai整合运行/ai-toolbox-ui-calm`
  - commit：`9f4faa6c437ffbfb4086304b7d629268a61c5236`
  - 类型检查与构建通过，但实际首页仍是旧工作台，对话仍是旧专家浮层。
  - **不要把它当成 PR55 的实现，不要原样合并。**
- 主工作区：`D:/dh/ai整合运行/ai-toolbox-desktop`
  - 用户未跟踪文件 `docs/CLONE-PIPELINE.md` 不属于本任务，不要修改、提交或删除。

## 2. 必读资料（都在当前 main）

按此顺序阅读：

1. `CLAUDE.md`：分支、worktree、提交、构建与协作规则。
2. `docs/ui-revamp/mockups-v3/README.md`：第一期视觉基线。
3. `docs/ui-revamp/mockups-v3/home.png`：首页与侧栏目标。
4. `docs/ui-revamp/mockups-v3/chat.png`：对话页与执行栏目标。
5. `docs/ui-revamp/mockups-v3/src/tokens.css`：颜色、圆角、阴影、字号、间距和尺寸。
6. `docs/ui-revamp/mockups-v3/src/home.html`、`chat.html`、`shell.css`、`sidebar.html`：示例结构参考，不是可直接搬进 React 的实现。
7. `docs/UI-REVAMP-PLAN.md`：信息架构、交互、路由兼容和功能红线。
8. `docs/UI-CALM-PLAN.md`：主题迁移、仓仓资源与基础组件。
9. 做办公室时再读 `docs/OFFICE-CALM-PLAN.md`。

视觉冲突时以 v3 为准。不要恢复暖灰旧主题、毛玻璃、小圆角或旧仪表盘首页。

## 3. 上次实施为什么偏了

上次把大量时间花在旧 `Settings`、旧 `ToolCard`、旧专家浮层和旧页面全局换皮上，同时明确排除了 `Home`、`Sidebar`、`ExpertHall` 的结构改造。因此即使构建通过，页面也不可能接近 PR55。

后续不得重复以下做法：

- 把“设计变量已落地”表述成“PR55 页面已完成”。
- 先给所有旧页面换皮，再开始新首页和新对话。
- 只报告测试 / 构建结果，不主动提供实际页面截图。
- 用静态 mockup 的 HTML 截图冒充应用真实页面。
- 未经截图对照就把 UI 任务标记为完成。

## 4. PR1 哪些可以复用

以最新 `origin/main` 开新分支。**不要直接合并整个 `9f4faa6`**；按需要读取或选择性带入以下内容：

可优先复用：

- `apps/desktop/src/renderer/src/styles/themes.css` 中的 v3 token 和浅 / 深主题。
- `apps/desktop/src/main/settings.ts`、`main/appearance.ts`、`preload/index.ts`、`renderer/public/boot.js`、`renderer/src/lib/appearance.tsx` 的旧主题归一化。
- `renderer/src/components/ui/Cangcang.tsx`、`Windmill.tsx`、`SideRail.tsx`。
- `renderer/src/assets/cangcang/` 和 `svg.d.ts`。
- `ui.tsx` 中确实会被新页面复用的基础组件样式。
- `Wallpaper.tsx` 的纯色背景方向。

按需复用，不作为新页面进度：

- 旧 `Settings.tsx` 外观分区改动。
- 旧 `ToolCard.tsx`、旧专家 `Avatar.tsx` 和浮层相关改动。
- 对旧首页产生效果的全局 CSS 兼容样式。

如果选择性复用拖慢新页面，宁可只抄 token / 资源，在新分支按现有代码风格重新接，不要为保留旧改动而扩大范围。

## 5. 接下来的任务顺序

### 任务 A：`feat/ui-shell-home` —— 新侧栏 + 新首页（先做这条）

目标是用户打开应用就能看见 PR55 的首页，而不是继续优化旧工作台。

主要落点：

- `apps/desktop/src/renderer/src/App.tsx`
- `apps/desktop/src/renderer/src/components/Sidebar.tsx`
- `apps/desktop/src/renderer/src/components/TitleBar.tsx`
- `apps/desktop/src/renderer/src/pages/Home.tsx`
- `apps/desktop/src/renderer/src/lib/nav.tsx`
- `apps/desktop/src/renderer/src/lib/mock.ts`（仅追加新页面必要数据）
- 新建 `components/home/`、`components/ui/` 内确实需要的组件。

必须实现：

- PR55 结构的侧栏：搜索、新建任务、素材库、自动任务、专业模式、团队、最近、底部账号。
- 首页仓仓主视觉、问候和状态、大输入框。
- 「1 大 + 2 小」模板卡及分类标签，使用 v3 的布局与层级。
- 待处理与最近产出区域。
- 模板点击只填草稿，不直接发送；首页提交先进入对话草稿流程。
- 真实复用现有资产 / 线索 / 账号数据；没有数据时用明确空状态，不伪造线上结果。
- 保留已有专业工具路由、离线模式、`#/float/*`、hash 一次性参数和减少动态能力。

边界：

- 本任务可以暂时保留可用专家入口，不能让用户无法进入旧对话。
- 素材库 / 自动任务若没有独立页面，不注册假页面；入口行为需明确，不可死按钮。
- 不做五个工具页、设置整页、登录页和办公室重写。
- 对话页结构在任务 B 完成，不在任务 A 中声称已完成。

任务 A 验收：

- 提供真实应用 `home` 的 1440×900 浅色截图，与 `mockups-v3/home.png` 并列对照。
- 另提供 1100×720 和深色截图，检查溢出、遮挡与可读性。
- 实际点击：模板填草稿、输入提交、各专业工具路由、专家入口、离线模式。
- `pnpm -r --no-bail typecheck && pnpm build` 通过。
- 报告中分列「视觉已对齐」「功能已验证」「尚未验证」，不能只写“完成”。

### 任务 B：`feat/ui-chat-execution` —— 新对话页 + 执行栏

任务 A 验收后进行。目标是 PR55 `chat.png`，不是给旧浮层换皮。

主要落点：

- 新建 `pages/Chat.tsx`。
- 改造 `components/assistant/ExpertHall.tsx`、`Thread.tsx`、`Composer.tsx`、`useThreads.ts`。
- 新建 `ExecutionRail.tsx`、`TaskCard.tsx`、`StepList.tsx`、`ApprovalBatchCard.tsx`、`OutputStrip.tsx`。
- 需要时新增 `lib/workspace.tsx`、`lib/chat-office.ts`，管理对话与办公室任务关联。

必须实现：

- 专家团从浮层迁为普通页面，保留 @ 点名、私聊、工具结果和图片预览。
- 页面结构、消息流、任务卡、积分、步骤、合并审批和产出对照 PR55。
- 纯聊天无执行栏；存在办公室任务时才出现执行栏。
- 对话和办公室目前仍是两套引擎，先做明确的 `threadId ↔ officeTaskId` 关联。
- 不从自然语言文本猜测步骤。先通过明确「交给办公室」操作调用 `office:createTask`，报价、审批、拒绝与产出走现有 `office:*` 和 mock。
- 当前积分可能仍为占位数据，必须显示「约」或「暂不计」，不能伪造真实扣费。
- `?experts` 旧预览入口映射到新对话；`#/float/*` 不受影响。

任务 B 验收：

- 提供真实应用 1440×900 的 `chat` 截图，与 `mockups-v3/chat.png` 并列对照。
- 实际跑通：首页草稿 → 对话 → 创建办公室任务 → 报价 → 单次批准 / 同类都批准 / 拒绝 → 产出。
- 验证纯聊天无右栏、有任务出现右栏、收起右栏、办公室互跳。
- 类型检查和构建通过；任何未跑通的路径必须明确写出。

### 任务 C：办公室（等 A、B 的实际页面验收后）

按 `docs/OFFICE-CALM-PLAN.md` 实施，顺序：

1. `feat/office-studio-calm`：白色工作室、仓仓员工、去户外、软投影、紧凑气泡与审批卡。
2. `feat/office-rail`：可收起轻数据栏、任务聚焦和成员页签。

办公室分支不改 `App.tsx`、Sidebar 和全局首页。保留拖拽派活、缩放、`?open=`、`?time=`、`?play`、`?noanim` 等现有契约。

## 6. 固定工程约束

- 每个任务独立分支、独立 worktree，不直接提交 `main`，不 force push。
- 开工前 `git fetch`，基于最新 `origin/main`。
- 不新增依赖，不下载或提交字体。HarmonyOS Sans SC / Inter 打包前先核对许可。
- 渲染进程不能直接用 Node API；新 IPC 必须同步 `lib/mock.ts`。
- 不改已有 IPC 签名和设置字段含义；新增设置加功能前缀。
- 不调用付费 API 做验收，使用现有 mock / 离线流程。
- 项目没有 desktop renderer 测试框架，不要为了本任务临时搭脚手架。
- 标准验证：
  ```bash
  pnpm -r --no-bail typecheck && pnpm build
  ```
- 新 worktree 缺依赖时：
  ```bash
  ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install
  ```

## 7. 给接续智能体的直接指令

先读本文和 PR55 图，不要重新规划产品方向，也不要继续旧 UI 换皮。确认当前 `main` 后，从「任务 A：新侧栏 + 新首页」开始，在独立 worktree 中实现。完成后必须运行真实页面、提供实际截图并与 PR55 对照，再报告测试结果。PR1 的 `9f4faa6` 只能选择性复用，不能原样合并或声称它已经实现 PR55。
