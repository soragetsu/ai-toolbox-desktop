# 架构说明

## 插件即能力
每个模块实现 `ToolPlugin`（见 `packages/plugin-sdk`）。同一个工具既能被 UI 直接调用（`tools:invoke`），
也会自动暴露给 AI 助手做工具调用 —— 所以“帮我做 10 条带货视频”可以串起 生图 → 生视频 → 混剪。

## AgentCore 隔离 DeepSeek Harness
DeepSeek Harness 处于 developer preview，会有不兼容变更。业务代码只依赖 `AgentCore`：
- `DshAdapter`：以子进程运行 `dsh --profile sdk-minimal`（SDK JSON-RPC 协议），版本锁定在 `DSH_VERSION`；运行时为可选组件（默认安装包不内置，设置页「高级 Agent 模式」开启且组件已安装时才启用）
- `DirectAdapter`：经云端中转直连 DeepSeek（OpenAI 兼容）接口，含工具调用循环；dsh 启动失败或会话出错时 AgentCore 自动切换到它（兼容模式）

**dsh 插件桥**：`ToolPlugin.tools` 由自动生成的 `toolbox-bridge` 插件注册进 dsh，执行时回调宿主本地桥；模型请求也经本地桥转发到云端。详见 [DSH.md](DSH.md)。

## 安全
- exe 不内置任何 API Key，所有付费调用经 `server` 鉴权、扣积分后转发
- 登录令牌用 Electron `safeStorage` 加密存储（userData/auth.bin）

## 获客合规
基于抖音开放平台授权的企业号：接收自己账号下的评论 / 私信事件，AI 打分与起草回复，人工确认后经官方接口发送。
