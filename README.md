# AI 工具箱（桌面版）

一站式 AI 营销工具：**AI 生图 · AI 生视频 · 信息流剪辑 · AI 自动客服 · 抖音获客 · 可执行 AI 助手**。
Electron 桌面端，最终产物为 Windows 安装包（`.exe`）。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面外壳 | Electron + electron-vite，无边框窗口 |
| 前端 | React 18 + Tailwind + Framer Motion + Lucide |
| Agent 内核 | `AgentCore` 封装：默认直连 DeepSeek API；可选「高级 Agent 模式」用 DeepSeek Harness（失败自动降级） |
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
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install   # CI / 无需运行 Electron 时可跳过二进制下载
cp .env.example .env        # 填 DEEPSEEK_API_KEY
pnpm server                 # 终端 1：云端服务 :8787
pnpm dev                    # 终端 2：桌面端
pnpm --filter @toolbox/server test   # 云端集成测试（账号/计费/抖音）
```

首次启动桌面端会显示登录页，注册后用管理接口生成卡密充值积分（见 [docs/DEPLOY.md](docs/DEPLOY.md)）。
没有部署云端服务时，可以用下面的「离线体验模式」直接进入主界面测试本地功能。

### 离线体验模式（不接服务器也能测试）

登录页底部会自动检测云端服务地址（默认 `http://127.0.0.1:8787`）：

- 连不上时显示「无法连接云端服务」提示；点「修改地址」可直接填写服务器地址并「测试连接」（与「设置 → 云端服务」是同一个配置）。
- 点 **「离线体验（跳过登录）」** 进入主界面，使用本地假账号，侧边栏底部显示「离线体验模式」标记。该选择保存在 `userData/offline.flag`，下次启动直接进入；点标记 →「退出离线体验（去登录）」即回到登录页。
- 强制离线：环境变量 `TOOLBOX_OFFLINE=1` 或启动参数 `--offline`（此时界面上不能退出离线）。

```bash
# dev
TOOLBOX_OFFLINE=1 pnpm dev                       # PowerShell：$env:TOOLBOX_OFFLINE=1; pnpm dev
# exe（Windows，安装版 / 便携版均可）
AI-Toolbox.exe --offline           # 已安装版；便携版：AI-Toolbox-Portable-x.y.z.exe --offline。也可给快捷方式「目标」末尾加 --offline
set TOOLBOX_OFFLINE=1 && AI-Toolbox.exe   # cmd 下用环境变量
```

| 离线可用 | 离线不可用（需要云端，界面会提示“需要连接云端服务”） |
| --- | --- |
| AI 生图 / 生视频（本地 ComfyUI）、素材库 | AI 助手对话（DeepSeek 经云端中转） |
| 信息流剪辑（FFmpeg） | 积分、卡密兑换、积分流水 |
| 客服知识库导入 / 检索 / 本地测试（回答用资料原文摘录） | 云端生图 / 云端生视频（含 ComfyUI 不可用时的自动云端兜底） |
| 设置（ComfyUI / 云端地址测试连接） | 抖音获客授权、同步、AI 打分与回复；客服的 AI 生成回答 |

离线时主进程不会发起任何云端请求（`cloudFetch` / `auth` 调用直接返回明确的中文错误）。想在本机体验 AI 助手全链路，可按下文「没有 Key / 没有显卡时联调」在本地起 server + mock，再退出离线体验正常登录。
抖音获客的接口与权限见 [docs/DOUYIN.md](docs/DOUYIN.md)。

生图需要本地运行 ComfyUI（默认 `http://127.0.0.1:8188`）。
Agent 内核默认直连；设置页开启「高级 Agent 模式」且已安装 dsh 组件时使用 DeepSeek Harness（失败自动降级到直连），`TOOLBOX_AGENT=dsh|direct pnpm dev` 可强制指定；说明见 [docs/DSH.md](docs/DSH.md)，冒烟测试 `pnpm test:dsh`。

### 设置（侧边栏底部「设置」）

| 项 | 说明 |
| --- | --- |
| 生图模式 | **本地 ComfyUI**（本机显卡）或 **云端算力**（经 server `/v1/comfy/*` 中转到 `COMFY_CLOUD_URL`，按张扣积分） |
| ComfyUI 地址 | 默认 `http://127.0.0.1:8188`，「测试连接」会调用 `ComfyClient.health`（`/system_stats`）并显示显卡与显存 |
| 云端服务地址 | 默认 `http://127.0.0.1:8787`（或 `TOOLBOX_SERVER_URL`），登录、AI 助手、积分、云端生图都走这里 |

设置修改后自动保存到 `userData/settings.json`（主进程读写，IPC：`settings:get / settings:set`），并原地同步到插件的 `ctx.settings`，**无需重启即生效**。

### AI 助手

- `DirectAdapter` 以 SSE 流式（`stream: true`）调用 `/v1/llm/chat`，server 原样透传 DeepSeek 的 `data:` 帧（同样先预扣积分，结束后按最后的 `usage` 帧多退少补，没有 usage 时按输出估算；客户端断开会中止上游）；逐 token 推送 `text` 事件，分片的 `tool_calls` 按 index 拼接。
- 助手面板把同一轮回复增量拼接到一条消息里，支持基础 Markdown（标题、列表、粗斜体、代码、链接、引用），工具调用以卡片展示：工具名、参数、结果摘要、执行进度和生成图片的缩略图（点击放大）。

### AI 生图

- 画面描述 + 风格预设（电商主图、极简海报、国潮插画、写实摄影…一键追加/取消）、比例、数量、种子（随机 / 锁定复现）、可折叠的负面提示词。
- 进度条接 `task:progress`（排队中 → 生成中 → 下载结果）。
- 生成历史 / 素材库：读取 `dataDir/assets/<任务ID>/`（每次生成附带 `meta.json` 记录提示词与种子），按时间倒序网格展示；点击放大预览，支持复制图片、在文件夹中显示、复用参数，←/→ 切换、Esc 关闭。AI 助手生成的图片也会自动出现在这里。
- 图片统一经主进程注册的 `toolbox-asset://` 自定义协议加载（只允许访问素材库目录），不依赖 `file://`。

### 没有 Key / 没有显卡时联调

```bash
pnpm --filter @toolbox/server mock   # Mock DeepSeek :9701（支持流式 + 工具调用）、Mock ComfyUI :9702
DEEPSEEK_API_KEY=mock DEEPSEEK_BASE_URL=http://127.0.0.1:9701 COMFY_CLOUD_URL=http://127.0.0.1:9702 SIGNUP_BONUS=1000 pnpm server
pnpm dev                             # 设置页把 ComfyUI 地址改成 http://127.0.0.1:9702
pnpm --filter @toolbox/server e2e    # 端到端自测：注册/登录拿 JWT → 流式 → 工具调用 → 生图（本地 + 云端模式）→ 素材库 → 计费流水
```

### 浏览器预览 / 截图

渲染层在浏览器里没有 `window.toolbox` 时会自动注入 mock（假数据、假生图、假流式对话），不会白屏（`?login` 显示登录页，`?offline` 直接进入离线体验模式）：

```bash
pnpm build && cd apps/desktop/out/renderer && python3 -m http.server 5181
# 页面路由同步在 hash：#/home  #/image  #/settings；加 ?demo 自动演示一轮助手对话，?theme=night 临时切换主题
chromium --headless --window-size=1360,860 --screenshot=shot.png "http://127.0.0.1:5181/?demo#/image"
```

无头 / 自动化环境、系统开启「减少动态效果」或 URL 带 `?noanim` 时会跳过 framer-motion 入场动画，首屏也以 `initial={false}` 直接渲染最终状态，避免动画未执行时内容停在 `opacity: 0`。

## 外观与主题

界面为「苹果风 + 毛玻璃」：圆角玻璃卡片、黑色胶囊主按钮、分段控件弹簧滑块、卡片依次浮入、数字滚动等动效。

![工作台 · 晨雾](docs/screenshots/home-mist.png)

| 主题 | 说明 |
| --- | --- |
| 晨雾（默认浅色） | 冷蓝 + 粉紫色块壁纸，白色毛玻璃 |
| 暮光 | 蜜桃 + 玫瑰 |
| 青苔 | 薄荷 + 天蓝 |
| 夜幕（默认深色） | 深色毛玻璃 |
| 石墨 | 纯黑实色，不使用毛玻璃（低配电脑 / 投屏推荐） |

**切换方式**

- 标题栏右上角的五个色点：一键切换（整个窗口约 0.6s 平滑过渡）
- 设置 →「外观」：主题缩略图、**跟随系统**（系统浅色用晨雾、深色用夜幕，默认开启）、**减少透明度**（关闭模糊、提高不透明度）、**原生窗口毛玻璃**
- 选择保存在 `settings.json`（`theme` / `reduceTransparency` / `nativeGlass`），并缓存到 localStorage，下次启动首帧即为对应主题，不闪白
- 浏览器预览可临时覆盖（不保存）：`?theme=mist|dawn|mint|night|graphite`、`?solid`（减少透明度）；`?anim` 在无头环境下也强制播放动画

**原生毛玻璃（实验性，默认关闭）**：Windows 11 22H2+（build ≥ 22621）使用 `setBackgroundMaterial('acrylic')`，macOS 使用 `vibrancy`；其它系统、石墨主题或开启「减少透明度」时使用不透明窗口，应用内壁纸色块 + CSS `backdrop-filter` 模拟玻璃效果，观感一致。

**字体**：使用系统字体栈 `-apple-system, "SF Pro Text", "PingFang SC", "MiSans", "HarmonyOS Sans SC", "Microsoft YaHei UI", system-ui …`，安装了 MiSans / HarmonyOS Sans 会自动使用。未打包中文字体：中文字体每个字重 8–10 MB 以上，多字重会让安装包增加数十 MB，而 Windows 自带的微软雅黑 UI 已足够清晰。

设计 token 都在 `apps/desktop/src/renderer/src/styles/themes.css`（CSS 变量），Tailwind 颜色（`ink / sub / accent / primary / fill / line …`）均读取这些变量；新增主题只需加一组 `[data-theme=xxx]` 变量并在 `lib/appearance.tsx` 的 `THEMES` 里登记。

更多截图见 [`docs/screenshots/`](docs/screenshots/)。

## 打包 exe

```powershell
pwsh apps/desktop/scripts/fetch-ffmpeg.ps1   # 下载并校验 ffmpeg/ffprobe 到 apps/desktop/resources/bin/
pnpm dist:win               # 产物：apps/desktop/release/AI-Toolbox-Setup-x.y.z.exe 与 AI-Toolbox-Portable-x.y.z.exe
```

推送 `v*` 标签会触发 GitHub Actions 在 Windows 上自动打包并上传到 Release；也可在 Actions 页面手动触发，产物在 Artifacts。
自动更新、私有仓库更新源、代码签名与发版流程见 [docs/RELEASE.md](docs/RELEASE.md)。

## 测试

```bash
pnpm -r --no-bail typecheck && pnpm build
pnpm --filter @toolbox/server test          # 云端：账号 / 卡密 / 计费（含流式结算、云端 ComfyUI）/ 抖音
pnpm --filter @toolbox/server e2e           # 端到端：注册登录 → 流式助手 → 工具调用 → 生图（本地 + 云端）
pnpm --filter @toolbox/plugin-editor test   # 剪辑：需 ffmpeg/ffprobe 在 PATH（或 FFMPEG_PATH）
pnpm --filter @toolbox/plugin-image test    # 生视频：模拟 ComfyUI
pnpm --filter @toolbox/plugin-service test  # 客服：需 python3 + python-docx + reportlab 生成样本
```

## 路线图

- [x] 骨架：外壳、设计规范、插件体系、AgentCore、云端积分
- [x] AI 助手：流式输出、Markdown、工具调用卡片
- [x] 生图：本地/云端切换、设置页、素材库、风格预设、种子
- [ ] 生图：工作流模板库（多模型 / ControlNet / 图生图）
- [ ] 生视频：已完成 Wan2.1/2.2 文生/图生工作流、首帧上传、mp4 转码、云端 ComfyUI；待办：HunyuanVideo、商用 API 厂商适配器（server/src/video.ts）
- [ ] 剪辑：已完成 拖拽导入、片段裁剪排序、片头片尾、BGM、字幕模板、多比例批量混剪、封面；待办：ASR 字幕、TTS 配音
- [ ] 客服：已完成 文档导入（txt/md/docx/pdf）、BM25 检索与命中来源、话术配置、会话与转人工、渠道抽象；待办：向量检索、抖音/企微渠道（server 侧 Webhook 中转）
- [x] 获客：开放平台授权流程、线索看板、回复发送
- [x] 登录 / 卡密 / 积分计费
- [x] 安装包 / 便携版 / 自动更新（主进程）/ 代码签名接入（待采购证书）
