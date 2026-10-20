# AI 工具箱（桌面版）

一站式 AI 营销工具：**AI 生图 · AI 生视频 · 信息流剪辑 · AI 自动客服 · 抖音获客 · 可执行 AI 助手**。
Electron 桌面端，最终产物为 Windows 安装包（`.exe`）。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面外壳 | Electron + electron-vite，无边框窗口 |
| 前端 | React 18 + Tailwind + Framer Motion + Lucide |
| Agent 内核 | DeepSeek Harness（经 `AgentCore` 封装），直连 DeepSeek API 兜底 |
| 生图 / 生视频 | ComfyUI（本地显卡或云端集群） |
| 剪辑 | FFmpeg（内置）+ 模板 |
| 客服 | 本地知识库（BM25，后续可换向量库）+ DeepSeek |
| 获客 | 抖音开放平台（评论 / 私信 Webhook）+ AI 意向打分 |
| 云端 | Fastify：账号积分、API Key 中转、Webhook |

## 目录

```
apps/desktop      桌面端（main / preload / renderer）
packages/agent    AgentCore + DshAdapter + DirectAdapter
packages/plugin-sdk  插件接口
plugins/image     ComfyUI 生图 / 生视频
plugins/editor    FFmpeg 批量混剪
plugins/service   AI 客服
plugins/leads     抖音获客
server/           云端服务
```

## 开发

```bash
pnpm install
cp .env.example .env        # 填 DEEPSEEK_API_KEY
pnpm server                 # 终端 1：云端服务 :8787
pnpm dev                    # 终端 2：桌面端
pnpm --filter @toolbox/server test   # 云端集成测试（账号/计费/抖音）
```

首次启动桌面端会显示登录页，注册后用管理接口生成卡密充值积分（见 [docs/DEPLOY.md](docs/DEPLOY.md)）。
抖音获客的接口与权限见 [docs/DOUYIN.md](docs/DOUYIN.md)。

生图需要本地运行 ComfyUI（默认 `http://127.0.0.1:8188`）。
切换 Agent 内核：`TOOLBOX_AGENT=dsh pnpm dev`。

## 打包 exe

```powershell
pwsh apps/desktop/scripts/fetch-ffmpeg.ps1   # 下载并校验 ffmpeg/ffprobe 到 apps/desktop/resources/bin/
pnpm dist:win               # 产物：apps/desktop/release/AI-Toolbox-Setup-x.y.z.exe 与 AI-Toolbox-Portable-x.y.z.exe
```

推送 `v*` 标签会触发 GitHub Actions 在 Windows 上自动打包并上传到 Release；也可在 Actions 页面手动触发，产物在 Artifacts。
自动更新、私有仓库更新源、代码签名与发版流程见 [docs/RELEASE.md](docs/RELEASE.md)。

## 路线图

- [x] 骨架：外壳、设计规范、插件体系、AgentCore、云端积分
- [ ] 生图：工作流模板库、本地/云端切换、素材库
- [ ] 生视频：导出 Wan / HunyuanVideo 工作流；商用 API 兜底
- [ ] 剪辑：拖拽导入、ASR 字幕、TTS 配音、模板
- [ ] 客服：向量检索、渠道接入
- [x] 获客：开放平台授权流程、线索看板、回复发送
- [x] 登录 / 卡密 / 积分计费
- [x] 安装包 / 便携版 / 自动更新（主进程）/ 代码签名接入（待采购证书）
