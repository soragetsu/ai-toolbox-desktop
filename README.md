# Helabogen（桌面版）

> 原名 AI 工具箱；简称 Hela。名字暂定，代码里集中定义在 `apps/desktop/src/shared/brand.ts`。

一站式 AI 营销工具：**AI 生图 · AI 生视频 · 信息流剪辑 · AI 自动客服 · 抖音获客 · 可执行 AI 助手**。
Electron 桌面端，最终产物为 Windows 安装包（`.exe`）。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面外壳 | Electron + electron-vite，无边框窗口 |
| 前端 | React 18 + Tailwind + Framer Motion + Lucide |
| Agent 内核 | `AgentCore` 封装：默认直连 DeepSeek API（经云端）；可在设置里改用自己的模型（OpenAI 兼容 / Anthropic / Gemini）；可选「高级 Agent 模式」用 DeepSeek Harness（失败自动降级） |
| 生图 / 生视频 | 默认 grsai 云端模型（经 server 中转、按次扣积分）；高级可选 ComfyUI（本地显卡或云端集群） |
| 剪辑 | FFmpeg（内置）+ 模板 |
| 客服 | 本地知识库（BM25，后续可换向量库）+ 所选大模型（默认官方云端 DeepSeek） |
| 获客 | 抖音开放平台：产品关键词搜同类视频 → 评论区识别购买意向 → 自动回复引导私信；自己账号评论 / 私信 Webhook + AI 意向打分 |
| 云端 | Fastify：账号积分、API Key 中转、Webhook |

## 目录

```
apps/desktop      桌面端（main / preload / renderer）
packages/agent    AgentCore + DshAdapter + DirectAdapter + LlmProvider（OpenAI 兼容 / Anthropic / Gemini / 官方云端）
packages/plugin-sdk  插件接口
plugins/image     生图 / 生视频（默认 grsai，高级 ComfyUI）
plugins/editor    FFmpeg 批量混剪
plugins/service   AI 客服
plugins/leads     抖音获客
server/           云端服务
```

## 开发

```bash
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install   # CI / 无需运行 Electron 时可跳过二进制下载
cp .env.example .env        # 填 DEEPSEEK_API_KEY、GRSAI_API_KEY
pnpm server                 # 终端 1：云端服务 :8787
pnpm dev                    # 终端 2：桌面端
pnpm --filter @toolbox/server test   # 云端集成测试（账号/计费/抖音）
```

首次启动桌面端会显示登录页，注册后用管理接口生成卡密充值积分（见 [docs/DEPLOY.md](docs/DEPLOY.md)）。
连接的云端开启卡密注册时，注册必须填写卡密。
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

生图 / 生视频默认走 grsai：server 配置 `GRSAI_API_KEY` 即可（Key 在 [grsai 控制台](https://grsai.ai/zh/dashboard/api-keys) 获取），桌面端不需要显卡。
本地 ComfyUI（默认 `http://127.0.0.1:8188`）仍保留为设置页「高级」选项。
Agent 内核默认直连；设置页开启「高级 Agent 模式」且已安装 dsh 组件时使用 DeepSeek Harness（失败自动降级到直连），`TOOLBOX_AGENT=dsh|direct pnpm dev` 可强制指定；说明见 [docs/DSH.md](docs/DSH.md)，冒烟测试 `pnpm test:dsh`。

### 设置（侧边栏底部「设置」）

| 项 | 说明 |
| --- | --- |
| 生图 / 生视频引擎 | 默认 **grsai 云端模型**（经 server `/v1/grsai/*`、`/v1/video/*` 中转，图片按张、视频按条扣积分） |
| 高级：ComfyUI 工作流 | 折叠在「高级」里：**本地 ComfyUI**（本机显卡）或 **云端 ComfyUI**（经 server `/v1/comfy/*` 中转到 `COMFY_CLOUD_URL`，按张扣积分）；ComfyUI 地址默认 `http://127.0.0.1:8188`，「测试连接」调用 `/system_stats` 并显示显卡与显存 |
| 云端服务地址 | 默认 `http://127.0.0.1:8787`（或 `TOOLBOX_SERVER_URL`），登录、AI 助手（官方云端模型）、积分、grsai 生图 / 生视频都走这里 |
| 模型 | AI 助手、智能客服各选一个模型：默认「官方云端（DeepSeek，扣积分）」，也可选自己添加的提供方（见下） |
| 高级 Agent 模式 | DeepSeek Harness，重启生效；只在 AI 助手使用官方云端时生效 |

设置修改后自动保存到 `userData/settings.json`（主进程读写，IPC：`settings:get / settings:set`），并原地同步到插件的 `ctx.settings`，**无需重启即生效**。
旧版本保存的生图模式 `local`（当时的默认值）首次启动会迁移为 `grsai`（`settingsVersion: 2`），需要 ComfyUI 时在「高级」里切回即可。

#### 模型提供方（自带 API Key）

设置页「模型」分区可添加多个提供方，每个包含：名称、接口类型、Base URL、API Key、模型列表 / 默认模型、可选的 temperature 与 max_tokens。

| 接口类型 | 请求 | 适用 |
| --- | --- | --- |
| OpenAI 兼容 | `POST {Base URL}/chat/completions`（SSE 流式 + `tools` / `tool_calls`），模型列表 `GET {Base URL}/models` | OpenAI、DeepSeek、通义千问、Kimi、智谱、SiliconFlow、OpenRouter、Ollama / LM Studio 本地服务等 |
| Anthropic | `POST {Base URL}/v1/messages`（SSE 流式 + `tool_use`，`anthropic-version: 2023-06-01`），模型列表 `GET /v1/models` | Claude，以及提供 Anthropic 兼容接口的服务 |
| Google Gemini | `POST {Base URL}/models/{模型}:streamGenerateContent?alt=sse`（`functionCall` / `functionResponse`），模型列表 `GET {Base URL}/models` | Gemini（Base URL 默认 `https://generativelanguage.googleapis.com/v1beta`） |

- 「添加提供方」可从常用服务商模板新建（预填 Base URL 和常见模型名，只需填 Key）；「拉取模型列表」失败时可手动填写模型名。
- 「测试连接」发一条最短请求（`max_tokens` 32），显示延迟或服务商返回的错误。
- **安全**：API Key 只在主进程用 Electron `safeStorage` 加密保存（`userData/llm-keys.bin`），渲染进程只能拿到掩码（如 `sk-****abcd`）；输入框留空表示不修改。系统不支持加密时 Key 只保存在内存中。请求全部由主进程（`net.fetch`，走系统代理）直接发给服务商，**不经云端、不扣积分**；错误信息中出现的 Key 会被替换成掩码。
- 选择自定义提供方后，temperature 等参数以提供方里填写的为准（留空则不发送，部分新模型不接受非默认 temperature）。

### AI 助手

- 使用设置页「模型 → AI 助手」所选模型：默认官方云端；选自定义提供方时由 `DirectAdapter` 经对应协议适配器直连服务商（流式文本与工具调用卡片完全一致）。每轮对话开始时读取设置，切换后下一条消息即生效。
- 高级 Agent 模式（dsh）只支持官方云端：选了自定义提供方时本轮直接走直连（`AgentCore` 的 `preferFallback`），不视为降级。
- 官方云端：`DirectAdapter` 以 SSE 流式（`stream: true`）调用 `/v1/llm/chat`，server 原样透传 DeepSeek 的 `data:` 帧（同样先预扣积分，结束后按最后的 `usage` 帧多退少补，没有 usage 时按输出估算；客户端断开会中止上游）；逐 token 推送 `text` 事件，分片的 `tool_calls` 按 index 拼接。
- 助手面板把同一轮回复增量拼接到一条消息里，支持基础 Markdown（标题、列表、粗斜体、代码、链接、引用），工具调用以卡片展示：工具名、参数、结果摘要、执行进度和生成图片的缩略图（点击放大）。

### AI 客服

- 本地知识库（BM25）检索命中资料后，用设置页「模型 → 智能客服」所选模型生成回答（插件经 `ctx.llm('service', …)` 调用，默认官方云端）；资料不足时按话术转人工。
- 大模型不可用（未登录、Key 无效、网络异常）时自动用资料原文摘录兜底，回答来源标记为「资料摘录」。

### AI 生图 / 生视频（grsai）

- 接口文档：[grsai 公告](https://yh.grsai.ai/zh/dashboard/announcements) → [Apifox 文档](https://qmy27nhsd9.apifox.cn/452392911e0)（nano-banana）、[gpt-image](https://qmy27nhsd9.apifox.cn/452409160e0)、[agnes-video](https://qmy27nhsd9.apifox.cn/523334530e0)、[minimax-h3](https://qmy27nhsd9.apifox.cn/514679297e0)、[异步结果查询](https://qmy27nhsd9.apifox.cn/452409577e0)。
- 流程：桌面端 → server（鉴权、预扣积分）→ grsai `POST /v1/api/generate`（`replyType: async`）→ 桌面端轮询 server → server 查 `GET /v1/api/result?id=` → 成功后桌面端立即下载结果（grsai 链接是临时地址）到 `dataDir/assets/<任务ID>/` 并写 `meta.json`；失败 / 违规自动退还积分。
- 生图模型：`nano-banana-2`（默认）、`nano-banana-fast`、`nano-banana-pro`、`gpt-image-2`、`gpt-image-2.5-flare`；支持参考图（图生图 / 改图）、比例、1K/2K/4K（部分模型）、多张（每张一个 grsai 任务）。
- 生视频模型：`agnes-video-2.5`（默认，9:16/16:9/1:1，720p~2k，4~12 秒）、`minimax-h3`（横 / 竖屏，480p~1080p，1~15 秒）；上传首帧即图生视频。
- server 接口：`POST /v1/grsai/image/submit|status`（生图）、`POST /v1/video/submit|status`（生视频，`VIDEO_VENDOR` 留空且配置了 `GRSAI_API_KEY` 时即 grsai）。字段映射集中在 `server/src/grsai.ts`。
- 计价（积分）：`grsai.image` 每张 4、`grsai.video` 每条 60，可用 `PRICING_JSON` 覆盖，也可按模型单独定价：`{"grsai.image:nano-banana-pro":{"perCall":12},"grsai.video:minimax-h3":{"perCall":120}}`。
- 负面提示词 grsai 没有独立字段，按文档示例拼到提示词末尾（`负面提示词：…`）；种子只对 ComfyUI 生图生效。
- 使用自己的 grsai Key：设置「生图 / 生视频 · grsai」选「使用自己的 grsai Key」，填 API Key（safeStorage 加密存 `userData/grsai-key.bin`，界面只显示掩码）并选节点（全球 `grsaiapi.com` / 国内 `grsai.dakka.com.cn` / 自定义 Base URL）。此时插件在主进程直连 grsai（`plugins/image/src/grsai-direct.ts`），模型、参数、下载与素材库同上，不扣积分，离线体验模式也可用。字段映射与 `server/src/grsai.ts` 各一份（server 镜像只打包 `server/`），由 `plugins/image/test/grsai-direct.mjs` 的对照用例保证一致。

### AI 生图

- 画面描述 + 风格预设（电商主图、极简海报、国潮插画、写实摄影…一键追加/取消）、grsai 模型 / 分辨率 / 参考图、比例、数量、可折叠的负面提示词（ComfyUI 模式另有种子：随机 / 锁定复现）。
- 进度条接 `task:progress`（提交任务 → 生成中 n/N → 下载结果）。
- 生成历史 / 素材库：读取 `dataDir/assets/<任务ID>/`（每次生成附带 `meta.json` 记录提示词、模型、比例与种子），按时间倒序网格展示；点击放大预览，支持复制图片、在文件夹中显示、复用参数，←/→ 切换、Esc 关闭。AI 助手生成的图片也会自动出现在这里。
- 图片统一经主进程注册的 `toolbox-asset://` 自定义协议加载（只允许访问素材库目录），不依赖 `file://`。

### 信息流剪辑 · ASR 字幕 / TTS 配音

- 语音服务：火山引擎·豆包语音（录音文件识别极速版 + 语音合成），备选 OpenAI 兼容。设置页「剪辑 · 语音」分区（`#/settings?section=speech`）选择接入方式：**云端中转**（server 持有 Key，按用量扣积分：识别 2 积分/分钟、配音 5 积分/千字）或**使用自己的 Key**（本机直连，不扣积分）。
- 自有 Key（火山 Access Token / OpenAI API Key）由主进程用 safeStorage 加密存到 `userData/speech-keys.bin`，不进 `settings.json`；与自带模型一样走独立 IPC `speech:get / speech:save`（不经 `settings:set`），渲染进程只拿到掩码，插件 `ctx.settings['editor.speech']` 里才有解密后的 Key（仅主进程内存）。
- 字幕：「AI 识别字幕 · 逐个片段」把字幕挂在片段上，批量混剪打乱顺序时字幕跟随片段（`batchMix.clipCues`）；也可识别指定文件或导入 SRT 作为整片字幕（`subtitleCues`）。识别结果按标点 / 每行 16 字拆行，可逐条改文字、起止时间、删除、合并、导出 SRT。
- 配音：`editor.tts` 生成到 `dataDir/voiceovers/`，可试听；导出时从片头结束处开始，「替换原声」静音正片原声，「混音」原声降到约 30%，BGM 保持默认音量时降到 20%；可用配音每句时间直接生成字幕，配音超过成片时长会提示。
- 未配置语音服务时剪辑页显示提示条与「去设置」按钮；工具抛 `SpeechNotConfiguredError`（message 以「未配置语音服务」开头）。
- 浏览器预览：`?speech=off` 模拟未配置，`?speech=own` 模拟已填写自有 Key。
- 联调：`pnpm --filter @toolbox/server mock` 含 Mock 火山语音 :9704；云端模式给 server 设 `VOLC_API_BASE=http://127.0.0.1:9704 VOLC_APP_ID=mock VOLC_ACCESS_TOKEN=mock ASR_VENDOR=volc TTS_VENDOR=volc`，自有 Key 模式在设置页「接口地址」填 `http://127.0.0.1:9704`。

### 没有 Key / 没有显卡时联调

```bash
pnpm --filter @toolbox/server mock   # Mock DeepSeek :9701（流式 + 工具调用）、Mock ComfyUI :9702、Mock grsai :9703
DEEPSEEK_API_KEY=mock DEEPSEEK_BASE_URL=http://127.0.0.1:9701 GRSAI_API_KEY=mock GRSAI_BASE_URL=http://127.0.0.1:9703 \
  COMFY_CLOUD_URL=http://127.0.0.1:9702 SIGNUP_BONUS=1000 pnpm server
pnpm dev                             # 默认 grsai 即可出图；测 ComfyUI 时在设置「高级」里把地址改成 http://127.0.0.1:9702
pnpm --filter @toolbox/server e2e    # 端到端自测：注册/登录拿 JWT → 流式 → 工具调用 → 生图（grsai / 本地 / 云端 ComfyUI）→ grsai 生视频 → 素材库 → 计费流水
```

Mock grsai 按官方协议实现（`/v1/api/generate` + `/v1/api/result`，校验 `Authorization: Bearer`）：提示词含 `FAIL` 生成失败、含 `VIOLATION` 提交即违规，用于验证退款；视频结果只是占位 mp4（不能播放）。

### 浏览器预览 / 截图

渲染层在浏览器里没有 `window.toolbox` 时会自动注入 mock（假数据、假生图、假流式对话），不会白屏（`?login` 显示登录页，`?offline` 直接进入离线体验模式）：

```bash
pnpm build && cd apps/desktop/out/renderer && python3 -m http.server 5181
# 页面路由同步在 hash：#/home  #/image  #/settings；加 ?demo 自动演示一轮助手对话，?theme=night 临时切换主题
chromium --headless --window-size=1360,860 --screenshot=shot.png "http://127.0.0.1:5181/?demo#/image"
```

预览里「选择文件」会返回示例文件（参考图 / 首帧图片、3 个视频片段、SRT、BGM），可直接试生图参考图、剪辑页 AI 识别字幕与配音（mock 结果）。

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
| 宣 | 取自图标：米白 + 墨，暖色毛玻璃，朱砂点缀（对比截图见 [docs/THEME-INK.md](docs/THEME-INK.md)） |
| 墨 | 宣的反色，深色毛玻璃 |

**切换方式**

- 标题栏右上角的五个色点：一键切换（整个窗口约 0.6s 平滑过渡）
- 设置 →「外观」：主题缩略图、**跟随系统**（系统浅色用晨雾、深色用夜幕，默认开启）、**减少透明度**（关闭模糊、提高不透明度）、**原生窗口毛玻璃**
- 选择保存在 `settings.json`（`theme` / `reduceTransparency` / `nativeGlass`），并缓存到 localStorage，下次启动首帧即为对应主题，不闪白
- 浏览器预览可临时覆盖（不保存）：`?theme=mist|dawn|mint|night|graphite|paper|ink`、`?solid`（减少透明度）；`?anim` 在无头环境下也强制播放动画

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
pnpm --filter @toolbox/server test          # 云端：账号 / 卡密 / 计费（含流式结算、云端 ComfyUI、grsai 生图 / 生视频）/ 抖音
pnpm --filter @toolbox/plugin-leads test     # 获客：关键词搜索入库、自动回复门槛 / 去重 / 限频
pnpm --filter @toolbox/server e2e           # 端到端：注册登录 → 流式助手 → 工具调用 → 生图（grsai / 本地 / 云端 ComfyUI）→ grsai 生视频
pnpm --filter @toolbox/plugin-editor test   # 剪辑：需 ffmpeg/ffprobe 在 PATH（或 FFMPEG_PATH）
pnpm --filter @toolbox/plugin-image test    # grsai 生图 / 生视频（模拟中转）+ Wan 工作流（模拟 ComfyUI；转码用例需 ffmpeg，缺失时跳过）
pnpm --filter @toolbox/plugin-service test  # 客服：需 python3 + python-docx + reportlab 生成样本（无 Droid 字体时用 CJK_TTF 指定一个中文 .ttf）
pnpm --filter @toolbox/agent test           # 模型适配器：本地 mock 服务模拟三种协议的流式响应与工具调用
```

## 路线图

- [x] 骨架：外壳、设计规范、插件体系、AgentCore、云端积分
- [x] AI 助手：流式输出、Markdown、工具调用卡片
- [x] 生图：本地/云端切换、设置页、素材库、风格预设、种子
- [x] 生图 / 生视频：默认 grsai（nano-banana / gpt-image / agnes-video / minimax-h3），ComfyUI 降为高级选项
- [x] 生图：工作流模板库（电商 / 海报 / 插画 / 图生图 / 多模型对比；ControlNet 待办，依赖本地 ComfyUI 节点）
- [ ] 生视频：已完成 Wan2.1/2.2 文生/图生工作流、首帧上传、mp4 转码、云端 ComfyUI；商用 API 已接 grsai（server/src/video.ts）；待办：HunyuanVideo
- [x] 剪辑：拖拽导入、片段裁剪排序、片头片尾、BGM、字幕模板、多比例批量混剪、封面、ASR 字幕、TTS 配音
- [x] 自带模型：OpenAI 兼容 / Anthropic / Gemini 三种协议，助手与客服可分别选择
- [ ] 客服：已完成 文档导入（txt/md/docx/pdf）、BM25 检索与命中来源、话术配置、会话与转人工、渠道抽象；待办：向量检索、抖音/企微渠道（server 侧 Webhook 中转）
- [x] 获客：开放平台授权流程、线索看板、回复发送
- [x] 获客：关键词获客（官方关键词视频搜索 → 评论意向识别 → 自动回复引导私信，限频 + 同一用户只回一次 + 定时巡检）
- [x] 登录 / 卡密 / 积分计费
- [x] 安装包 / 便携版 / 自动更新（主进程）/ 代码签名接入（待采购证书）
