# DeepSeek Harness（dsh）接入说明

> 初次调研基于 `deepseek-ai/deepseek-harness` main（`687f282`，release 0.2.1-rc.2）；2026-10-23 升级到 **0.2.1-rc.3**（npm `next`，`latest` 仍是 rc.2，GitHub 尚无 rc.3 tag），升级与摸底结论见文末「P0 摸底结论」。
> dsh 处于 developer preview，下列结论只对 `DSH_VERSION = 0.2.1-rc.3` 成立；升级前必须重跑 `pnpm test:dsh`。

## 结论速览

| 问题 | 结论 | 我们的做法 |
| --- | --- | --- |
| (a) 能否作为库嵌入 | **不建议 / 不受支持**。官方只把 `dsh --profile <name>` 当应用入口；“direct in-process plugin mounting” 被明确列为非应用启动方式（`docs/architecture.md` › Application launch）。另外 dsh 要求 Node `^22.19 \|\| >=24`，当初 Electron 33 内置 Node 20，主进程里跑不了（现在 Electron 43.8.1 内置 Node 24.22.0，见 P0 结论 §5） | 子进程 `node <dsh>/lib/bin.js --profile sdk-minimal --patch <自动生成的 patch>`，走官方 **SDK 协议**（stdio JSON-RPC） |
| (b) 会话 API 与流式协议 | SDK 协议：换行分隔 JSON-RPC 2.0（`packages/sdk/protocol`）。请求 `initialize` / `session/prompt` / `session/wait` / `session/resume` / `shutdown` 等；通知 `session.event`（持久化事件）、`session.status`（running/idle）、`subagent.*` | `src/dsh/rpc.ts` 自己实现客户端（见下文“为什么不用官方 TS 客户端”） |
| (c) 自定义插件 / 工具 | Cordis 插件：`export const name / inject / apply(ctx, config)`，在 `apply` 里 `ctx.tools.register({ name, description, parameters(JSON Schema), output: { schema, render }, execute })`。patch 的 `insert` 行可以用**绝对路径**挂载本地插件 | 自动生成 `toolbox-bridge.mjs`，把 AgentCore 的所有 `ToolPlugin.tools` 注册进去，`execute` 回调宿主本地桥 |
| (d) 模型 / Key / baseURL | 内置 `llm-deepseek` 走 DeepSeek **Anthropic Messages 兼容**接口（`/anthropic/v1/messages`），不是 OpenAI 兼容。OpenAI 兼容网关要用 `@deepseek-ai/dsh-llm-pi-ai`：`providers.<route>.{ api: openai-completions, baseURL, apiKeyEnv, models[] }` | patch 插入 pi-ai 行，provider `toolbox` 的 baseURL 指向**宿主本地桥**，本地桥再经 `ctx.cloud('/v1/llm/chat')` 转发到云端中转 |

## 运行结构

```
Electron 主进程（AgentCore）
 ├─ DshAdapter
 │   ├─ DshBridge  http://127.0.0.1:<随机端口>   Bearer <随机口令>
 │   │    POST /v1/chat/completions  ← pi-ai（dsh 内）
 │   │         └─ cloud 模式：去掉 stream/store、max_completion_tokens→max_tokens，
 │   │            ctx.cloud('/v1/llm/chat')（带登录令牌）→ 把 JSON 结果转成 SSE 回给 pi-ai
 │   │    POST /tools/invoke         ← toolbox-bridge 插件（dsh 内）
 │   │         └─ ToolDefinition.run(input, ctx) → { ok, output | error }
 │   └─ 子进程：node dsh/lib/bin.js --profile sdk-minimal --patch toolbox.cordis.patch.yml
 │        stdin/stdout = SDK JSON-RPC；stderr 末尾 80 行用于诊断
 └─ DirectAdapter（兜底 / 兼容模式）
```

- 登录令牌、云端地址只在宿主进程里；dsh 子进程只知道本地桥地址和一次性口令（`TOOLBOX_BRIDGE_KEY` 环境变量，pi-ai 用 `apiKeyEnv` 读取，不写进任何文件）。
- `$DSH_HOME` = `<userData>/dsh`：dsh 的会话日志（`sessions/`）、profile、以及我们每次启动覆盖写入的 `toolbox/toolbox-bridge.mjs`、`toolbox/toolbox.cordis.patch.yml`。

### patch 内容（`src/dsh/bridge.ts › buildPatch`）

叠加在官方 `sdk-minimal` profile 之上：

1. 内置工具**按会话**开放（`DshOptions.sessionBuiltins`，取代原来的全局 `builtinTools`）：常驻 shell `persistent-bash` / `persistent-pwsh` 永远禁用（需要时换一次性 `dsh-tool-pwsh` / `dsh-tool-bash`），没有会话需要时禁用 `tool-fs`；`tool-working-directory` 永远禁用；开了读写时把 `filesystem` 换成 `dsh-fs-sandbox`、`sandbox-policy` 改成 `workspace-write`。详见文末「D0 实测结论」。
2. 插入 `toolbox-llm`：`@deepseek-ai/dsh-llm-pi-ai`，provider `toolbox`，`api: openai-completions`，`models: [{ id: deepseek-chat, contextWindow, maxTokens, reasoningEfforts: false }]`，重试 2 次。
3. 插入 `toolbox-bridge`：本地插件（绝对路径），config 里是工具列表（名字中的 `.` 换成 `__`，与 DirectAdapter 一致，例如 `image.generate` → `image__generate`）、桥地址、工具超时（默认 30 分钟）。
4. 人设通过 `DSH_SYSTEM_PROMPT` 环境变量注入（`sdk-minimal` 的 `system-prompt` 行读取它）。

## 会话 / 流式协议细节

一次 `AgentCore.chat(messages)`：

1. `session/prompt { sessionId, contentBlocks: [{ type: 'text', text }] }` → 立即返回 `{ messageId }`（只是入队回执）。
2. `session/wait { sessionId }` → 会话空闲后返回 `{}`；协议保证此前的通知都先于该响应到达。
3. 期间订阅 `session.event`（按 `sessionId` 过滤），映射为 `AgentEvent`：

| dsh 会话事件 | AgentEvent |
| --- | --- |
| `assistant/message`（`content[]` 中的 `text` 块） | `text`（delta = 本步完整文本） |
| `tool/call { callId, name, arguments }` | `tool_call`（name 还原为 `image.generate`，input 为解析后的 JSON） |
| `tool/result { message: { toolCallId, content, isError } }` | `tool_result`（解析 JSON；`isError` 时为 `{ error }`） |
| `turn/end { reason.kind ∉ completed / max-tokens }` | `error` |
| `session/wait` 返回 | `done` |

**多轮映射**：AgentCore 每次传全量历史，dsh 会话是有状态的。适配器用“已发送的 user 消息序列”做指纹 → dsh `sessionId`；命中则只发最后一条 user 消息，未命中就新建会话，并把此前的历史折叠进第一条提示。

**流式粒度**：SDK 协议只转发**持久化**事件，逐 token 的 `agent/assistant-stream` 是进程内事件，不经 SDK 协议导出；而且云端 `/v1/llm/chat` 本身是非流式。所以 `text` 事件是“每个模型步骤一条”。

### 为什么不用官方 `@deepseek-ai/dsh-sdk-client`

npm 上它的 `latest` 是 `0.0.1-rc.1`（`next` 已有 0.2.1-rc.3），与 dsh 不同步，而客户端启动时会强制校验“同版本 dsh”。线协议很小（7 个请求 + 4 个通知），自己实现约 150 行（`src/dsh/rpc.ts`），只依赖协议本身。

## 健康检查与自动降级

`new AgentCore(new DshAdapter(ctx, opts), ctx, { fallback: new DirectAdapter(ctx) })`

- **启动失败**（找不到运行时 / 版本不符 / Node 不满足 / 进程退出 / `initialize` 超时）：`core.start()` 不抛错，切到 DirectAdapter。
- **运行中进程崩溃**：`DshAdapter.onUnhealthy` 触发，切到 DirectAdapter。
- **会话出错**（`turn/end` 为 error / aborted / blocked、传输断开）：切到 DirectAdapter，并且**如果本轮还没有执行过工具**，用 DirectAdapter 自动重跑本轮；已经执行过工具则只报错，避免重复扣费 / 重复生成。
- 降级后：`core.status = { adapter: 'direct', mode: 'compat', reason, message: '已切换到兼容模式' }`，`core.onStatus()` 回调（主进程转发为 `agent:status` 消息，`ipcMain.handle('agent:status')` 可查询），且之后每次聊天事件流的第一条是 `{ type: 'fallback', from: 'dsh', to: 'direct', reason, message: '已切换到兼容模式' }`。

## 默认直连 / 高级 Agent 模式（可选组件）

由于 dsh 运行时体积约 1 GB 且仍是 developer preview，**安装包默认不内置 dsh，Agent 默认走 DirectAdapter（直连）**：

- 设置页「高级 Agent 模式（DeepSeek Harness）」开关（`settings.advancedAgent`，默认关，重启后生效）。开启且检测到组件已安装时用 `DshAdapter`，并以 `DirectAdapter` 兜底（出错自动切换，聊天里提示“已切换到兼容模式”）；未安装组件时仍走直连，设置页提示需下载组件。
- 组件查找目录（依次）：`<userData>/components/dsh` → 安装包内 `resources/bin/dsh`（仅 `dist:win:dsh` 打的包）→ 开发时 `apps/desktop/resources/bin/dsh`、`packages/agent`。判定条件是存在 `node_modules/@deepseek-ai/dsh/lib/bin.js`。
- 下载接口：IPC `agent:installDsh`（preload `toolbox.agentStatus.installDsh()`，进度 `onInstallProgress`）已实现：读清单 → 下载 tar.gz（边下边算 sha256）→ 校验 → 系统 `tar` 解压到临时目录 → 检查入口与版本 → 原子替换 `<userData>/components/dsh`，重启后生效。详见 P0 结论 §5。
- 状态：IPC `agent:status` / 推送 `agent:status`，返回 `{ adapter, mode: native|compat, reason?, message?, advancedAgent, dshInstalled }`。
- `TOOLBOX_AGENT=direct|dsh` 环境变量可强制指定（调试用，优先于设置）。
- 打包：`pnpm --filter @toolbox/desktop dist:win` **不含 dsh**（CI 默认）；`dist:win:dsh` 会先执行 `dsh:prepare:win` 再打包，得到内置 dsh 的大安装包（内部测试用）。

## 打包与运行时

- 依赖：`packages/agent` 依赖 `@deepseek-ai/dsh@0.2.1-rc.3`（精确版本），开发与测试从这里解析。
- 打包：`pnpm --filter @toolbox/agent dsh:prepare:win`（`dist:win:dsh` 会自动调用；默认 `dist:win` 不调用）把锁定版本的 dsh 用扁平 npm 布局装到 `apps/desktop/resources/bin/dsh/node_modules`，并下载 Node v24 的 `node.exe` 到 `resources/bin/dsh/`；electron-builder 现有的 `extraResources: resources/bin → bin` 会把它带进安装包（asar 外，子进程可直接读）。**不依赖用户机器上的 npx / node。**
- 运行时解析顺序：
  - dsh 入口：`opts.dshEntry` → `TOOLBOX_DSH_ENTRY` → `runtimeDirs/*/node_modules/@deepseek-ai/dsh/lib/bin.js` → 从本包 `require.resolve('@deepseek-ai/dsh')`；读取其 `package.json` 校验版本必须等于 `DSH_VERSION`。
  - Node：`opts.nodePath` → `TOOLBOX_DSH_NODE` → 当前进程（非 Electron 时）→ `runtimeDirs/*/node(.exe)` → `PATH` 中的 `node`；版本必须满足 `^22.19 || >=24`。
- 开发（`pnpm dev`）：从 `packages/agent/node_modules` 解析 dsh，Node 用 `PATH` 中的（需 ≥ 22.19）；不满足就会自动进入兼容模式。开发时需在设置里开启高级模式或设 `TOOLBOX_AGENT=dsh` 才会启用 dsh；`TOOLBOX_AGENT=direct` 强制直连。
- 冷启动：沙箱实测从 spawn 到 `initialize` 返回约 0.8 s（已有 npm 缓存）。

## 测试

```bash
pnpm test:dsh     # = pnpm --filter @toolbox/agent test:dsh
```

`packages/agent/scripts/dsh-smoke.ts`：本地假云端（`/v1/llm/chat` 先返回固定 `tool_call`，拿到工具结果后返回文本）+ 假工具 `image.generate`，覆盖：工具调用往返、第二轮复用会话、启动失败降级、会话出错降级并重跑。

## 已知限制 / 后续

- **体积**：dsh 0.2.1-rc.3 全量依赖 865–893 MB（含 libreoffice-kit-wasm、Anthropic/OpenAI/Google/AWS SDK、otel、sherpa-onnx、node-pty 等），加 Node 约 980 MB；已改为按需下载（下载包约 200–225 MB），详见 P0 结论 §5。后续可做依赖裁剪（只保留 `sdk-minimal` + pi-ai 用到的包）。
- **原生依赖跨平台**：`node-pty`、`sherpa-onnx-*` 等按平台安装，Windows 安装包必须在 Windows 上（CI 的 windows runner）执行 `dsh:prepare:win`。
- **无逐 token 流式**：见上文。如需要，可在 `toolbox-bridge` 插件里监听 `agent/assistant-stream` 并经本地桥推回宿主。
- **无中途取消**：SDK 协议没有 cancel，只能关闭进程（进程内有 `agent.cancel()`，可经插件做员工级取消，未实测）。
- **工具变化需重启 dsh**：工具在启动时经 patch 注册；`chat()` 发现工具集合变化会自动重启子进程。
- **会话持久化**：dsh 会把会话写入 `$DSH_HOME/sessions`，应用重启后目前不 `session/resume`，而是新建会话 + 折叠历史。
- **事件类型新增**：`AgentEvent` 新增了 `fallback`，前端如做穷尽 switch 需补一个分支。
- **复刻任务的组件编排由 hypit skill 指导，代码不内置组件知识**（ADR-004「Skill 结合方式」、TASK-HYPIT-SKILL-EMPLOYEE）：`clone.buildViaHypit` 只在 `<工作区>/hypit/` 给骨架 `film.scaffold.svml`（时间窗 / 区域 / 样式），剪辑师照 hypit skill 写 `film.svml` → `hypit check` → 出片；没装 skill 或没写时用脚手架静态版出片（无动效）。~~注意：本文 D0 的 pre-execute 兜底把 `read` 限在本任务工作区，员工读不到 `~/.agents/skills/hypit`~~ 已解决（2026-10-29）：`ArtifactReadGate` 的 `extraReadRoots` 只给剪辑师（`office-editor` 及其任务会话）放行 `~/.agents/skills/hypit`（`hypitSkillDirs()`：HOME / USERPROFILE / homedir 下各一份）的 `read` / `read_image`，写 / 编辑 / 命令仍只准本任务工作区；该目录真实路径若是用户目录 / 数据目录 / 工作区或其上级则整根作废。dsh 原生 skill 机制仍未接入。

## P0 摸底结论（2026-10-23，办公室 P0-a）

> 分支 `spike/dsh-latest`。复现：`pnpm test:dsh`（冒烟）、`pnpm --filter @toolbox/agent dsh:probe`（本节 §2–§3 的实测探针，本地假模型，不需要 Key）、`pnpm --filter @toolbox/agent test`（含组件下载单测）。

### 结论速览

| # | 问题 | 结论 |
| --- | --- | --- |
| 1 | 升级 | 升到 **0.2.1-rc.3**（npm `next`，2026-10-23 07:54 UTC 发布；`latest` 仍是 rc.2）。**SDK 协议零变化**，`pnpm test:dsh` 全部通过。唯一失败点在依赖解析：pnpm 复用旧锁文件，把 rc.3 的 peer 依赖解析成 rc.2，启动即崩，已修 |
| 2 | 并行 / 工具子集 / 子代理 | 一个进程里多个会话**真并行**（两路请求起止相差 ≤2 ms）；每个会话可以有**不同工具子集**（插件里 `agent.ctx.tools.restrict`，实测生效）；`subagent.started/finished` 样例见 §2。**结论：员工 = 会话（同一 dsh 进程），经理派活可用 spawn 子代理** |
| 3 | 内置工具权限钩子 | **有**：`tools/pre-execute` 瀑布钩子（allow / deny / ask / cancel）和 `ctx.tools.guard`，对内置 bash 同样生效（实测拦截成功）。SDK 协议本身没有审批通道（`ask` 在 sdk-minimal 里退化为拒绝）。内置 bash / 文件工具**继续禁用**；ApprovalGate 放在本地桥 `/tools/invoke` 可行，插入点见 §3 |
| 4 | 联网搜索 | 推荐 DeepSeek **Search / Fetch API**（`POST https://api.deepseek.com/v1/tools/search`、`/fetch`），dsh 已自带插件 `dsh-web-deepseek-api`；`chat/completions` 不支持搜索。**官方文档站在本沙箱连不上**，单价只能引第三方转述：$0.75 / 1000 次成功请求，2026-11-01 00:00（北京时间）起计费，待用户确认，见 §4 |
| 5 | 安装体积 / 按需下载 | 解压后 Windows x64 ≈ 980 MB（node_modules 893 MB + node.exe 87 MB），下载包（tar.gz）≈ 212 MB；Linux / macOS 数字见 §5。`agent:installDsh` 已实现（清单 + sha256 + 进度 + 原子替换）；没有对应平台的组件时返回 `unsupported`，界面显示中文提示，仍走直连 |

### 1. 升级 0.2.1-rc.2 → 0.2.1-rc.3

- 版本：npm `@deepseek-ai/dsh` 的 dist-tags 为 `latest: 0.2.1-rc.2`、`next: 0.2.1-rc.3`、`alpha: 0.2.1-alpha.5`。GitHub `deepseek-ai/deepseek-harness` 最新 tag 仍是 `dsh-v0.2.1-rc.2`（main 停在 `687f282`），rc.3 只在 npm 上发布。
- **协议变化：无**。`dsh-sdk-protocol`、`dsh-sdk-jsonrpc-server`、`dsh-sdk-app`、`dsh-sdk-minimal` 的 `lib/` 与 rc.2 逐字节相同（只有 package.json 的版本号变了）。7 个请求 + 4 个通知不变，`rpc.ts` / `dsh-adapter.ts` 无需改动。
- 有内容变化的包（共 22 个，和我们相关的只有前两项）：
  - `dsh-llm-deepseek` / `dsh-llm-deepseek-api-key`：官方 API Key 路由改为跟随 `GET /models` 列表（按 `client_requirements.<product>.min_version` 隐藏模型），官方模型上下文窗口改为 1,048,576；默认模型目录仍是 `deepseek-flash`（DeepSeek-V4.1-Flash）和 `deepseek-v4-pro`。我们走 pi-ai + 本地桥，不受影响。
  - 其余是 Web 客户端界面、产品埋点（`AnalyticsPreset`、`more_menu_item_click` 等）和新增的 `dsh-client-ui-entry-customization`。
- **失败点与修复**：直接改版本号后 `pnpm install`，pnpm 复用锁文件里的旧条目，把 rc.3 包的 peer 依赖 `@deepseek-ai/dsh-llm-deepseek` 解析成 rc.2（共 204 条 unmet peer 警告），dsh 启动报 `The requested module '@deepseek-ai/dsh-llm-deepseek' does not provide an export named 'ModelListingCache'`，冒烟测试第一步失败、自动降级到 direct。`pnpm update` / `--fix-lockfile` 都不能修复。修法：先从 `packages/agent/package.json` 去掉 dsh 依赖并 `pnpm install`（锁文件里 `@deepseek-ai/*` 条目清零），再加回 `0.2.1-rc.3` 重新安装，unmet peer 变为 0。**以后升级 dsh 都按这个顺序做。**打包用的 `prepare-dsh-runtime.mjs` 走 npm 全新安装，不受这个问题影响。
- 结果：`pnpm test:dsh` 全部通过（启动 1866 ms，工具往返、第二轮复用会话、启动失败降级、会话出错降级重跑）。

### 2. 并行会话、工具子集、子代理

探针（`scripts/dsh-probe.ts`）在 `sdk-minimal` + 我们的 patch 之上再插入 `dsh-subagent`、`dsh-subagent-spawn-in-process`、`dsh-tool-subagent`（`provider: spawn`）和一个探针插件；假模型每次请求固定 sleep 1.5 s。实测（rc.3，本机）：

- **并行：可以。**同时对 `probe-par-a` / `probe-par-b` 发 `session/prompt`，两路模型请求分别在 676 / 677 ms 开始、2177 / 2179 ms 结束，总耗时 2346 ms（串行应为 3 s 以上）。每个 `sessionId` 第一次出现时服务端 `agents.create` 一个独立 agent，各自有 inbox 和循环；`session/wait` 按会话等待，互不阻塞。`initialize` 约 1.2–1.9 s。
- **进程级、不能按会话改的**：`initialize` 的 `provider` / `model` / `maxTokens`（整个进程共用）；系统提示词（`sdk-minimal` 从 `DSH_SYSTEM_PROMPT` 环境变量读，进程级）；工具注册（patch 在启动时决定）。员工人设只能放到会话第一条提示里，或做成 agent preset（每个 preset 有自己的插件列表，但 SDK 根会话不能选 preset，只有 spawn 子代理能选）。
- **工具子集：可以，靠插件。**SDK 协议没有“按会话指定工具”的参数，但 dsh-tools 有作用域过滤 `restrict({ allow, deny })`。探针插件监听 `agent/created`，按会话 id 调 `agent.ctx.tools.restrict({ allow })`：
  - `probe-toola`（allow `image__generate`）→ 模型请求里的 tools 只有 `["image__generate"]`
  - `probe-toolb`（allow `copy__write`）→ 只有 `["copy__write"]`
  - 不限制的会话 → `["bash","copy__write","image__generate","read_image","subagent","working_directory"]`
  - 模型硬调子集外的工具：`tool/result` 为 `isError: true`，内容 `Error: unknown tool "copy__write"`，`error.code = UNKNOWN_TOOL`，宿主工具不会被执行。
  - 注意：`allow` 里的名字必须是已注册的全局工具，未知名字会让 `restrict` 抛错；子集变化不用重启进程。
- **子代理事件（真实样例）**：经理会话调 `subagent({ description, prompt })`，工具立即返回 `started subagent <childId>`，子代理在同进程的新会话里跑完后，经理会话收到一条 `source.kind = "subagent-settled"` 的 user 消息并自动开始下一轮。

  ```jsonc
  // 通知
  {"method":"subagent.started","params":{"parentSessionId":"probe-sub","childSessionId":"35b01997-2254-4b08-bd28-b05ee2b5ca6e"}}
  {"method":"subagent.finished","params":{"provider":"spawn","agentId":"35b01997-2254-4b08-bd28-b05ee2b5ca6e","parentSessionId":"probe-sub","childSessionId":"35b01997-2254-4b08-bd28-b05ee2b5ca6e","status":"ok","stopReason":"completed","lastAssistantMessage":[{"type":"text","text":"CHILD-ANSWER：夏日冰饮，一口清凉"}]}}
  {"method":"session.status","params":{"sessionId":"probe-par-a","status":"running"}}
  // 经理会话里的 session.event
  {"type":"tool/call","seq":11,"data":{"turn":1,"step":1,"callId":"call_1","name":"copy__write","arguments":"{\"prompt\":\"x\"}"}}
  {"type":"subagent/catalog","seq":12,"data":{"version":0,"childId":"b32f7b21-…","childCreatedAt":1792765229445,"mode":"continuable","label":"写一句口号"}}
  {"type":"tool/result","data":{"turn":1,"step":1,"message":{"role":"tool","toolCallId":"call_4","content":[{"type":"text","text":"started subagent b32f7b21-…"}],"isError":false}}}
  {"type":"user/message","data":{"role":"user","source":{"kind":"subagent-settled","form":"notice","senderSessionId":"b32f7b21-…"},"content":[{"type":"text","text":"Background subagent b32f7b21-… finished and will do no further work unless you send it more."},{"type":"text","text":"Its closing message:"},{"type":"text","text":"CHILD-ANSWER：夏日冰饮，一口清凉"}]}}
  {"type":"turn/end","seq":12,"data":{"turn":1,"reason":{"kind":"completed"}}}
  ```

  - 子会话的 `session.event` 也会推送（`session.event` 覆盖进程内所有会话，不只 SDK 创建的），按 `childSessionId` 过滤就是员工操作窗口的事件流。
  - 一次子代理任务的事件类型序列（经理）：`agent/inbox/spliced → turn/start → step/start → system/message → user/message ×2 → request/header → request/context → session/title → assistant/message → tool/call → subagent/catalog → tool/result → step/end → … → turn/end`，随后第二个 turn 处理 `subagent-settled`。`session/wait(经理)` 会等子代理也结束才返回。
  - 子代理默认继承父会话的工具（`agent/created` 同样会对子 agent 触发，可以同样 `restrict`），`maxDepth` 默认 1。
- **员工映射结论：员工 = 会话，同一个 dsh 进程。**
  - 员工直接对话：每个员工一个固定 `sessionId`（如 `office-<expertId>`），`agent/created` 里按员工 restrict 工具，人设放第一条提示。
  - 经理派活：经理会话用 spawn 子代理，`subagent.started/finished` + 子会话事件流驱动“交接 / 交付”动画；也可以由宿主 TaskService 直接对员工会话 `session/prompt`（更可控，推荐 P1 先用这条）。
  - 只有要“不同模型 / 不同 maxTokens / 强隔离（一个员工崩了不影响别人）”时才需要员工 = 进程；子代理可以通过 `dsh-tool-subagent` 的 `agentOptions` / `modelSelectionSettings` 按子代理换模型，所以这一条也不是必须。
  - 取消：协议仍没有 cancel，但进程内 `agent.cancel()` 存在，可以在 `toolbox-bridge` 插件里加一条宿主 → 插件的控制通道实现“取消某个员工”，不用杀整个进程（**未实测**，留给 P1）。

### 3. 内置工具的权限钩子与 ApprovalGate

- dsh-tools 的执行管线：`tools/pre-execute`（瀑布，返回 `allow` / `deny` / `cancel` / `ask`）→ `ctx.tools.guard()`（单调守卫，只能拒绝）→ `tools/execute` → 工具体 → `tools/post-execute`（可替换 / 拦截结果）→ `tools/result`。钩子对**所有**工具生效，包括内置 bash、文件工具和我们的桥接工具。
- 实测：探针插件注册 `tools/pre-execute`，回调宿主 HTTP 决定放行与否；保留内置 bash 并让模型调 `bash({ command: "echo probe-bash-ran" })`，钩子收到 `{ name: "bash", callId: "call_3", agent: "probe-bash", args: {…} }`，返回 deny 后 `tool/result` 为 `isError: true`、内容 `Error: 宿主审批拒绝：内置 bash 未开放`，命令没有执行。
- `ask` 需要组合里有 approval 服务（`dsh-user-approval`，审批界面在 dsh 自己的 Web 客户端）；`sdk-minimal` 没有，且 SDK 协议的 server→client 请求是“预留未用”，所以 `ask` 会直接变成拒绝，不能用它弹我们的审批卡。
- 钩子在“工具是否可见”之前触发：子集外的工具调用也会先经过 `pre-execute`，再以 `UNKNOWN_TOOL` 失败。所以审批卡**不要**挂在 `pre-execute` 上，否则会为一个注定失败的调用弹审批。
- **决定**：内置 bash / pwsh / 文件 / 工作目录工具继续在 patch 里禁用（`sdk-minimal` 的 sandbox 是 `danger-full-access`）；只开放我们的插件和联网搜索。`pre-execute` 钩子留作兜底（例如以后打开某个内置工具时一律 deny 或记审计）。
- **ApprovalGate 放在本地桥 `/tools/invoke`：可行。**调用链：模型返回 tool_call → dsh agent loop → dsh-tools 管线（pre-execute / guard / 可见性）→ `toolbox-bridge.mjs` 的 `execute(args, exec)` → `fetch(POST <bridge>/tools/invoke)` → `DshBridge.handle` → **`DshBridge.invokeTool`（`packages/agent/src/dsh/bridge.ts`，在 `tool.def.run(...)` 之前）** → `ToolDefinition.run`。
  - 本分支已让插件在 body 里带上 `sessionId`（`exec.agent.id`，即 SDK 会话 id）和 `callId`，ApprovalGate 可据此找到员工和任务。
  - 拒绝时回 `{ ok: false, error }`，dsh 记为 `isError` 的 `tool/result`，模型能读到原因。
  - 等待审批的时间计入工具超时（`toolTimeoutMs`，默认 30 分钟）；老板长时间不批要么调大超时，要么超时后按“未批准”处理。dsh 侧取消（`exec.signal`）会中断 fetch，Gate 要监听请求 `close` 撤掉待审批项。
  - Direct 路径对应的入口是 `direct-adapter.ts` 里的 `tool.run(input, this.ctx)`（第 60 行）和 `core.ts` 的 `invoke()`（第 112 行，`tools:invoke` IPC 用）。三处调同一个 `ApprovalGate.check()`。

### 4. 联网搜索

**官方文档站 `api-docs.deepseek.com` 在本沙箱无法访问**（直连超时、抓取代理 ECONNREFUSED 43.169.32.32:443），下面区分“已核实”和“待核实”：

已核实（来源：dsh 0.2.1-rc.3 源码 / README，以及 deepseek.com 首页公告“新增 API 支持网页搜索与抓取”，链接到 <https://api-docs.deepseek.com/zh-cn/guides/search/>）：

| 方式 | 接口 | 请求 | dsh 插件 | 说明 |
| --- | --- | --- | --- | --- |
| Search API（推荐） | `POST https://api.deepseek.com/v1/tools/search`，`Authorization: Bearer <DeepSeek Key>` | `{ query, count(1–50), need_content: false, ori_question? }` → `{ results: [{ url, title, snippet, date }] }` | `@deepseek-ai/dsh-web-deepseek-api`（`searchProvider: deepseek-search-api`） | 一次搜索一次请求，不耗模型 token |
| Fetch API | `POST https://api.deepseek.com/v1/tools/fetch` | `{ url }` → Markdown 正文 | 同上（`fetchProvider: deepseek-fetch-api`） | 网页转 Markdown |
| Anthropic 兼容接口的服务端工具 | `POST https://api.deepseek.com/anthropic/v1/messages` | `tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }]`，模型 `deepseek-v4-flash`，`thinking: disabled` | `@deepseek-ai/dsh-web-search-deepseek` | 每次搜索都是一整轮模型调用，多付 token，延迟更高 |

- `chat/completions`（OpenAI 兼容，云端 `/v1/llm/chat` 现在用的接口）在 dsh 里没有任何搜索用法，**不能**靠它开搜索。
- 模型要求：Search / Fetch API 是独立接口，与模型无关；Anthropic 服务端工具在 dsh 里固定用 `deepseek-v4-flash`。官方文档提到的 Responses API 用法、以及 `deepseek-v4-pro` 是否支持 `web_search`，**待核实**。

待核实（第三方转述，官方页打不开）：

- 单价：Search、Fetch 各 **$0.75 / 1000 次成功请求**（约 ¥0.0054 / 次，按 7.2 汇率估算）；只对 HTTP 200 且有结果的请求计费，失败、空结果、超时不计费；每账号 Search / Fetch 各 5 QPS。
- 起算时间：**2026-11-01 00:00 北京时间**（= 2026-10-31 16:00 UTC）；Claude Code / Codex / dsh 的服务端搜索调用此前免费。
- 来源：[ppc.land](https://ppc.land/deepseek-prices-web-search-for-ai-agents-at-0-75-per-1-000-calls/)（转引官方 X 帖与 `api-docs.deepseek.com/guides/search`）、[eesel.ai](https://www.eesel.ai/blog/deepseek-search-api-pricing)、[apiyi 转售公告](https://docs.apiyi.com/en/live/2026-10/deepseek-search-fetch-launch)（转售价 $0.0009 / 次，充值赠送后等于官方 $0.75 / 1000）。**定价前请用户在浏览器打开 <https://api-docs.deepseek.com/zh-cn/guides/search/> 和定价页确认。**

积分定价建议：`web_search` 一次工具调用最多 `searchMaxQueries`（默认 4）个查询，按**查询次数**计费（新 SKU `web.search: { perCall: N }`，每个查询一次），空结果退还，和 DeepSeek 的计费规则对齐；N 取决于 1 积分对应多少钱（仓库里没有积分兑人民币的约定，需要用户定）。

怎么接（P1 实现，本分支未改代码）：

- dsh 侧（两条路共用）：patch 插入 `@deepseek-ai/dsh-web` + `@deepseek-ai/dsh-web-deepseek-api`（`baseURL: <本地桥>/v1/tools`，`apiKeyEnv: TOOLBOX_BRIDGE_KEY`，`count: 8`）+ `@deepseek-ai/dsh-tool-web`（`fetch` 视需要开）。Key 不进 dsh 子进程，和模型请求一样经本地桥。
  - 改 `packages/agent/src/dsh/bridge.ts`：`buildPatch()` 加上面三行（`PatchOptions.webSearch`），`DshBridge.handle()` 增加 `POST /v1/tools/search`、`/v1/tools/fetch` 两条路由；`DshOptions` 增加 `webSearch` 开关。
- 自用 Key 直连：本地桥用主进程保存的 DeepSeek Key（safeStorage）转发到 `https://api.deepseek.com/v1/tools/*`，不扣积分。需要新增 Key 设置（可复用 `llmProviders` 里 DeepSeek 提供方的 Key）。
- 云端中转：本地桥 `ctx.cloud('/v1/tools/search', body)` →
  - `server/src/routes/search.ts`（新文件）：`POST /v1/tools/search` / `/v1/tools/fetch`，用 `billing.hold(uid, 'web.search', …)` 预扣，转发 `${cfg.deepseekUrl}/v1/tools/search`（注意 `deepseekUrl` 现在是 chat 的 base，可能要单独的 `DEEPSEEK_TOOLS_URL`），空结果 / 失败 `billing.refund`；
  - `server/src/app.ts` 只加一行注册；`server/src/billing.ts` 的 `DEFAULT_PRICING` 加 `web.search`、`web.fetch`；`docs/DEPLOY.md` 计价表加两行；server 测试用本地 mock 上游。
  - 现有 `/v1/llm/chat`（`server/src/routes/proxy.ts`）**不需要改**：搜索不走 chat/completions。
- Direct 路径：另做一个 `web.search` ToolPlugin（调用同一个本地桥 / 云端路由），DirectAdapter 也能用。

### 5. 安装体积与按需下载

实测（rc.3，`prepare-dsh-runtime.mjs` 的 npm 扁平安装，616 个包）：

| 平台（单位 MiB） | node_modules | Node 运行时 | 合计（解压后） | 下载包 tar.gz（gzip -6） |
| --- | --- | --- | --- | --- |
| win32-x64 | 893 MB，63,622 个文件 | node.exe 87.2 MB（gzip 后 32.6 MB） | ≈ 980 MB | ≈ 212 MB（node_modules 179.5 MB + node.exe 32.6 MB） |
| linux-x64 | 865 MB，62,947 个文件 | node 117 MB | 981 MB | 202.7 MB（`--pack` 实际产物 212,528,993 字节，含 node） |
| darwin-arm64 | 865 MB | 官方 tar.gz 48.8 MB | ≈ 980 MB | ≈ 225 MB（node_modules 176.2 MB + Node） |

- 最大的包：`@deepseek-ai/libreoffice-kit-wasm` 146 MB、`sherpa-onnx-*` 32 MB、`@opentelemetry` 29 MB、`openai` 28 MB、`@img`（sharp）28 MB、`node-pty` 26 MB。`sdk-minimal` 实际用不到 libreoffice / sherpa / otel，裁剪后有望降到 600 MB 以下（P1 之后再做，裁剪要保证 `initialize` 时插件树能加载）。
- **mac**：dsh 本身支持 macOS（有 `node-addon-system-darwin-*`、`sherpa-onnx-darwin-arm64`、`libreoffice-kit-darwin-arm64` 等原生包，npm 交叉安装成功），缺的是**我们没有 mac 版组件产物**（要在 macOS runner 上执行 `prepare-dsh-runtime.mjs --platform darwin --arch arm64|x64 --node --pack`，node-pty 等原生模块未在真机验证）。清单里没有当前平台时，`agent:installDsh` 返回 `{ ok: false, unsupported: true, error: '暂未提供 macOS（darwin-arm64）版高级模式组件，仍可使用默认的直连模式' }`。
- **Electron 内置 Node 已满足要求**：`apps/desktop` 现在用 Electron 43.8.1，内置 Node 24.22.0（满足 `>=24`）。理论上可以用 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 跑 dsh，省掉单独的 Node（下载少 33–49 MB、解压少 87–117 MB）。目前 `resolveNode()` 故意跳过 Electron，改之前要在真机验证原生模块（node-pty 等）的 ABI 兼容，**未实测**。

`agent:installDsh` 实现（`packages/agent/src/dsh/install.ts` 的 `installDshRuntime()`，主进程 `apps/desktop/src/main/dsh-install.ts`）：

1. 清单地址：`TOOLBOX_DSH_MANIFEST_URL`，默认 `<云端地址>/downloads/dsh/manifest.json`；清单 `version` 必须等于 `DSH_VERSION`。
2. 用 Electron `net.fetch`（走系统代理）流式下载到 `<userData>/components/dsh.download.tar.gz`，边下边算 sha256；每 200 ms 推一次 `agent:installDshProgress`：`{ phase: 'manifest' | 'download' | 'verify' | 'extract' | 'done', received, total, note }`。
3. 校验 size 和 sha256 → 用系统 `tar -xzf` 解压到 `dsh.staging`（Windows 10 1803+ 自带 tar.exe，不加解压依赖）→ 检查 `node_modules/@deepseek-ai/dsh/lib/bin.js` 存在、包内版本等于 `DSH_VERSION` → 旧目录改名 `.old`、新目录就位、删旧目录。任何一步失败都清理临时文件，不动已有组件；同时只允许一个安装任务。
4. 产物：`pnpm --filter @toolbox/agent dsh:pack:win`（Windows runner 上执行）生成 `.dsh-pack/dist/dsh-<版本>-win32-x64.tar.gz` 和 `manifest.json`；`--pack` 会把每个平台的 `{ url, sha256, size }` 合并进同一个清单。上传到 `<云端>/downloads/dsh/` 或 CDN 即可，**还没有上传，也没有 CI 任务**。
5. preload：`toolbox.agentStatus.installDsh()` 返回值加了 `unsupported` / `version`，新增 `onInstallProgress(cb)`；`lib/mock.ts` 已同步；设置页按钮显示进度文案。
6. 测试：`packages/agent/test/dsh-install.test.ts`（本地 HTTP 服务 + 假运行时 tar.gz）覆盖正常安装与替换、sha256 不符、无当前平台组件（macOS）、清单 / 包内版本不符、清单 404。另用真实产物在 Linux 上跑通了端到端：`prepare-dsh-runtime.mjs --node --pack` 生成 linux-x64 包（npm 安装约 7 分钟）→ 本地 HTTP 提供清单 → `installDshRuntime()` 下载 4.9 s、解压 11.2 s、共 16.2 s，装好后 981 MiB → 设 `TOOLBOX_DSH_ENTRY` / `TOOLBOX_DSH_NODE` 指向装好的目录跑 `pnpm test:dsh`，全部通过（冷启动 4446 ms）。注意：本机内存 967 MB，`npm install` 和 typecheck 同时跑时被 OOM 杀掉过一次，CI 打包要单独跑。

### 本次测试结果（2026-10-24，worktree `spike/dsh-latest`）

| 命令 | 结果 |
| --- | --- |
| `pnpm -r --no-bail typecheck` | 通过（8 个包） |
| `pnpm build` | 通过 |
| `pnpm --filter @toolbox/agent test` | 45 / 45 通过（含新增 `dsh-install.test.ts` 4 项） |
| `pnpm test:dsh`（rc.2 基线） | 通过 |
| `pnpm test:dsh`（rc.3，pnpm 复用旧锁文件） | **失败**：启动报 `ModelListingCache` 导出缺失，降级到 direct；清锁文件重装后修复 |
| `pnpm test:dsh`（rc.3，修复后） | 通过，启动 1866–2520 ms |
| `pnpm test:dsh`（rc.3，用 `installDshRuntime` 装好的真实产物） | 通过，冷启动 4446 ms |
| `pnpm --filter @toolbox/agent dsh:probe` | 通过：并行重叠、工具子集生效、bash 被钩子拒绝、收到 `subagent.started/finished` |

未跑：server / plugin-image / plugin-editor / plugin-service 测试（本分支没改这些包）。

### 未解决 / 待用户提供

- 搜索单价与起算时间需在官方页确认（本沙箱打不开 `api-docs.deepseek.com`）；积分兑人民币的比例需要用户定，才能给出 `web.search` 的积分数。
- 没有 DeepSeek Key，未用真实 Search API / 真实模型跑过；本节所有 dsh 行为均基于本地假模型。
- 组件产物未上传 CDN、未接 CI（Windows 产物必须在 Windows runner 上打）；mac 产物未做、未真机验证。
- 进程内 `agent.cancel()` 做员工级取消、用 Electron 内置 Node 跑 dsh，均未实测。

## D0 实测结论（2026-10-27，创作类员工启用 dsh 内置工具）

> 分支 `feat/dsh-creative-tools`。dsh 0.2.1-rc.3 由 `pnpm install`（`packages/agent` 依赖，锁文件里的版本）装好后读源码 + 本机实测（Windows 11 x64，Node 22.23）。
> 复现：`pnpm --filter @toolbox/agent dsh:probe:sandbox`（沙箱 / 工具名 / skill 探针，输出 JSON）、`pnpm --filter @toolbox/agent test:dsh:builtins`（按员工开放的端到端冒烟）。两者都用本地假模型，不需要 Key。
> 用户已拍板：创作员工用 dsh 自带的 fs / shell，不自建 workspace 工具集；创作员工**给 shell**；创作员工都能写文件，自建员工可以勾选。范围只含创作类（复刻 / 导演 / 剪辑 / 生图 / 生视频 / 动效），不含获客、计费。

### 设计稿里「未核」的问题

| 问题 | 实测结论 |
| --- | --- |
| 内置工具名 | `sdk-minimal` + `tool-fs` 全开（`read/readImage/write/edit: true`）后，模型看到的内置工具是 `read`、`write`、`edit`、`read_image`、`pwsh`（Windows；其他平台是 `bash`）、`working_directory`；插入 skill 插件后多一个 `skill`。`sdk-minimal` 默认 `tool-fs` 只开 `read_image` |
| `sdk-minimal` 的文件沙箱 | **默认没有围栏**：`filesystem` 行是 `dsh-fs-local`（不检查任何路径），`sandbox-policy` 是 `danger-full-access`。要围栏必须禁用 `filesystem` 行、另插 `@deepseek-ai/dsh-fs-sandbox`（patch 不能改已有行的 `name`，同名改名会被跳过），再把 `sandbox-policy` 的 config 改成 `{ mode: 'workspace-write', workspaceRoot }` |
| workspace-write 的 fs 写 | 实测：工作区内写 / 编辑成功；工作区外写返回 `[sandbox: file access denied under workspace-write mode]`；**系统临时目录也能写**（`writableRoots` = 工作区根 + `/tmp` + `os.tmpdir()`）；带 `sandbox_permissions` 申请提权时报 `requires approval, but no approval service is composed`（没有 approval 服务就失败关闭） |
| workspace-write 的 fs 读 | **不受限**：`read` 读到了工作区外的文件内容（`dsh-fs-sandbox` 只围写，源码注释写明 reads pass through） |
| 按会话的工作区根 | 沙箱根 = 会话创建时的 `header.cwd`，而 SDK 会话的 cwd 统一取 `initialize` 的 `cwd`（进程级）；`session/working-directory/set` 只改「当前目录」（相对路径、shell 起始目录），**不改沙箱根**。所以没法按任务换沙箱根，只能「沙箱根 = 所有任务的上级目录 + 宿主自己按任务拦」 |
| Windows shell 沙箱（pwsh） | 走 `dsh-sandbox-windows-acl`（受限令牌 + 能力 SID 写白名单 + Low 完整性标签）。实测：工作区内写成功；工作区外写 `PermissionDenied`；**工作区外读成功**（读到 secret 内容）；**能联网**（`Invoke-WebRequest` 打到了本机 HTTP 服务）；`TEMP` 被换成每会话私有的 `%TEMP%\dsh-xxxx` |
| Windows ACL 沙箱的前提 | 工作区目录必须让当前用户有**完全控制**（要改 DACL 和写 SACL 完整性标签，需要 WRITE_OWNER）。放在 `C:\cc\...` 这种只给 Authenticated Users「修改」权限的目录时，每条命令都失败：`SetNamedSecurityInfoW failed (Win32 5): grantWrite(...)`（失败关闭，不会无沙箱执行）。放在 `%APPDATA%` / 用户目录下正常——`<userData>/workspaces` 满足 |
| `TEMP` 能不能指到工作区里 | **不能**：`sandbox-local` 会 `assertTempRootOutsideWorkspace(workspaceRoot, tmpdir())`，临时目录在工作区里时拒绝。设计稿 §2.4 的「TEMP 指向 `<workspace>/.tmp`」作废 |
| 环境变量 / HOME | 只传系统变量白名单（`DSH_ENV_ALLOW`，无任何 Key / Token / 代理 / `ELECTRON_*` / `NODE_OPTIONS`）时 dsh、pwsh 都正常启动；**没有把 HOME / USERPROFILE 改到工作区**（pwsh 与 dsh home-paths 依赖真实用户目录，且收益不大：读本来就不受限）。另实测 pwsh 子进程看不到 dsh 进程环境里的自定义变量（受限令牌用的是用户默认环境块），但 dsh 进程本身和插件能看到，所以白名单仍然必要 |
| 原生 skill 机制 | 有，格式与 Claude 风格一致：`<root>/<名字>/SKILL.md`（或扁平 `<名字>.md`），YAML frontmatter 必须有 `name`、`description`（可选 `disable-model-invocation` / `user-invocable`）。根目录依次为 `<项目>/.dsh/skills`、`<项目>/.agents/skills`、`customSkillDirs`、`$DSH_HOME/skills`、`~/.agents/skills`（`includeDefaultRoots: true` 时；会读到用户自己的 skill，嵌入时应设 `false`）。`sdk-minimal` **不带** skill；要用就插 `@deepseek-ai/dsh-skill` + `@deepseek-ai/dsh-skill-filesystem`（`{ includeDefaultRoots: false, customSkillDirs: [...], watch: false }`）+ `@deepseek-ai/dsh-tool-skill`。实测：会话里出现 `<available_skills>` 目录，`skill({ name })` 返回 `<skill_content>` 正文。本分支**没有**接入（只记录格式，留给模板 / 工作流经验那一步） |
| `pwsh` 工具的错误语义 | 命令失败（如 `PermissionDenied`）时 `tool/result` 的 `isError` 仍是 `false`，错误只在输出文本里 |

### 本分支的做法（`feat/dsh-creative-tools`）

- **按员工 / 能力开放，不再是全局开关**：`Employee.capabilities?: ('writeFiles' | 'shell')[]`。内置员工里导演、文案、画师、剪辑师默认两项都有；经理、获客、客服没有。自建员工默认没有，老板在成员编辑器「高级能力」里勾选（带风险说明），`sanitizeEmployee` 只认这两个值。`writeFiles` → `read / write / edit / read_image`，`shell` → `pwsh / bash`（`builtin-policy.ts` 的 `DSH_BUILTIN_TOOLS`）。主进程把它算成 `sessionBuiltins` 传给 `DshAdapter`；改员工后 `updateSessions()`，dsh 在没有进行中的回合时带新 patch 重启（重启后第一次 prompt 自动补人设）。因此去掉了「有自建员工就不走 dsh」的限制。
- **`buildPatch`**：没有会话需要时 `tool-fs` 整行禁用；sdk-minimal 自带的常驻 shell（`persistent-pwsh` / `persistent-bash`，函数 / 别名 / 变量 / `Start-Job` 会跨命令、跨任务留存）**永远禁用**，需要 shell 时改插一次性的 `dsh-pwsh-sandbox`（非 Windows：`dsh-bash-sandbox`）+ `dsh-shell-env` + `dsh-tool-pwsh`（`dsh-tool-bash`），配置 `enableRunInBackground: false`、`promoteOnTimeout: false`：每条命令一个新 pwsh 进程，不开后台任务，超时直接结束（模型看到的工具名仍是 `pwsh` / `bash`，需要 `description` 参数；冒烟实测上一条定义的函数 / 别名 / 全局变量 / `Start-Job` 下一条都看不到）；`tool-working-directory` 永远禁用；开了读写时换 `dsh-fs-sandbox` + `workspace-write`，根是 `<userData>/workspaces`（dsh 的 `initialize` cwd，不再是 `dataDir`）。
- **修 E2（员工白名单滤掉内置工具名）与反向泄漏**：`toolbox-bridge` 插件对**每个**会话 restrict：桥接工具按员工子集（非办公室会话 = 全部桥接工具），内置工具只给 `builtin.allow[sid]` 里的会话；restrict 失败退回「只给桥接工具」。AI 助手 / 专家团会话现在一个内置工具都拿不到（冒烟实测）。
- **pre-execute 兜底 + 本地桥 `/tools/precheck`**：桥接工具以外的任何调用都先问宿主 `BuiltinPolicy`，宿主不可达 / 出错一律拒绝：会话没授予 → 拒绝；带 `sandbox_permissions` → 拒绝；读 / 写 / 编辑 / 读图的路径必须在**本任务工作区** `<userData>/workspaces/<taskId>`（相对路径按工作区解析；realpath 解开软链接 / junction / 8.3；拒绝 UNC、`\\?\`、备用数据流、设备名）——这一层把「读不受限」和「沙箱根是所有任务的上级」都收紧到单个任务；shell 每条命令都经同一个 `ApprovalGate` 请老板审批（审批卡工具名 `dsh.shell`「执行命令」，归类为对外发送，因为能联网）。另外工作区或工作区根是 junction / 软链接、或真实路径≠字面路径时一律拒绝。
- **命令审批（对抗评审后收口）**：审批单的 `shell` 字段带**完整命令**、执行目录，以及本任务里员工用 `write` / `edit` 写过的脚本类文件（`.ps1` / `.bat` / `.cmd` / `.sh` / `.js` / `.py` …）或文件名出现在命令里的文件的**当前全文**；办公室审批浮层和对话合并审批卡都原样全文铺开（等宽、带行号、标出「共 N 行 · M 字符」，不放进固定高度的滚动框、不截断、不放悬停提示）。命令超过 4000 字符或 40 行、相关脚本单个超过 2 万字符 / 400 行或合计超过 6 万字符、超过 2 个连续空行、行尾空白超过 4 个、一行里连续空白超过 40 格、含不可见 / 换行类字符（C0 / C1 控制符含垂直制表 / 换页 / U+0085、单独的 CR、U+2028 / U+2029、NBSP / 全角空格等特殊空格、零宽、双向控制、变体选择符、标签字符、U+FFFD）、`workdir` 越界时**直接拒绝、不送审**（`builtin-policy.ts` 的 `layoutProblem`）。
- **命令规则：失败即拒绝**（`src/dsh/shell-rules.ts`，保守的词法检查，宁可误拒；拒绝原因都告诉模型「先用 write 写成脚本再执行」之类的下一步）：`-EncodedCommand` / `-enc` / `-ec` / pwsh 的 `-e`、`FromBase64String`、`certutil`；`Invoke-Expression` / `iex` / `Invoke-Command` / `[scriptblock]::Create` / `.Invoke(` / `$ExecutionContext` / `Set-Alias` / `Add-Type -Path` / bash `eval`（先去掉反引号和引号再查，防 ``i`ex`` 拆写；pwsh 的弯引号 / 长短破折号按 PowerShell 的规则归一）；`Start-Process` / `start` / `Start-Job` / 结尾或中间的单个 `&` / `Invoke-Item` / `-AsJob` / 计划任务 / WMI / COM / `nohup` 等另起进程；`cmd` / `mshta` / `wscript` / `rundll32` 等外部执行器。执行脚本（`& <路径>`、点源 `.` / `source`、`.\x.ps1`、`pwsh -File`、解释器 + 文件、`Import-Module <路径>`）的目标必须是写死的路径、指向**本任务用 write / edit 写过、在本任务工作区里、现在存在**的文件；变量 / 括号表达式 / 通配符目标、管道或 `<` 喂给解释器、`-c` / `-Command` 内联代码含变量或子表达式一律拒绝；命令里出现的其它脚本 / 可执行文件名（下载来的、别的任务的、绝对路径）也拒绝。执行脚本的命令只能单独一条（不能和下载 / 改写文件的语句写在一起，防止「先换脚本再执行」）。被执行的 `.ps1` / `.sh` 脚本内容也过同一套规则，且脚本里不许再执行别的脚本或起解释器。
- **脚本编码（E 项核实）**：`dsh-pwsh-local` 按「`%ProgramFiles%\PowerShell\7\pwsh.exe` → PATH 里的 `pwsh.exe` → `System32\WindowsPowerShell\v1.0\powershell.exe`」解析执行器，没装 PowerShell 7 的机器（本机就是）用的是 **Windows PowerShell 5.1**。5.1 按系统代码页解码无 BOM 的 `.ps1`：实测 CP950 下 `[int][char]'中'` 的无 BOM 脚本中文吞掉了后面的引号、解析失败，加 BOM 后输出 20013。因此宿主在执行前给含非 ASCII 字符、没有 BOM 的 `.ps1` / `.psm1` / `.psd1` 补 UTF-8 BOM（审批卡展示时去掉 BOM，内容与执行一致；冒烟实测通过）；`.bat` / `.cmd` 含非 ASCII 字符直接拒绝（cmd 按 OEM 代码页解码）。命令本身经 `-Command` 参数传入，是 Unicode，不受影响。另：5.1 默认执行策略（客户端 Restricted）不允许 `& .\x.ps1`，需要 `powershell -ExecutionPolicy Bypass -File x.ps1`（规则放行）。审批期间同一工作区禁止 `write` / `edit`；批准后重新读脚本，内容变了就拒绝执行。`dsh.shell` 审批一律 `batch: false`（`ApprovalGate.request()` 也强制），界面不出现「同类都批准 / 本任务都批准」，只能逐条批准。
- **dsh 生命周期单飞**：`DshAdapter.acquire()` 把「检查是否要重启 → teardown + start → 占回合」串在一条 lifecycle 链上，员工变更后同时到达的多个 prompt 只重启一次，不会留下孤儿 dsh 进程 / 本地桥（`dsh-adapter-lifecycle.test.ts`）。
- **按任务的 cwd**：`DshOfficeEngine` 对有能力的员工在每步前 `session/working-directory/set` 到任务工作区（同一目录不重复设），并在提示前加一段「任务工作区在哪、能做什么、不能越界」。
- **同一员工跨任务排队**：会话上下文（审批归属、任务工作区 cwd）按会话只有一份，所以 `TaskService.runStep` 对有内置能力的员工按会话加锁：同一员工的步骤（不论属于哪个任务）一个做完才开始下一个，排队时在任务里说一句「手上还有别的任务」；排队中取消任务直接退出。没有内置能力的员工不受影响。测试 `dsh-builtins.test.ts`「同一员工同时接两个任务」证明两张命令审批卡各自带本任务的 cwd 和脚本（去掉锁时该测试失败）。
- **环境变量白名单**：`dshChildEnv()` 只传 `DSH_ENV_ALLOW` 里的系统变量 + `DSH_HOME` / `DSH_SYSTEM_PROMPT` / `TOOLBOX_BRIDGE_KEY`。
- 直连模式（DirectAdapter，默认）不变：没有这些内置工具。

### 命令行能力默认关闭（用户拍板，2026-10-27）

产品装在客户电脑上；Windows 上 dsh 的沙箱只限制写、不限制读和联网，而 AI 会读视频、网页搜索结果、上传文件这些不可信内容（提示注入是现实风险）。所以**命令行能力（pwsh / bash）对所有人默认关闭**；读写任务工作区（fs 工具，仍按任务围栏）和渲染等业务工具不受影响。

- **总开关**：主进程设置 `settings['creative.shell']`，默认 `false`，只认严格的 `true`。值由 `apps/desktop/src/main/creative-shell.ts` 持有（启动时从 settings.json 读一次，不读插件能改的 `ctx.settings`）；`settings:set` 的 `sanitizePatch` 白名单里**没有**这个字段，只能经专用 IPC `creative:setShell` 修改，且只认主窗口主框架发来的调用（抖音窗口、动画层离屏窗口、iframe 都不行）。模型 / 工具调用 / `handoff_to` / 插件都拿不到改开关的入口：`@toolbox/office` 的 `ShellAccess` 只读 `global()`，没有任何 setter。
- **员工的 `shell` 能力只在总开关开着（或本任务临时开启）时生效**：四位内置创作员工默认的 shell、自建员工勾选的 shell，在关闭时都被忽略。两处都失败即关闭：
  1. `buildPatch({ shellEnabled })`：默认 `false`，不插一次性 pwsh / bash，并从各会话的 `builtin.allow` 里剔除 shell 名字——dsh 子进程里根本没有命令工具。`DshAdapter` 的 `shellEnabled` 默认 `false`，变化时 `updateSessions` 标记 dirty，dsh 在没有进行中的回合时带新 patch 重启（切换「在员工空闲时生效」）。
  2. `/tools/precheck`（`BuiltinPolicy.shellSwitch`）：不给 / 抛错 / 返回怪值都当没开，拒绝 shell 并带原因码 `shell_disabled`，错误文本是「命令行能力未开启，请告诉用户：需要在设置里开启，或在弹窗里选择开启；不要尝试绕过。」，不送审。
- **需要时提醒**：有 shell 能力的员工在关闭时每步提示里写明「命令行能力没开，确实需要就调用 `request_shell` 说明用途，不要绕过」；`request_shell`（宿主工具，只给有 shell 能力的员工会话）或 precheck 拦下命令时，宿主发 `shell.request` 事件，对话执行栏和办公室任务聚焦里出现「需要开启命令行能力」卡：用途 / 被拦下的命令 + 风险说明 + 「仅本任务开启」/「一直开启（可在设置关闭）」/「不开启」。**每个任务最多一张**（多次被拦不重复发）；选「不开启」后本任务不再发卡，模型拿到「老板已选择不开启」。按钮走专用 IPC `office:shellAccess`（同样只认主窗口）。
- **仅本任务开启**：按 taskId 授予，任务结束（done / failed / canceled）即失效；只要有任务临时开启，patch 就带上命令工具（dsh 空闲时重启），是否放行由 precheck 按任务精确判断。dsh 不能在回合中途加载新工具，所以开启后要等**本步结束**、员工下一步（管家续拆或「继续」）才能用上命令；`request_shell` 会把这一点告诉模型。
- **一直开启**：等同于在设置里打开总开关（主进程写 `creative.shell`），卡片全部收起。设置页「命令行能力」分区打开时要在确认框里再确认一次风险；关闭一键生效。
- 开启后**不放宽任何东西**：每条命令仍走命令规则（`shell-rules.ts`）+ 版面检查 + `ApprovalGate` 逐条审批（全文展示、不可批量）。
- 测试：`packages/office/test/shell-access.test.ts`（去重、按任务开启 / 失效、不开启、always 改不了总开关、`request_shell` 入参改不了开关、提示卡归约）、`packages/agent/test/shell-switch.test.ts`（默认 patch 不暴露、precheck 默认拒绝 + 原因码经 HTTP 带回、按任务开启后仍过规则与审批、任务结束失效）、`test:dsh:builtins` 新增的真机段（没开时 dsh 里没有命令工具、只发一张卡、仅本任务开启后重启带上、任务结束后 precheck 以 `shell_disabled` 拒绝）。

### 残余风险（必须如实告知老板）

1. **Windows 上 shell 只限制写，不限制读、不隔离网络**：批准一条命令 = 这条命令能读到用户能读的任何文件（浏览器资料、SSH 密钥、其他文档），并能把内容发到任何网址。现在命令行能力默认关闭，开启时设置页确认框 / 任务里的提示卡都会写明这一点；开启后唯一的防线是老板逐条审批（只能逐条批，审批卡显示完整命令和相关脚本全文）。成员编辑器的勾选说明里写了这一条，也写了还需要打开总开关。
2. **shell 的写围栏是所有任务的上级目录**（已知限制，未修）：ACL 写授权给的是沙箱根 `<userData>/workspaces`，一条被批准的命令可以改别的任务的工作区，也可以写系统临时目录。fs 工具不受影响（宿主按任务拦，且拒绝 junction 化的工作区 / 根）。给其他任务目录加只读 ACL 没做（需要逐任务改 DACL，且与 dsh 自己的 ACL 授权互相影响，待真机验证后再定）。
3. **fs 工具的 TOCTOU**：宿主 precheck 与 dsh 实际写盘之间若工作区内的目录被换成指向外面的 junction，理论上可能越界；dsh-fs-sandbox 自己也会在写前重新 canonicalize（但它的根是上级目录）。
4. **审批等待的超时没有实测**：shell 审批挂在 `tools/pre-execute` 钩子里等待；dsh 对 pre-execute 是否有超时、老板很久不批会怎样，没有测。
5. **只在 Windows 实测**：macOS（Seatbelt）/ Linux（bwrap / Landlock）的读与网络行为没有实测；按源码 Seatbelt / bwrap 也只围写。
6. 任务工作区目前不自动清理（每个任务一个目录，留着方便老板找产出）。
7. **命令规则是词法检查，不是完整解析器**：直接执行本任务没写过的脚本、`iex` / `-EncodedCommand` / `Start-Process` 等已改为直接拒绝，但解释器自己加载的、卡上看不到的代码仍可能执行：`python` 从工作区导入同名模块（cwd 在 `sys.path` 里）、`node` 解析 `node_modules`、`npm run` / `pip install` 跑包里的脚本、被执行的 `.py` / `.js` 里再起子进程（只有 `.ps1` / `.sh` 的内容会过规则）、反射等极端拆写。脚本内容在「批准之后、真正执行之前」的极短窗口里若被并行的 write 改掉，宿主拦不住（审批期间禁写、批准后复核内容、执行脚本的命令只能单独一条已收窄这个窗口）。
9. **命令行能力开关的残余风险**：老板选了「一直开启」或「仅本任务开启」之后，上面 1、2、7、8 的风险照旧存在；开关只决定有没有命令工具，不让命令本身更安全。「仅本任务开启」期间 dsh 里所有勾了 shell 的员工会话都能看到命令工具（patch 是进程级的），放行按任务由 precheck 判断。总开关存在 settings.json 里：开着的时候，一条被批准的命令也能改这个文件（关着时没有命令工具，fs 工具写不到工作区外）。应用重启后「仅本任务开启」全部失效。
8. **一次性 shell 不等于没有残留（D）**：`Start-Process` / `Start-Job` / 计划任务 / COM 等写法已在命令和被执行的脚本里直接拒绝，但被批准的命令仍可能经规则没覆盖的途径（解释器脚本里起子进程、注册表 / 用户目录改动等）留下独立进程或持久化改动，且「检查 → 执行」之间有 TOCTOU 窗口（Windows 沙箱只限制写到工作区根 + 临时目录，所以多数持久化手段会失败，但没有逐项实测）。

### 测试结果（本分支）

| 命令 | 结果 |
| --- | --- |
| `pnpm -r --no-bail typecheck` / `pnpm build` | 通过 |
| `pnpm --filter @toolbox/agent test` | 92 / 92 通过（命令行能力默认关闭后新增 `shell-switch.test.ts`；`dsh-builtins.test.ts` 测的是开启后的规则与审批，显式传 `shellSwitch` / `shellEnabled`）。此前 87 / 87 通过（PowerShell 下；含 `dsh-adapter-lifecycle.test.ts`、命令审批版面 / 规则逐条用例、中文脚本补 BOM、同一员工并发两任务的审批卡归属）。`dsh-install.test.ts` 在 Git Bash 下会失败（PATH 里的 GNU tar 把 `C:` 当远程主机，main 上同样失败），在 PowerShell 下通过 |
| `pnpm --filter @toolbox/office test` | 65 / 65 通过（含 `dsh.shell` 不可批量 / 完整命令用例、`shell-access.test.ts`） |
| `pnpm test:dsh` | 通过 |
| `pnpm --filter @toolbox/agent test:dsh:builtins` | 23 / 23 通过（新增命令行能力默认关闭 / 仅本任务开启 / 任务结束失效 6 项），含一次性 shell 状态不泄漏、后台进程 / iex 直接拒绝不送审、含中文的 `.ps1` 在 Windows PowerShell 5.1 下按 UTF-8 执行（工作区在 `%TEMP%` 下；若用 `DSH_SMOKE_DIR` 指到没有完全控制权的目录，shell 会因 ACL 授权失败而全部被拒） |
| `pnpm --filter @toolbox/agent dsh:probe:sandbox` | 结论见上表 |

## 对话也走 dsh（ADR-002）

AI 助手 / 专家团的对话原来走 `ExpertRunner → core.chat` 直连（每轮自己拼全量 messages）。现在对话也落在 dsh 会话上，决策与取舍见 [ADR-002](./adr/ADR-002-chat-engine.md)。

- **会话命名**：`chat-<对话 id>`；私聊 `chat-<对话 id>_dm_<专家>`；重建 `chat-<对话 id>.<后缀>`。纯函数在 `packages/agent/src/dsh/session-ids.ts`，与办公室 `office-<员工>@<任务>` 前缀互斥，对话 session 不借给任务。
- **选引擎**：主进程 `agent:chat` 在 dsh 在且未降级时把它当 `sessions` 注入 `ExpertRunner`；`ready()` 失败（未安装 / 起不来 / 离线）回退直连。每轮 `speaker` 事件带 `engine: 'dsh' | 'direct'`（走 dsh 时另带 `sessionId`，重建时带 `rebuilt`，直连时带 `reason`）。
- **重建**：闲置 30 分钟、或会话里已有 20 条用户消息（第 21 条）、或中间走过直连——换新 session，历史折叠进第一条提示；旧会话仍在 dsh home 里。
- **工具**：patch 里 `chat-` 会话只看到对话可用桥接工具（不含 `handoff_to` / `request_shell`），没有任何内置工具；执行时 `DshBridge.chatToolOf` 按当前专家本轮的工具集再收窄。群聊交接工具在 dsh 上叫 `expert_handoff`。
- **开关点**：`apps/desktop/src/main/index.ts` 的 `chatSessions()`（`agent:chat` 注入 `sessions`、`agentStatus().chatEngine` 共用）：dsh 实例存在（高级模式 + 组件已装）且 `core.status.mode === 'native'` 才传 `chatDsh`，否则不传 → 直连。不在这里调 `ready()`，由 `ExpertRunner.pickLane` 调。
- **测试**：`packages/agent/test/chat-session.test.ts`（命名、三轮同 session、第 21 条重建、闲置重建、dsh 不可用回退、任务 session 不受影响）。真机联调（关 App 重开后对话仍能继续）依赖对话持久化单，待一起验。

