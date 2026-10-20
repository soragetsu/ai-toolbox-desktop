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
```

生图需要本地运行 ComfyUI（默认 `http://127.0.0.1:8188`）。
切换 Agent 内核：`TOOLBOX_AGENT=dsh pnpm dev`。

## 打包 exe

```bash
# 把 ffmpeg.exe 放到 apps/desktop/resources/bin/
pnpm dist:win               # 产物：apps/desktop/release/AI-Toolbox-Setup-x.y.z.exe
```

推送 `v*` 标签会触发 GitHub Actions 在 Windows 上自动打包并上传到 Release。

## 测试

```bash
pnpm --filter @toolbox/plugin-editor test   # 剪辑：需 ffmpeg/ffprobe 在 PATH（或 FFMPEG_PATH）
pnpm --filter @toolbox/plugin-image test    # 生视频：模拟 ComfyUI
pnpm --filter @toolbox/plugin-service test  # 客服：需 python3 + python-docx + reportlab 生成样本
```

## 路线图

- [x] 骨架：外壳、设计规范、插件体系、AgentCore、云端积分
- [ ] 生图：工作流模板库、本地/云端切换、素材库
- [ ] 生视频：已完成 Wan2.1/2.2 文生/图生工作流、首帧上传、mp4 转码；待办：HunyuanVideo、商用 API 厂商适配器（server/src/video.ts）
- [ ] 剪辑：已完成 拖拽导入、片段裁剪排序、片头片尾、BGM、字幕模板、多比例批量混剪、封面；待办：ASR 字幕、TTS 配音
- [ ] 客服：已完成 文档导入（txt/md/docx/pdf）、BM25 检索与命中来源、话术配置、会话与转人工、渠道抽象；待办：向量检索、抖音/企微渠道（server 侧 Webhook 中转）
- [ ] 获客：开放平台授权流程、线索看板、回复发送
- [ ] 登录 / 卡密 / 自动更新 / 代码签名
