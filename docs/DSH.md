# DeepSeek Harness（dsh）接入说明

> 调研基于 `deepseek-ai/deepseek-harness` main（`687f282`，release **0.2.1-rc.2**，npm `latest`）。
> dsh 处于 developer preview，下列结论只对 `DSH_VERSION = 0.2.1-rc.2` 成立；升级前必须重跑 `pnpm test:dsh`。

## 结论速览

| 问题 | 结论 | 我们的做法 |
| --- | --- | --- |
| (a) 能否作为库嵌入 | **不建议 / 不受支持**。官方只把 `dsh --profile <name>` 当应用入口；“direct in-process plugin mounting” 被明确列为非应用启动方式（`docs/architecture.md` › Application launch）。另外 dsh 要求 Node `^22.19 \|\| >=24`，Electron 33 内置 Node 20，主进程里根本跑不了 | 子进程 `node <dsh>/lib/bin.js --profile sdk-minimal --patch <自动生成的 patch>`，走官方 **SDK 协议**（stdio JSON-RPC） |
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

1. 默认禁用 `persistent-bash` / `persistent-pwsh` / `tool-fs` / `tool-working-directory`（`sdk-minimal` 的 sandbox 是 `danger-full-access`，营销工具不需要让模型操作 shell 和文件；`DshOptions.builtinTools = true` 可保留）。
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

npm 上它是 `0.0.1-rc.1`，与 dsh `0.2.1-rc.2` 不同步，而客户端启动时会强制校验“同版本 dsh”。线协议很小（7 个请求 + 4 个通知），自己实现约 150 行（`src/dsh/rpc.ts`），只依赖协议本身。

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
- 下载接口：IPC `agent:installDsh`（preload `toolbox.agentStatus.installDsh()`）**目前只是占位**，返回“暂未开放”。TODO：把 `dsh:prepare:win` 产物打成 zip 上传 CDN，下载到 `<userData>/components/dsh` 并校验 sha256。
- 状态：IPC `agent:status` / 推送 `agent:status`，返回 `{ adapter, mode: native|compat, reason?, message?, advancedAgent, dshInstalled }`。
- `TOOLBOX_AGENT=direct|dsh` 环境变量可强制指定（调试用，优先于设置）。
- 打包：`pnpm --filter @toolbox/desktop dist:win` **不含 dsh**（CI 默认）；`dist:win:dsh` 会先执行 `dsh:prepare:win` 再打包，得到内置 dsh 的大安装包（内部测试用）。

## 打包与运行时

- 依赖：`packages/agent` 依赖 `@deepseek-ai/dsh@0.2.1-rc.2`（精确版本），开发与测试从这里解析。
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

- **体积**：dsh 0.2.1-rc.2 全量依赖约 850 MB（含 Anthropic/OpenAI/Google/AWS SDK、otel、sherpa-onnx、node-pty 等），加 Node 约 960 MB，安装包会显著变大。后续可做依赖裁剪（只保留 `sdk-minimal` + pi-ai 用到的包）或改为首次启动按需下载。
- **原生依赖跨平台**：`node-pty`、`sherpa-onnx-*` 等按平台安装，Windows 安装包必须在 Windows 上（CI 的 windows runner）执行 `dsh:prepare:win`。
- **无逐 token 流式**：见上文。如需要，可在 `toolbox-bridge` 插件里监听 `agent/assistant-stream` 并经本地桥推回宿主。
- **无中途取消**：SDK 协议没有 cancel，只能关闭进程。
- **工具变化需重启 dsh**：工具在启动时经 patch 注册；`chat()` 发现工具集合变化会自动重启子进程。
- **会话持久化**：dsh 会把会话写入 `$DSH_HOME/sessions`，应用重启后目前不 `session/resume`，而是新建会话 + 折叠历史。
- **事件类型新增**：`AgentEvent` 新增了 `fallback`，前端如做穷尽 switch 需补一个分支。
