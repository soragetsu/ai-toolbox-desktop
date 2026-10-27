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
| **P0-1** `pi-ai detected context overflow`（含 compaction 阶段再爆） | patch 给 pi-ai 宣告的 `contextWindow` 从 `64_000` 改为按模型真实值（`deepseek-flash` = **1M，提供方确认**）；可用 `DshAdapter({ contextWindow })` 覆盖 | `packages/agent/src/dsh-adapter.ts` 的 `contextWindow` getter |
| **P0-2** `读不了复刻模板（template.json）：ENOENT …\apps\desktop\template.json` | 相对路径按 `ctx.workspace` 解析并用 `outsideWorkspace` 防逃逸；无工作区时给明确中文错误 | `plugins/clone/src/guard.ts` 的 `inputPath()` |
| **P0-3** `at 缺锚点` / `有不认识的字段 wordIndex、frame、ms` 五轮试错 | 接受 `wordIndex`→`word`、`frame`（按 template fps 换算）→`offsetMs`、`ms`→`offsetMs`，并给 notes；报错附**完整可用的 `events[0]` 示例** | `plugins/clone/src/template.ts` |
| **P0-4** `槽位 s1 字数 47，要求 0–0` | 缺 `chars` 时单独报「请先补 chars: [最少, 最多]」，与「格式写错」分开 | `plugins/clone/src/template.ts` |

P0-1 ~ P0-4 由 `e770b43`（2026-10-28）修完，本机复核：`typecheck` 全过、`build` 通过、`plugin-clone` 45 项 / `packages/agent` 95 项 / `packages/office` 66 项测试全过。

## 3. 待修（按优先级）

### P1 · 不影响判死，但会逼智能体走歪路

| # | 现象 | 根因 / 影响 |
| --- | --- | --- |
| P1-5 | `analysis?.hook.mechanism.join is not a function`（01:01:04） | clone 内部假设 `hook.mechanism` 是数组，读片产出的结构不是 → 该分支直接抛 |
| P1-6 | `cannot read image: model "deepseek-flash" does not declare image input`（01:13:39 ×2） | dsh patch 里声明模型时没带 vision 能力（`models: [{ id, contextWindow, maxTokens, reasoningEfforts:false }]`）→ 自选提供方下 `read_image` 一律被拒，只有官方云端能读图 |
| P1-7 | `脚本 / 可执行文件 .\_check_s1_060.png, …, .\bbox.ps1 不是本任务用 write / edit 写的…已拒绝`（01:22–01:23） | 命令审批只认「本次任务用 write/edit 写的文件」，而**渲染 / 工具产出的 PNG 天然不是** → 想对产物做只读检查永远过不了 |
| P1-8 | `脚本里又执行了别的脚本`、`执行脚本的命令只能单独一条`、`第 15 行有一大段连续空白`（01:03–01:13） | 安全规则本身合理，但智能体还没摸清写法；建议在审批拒绝文案里给一个「正确的最小脚本」示例 |
| P1-13 | **办公室会话不按任务轮换**：`office-<员工>` 固定 id 跨任务复用，历史无限累积（本机那条 editor 会话已 1.28 MB / 80+ 次调用，压到 compaction 也爆） | 见下方「P1-13 设计要点」。这条与 P0-1 互补：窗口调大只是把爆点往后推，按任务换会话才是根治 |

### P2 · 体验 / 可观测性

| # | 事项 | 说明 |
| --- | --- | --- |
| P2-9 | 直连模式下的工具失败没有结构化记录 | 只有 dsh 回合写 `session.v4.jsonl`；建议 direct 也落一份事件流水，否则报错复盘只能靠 agent 的 summary |
| P2-10 | 工作区围栏与产物位置矛盾 | 智能体想读 `data/assets`、`data/clone`、`data/render` 下的产物，全被「路径不在工作区里」挡住（4 条）。要么工具回传工作区相对路径，要么在提示词里说清「这些目录只能通过工具回传的 URL 读」 |
| P2-11 | 模型输出长度上限 | `「官方云端」还没输出正文就到了长度上限` 4 次（读图 / 长输出）。`clone.script` / `editor.copywrite` 已有「换更大预算重试一次」的自适应，**读图这条没有**；补的时候要配合回执避免重复扣费 |
| P2-12 | 取消后的连锁报错 | `任务已取消，不再执行工具` ×5，属噪音，可在取消后直接停掉工具入口 |

### P1-13 设计要点（结论：按 **taskId** 轮换，不是按「点新建任务」这个 UI 动作）

需求：一个任务一个会话，任务之间不共享历史；同一任务的「继续 / 重试 / 自动续拆」仍用同一会话，否则会丢上下文。

1. **会话 id 带任务维度**：`office-<employeeId>@<taskId>`（前缀仍是 `office-`，`restrictPrefix` 靠它区分办公室会话）
2. **patch 的 restrict / builtin.allow 不能再按固定 key**：现在 `sessionTools` / `sessionBuiltins` 是 `{'office-director': [...]}` 的 map；改成「从 sessionId 解析员工 id → 查该员工的工具集」的规则式匹配，这样 `DshAdapter.updateSessions` 不必每任务重启 dsh
3. **任务结束**（`done` / `failed` / `canceled`）：该会话不再被任何后续提示引用即可。dsh 协议只有 `session/prompt | resume | wait | working-directory/*`，**没有 delete** → 持久化文件会留在 `%APPDATA%\AI 工具箱\dsh\sessions\...`（不加载就不占上下文）；要省磁盘得按目录清理，属可选
4. **同一任务重跑**：沿用同一 `taskId` → 同一会话 id，天然复用；`session "..." already exists` 已由 `session/resume` 兜底
5. **员工交接**：每个员工各自一个 `<taskId>` 会话，与现行设计一致
6. **验收**：连续跑两个任务，第二个任务的 `session.v4.jsonl` 只含本次内容；同一任务点「继续」后历史仍在（看 `user/message` 条数没归零）

## 4. 已知取舍（别当成 bug 再报）

- 免费模式（`BILLING_MODE=free` / `billingFree`）只免「积分」，**上游 Key 额度照烧**；自动重试可能重复消耗。见 `CLAUDE.md` 顶部。
- 恢复后的 `office-<员工>` 会话会带着上一轮对话历史（dsh 持久化）。**待修，见 P1-13**（按 taskId 轮换会话）；在那之前，长任务仍可能把会话撑到 compaction 也压不动。
- 自定义动效层的真机阻塞项仍未清：`plugins/render-kit/test/custom-e2e.test.ts` 在本机跑到 `g-memory` 用例时，V8 先抛 `Array buffer allocation failed`（stage 记成 `frame`），而断言要 `memory / crashed / timeout`。要么放宽断言，要么把这类分配失败归到 `memory`。
- `apps/desktop/resources/bin/dsh`（内嵌运行时，约 790 MB）已在 `.gitignore`，用 `pnpm --filter @toolbox/agent dsh:prepare:win` 生成。
