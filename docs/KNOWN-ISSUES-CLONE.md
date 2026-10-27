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
| **P1-13** 办公室固定会话跨任务累积历史 | 改用 `office-<employeeId>@<taskId>`；同任务继续 / 重试 / 续拆复用，新任务隔离；工具权限按基础员工会话匹配，无需逐任务重启 dsh | `packages/office/src/employees.ts`、`task-service.ts`、`packages/agent/src/dsh-adapter.ts`、`dsh/bridge.ts` |
| **P2-11** 读图在正文前撞输出长度上限直接失败 | 按图量计算输出预算；长度错误放大思考余量后真实重试一次并记 warning，两次都撞才失败；配额 / 429 / 非长度错误不重试 | `plugins/clone/src/read.ts` 的 `readBudget()`、`Reader.ask()` 与 R1 失败文案；`plugins/clone/test/clone.test.ts` |
| **读片核对全部降级**（`passed 0 / downgraded 7 / unverified 9`，模板 0 事件） | 每轮原始输出落盘 `read-rounds/`；降级带原因码（`no-evidence` / `word-missing` / `out-of-range` / `unverifiable` / `conflict` / `round-failed`）进 `checks.reasons`、条目与报告；核对分最多 3 批，引用不同拼图页的结论都有机会被核对。**根因未用真机数据确认**，判据与复核条件见 `docs/adr/ADR-001-read-verification.md` | `plugins/clone/src/read.ts`、`report.ts`、`types.ts`；回归 `plugins/clone/test/read-diagnostics.test.ts`（不需要 ffmpeg，只覆盖 quick）。细读 / 读字路径无运行时测试 |
| **模板硬闸门** `clone.build` 没有模板就拒绝，读片 0 事件时智能体无法直接排动效 | `template` 改为可选；无模板时从 `script.json` 构造槽位骨架，直接 `events` 与模板事件共用 `validateTemplate` / `resolveTemplate`；有模板时追加事件并检查重复 id；构建记录新增 `eventsOrigin` | `plugins/clone/src/build.ts`、`guard.ts`、`index.ts`；回归 `plugins/clone/test/build-freeform.test.ts` |
| **P1-7** 本任务产物只读检查被「不是 write / edit 写的」拒绝 | `BuiltinPolicy` 汇总工作区、登记的 step outputs 与相邻 `data/` 现存产物；`ffprobe`、只读 `ffmpeg -i`、`Get-Item` / `Get-ChildItem` / `Test-Path` / 限量 `Get-Content` 白名单放行；产物执行仍只认 write / edit | `packages/agent/src/dsh/builtin-policy.ts`、`shell-rules.ts`；回归 `packages/agent/test/dsh-builtins.test.ts` |
| **P1-8** 安全拒绝后智能体反复猜写法 | shell 规则与版面拒绝统一附「✅ 正确写法」的只读检查 / 单条脚本最小示例；iex、EncodedCommand、后台进程、双语句与空白上限保持拒绝 | `packages/agent/src/dsh/shell-rules.ts`、`builtin-policy.ts` |
| 侧栏「最近」点办公室任务不聚焦 | 入口改用 `task=<id>`；旧 `open=<taskId>` 在任务存在时兼容聚焦，其余 `open` 行为不变 | `apps/desktop/src/renderer/src/components/Sidebar.tsx`、`office/OfficePage.tsx`；回归 `main/office-navigation.test.ts` |
| 已完成任务重启后产出栏为空 | 任务 JSON 追加完整 `outputRecords: OutputRef[]`，启动快照与 `listTasks()` 归约时按 id 去重灌回 `state.outputs`；旧存档只有 id 时显示「产出记录已过期」，不伪造卡片 | `packages/office/src/types.ts`、`task-service.ts`、`state.ts`、`OfficeRail.tsx`；回归 `packages/office/test/output-persistence.test.ts` |
| 自定义层 V8 内存分配失败被记成 `frame`，导致 `g-memory` 用例失败 | `RangeError` 且原文命中 `allocation` / `out of memory` / `heap` 时归为 `memory`，保留原 message、frame、where、console 并复用内存指引；普通 `RangeError` 仍归为 `frame`，`g-memory` 的 `memory / crashed / timeout` 断言不变 | `plugins/render-kit/src/custom-render.ts`；回归 `plugins/render-kit/test/custom.test.ts`、`custom-e2e.test.ts` |
| **自定义层「同一帧两次渲染不一致」**（`motion/ai-temp` 第 263、293、302 帧）+ `main.js` 读成 `invalid UTF-8 text` | 定性：本机 Chrome 实测纯函数层换窗口 / 倒序逐字节逐像素一致，跨帧状态只随渲染顺序变（新窗口同序则一致），后段才生效的计数器复现出「只有末尾几帧不一致」的形态 → 指向脚本跨帧状态（原脚本不在本机，未用原件复核）。自检改为逐像素比较（判定仍是完全相同，抽样不变）；失败时给每帧像素差异比例 / 差异范围 / 同窗口重渲结果，A / B 截图落盘 `nondeterministic/f<帧>-a.png`、`-b.png`；加载时识别 UTF-16 / UTF-32 / GBK 并给出改法。详见 `docs/AGENT-DRIVEN-CREATION.md`「自定义层确定性自检：不一致从哪来」 | `plugins/render-kit/src/custom-render.ts`、`png.ts`、`custom.ts`；回归 `plugins/render-kit/test/custom-determinism.test.ts`（含本机 Chrome 真截图）。未在 Electron 上跑 |

P0-1 ~ P0-4 由 `e770b43`（2026-10-28）修完，本机复核：`typecheck` 全过、`build` 通过、`plugin-clone` 45 项 / `packages/agent` 95 项 / `packages/office` 66 项测试全过。

P1-13 按以下设计完成：

1. 一个任务一个会话，任务之间不共享历史；同一任务的继续、重试、自动续拆仍用同一会话。
2. `sessionTools` / `sessionBuiltins` 从任务会话解析基础员工会话后查规则，新任务不触发 `DshAdapter.updateSessions` 或 dsh 重启。
3. 任务结束后不再引用该会话；dsh 协议没有 delete，持久化文件保留但不加载就不占上下文。
4. 同一 `taskId` 重跑沿用同一会话，`session/resume` 继续负责重启后的持久化恢复。
5. 每个员工在任务内各自一个会话，交接行为不变；回归测试覆盖连续任务隔离、同任务历史复用和权限边界。

P2-11 按以下设计完成：

1. `readBudget()` 从 4096 token 起步，每图增加 120 token；长度重试把固定思考余量翻倍，封顶 16384。
2. 长度错误先于旧 `/429|上限/` 配额分支判断；每轮最多重试一次，重试提示直接输出完整 JSON，不放宽 schema。
3. 重试真实发送，`quota.take()` / `calls` / `images` 按实际次数再计；成功写 warnings，两次长度错误的 R1 报错附最近 `maxTokens`、已重试说明与设置下一步。
4. 自选提供方填写的最大输出长度仍可能覆盖工具预算；`VisionQuotaError`、429 和非长度错误保持原行为。

## 3. 待修（按优先级）

### P1 · 不影响判死，但会逼智能体走歪路

| # | 现象 | 根因 / 影响 |
| --- | --- | --- |
| P1-5 | `analysis?.hook.mechanism.join is not a function`（01:01:04） | clone 内部假设 `hook.mechanism` 是数组，读片产出的结构不是 → 该分支直接抛 |
| P1-6 | `cannot read image: model "deepseek-flash" does not declare image input`（01:13:39 ×2） | dsh patch 里声明模型时没带 vision 能力（`models: [{ id, contextWindow, maxTokens, reasoningEfforts:false }]`）→ 自选提供方下 `read_image` 一律被拒，只有官方云端能读图 |

### P2 · 体验 / 可观测性

| # | 事项 | 说明 |
| --- | --- | --- |
| P2-9 | 直连模式下的工具失败没有结构化记录（已修） | 只有 dsh 回合写 `session.v4.jsonl`；已改：direct 回合在任务工作区落 `agent-events.jsonl`（`tool_call` / `tool_result` / `tool_error` / `approval_request` / `step_end`，Key 与完整 command 脱敏，错误原文截断 500 字；`packages/agent/src/event-log.ts`）。详见 `docs/TASK-EVENT-LOG-AND-CANCEL.md`；未用真机验证 |
| P2-10 | 工作区围栏与产物位置矛盾（已修） | 智能体想读 `data/assets`、`data/clone`、`data/render` 下的产物，全被「路径不在工作区里」挡住（4 条）。已改（方案 A 只读通道）：`read` / `read_image` 可按工具回传的绝对路径只读这三个产物目录（`plugin-sdk` 的 `resolveInWorkspace(p, {mode:'read'})` / `artifactReadRoots`，`packages/agent/src/dsh/artifact-read.ts` 的 `ArtifactReadGate` 套在 `BuiltinPolicy` 外），写 / 编辑仍只准工作区，`data/` 根下其他文件不开放；pwsh「脚本必须是本任务写的」规则未放宽。理由与残留风险（可读到其他任务的产物）见 `docs/adr/ADR-002-artifact-read-fence.md`；未用真机验证 |
| P2-12 | 取消后的连锁报错（已修） | `任务已取消，不再执行工具` ×5，属噪音。已改：直连取消后正常结束本轮（不再执行剩余工具、不抛异常），`SessionGuard.forward` 对已结束会话只放行 1 条终止记录（dsh 无 cancel，其拒绝仍由 gate 返回，但不再进入日志）；未用真机验证 |
| P2-14 | 交付产出无法预览（已修） | 两处：`clone.build` 返回的 `composite` 没被 `outputsOf()` 登记；成片落在 `workspaces/<task>/exports/`，而 `toolbox-asset://` 白名单只认 `data/` → 404。已改：`outputsOf` 按 composite → layer → sfxTrack → 其余登记并去重（`main/office-outputs.ts`）；协议与「在文件夹中显示」改接受多个只读根 `data` + `workspaces`（`main/asset-roots.ts` 的 `isInsideAny`），`copyAsset` 仍只认 `data/`。详见 `docs/TASK-OUTPUT-PREVIEW.md`；真机播放待验 |

## 4. 已知取舍（别当成 bug 再报）

- 免费模式（`BILLING_MODE=free` / `billingFree`）只免「积分」，**上游 Key 额度照烧**；自动重试可能重复消耗。见 `CLAUDE.md` 顶部。
- 办公室已按 P1-13 使用 `office-<员工>@<taskId>` 会话；同任务继续 / 重试会恢复持久化历史，新任务不再载入上一轮对话。dsh 持久化文件仍按协议保留。
- `apps/desktop/resources/bin/dsh`（内嵌运行时，约 790 MB）已在 `.gitignore`，用 `pnpm --filter @toolbox/agent dsh:prepare:win` 生成。
