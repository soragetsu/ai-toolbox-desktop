# 爆款复刻 · 报错盘点与修复优先级

> 交接文档。2026-10-28 由一条真实任务（办公室「帮我复刻一下这条视频的动效…」）的实测报错整理而成。
> 目标读者：接手修 bug 的人。每条都带可复查的证据位置，不需要重跑就能核对。

## 0. 本地跑起来（第一次接手）

```bash
corepack enable                                  # pnpm 9.12.0；Node 22+（本机实测 Node 24 也可）
pnpm install
pnpm --filter @toolbox/agent dsh:prepare:win      # 强烈建议：把 dsh 运行时装进 resources/bin/dsh
                                                  # 约 790 MB（产物已 gitignore），不装则走直连、本文件一半问题复现不了
pnpm dev                                          # 桌面端；首次是登录页，没有云端服务就点「离线体验（跳过登录）」
```

- 设置 → 高级：打开「高级 Agent 模式」；同一页的「免费模式」默认开（不计积分、不弹付费审批）
- **换模型 / 换提供方要重启应用**才生效（dsh 的 patch 在启动时决定）
- 打包：`pnpm dist:win:dsh` 内嵌运行时；不带 dsh 的 `pnpm dist:win` 需要先发布组件清单，见 `docs/DEPLOY.md`
- 若在 Electron 宿主环境（某些 IDE / Agent 终端）里跑，先 `Remove-Item Env:ELECTRON_RUN_AS_NODE`，否则 Electron 会以纯 Node 模式启动并崩在 `electron.app.setPath`

## 1. 怎么复现 / 去哪儿看

| 看什么 | 位置 |
| --- | --- |
| 任务 / 步骤级状态与错误 | `%APPDATA%\AI 工具箱\office\tasks\<taskId>.json`（`steps[].error` / `status` / `summary`） |
| **每一次工具失败的原文**（含时间戳） | `%APPDATA%\AI 工具箱\dsh\sessions\office-<员工>\session.v4.jsonl`，筛 `"isError":true` |
| 主进程日志 | `pnpm dev` 的 stdout |
| 本条任务的报错汇总 | 见提交时附带的 `office-task-errors.log`（本机，未入库） |

关键前提：**只有走 dsh 的回合才有 per-tool 日志**。走直连（direct）的回合，工具失败只留在 agent 的 step `summary` 文字里，没有结构化记录 —— 这本身是个可改进点（见 P2-9）。

## 2. 本分支已修（别再重复修）

| 问题 | 修法 | 位置 |
| --- | --- | --- |
| 开发模式下永远判定「高级模式组件未安装」→ 一直走直连 | 仓库用 `node-linker=hoisted`，候选目录补仓库根 | `apps/desktop/src/main/index.ts` 的 `dshRuntimeDirs()` |
| 自选提供方（自己 Key）下 dsh 不参与，每轮被 `preferFallback` 踢回直连 | 新增 `dshUpstream()`：官方云端 / **OpenAI 兼容**自选提供方都能当 dsh 上游；只有 Anthropic / Gemini 原生协议才退回 | `apps/desktop/src/main/llm.ts`、`main/index.ts`、`packages/agent/src/dsh-adapter.ts`（传 `llm` / `model`） |
| `session "office-<员工>" already exists`（dsh 重启后懒创建撞持久化会话） | 命中该错误 → `session/resume` 后重试一次 | `packages/agent/src/dsh-adapter.ts` 的 `promptSession` |
| 自订动效层在 CRLF 检出下必然被 CSP 拦掉（`main.js` 整段不执行） | 内联前把 CRLF/CR 归一成 LF 再算 sha256 | `plugins/render-kit/src/custom-page.ts` |
| 高级模式开着却静默显示「直连」，看不出原因 | `agentStatus()` 增加 `kernelNote`，设置页直接显示原因 | `main/index.ts`、`preload`、`pages/Settings.tsx` |
| 积分计费挡住开发实测 | 全局免费模式（server `BILLING_MODE=free` + 桌面 `billingFree`），见 `CLAUDE.md` 顶部与 `docs/DEPLOY.md` §6 | — |

## 3. 待修（按优先级）

### P0 · 会让任务直接判死，改动都很小

| # | 现象（原文） | 根因 | 建议修法 |
| --- | --- | --- | --- |
| P0-1 | `DeepSeek Harness 会话出错：pi-ai detected context overflow for model "deepseek-flash"`，任务 failed（retries=2） | ① patch 给 pi-ai 宣告的 `contextWindow` 是 **64 000**（`packages/agent/src/dsh-adapter.ts` 的 `?? 64_000`），可能小于模型真实窗口；② 会话被工具试错撑到 1.28 MB / 80+ 次调用后，**连 compaction 请求本身都超窗**（`compaction/end` 报同一个错） | 先核实 deepseek-flash 官方上下文窗口，再改这个默认值；并考虑办公室会话按任务轮换 |
| P0-2 | `读不了复刻模板（template.json）：ENOENT …\repo\apps\desktop\template.json`（writer、editor 各一次） | 工具收到**相对路径**时按 `process.cwd()`（= app 目录）解析，没落到任务工作区 `workspaces\<taskId>` | 统一走插件 SDK 的工作区解析；补一条相对路径的回归测试 |
| P0-3 | `模板不能用：事件 e1.at 缺锚点` ×5 → `at 有不认识的字段 wordIndex` → `frame` → `ms` → `槽位「」不存在`（01:05–01:10 五轮才勉强收敛） | `clone.template` 的 `at` 锚点 schema 对智能体太难猜；报错给了字段名但没给**完整可用的 `events[0]` 示例** | ① 错误里直接附一个完整可用 `events[0]`；② 接受 `wordIndex` / `frame` / `ms` 作为 `word` / `offsetMs` 的别名（与 #83 的槽位别名归一同手法） |
| P0-4 | `槽位 s1 字数 47，要求 0–0` | 槽位缺 `chars` 时被当成 `[0,0]`，报错等于叫智能体写空字符串 | 缺 `chars` 时单独报「请先补 chars: [最少, 最多]」 |

### P1 · 不影响判死，但会逼智能体走歪路

| # | 现象 | 根因 / 影响 |
| --- | --- | --- |
| P1-5 | `analysis?.hook.mechanism.join is not a function`（01:01:04） | clone 内部假设 `hook.mechanism` 是数组，读片产出的结构不是 → 该分支直接抛 |
| P1-6 | `cannot read image: model "deepseek-flash" does not declare image input`（01:13:39 ×2） | dsh patch 里声明模型时没带 vision 能力（`models: [{ id, contextWindow, maxTokens, reasoningEfforts:false }]`）→ 自选提供方下 `read_image` 一律被拒，只有官方云端能读图 |
| P1-7 | `脚本 / 可执行文件 .\_check_s1_060.png, …, .\bbox.ps1 不是本任务用 write / edit 写的…已拒绝`（01:22–01:23） | 命令审批只认「本次任务用 write/edit 写的文件」，而**渲染 / 工具产出的 PNG 天然不是** → 想对产物做只读检查永远过不了 |
| P1-8 | `脚本里又执行了别的脚本`、`执行脚本的命令只能单独一条`、`第 15 行有一大段连续空白`（01:03–01:13） | 安全规则本身合理，但智能体还没摸清写法；建议在审批拒绝文案里给一个「正确的最小脚本」示例 |

### P2 · 体验 / 可观测性

| # | 事项 | 说明 |
| --- | --- | --- |
| P2-9 | 直连模式下的工具失败没有结构化记录 | 只有 dsh 回合写 `session.v4.jsonl`；建议 direct 也落一份事件流水，否则报错复盘只能靠 agent 的 summary |
| P2-10 | 工作区围栏与产物位置矛盾 | 智能体想读 `data/assets`、`data/clone`、`data/render` 下的产物，全被「路径不在工作区里」挡住（4 条）。要么工具回传工作区相对路径，要么在提示词里说清「这些目录只能通过工具回传的 URL 读」 |
| P2-11 | 模型输出长度上限 | `「官方云端」还没输出正文就到了长度上限` 4 次（读图 / 长输出）。`clone.script` / `editor.copywrite` 已有「换更大预算重试一次」的自适应，**读图这条没有**；补的时候要配合回执避免重复扣费 |
| P2-12 | 取消后的连锁报错 | `任务已取消，不再执行工具` ×5，属噪音，可在取消后直接停掉工具入口 |

## 4. 已知取舍（别当成 bug 再报）

- 免费模式（`BILLING_MODE=free` / `billingFree`）只免「积分」，**上游 Key 额度照烧**；自动重试可能重复消耗。见 `CLAUDE.md` 顶部。
- 恢复后的 `office-<员工>` 会话会带着上一轮对话历史（dsh 持久化）。要「每次启动干净开始」得改会话轮换策略。
- 自定义动效层的真机阻塞项仍未清：`plugins/render-kit/test/custom-e2e.test.ts` 在本机跑到 `g-memory` 用例时，V8 先抛 `Array buffer allocation failed`（stage 记成 `frame`），而断言要 `memory / crashed / timeout`。要么放宽断言，要么把这类分配失败归到 `memory`。
- `apps/desktop/resources/bin/dsh`（内嵌运行时，约 790 MB）已在 `.gitignore`，用 `pnpm --filter @toolbox/agent dsh:prepare:win` 生成。
