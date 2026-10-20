# 架构说明

## 插件即能力
每个模块实现 `ToolPlugin`（见 `packages/plugin-sdk`）。同一个工具既能被 UI 直接调用（`tools:invoke`），
也会自动暴露给 AI 助手做工具调用 —— 所以“帮我做 10 条带货视频”可以串起 生图 → 生视频 → 混剪。

## AgentCore 隔离 DeepSeek Harness
DeepSeek Harness 处于 developer preview，会有不兼容变更。业务代码只依赖 `AgentCore`：
- `DshAdapter`：以子进程运行 `dsh web --no-open`，版本锁定在 `DSH_VERSION`
- `DirectAdapter`：经云端中转直连 DeepSeek（OpenAI 兼容）接口，含工具调用循环

**dsh 插件桥（待办）**：把 `ToolPlugin.tools` 注册为 dsh 插件，让 dsh 会话直接调用我们的工具。

## 安全
- exe 不内置任何 API Key，所有付费调用经 `server` 鉴权、扣积分后转发
- 登录令牌用 Electron `safeStorage` 加密存储（userData/auth.bin）

## 获客合规
基于抖音开放平台授权的企业号：接收自己账号下的评论 / 私信事件，AI 打分与起草回复，人工确认后经官方接口发送。
