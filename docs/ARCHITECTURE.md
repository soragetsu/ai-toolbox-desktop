# 架构说明

## 插件即能力
每个模块实现 `ToolPlugin`（见 `packages/plugin-sdk`）。同一个工具既能被 UI 直接调用（`tools:invoke`），
也会自动暴露给 AI 助手做工具调用 —— 所以“帮我做 10 条带货视频”可以串起 生图 → 生视频 → 混剪。

## AgentCore 隔离 DeepSeek Harness
DeepSeek Harness 处于 developer preview，会有不兼容变更。业务代码只依赖 `AgentCore`：
- `DshAdapter`：以子进程运行 `dsh --profile sdk-minimal`（SDK JSON-RPC 协议），版本锁定在 `DSH_VERSION`；运行时为可选组件（默认安装包不内置，设置页「高级 Agent 模式」开启且组件已安装时才启用）
- `DirectAdapter`：经云端中转直连 DeepSeek（OpenAI 兼容）接口，含工具调用循环；dsh 启动失败或会话出错时 AgentCore 自动切换到它（兼容模式）

## 模型提供方（LlmProvider）
`packages/agent/src/llm` 把“调大模型”抽象成统一接口，`DirectAdapter` 和客服插件都只依赖它：

```ts
interface LlmProvider {
  protocol: 'openai' | 'anthropic' | 'gemini' | 'cloud'
  chat(req: { model, messages: ChatMessage[], tools?, temperature?, maxTokens?, signal? }, onText?): Promise<{ message, finishReason?, usage? }>
  listModels?(): Promise<string[]>
}
```

- 消息沿用 `ChatMessage`（OpenAI 风格：system / user / assistant + `tool_calls` / tool），各适配器双向转换；流式文本经 `onText` 逐段回调，返回的 assistant 消息已拼好 `tool_calls`，所以 AgentCore 的 `text / tool_call / tool_result` 事件与界面卡片不变。
- 协议私有内容放在 `ChatMessage.raw`，只在同一协议的下一轮原样回传：Anthropic 的 `thinking` 块（含签名）、Gemini 的 `thoughtSignature`。发往 OpenAI 兼容接口 / 云端时会去掉。
- 适配器：`OpenAICompatProvider`（`/chat/completions`，分片 `tool_calls` 按 index 拼接）、`AnthropicProvider`（`/v1/messages`，`input_json_delta` 拼接、连续 tool 结果合并为一条 user 消息里的多个 `tool_result`）、`GeminiProvider`（`streamGenerateContent?alt=sse`，`functionResponse` 按 tool_call_id 找回函数名、Schema 规整为 OpenAPI 子集）、`CloudLlmProvider`（原有 `/v1/llm/chat` 中转，预扣积分 / 按 usage 结算不变）。
- 工具名统一在 `DirectAdapter` 里把 `.` 换成 `__`（三家都接受）。

**配置与选择**（主进程 `apps/desktop/src/main/llm.ts`）：

- `settings.json`：`llmProviders: [{ id, name, protocol, baseUrl, models, defaultModel?, temperature?, maxTokens?, preset? }]`（不含 Key），`llmAssistant` / `llmService: { providerId: 'cloud' | <id>, model? }`，默认 `cloud`。
- API Key：`safeStorage` 加密的 `{ [providerId]: key }`，存 `userData/llm-keys.bin`；渲染进程只拿掩码。IPC：`llm:list / llm:save / llm:remove / llm:test / llm:models`；`llm:remove` 会把引用它的功能选择重置为官方云端。
- AI 助手：`new DirectAdapter(ctx, () => llmTarget('assistant'))`，每轮对话开始时解析；高级模式下 `AgentCore({ fallback: direct, preferFallback: () => 助手选了自定义提供方 })`，dsh 只服务官方云端。
- 客服等插件：`ctx.llm(feature, { messages, temperature? })`（plugin-sdk 可选能力），非流式；插件给的 temperature 只用于官方云端，自定义提供方以用户填写的参数为准。
- 自定义提供方的请求用 Electron `net.fetch` 在主进程直接发给服务商（走系统代理），不经 server、不扣积分。

**dsh 插件桥**：`ToolPlugin.tools` 由自动生成的 `toolbox-bridge` 插件注册进 dsh，执行时回调宿主本地桥；模型请求也经本地桥转发到云端。详见 [DSH.md](DSH.md)。

## 安全
- exe 不内置任何 API Key，官方云端的付费调用经 `server` 鉴权、扣积分后转发
- 用户自带的模型 API Key 用 `safeStorage` 加密存储（userData/llm-keys.bin），只在主进程解密使用，渲染进程只拿到掩码，错误信息中的 Key 会被替换成掩码
- 登录令牌用 Electron `safeStorage` 加密存储（userData/auth.bin）

## 获客合规
基于抖音开放平台授权的企业号：接收自己账号下的评论 / 私信事件，AI 打分与起草回复，人工确认后经官方接口发送。
