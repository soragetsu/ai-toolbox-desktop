# 获客 · 浏览器模式分工（B 助手 / C 托管）

> 方案见 [LEADS-BROWSER-PLAN.md](LEADS-BROWSER-PLAN.md)，「不做的部分」照旧，两边都要守住。
> 已定：A / B / C 放在**同一页**顶部切换（`Segmented`：官方企业号 / 浏览器助手 / 浏览器托管）。
> 共享契约：`plugins/leads/src/browser/types.ts`（本分支已提交）。改契约要先在对方的分支 / PR 里说明。

## 分支

```
feat/leads-keyword            A 档（已完成，本地 → 随本分支一起推送）
└─ feat/leads-browser         本文档 + 契约（基线）
   ├─ feat/leads-browser-assist   B 档 + 浏览器底座（另一个智能体）
   └─ feat/leads-browser-auto     C 档托管（本智能体）
```

```bash
git fetch
git worktree add ../ai-toolbox-leads-assist -b feat/leads-browser-assist origin/feat/leads-browser
```

合并顺序：**B 先合**（C 依赖它的底座），C 再 rebase 到 B 上。B 合并前，C 用假 `BrowserHost` 和纯单测开发，不等。

## B：浏览器助手 + 底座（`feat/leads-browser-assist`）

B 负责所有「和抖音页面打交道」的部分，C 只调用。

| 文件 | 内容 |
| --- | --- |
| `apps/desktop/src/main/douyin-browser.ts` | `WebContentsView`（分区 `persist:douyin`）嵌在主窗口获客页区域，渲染层通过 IPC 告知位置大小；实现 `BrowserHost` 全部方法（含 `submit` / `navigate` / `next`，C 档要用）；启动时 `setBrowserHost(host)` 注入插件。`main/index.ts` 只加注册的一两行 |
| `apps/desktop/src/preload/douyin-view.ts` | 只注入抖音窗口：按规则读 DOM 生成 `PageSnapshot`；受控的填入 / 点击发送 / 下一条。不暴露任何通用执行脚本的口子 |
| `plugins/leads/src/browser/host.ts` | `setBrowserHost` / `getBrowserHost`（未注入时抛「请先打开内置浏览器」） |
| `plugins/leads/src/browser/rules.ts` + 内置兜底规则 | 选择器规则，带版本号；启动拉 `/v1/leads/browser-rules`，失败用兜底 |
| `plugins/leads/src/browser/relevance.ts` | 实现 `ScoreVideo`（规则 + 边界样本 AI 复核，参考 `intent.ts`），同城加分 |
| `plugins/leads/src/browser/draft.ts` | 实现 `DraftText`：观点评论 / 意向回复 / 私信，过滤联系方式 |
| `plugins/leads/src/browser/daily.ts` | 每日计数 `DailyStats`，存 `dataDir/leads-browser.json`；导出 `recordFilled(kind)`、`recordSent(kind)`、`recordFailure()`、`today()` |
| `plugins/leads/src/browser/inbox.ts` | 互动收件箱 → 线索（`Lead.kind` 增加 `'browser'`，字段只追加：`userId`、`awemeId`、`interaction`） |
| `plugins/leads/src/browser/tools-assist.ts` | 工具 `leads.browser.open / close / extract / score / draft / fill / inbox / stats`；`index.ts` 只加一行展开 |
| `pages/Leads.tsx` | 顶部模式切换；A 档原内容不动，B 档放 `pages/leads/AssistMode.tsx`；**同时建空的 `pages/leads/AutoMode.tsx` 占位**（C 来填） |
| `pages/leads/AssistMode.tsx` | 当前视频相关度 / 同城、评论意向标注、起草 → 编辑 → 「填入」；底部常驻「内容由你确认发送；评论里别留联系方式」 |
| `server/src/routes/leads-browser-rules.ts` | `GET /v1/leads/browser-rules`，入口一行注册 |
| `lib/mock.ts` | 追加 B 的工具 mock |
| 测试 | `plugins/leads/test/fixtures/*.html` 仿抖音结构测提取；打分、起草过滤、计数单测。不访问真实抖音 |

B 的完成标准：方案里程碑 1–3 + 规则热更新（里程碑 5 的前半）。

## C：浏览器托管（`feat/leads-browser-auto`）

| 文件 | 内容 |
| --- | --- |
| `plugins/leads/src/browser/auto/consent.ts` | 风险确认：说明文案、版本号、确认时间，存 `dataDir/leads-auto.json`；未确认时所有 `leads.auto.*` 拒绝执行 |
| `auto/limits.ts` | 每日上限：默认评论 30 / 私信 20（暂定硬上限 50 / 30，待负责人定），读 `daily.ts` 的 `sent` |
| `auto/risk.ts` | 今日风险指数：评论数、私信数、内容相似度、失败数 → 绿 / 黄 / 红 + 提示 |
| `auto/queue.ts` | 待发队列：增删改、全选确认；私信项只允许收件箱里互动过的人；与今日已发 / 队列内文本相似度过高的标红 |
| `auto/runner.ts` | 自动浏览：`navigate`（推荐流 / 关键词）→ 停留固定时长 → `extract` → `ScoreVideo` → `DraftText` → 进队列。确认发送：逐条 `navigate` → `fill` → `submit`，条间固定间隔（不随机）。验证码、连续 3 次失败、到上限、窗口关闭 → 整体暂停 |
| `plugins/leads/src/browser/tools-auto.ts` | `leads.auto.consent / status / start / pause / resume / queue / updateItem / removeItem / confirm / limits` |
| `pages/leads/AutoMode.tsx` | 开启前风险确认弹窗；运行状态、风险指数、今日计数 / 上限、待发队列（编辑 / 删除 / 全选确认）、暂停 |
| `lib/mock.ts` | 追加 C 的工具 mock |
| 测试 | `test/browser-auto.mjs`：假 Host 驱动 runner，测队列、上限、相似度、自动暂停、未确认拒绝 |

原方案里的 `leads.browser.queue / confirm / pause` 改名为 `leads.auto.*`，避免两边在一个文件里加工具。

## 交界处约定

- **状态更新**：界面轮询 `leads.browser.extract` / `leads.auto.status`（1–2 秒），先不加新的推送 IPC。
- **计数**：B 填入时调 `recordFilled`；只有 C 的 runner 调 `recordSent`。页面上的「今日任务计数」两档都显示 `daily.ts` 的数据。
- **`submit` 只给 C 用**：B 的界面和工具不调用它；`tools-assist.ts` 不暴露发送。
- **公共文件**：`plugins/leads/src/index.ts`、`store.ts`、`package.json` 的 test 脚本、`lib/mock.ts` 只追加。test 脚本按 `tsx test/a.mjs && tsx test/b.mjs` 往后接。
- 商户画像 `MerchantProfile`：`industry` 用设置里的 `industry`，关键词 / 城市由 B 在获客页加输入框，存 `leads-browser.json`；C 读同一份。

## 仍待负责人确认

- 每日上限的硬上限（上面是暂定值）。
- 风险说明措辞是否需要律师过目（C 先按方案第 3 节写，文案集中在 `consent.ts` 一处，好改）。
- 主页包装（里程碑 5 后半）暂不分配，B / C 合并后再排。
