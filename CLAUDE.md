# AI 工具箱（桌面版）协作规则

多个智能体 / 开发者会同时开发本仓库。开工前读完本文件，再读 README.md 和 docs/ARCHITECTURE.md。

## 计费：**目前全局关闭**（试用期，2026-10 起）

积分计费还没算清楚模型单价，先整体关掉，避免「预算」成为开发与实测的阻塞。

**两个开关，缺一个就还是半开：**

| 层 | 开关 | 默认 | 关掉后的行为 |
| --- | --- | --- | --- |
| 服务端扣积分 | 环境变量 `BILLING_MODE=free`（`server/src/config.ts` → `Billing.free`） | 示例配置写 `free` | 单价按 0、**不写账本**、上游 Key 照常消耗 |
| 桌面端审批 / 停步 | 设置 → 高级 →「免费模式」（`settings.json` 的 `billingFree`） | `true` | 不弹「付费工具」审批；付费工具失败按普通失败重试（不再一次失败就整步停住） |

**恢复收费（两处都要改）：**

1. 服务端：去掉 `BILLING_MODE`（或设 `BILLING_MODE=metered`）→ 重新部署
2. 桌面端：设置 → 高级 → 关掉「免费模式」（或 `settings.json` 里 `billingFree: false`）→ 重启应用

恢复后行为与关闭前完全一致：先扣后调、失败自动退还、付费工具一次失败即停步、积分流水重新开始记。**免费期间的调用没有流水，事后无法补算。**

仍保留的边界（与计费无关，不要一起关）：对外发送类（`douyin.*` / `leads.sendReply` / `service.reply` / `analyze.fetchRef`）与命令行（`dsh.shell`）的审批照旧必须老板点头 —— 见 `packages/office/src/approval-gate.ts`。

例外：设置 → 命令行与动效层 →「**完全权限**」（`settings['creative.fullAccess']`，默认关闭）会跳过**全部**审批（含上面这些），只给本机调试用；它和 `creative.shell` / `creative.customLayer` 一样只能经主窗口专用 IPC 修改，`settings:set` 改不了。

免费模式只免「积分」，**上游真实额度照旧消耗**（DeepSeek / grsai / 火山），自动重试也可能重复消耗，核算成本请看厂商账单。细节见 [docs/DEPLOY.md](./docs/DEPLOY.md) §6。

## 派工与模型分配

派工（决定谁做、写工单）由 DSH 负责，规则全文见 [docs/AGENT-ASSIGNMENT.md](./docs/AGENT-ASSIGNMENT.md)。要点：

| 执行者 | 模型 | 用来做什么 |
| --- | --- | --- |
| Claude | **Opus 5.5** | 架构 / ADR / 跨模块重构 / 安全与权限 / 对抗评审 |
| Claude | **Sonnet 5.5** | 默认主力：按工单做功能、补测试、中等重构 |
| Claude | **Haiku 5.5** | 机械批量、小修、文档同步、跑检查 |
| Kimi | **K3.1 Pro** | 长文档 / 大 diff 通读、中文文档、按明确规格执行 |

Claude 有**两个账号**，可各跑一单并行；同一账号不要同时开两单。拿不准就用 Sonnet 5.5。

**工单**放 `docs/TASK-<主题>.md`，第一屏必须有：状态行（`> 状态：待接 ｜ 派发：子代理执行 ｜ 执行者：… ｜ 模型：… ｜ 接手人：… ｜ 开始：… ｜ 完成：…`）、一句话目标、现状与证据（文件:行号 + 报错原文）、要做什么 / **不要做什么**、验收命令。

工单索引在 [docs/TASKS.md](./docs/TASKS.md)：接单先把状态改成「正在做」并单独提交，完成改「已完成」并写 commit。
**发现自己工作区里有别人未提交的改动 → 不要动那些文件，也不要把它们一起提交。**

**派发 = 把工单推进云端 git**：工单第一屏写死「派发：子代理执行 ｜ 执行者 ｜ 模型」，执行端在另一台机器 `git pull` 后照单做。
派发文案**第一行必须写「派发给子代理执行 ｜ 模型 ｜ 账号」**，并提醒「本单请在该模型下做，模型不对先切再动手」。
每派完一张单，**必须同时给老板一段可直接复制给该智能体的开场话**（固定六段：分支 + git pull → 读哪张单 → 先认领再动手 → 只改什么 / 不要动什么 → 验收命令 → 完成后改状态回报）。规则见 AGENT-ASSIGNMENT §5.3。
DSH 自己也算一个执行者（本机能跑测试 / 复现真机 bug / 读日志），派工时可把这类活留给自己。
**但 DSH 不亲自写实现**：本会话上下文有限，实现类改动一律派单（可派给另一个 DeepSeek 会话），DSH 只负责派工、复核、文档与本机验证。
复核通过后**直接派下一张工单**，不用每次请示老板；只有要改方向、有风险或需要取舍时才回来问。

## 分工（谁负责哪块）

每项任务一个分支，只改自己负责的目录；要改别人的目录，先在 PR 描述里说明，或请对方改。

| 分支 | 负责范围 | 状态 |
| --- | --- | --- |
| `feat/grsai-api` | 生图 / 生视频改用 grsai API：`plugins/image`、`server/src/video.ts` 及 grsai 中转、`pages/Image.tsx`、`pages/Video.tsx` | 已合并（#9） |
| `feat/custom-llm` | AI 助手 / 客服自定义模型（OpenAI 兼容 / Anthropic / Gemini）：`packages/agent`、`plugins/service`、设置页「模型」分区 | 已合并（#10） |
| `feat/editor-asr-tts` | 剪辑 ASR 字幕与 TTS 配音：`plugins/editor`、`pages/Editor.tsx`、server 侧对应的 ASR / TTS 中转 | 已合并（#11） |
| `feat/leads-browser-assist` | 获客 B 档浏览器助手 + 浏览器底座：`main/douyin-browser.ts`、`preload/douyin-view.ts`、`plugins/leads/src/browser/`（除 `auto/`、`tools-auto.ts`）、`pages/leads/AssistMode.tsx`、Leads.tsx 模式切换、`/v1/leads/browser-rules`；见 docs/LEADS-BROWSER-SPLIT.md | 已合并（#13） |
| `feat/leads-browser-auto` | 获客 C 档浏览器托管：`plugins/leads/src/browser/auto/`、`browser/tools-auto.ts`、`pages/leads/AutoMode.tsx` | 已合并（#13） |
| `feat/leads-window` | 获客浏览器 v2 · W：独立抖音窗口 + 悬浮助手面板：`main/douyin-browser.ts`、`main/douyin-panel.ts`、`preload/index.ts` 的 douyinView、`App.tsx` 的 `#/float/*`、`pages/leads/FloatPanel.tsx`、`AssistMode.tsx` / `AutoMode.tsx`；见 docs/LEADS-BROWSER-V2-SPLIT.md | 已合并（随 feat/leads-browser-v2），待真机联调 |
| `feat/leads-capture` | 获客浏览器 v2 · R：网络数据识别 + 诊断导出 + 选择器校准：`main/douyin-capture.ts`、`preload/douyin-view.ts`、`browser/rules.ts`、`/v1/leads/browser-rules` | 已合并（随 feat/leads-browser-v2），待真机联调 |
| `feat/register-license-server` | 卡密注册 · 服务端：注册必须带卡密（生产默认开启）、`tx` 可重入、`server/src/license.ts`、注册限流、`/health` 开关字段；见 docs/REGISTER-LICENSE-PLAN.md | 已合并（#33） |
| `feat/register-license-desktop` | 卡密注册 · 桌面端：`main/auth.ts` 注册带卡密、`auth:serverInfo`、`Login.tsx` 必填提示、`lib/mock.ts`；见 docs/REGISTER-LICENSE-PLAN.md | 已合并（#32） |
| `feat/assistant-experts-core` | AI 助手「专家团」内核：`packages/agent`（`experts.ts`、`experts-runner.ts`、`AgentEvent` 的 speaker / handoff、按轮工具集）、主进程 `agent:chat` / `agent:experts`、preload 的 `agent`、`lib/mock.ts` 的 agent 预览 | 已合并 |
| `feat/assistant-experts-ui` | AI 助手「专家团」界面：`components/assistant/`、`App.tsx` 挂载、替换 `AssistantPanel` | 已合并 |
| `feat/assistant-experts-custom` | AI 助手「专家团」自建角色 + core / ui 联调（含 #20、#21）：`packages/agent/src/experts.ts` 的自建角色校验、主进程 `agent:saveExpert` / `agent:deleteExpert` 与 `settings['assistant.experts']`、`components/assistant/ExpertEditor.tsx`、大厅里的新角色入口与卡片操作 | 已合并 |
| `feat/assistant-sidebar-entry` | AI 助手「专家团」侧栏入口：删除旧 AI 助手侧栏面板与右下角胶囊；`components/Sidebar.tsx` 的入口卡 `assistant/ExpertEntry.tsx`、`App.tsx` 的 Shell 状态、`assistant/ExpertHall.tsx` 的大厅定位与动画；见 #21 之后的后续 | 已合并（#23，随 #22） |
| `feat/editor-folder` | 剪辑 · F 素材文件夹扫描与导入：`plugins/editor/src/folder.ts`、`editor.scanFolder`、`editor.probe` 并发上限、`pages/Editor.tsx` 导入区；见 docs/EDITOR-FOLDER-AI-SPLIT.md | 已合并（#28） |
| `feat/editor-copywrite` | 剪辑 · C AI 文案：`plugins/editor/src/copywrite.ts`、`editor.copywrite`、`components/editor-copywrite.tsx`、`editor-speech.tsx` 的入口 | 已合并（#29） |
| `feat/editor-mix-v2` | 剪辑 · M 混剪引擎 v2（抽片 / 按配音配片 / 每版本配音字幕）：`batchMix`、`plugins/editor/src/plan.ts`、`pages/Editor.tsx` 导出参数区 | M1 已合并（#26）；M2 界面可开工 |
| `feat/llm-per-feature` | 模型统一 + 按板块细分：`packages/agent/src/llm/presets.ts`、`main/settings.ts` 的 `llmDefault` / `llmFeatures`、`main/llm.ts`、`components/ModelSettings.tsx` | 已合并（#27） |
| `feat/editor-folder-view` | 剪辑 · 素材文件夹视图：`plugins/editor/src/thumbs.ts`、`editor.thumbs`、`components/editor-clip-grid.tsx`、`pages/Editor.tsx` 导入区 | 已合并（#30） |
| `feat/editor-mix-m2` | 剪辑 · M2 每版本不同文案：`pages/Editor.tsx` 配音面板与导出参数区、`components/editor-speech.tsx` | 已合并（#31） |
| `feat/brand-hela` | 品牌更换（新风车图标 + 改名 Helabogen / 简称 Hela）：`build/icon-src/`、`build/icon.*`、安装器位图、`src/shared/brand.ts`、`components/BrandMark.tsx`、侧栏 / 标题栏 / 登录页品牌区、`package.json` 的 productName、electron-builder 的名称字段、`main/index.ts` 固定 userData | 已合并（#38） |
| `docs/theme-ink-demo` | 宣 / 墨主题（取自新图标，只换配色）：`styles/themes.css` 的 `paper` / `ink`、`lib/appearance.tsx` 的 `THEMES`、`main/settings.ts` / `main/appearance.ts` / preload 的主题 id、docs/THEME-INK.md | 已合并（#37） |
| `feat/mac-build` | macOS 打包：`electron-builder.config.cjs` 的 mac 配置、`build/entitlements.mac.plist`、`scripts/fetch-ffmpeg-mac.sh`、`release.yml` 的 build-mac / release job、`main/index.ts` 的 ffmpeg 路径；见 docs/RELEASE.md「macOS」 | 已合并（#36） |
| `feat/account-username` | 账号支持自定义用户名（不再限定手机号 / 邮箱）：`server/src/routes/account.ts` 的 `parseAccount`、`server/src/db.ts` 的 `username` 列与迁移、`context.ts` / `routes/admin.ts` 的 `username` 透出与搜索、桌面端 `main/auth.ts` / `preload/auth.ts` / `components/AccountBadge.tsx` / `pages/Login.tsx` / `lib/mock.ts` | 已合并（#35） |
| `spike/dsh-latest` | 办公室 P0-a：dsh 升级摸底，结论写回 `docs/DSH.md`；`agent:installDsh` 按需下载（`packages/agent/src/dsh/install.ts`、`main/dsh-install.ts`）；见 docs/OFFICE-PLAN.md §2 | 已合并（#42） |
| `docs/office-demo` | 办公室 P0-b：精简版 / 像素版双场景原型（纯演示）：`demos/office/` | 已作废（#40 方向不对） |
| `feat/office-core` | 办公室 P1-1 核心：`packages/office`（类型、TaskService / ApprovalGate / CostRouter、员工注册表），纯 TS 不碰界面；见 docs/OFFICE-P1-PLAN.md §3 | 已合并（#44） |
| `feat/office-studio` | 办公室 P1-3 成人版等距 2.5D 场景：`components/office/`（共用组件 + StudioScene）；见 docs/OFFICE-P1-PLAN.md §5 | 已合并（#46） |
| `feat/office-host` | 办公室 P1-2 主进程接线：`office:*` IPC、preload、`lib/mock.ts`、DshBridge / DirectAdapter 接 ApprovalGate、plugin-sdk 的 `requiresApproval` / `estimate`；见 docs/OFFICE-P1-PLAN.md §4 | 已合并（#45） |
| `docs/office-p1-plan` | 办公室 P1 实施路线：`docs/OFFICE-P1-PLAN.md` | 已合并（#43） |
| `docs/office-plan-v2` | 办公室场景方案 v2（房间式双风格：成人 Marvis 风 / 少儿星露谷式像素风）：`docs/OFFICE-PLAN.md` §0 §5 §8、`docs/OFFICE-DEMO-BRIEF.md` | 已合并（#41） |
| `docs/office-demo-v2` | 办公室 P0-b v2：房间式双风格办公室原型（纯演示，CC0 素材 + 原创角色）：`demos/office/`；规格见 docs/OFFICE-DEMO-BRIEF.md | 未开始 |
| `docs/ui-calm` | UI 简约化方案（黑白、只留浅/深两套主题、工作台重排、品牌形象草案 → 已定仓仓）：`docs/UI-CALM-PLAN.md`、`docs/ui-calm/` | 已合并（#47）；仓仓定稿见 `docs/ui-calm-mascot-cangcang` |
| `docs/ui-calm-mascot-cangcang` | 品牌形象定稿「仓仓」：`docs/ui-calm/mascot-cangcang/`、UI-CALM-PLAN §0 §5.0 | 已合并 |
| `feat/ui-calm` | UI 简约化实施，按 docs/UI-CALM-PLAN.md 分 4 步（设计变量 → 组件 → 页面 → 角色）：`styles/themes.css`、`lib/appearance.tsx`、`components/Wallpaper.tsx`、`pages/Settings.tsx` 外观页、工作台与登录页、专家团头像 | 步骤 1 设计变量（浅 / 深两套主题）已随 #57 落地；其余按 UI-REVAMP-PLAN §7.1 并入第二期 |
| `docs/ui-revamp` | UI 整体重做方案（参考 Marvis：对话优先首页 + 营销任务模板、新侧栏信息架构、五个工具页统一骨架、办公室右侧轻数据栏、仓仓状态贯穿、积分 / 审批可见）：`docs/UI-REVAMP-PLAN.md`；第一期 = `feat/ui-calm` 设计变量 + `feat/ui-shell` + `feat/ui-home-chat` + 办公室黑白化（`feat/office-studio-calm`）+ `feat/office-rail` | 已合并（#52） |
| `docs/ui-implementation-baseline` | PR0 统一设计实施基线：带入 `docs/OFFICE-CALM-PLAN.md`、`docs/office-mockups/calm/`、`docs/ui-revamp/mockups-v3/`，以 v3 写回 UI-CALM / UI-REVAMP 视觉规范并明确办公室场景特例 | 已合并（#56） |
| `docs/office-calm` | 办公室黑白白色工作室方案（员工改仓仓）：`docs/OFFICE-CALM-PLAN.md`、`docs/office-mockups/calm/`、`docs/OFFICE-DEMO-BRIEF.md` 的替代说明 | 已合并（#51） |
| `docs/ui-revamp-mockups-v2` | UI 重做第一期示例图 v3：`docs/ui-revamp/mockups-v3/`（替代 #53） | 已合并（#55） |
| `feat/ui-shell-home` | 重做第一期 · 任务 A 新侧栏 + 新首页：`components/Sidebar.tsx`、`pages/Home.tsx`、`App.tsx` 外壳、双主题与仓仓资源、首页到旧专家大厅的草稿交接；新对话页和执行栏仍属任务 B | 已合并（#57） |
| `feat/ui-home-chat` | 重做第一期 · 对话页（UI-REVAMP-PLAN §4.2）：`App.tsx`、`components/assistant/`（ExpertHall 浮层改 `#/chat`、真实 office 任务适配、可收起执行栏、审批与产出）；首页草稿交接沿用 `feat/ui-shell-home` | 已合并（#58） |
| `feat/ui-motion-polish` | 首页 / 对话 / 侧栏克制动效收口：150–200ms 页面与消息反馈、模板与控件反馈、执行栏 312↔40 平滑收起、步骤 / 审批 / 产出反馈、仓仓状态淡入与减少动态适配 | 已合并（#59） |
| `feat/office-studio-calm` | 重做第一期 · 任务 C 第 1 步办公室黑白白色工作室化（docs/OFFICE-CALM-PLAN.md、docs/office-mockups/calm/）：`components/office/`（只留室内、去色白灰场景、仓仓立牌替换小屏仔、白卡气泡 / 单胶囊控制 / v3 浮层）、`packages/office` 员工 `decor` → `prop`、`docs/ui-calm/mascot-cangcang` 补导演与文案道具 | 已合并（#61） |
| `feat/office-rail` | 重做第一期 · 办公室右侧轻数据栏 + 成员页签（UI-REVAMP-PLAN §4.3）：`components/office/OfficePage.tsx`、`office/shared/overlays.tsx` 的 StatsCard / InboxList 改常驻、自建角色挪入「成员」（基于 feat/office-studio-calm） | 已合并（#62） |
| `feat/office-seating` | 重做第一期 · 办公室仓仓坐姿 + 穿模修复 + 减少动画：`components/office/studio/`（`cangcang.ts` 坐姿帧、`seating.ts` 坐下 / 起身、`render.ts` 遮挡排序、`nav.ts` 家具外扩障碍、`StudioScene.tsx` 减少动画瞬移）（基于 feat/office-studio-calm） | 已合并（#63） |
| `docs/talent-market-plan` | 人才市场方案（岗位卡 / 招聘 / 动态工位，用户 = 老板、专家 = 员工）：`docs/TALENT-MARKET-PLAN.md` | 已合并（#66），Q1–Q9 按建议，先做爆款导演 |
| `docs/clone-plan` | 爆款复刻方案（对标 hypit：L0 取证 → L1 多模态读解 → L2 词锚模板 → L3 再生 → L4 HTML 动画层合成 → L5 批量 / 审阅）：`docs/CLONE-PLAN.md` | 已合并（#69），P1–P6 已拍板（字体得意黑、暂不建评测集），按 C0 → C1 → C2 逐个推进 |
| `feat/ui-settings-login` | 重做第二期 · 设置分区导航 + 登录页 + 统一空状态（UI-REVAMP-PLAN §4.5 §4.6 §4.7）：`pages/Settings.tsx`（左侧分区导航、`#/settings?s=`，兼容 `?section=`）、`components/settings/`、`pages/Login.tsx`、`components/ServerConnect.tsx`、`components/ui/EmptyState.tsx` 与 `ui.tsx` 的 `EmptyState`；各工具页只替换空状态组件（`Image` / `Video` / `Service` / `Leads` / `leads/AutoMode` / `AssetLibrary`）；分区组件与 settings 字段不变 | 已合并（#67） |
| `feat/analyze` | 爆款导演上岗（TALENT-MARKET-PLAN §12）：`plugins/analyze`（新，`analyze.video`）、`plugins/web`（新，`web.search` / `web.fetch`）、`server/src/routes/search.ts`（新）与 `app.ts` 一行注册、`billing.ts` 计价两行、`config.ts` 的 `deepseekToolsUrl`、`dev-mocks.ts` 搜索 mock、`.env.example` 追加、`main/index.ts` 一行 import、`main/search.ts`（新，自用 Key）、`preload/index.ts` 与 `lib/mock.ts` 追加 `search`、`packages/office` 的 director 一条与搜索路由默认值 | 已合并（#68） |
| `spike/clone-research` | 爆款复刻 C0 研究期（CLONE-PLAN §6）：hypit 洁净室行为规格、火山 ASR / TTS 词级时间与 DeepSeek 读图接口核实、C1 / C2 输入清单：`docs/clone/`（只写文档，不改代码） | 已合并（#70） |
| `feat/analyze-v2` | 爆款复刻 C1 拆片取证增强（docs/clone/C1-C2-BRIEF.md §1–§3）：`plugins/analyze`（词级时间 / 分词 / 对齐器、`structure.json` v2、帧差分与音频节奏、`analyze.tiles` / `analyze.frames` / `analyze.cut` / `analyze.fetchRef`）、`plugins/editor/src/speech-client.ts` 与 `server/src/speech.ts` 的 ASR 词级（只追加可选字段）、`main/douyin-browser.ts` / `douyin-capture.ts` 取片接口（追加）、`apps/desktop/resources/fonts/`（得意黑 + OFL）与 electron-builder extraResources 追加、`main/index.ts` 传字体目录一行、`packages/office` 的 director 一条与 `TOOL_LABELS` 追加 | 已合并（#71），待用户实测 |
| `feat/clone-read` | 爆款复刻 C2 L1 多轮读解 + 拆片报告 + `clone.vision` 模型板块（docs/clone/C1-C2-BRIEF.md §4）：`plugins/clone`（新，`clone.read`、格式库、报告渲染）、`packages/plugin-sdk` 的 `LlmCallRequest` 图片块、`packages/agent/src/llm` 的 `clone.vision` 板块与各适配器图片块（只追加）、`server/src/billing.ts` 带图估算与 `/v1/llm/chat` 请求体上限 / 读图每日上限、`main/llm.ts` / `main/settings.ts` / `main/index.ts` 追加、`components/ModelSettings.tsx` 提示、`lib/mock.ts`、`packages/office` 的 director 与 `TOOL_LABELS` 追加 | 已合并（#72），待用户实测 |
| `feat/clone-template` | 爆款复刻 C3 L2 模板（CLONE-PLAN §4.3、SPEC Q2 / Q3）：`plugins/clone`（`clone.template`、槽位 / 词锚 / 解析规则、格式库补默认槽位）、`packages/office` 的 director 与 `TOOL_LABELS` 追加、`lib/mock.ts` 追加 | 已合并（#73），规则 3–5 自定待用户实测 |
| `feat/render-kit` | 爆款复刻 C4 L4 合成 · HTML 动画层（CLONE-PLAN §4.5、T7 / T8，SPEC Q4 / Q5 / Q6 / Q12）：`plugins/render-kit`（新，`render.layer`、6 个组件、确定性逐帧截图、分片并发、透明层编码与 overlay）、`main/index.ts` 一行 import 与离屏渲染宿主注入（追加）、`packages/office` 的剪辑师工具与 `TOOL_LABELS` 追加、`lib/mock.ts` 追加 | 已合并（#74），并发预算 / 中间文件保留 / clone 标点待用户定 |
| `feat/clone-build` | 爆款复刻 C5 L3 再生 + 出片：`plugins/clone` 的 `clone.script` / `clone.voice` / `clone.assets` / `clone.build`（逐槽改写、TTS 词级目标时间线、主图两层依赖缓存、FFmpeg + 动画层 overlay、构建记录）、`plugins/editor` TTS 字级可选字段、`server/src/clone-speech.ts` 独立中转、`packages/office` 三个员工与报价路由、`lib/mock.ts` 追加 | 已开 PR（#76）；待用户实测真实模型 / 语音 / 素材生成 |
| `feat/library-outputs` | 素材库聚合成片：`plugins/image/src/assets.ts` 扫描 exports / render 与来源标记、`AssetLibrary.tsx` 来源筛选、`OutputStrip.tsx` 视频产出定位、preload 类型与 `lib/mock.ts` 同步 | 已完成，待开 PR |
| `feat/chat-dispatch` | 对话框直通员工（E1）：`packages/office` 的 assignTo 直达与文件上下文、`office:createTask` / `files:pickFile`、preload / mock、对话与首页 @ 指派和附件、`AssetLibrary.tsx` 选择器扩展 | 已完成，待开 PR；待实测真实本机文件与模型 |
| `feat/preset-center` | 预设中心（E2）：`packages/office` 自建员工校验合并、settings 持久化与员工 / 工具 IPC、成员编辑器、动态工位、@ 与 assignTo 热更新、office mock | 已完成，待开 PR；待实测真实模型与工位布局 |
| `feat/chat-fix` | 对话框两个线上 bug：附件 / 项目文件夹进模型上下文（`useThreads` 的 `withFileContext`）、@员工直达派活（`dispatch.ts` 的 `resolveEmployee` / `resolveExpertMentions`、`useThreads.send` 路由、`useOffice` 的 `useEmployees` 提升）、专家团办公室名册（`ExpertChatOptions.roster`、`buildExpertPrompt`、`main/index.ts` 的 `agent:chat` 注入）；`components/assistant/`、`App.tsx`、`main/office.ts`、`packages/agent` 与测试 | 已合并（#80） |
| `feat/task-handoff` | 任务接力（E1 修正）：`packages/office` 的 `assignTo` 首步直达后由管家续拆（`TaskService.relay` / `continuePrompt`、续拆上限、续做报价）、员工 `handoff_to` 主动交接（`packages/office/src/handoff.ts`、`main/office.ts` 注入、`packages/agent` 引擎额外工具）、步骤汇报回流到任务卡 / 执行栏；产出卡片可点开（`components/OutputViewer.tsx`、`files:readText`、JSON / Markdown 内置预览、`AssetPreview` 视频、成果墙与「查看报告」入口）、office mock 同步 | 已合并（#81）；待实测真实模型下的续拆与交接、真实产出文件预览 |
| `feat/template-fix` | 实测三修续：模板槽位引用别名归一（`cue` / `slot` / `slotId` / `segment`）与带可用槽位、正确字段、最小示例的可行动报错（`plugins/clone/src/template.ts`）；`editor.copywrite` 输出预算按条数 / 时长 / 输入自适应、撞长度上限换更大预算重试一次并给可执行建议（`plugins/editor/src/copywrite.ts`）；同一工具连续 3 次失败且输入没有实质变化时立即结束会话、本步不再重试（`packages/office/src/task-service.ts` 的 `SAME_TOOL_FAILURES_BEFORE_STOP`） | 已合并（#83，含刹车后人设重注入修复），待实测 |
| `feat/white-bg` | 爆款复刻实测三修：`clone.build` 支持纯色底（`background` / `bg:{color}`，FFmpeg color 源按画布 / 帧率 / 目标时长生成主轨，构建记录用 base 哈希标来源；`plugins/clone/src/build.ts`、`src/index.ts` schema）；`clone.script` 输出预算自适应（按槽位字数与重试放大 maxTokens、长度上限错误换预算重试并给下一步，`plugins/clone/src/script.ts`）；工具连续失败不再当完成（`packages/office/src/task-service.ts` 的连续失败计数、步骤 summary 兜底，`components/assistant/TaskCard.tsx` / `ExecutionRail.tsx` 显示失败原因与「继续」）；`packages/office/src/employees.ts` 剪辑师提示补纯色底 | 已合并（#82），待实测 |
| `feat/clone-guard` | 爆款复刻防跑偏 + 防重复扣费：`plugins/clone`（`clone.template` 强制完整读解、0 事件报错、内联模板标记与校验提示透出、`at.text` 锚点、同帧 / 1 帧告警、文案与原片近似拒绝、素材回执落盘续取、配音按槽位缓存并按内容隔离、构建快照音频）、`plugins/image/src/video.ts` 回执落盘续取、`packages/office` 付费步骤不自动重试与 director 说明追加（基于 feat/template-fix） | 已合并（#85），待实测 |
| `fix/paid-stop-persona` | 付费失败停步后重开会话不注入人设：`packages/office/src/task-service.ts` 按 sessionId 清除 `introduced`、`task-service.test.ts` 回归断言 | 已合并（#86） |
| `feat/render-kit-motion` | render-kit 动效模板移植：`plugins/render-kit` 的 `easing.ts`、steps / breakdown / balance 等整场图解组件、`TEMPLATES.md`、`THIRD-PARTY-NOTICES.md`、`page.ts` 图片解码等待 | 已合并到本地 main（未推送，待真机 / Electron 端到端联调） |
| `feat/image-workflow-templates` | 生图工作流模板库：`plugins/image/src/templates.ts`（内置模板 + 变量填充）、`image.templates` / `image.applyTemplate` 工具、`pages/Image.tsx` 模板库面板、`lib/mock.ts` 与 `ToolCard.tsx` 追加、`packages/office` 设计师工具追加 | 已合并到本地 main（未推送） |
| `feat/clone-motion-wiring` | 爆款复刻整场组件接线：`plugins/clone`（读解格式字段清理 / 截断、模板 `params` 大小深度上限、motion / overlay-ui 未渲染告警）、`plugins/render-kit/src/layer.ts`（chat / balance / breakdown / compare 等接进模板事件，榜单读事件 `params`）、`compare` 前后对比组件。**与旧版行为差异**：captions / progress / steps 等事件以前被跳过，现在会渲染；captions 现在会填充 captionWindows；chat / balance / breakdown / compare 缺 params 现在直接报可行动的中文错误（成片前失败，不再静默跳过） | 已合并到本地 main（729f587 之前，未推送，待真机联调） |
| `feat/dsh-creative-tools` | 创作类员工启用 dsh 内置读写 / 命令工具（D0 实测 + 安全收口，见 docs/DSH.md「D0 实测结论」）：`packages/agent/src/dsh/`（`builtin-policy.ts`、`bridge.ts` 的 patch / 插件 restrict / `/tools/precheck`）、`dsh-adapter.ts`（按会话内置工具、任务工作区 cwd、环境变量白名单）、`office/engines.ts`、`packages/office` 的 `Employee.capabilities`、`main/office.ts` / `main/index.ts`、`EmployeeEditor.tsx`、`office-mock.ts`；对抗评审收口：一次性 pwsh / bash、命令审批全文展示 + 不可批量（`approval-gate.ts`、`ShellApprovalDetail.tsx`、`overlays.tsx`、`ApprovalBatchCard.tsx`）、`DshAdapter.acquire` 单飞、junction 工作区拒绝 | 已合并到本地 main（未推送）；待真机（Electron + 真实模型）联调。复审收口：命令审批失败即拒绝（iex / -EncodedCommand / 后台进程 / 卡上看不到的脚本）、行数 / 空白上限、同一员工跨任务排队、中文 .ps1 补 BOM。已知限制：shell 写围栏是所有任务的上级目录、规则是词法检查（见 docs/DSH.md 残余风险 2、7、8）。**命令行能力对所有人默认关闭**（`settings['creative.shell']`，只能在设置「命令行能力」分区经确认框打开，或在任务提示卡选「仅本任务开启 / 一直开启」；patch 与 `/tools/precheck` 两处失败即关闭，原因码 `shell_disabled`；`main/creative-shell.ts`、`packages/office/src/shell-access.ts`、`components/settings/ShellSettings.tsx`、`assistant/ShellPromptCard.tsx`）；开启后风险照旧（残余风险 1、9） |
| `feat/render-custom-layer` | render-kit 自定义层（docs/AGENT-DRIVEN-CREATION.md §3 / C1+C2）：智能体在任务工作区写 HTML/JS（`layer.json` + `main.js` 的 `window.__frame(f, ctx)`），离屏逐帧确定性截图成透明层按 z 叠进成片：`plugins/render-kit`（`custom*.ts`、`png.ts`、`host.ts` 的 `openCustom`、`layer.ts` 的 `customs`、`ffmpeg.ts` 多层 overlay、`render.preview` / `render.templates`、`examples/custom/`、`skills/render-custom-layer/SKILL.md`）、`plugins/clone`（`clone.build` 快照 `input/custom/`、motion / overlay-ui → custom）、路径围栏挪到 `packages/plugin-sdk/src/workspace.ts`、`ctx.workspace` 注入（`packages/agent` 桥 / 直连、`main/office.ts`）、`main/index.ts` 注入 `session`、`packages/office` 剪辑师 / 画师工具与 `TOOL_LABELS`、`lib/mock.ts` | 已完成，未推送；对抗评审收口：页面改经独立分区 + `rk-layer:` 协议加载（不再用 `file:`，分区上 file/http/https 默认拒绝）、黑洞代理 + WebRTC 禁 UDP、子 frame 即杀进程、超时 / 内存超限杀渲染进程、窗口上限 3、页面运行时补齐时钟 / 随机 / 新 realm / canvas 守卫、实例 id 校验与拼接点越界断言、settle 等 CSS 背景与 SVG 图、自检抽样约 15 帧、报错去本机路径（`custom-protocol.ts`、`host.ts`、`custom-page.ts`、`main/index.ts` 注册协议）。**真 Electron 端到端未跑**（本机无 Electron 二进制，`custom-e2e.test.ts` 跳过）；页面运行时用本机 Chrome 离线测过（`custom-chromium.test.ts`），协议 / 代理 / 杀进程只在假 Electron 上测过，残余风险见 docs/AGENT-DRIVEN-CREATION.md「C1+C2 对抗评审后修订」。**自定义动效层总闸**：`settings['creative.customLayer']` 三态（未设置 = 开发 / 测试开、打包版关），做法同命令行能力开关（只在主进程、settings:set 改不了、仅主窗口专用 IPC、坏值不会开）；关闭时 `render.preview` / `render.layer` 的 custom / `render.templates` install 报中文错误，`clone.build` 跳过自定义事件并告警（`render-kit/src/custom-gate.ts`、`main/creative-custom-layer.ts`、`settings/CustomLayerSettings.tsx`）。**发版前阻塞项：自定义层须在装有 Electron 的机器上跑通 custom-e2e.test.ts 与手动检查清单（见 docs/AGENT-DRIVEN-CREATION.md 修订节）；未通过前打包版默认关闭，不得改默认** |
| `fix/dsh-upstream-free-billing` | 交接前的一组合并修正（2026-10-28）：开发模式按 hoisted 布局识别 dsh 运行时（`main/index.ts` 的 `dshRuntimeDirs`）；高级模式支持 OpenAI 兼容的自选提供方当上游（`main/llm.ts` 的 `dshUpstream`、`DshAdapter` 的 `llm` / `model`、去掉 `preferFallback`）；dsh 重启后固定会话 id 撞持久化存储时 `session/resume` 重试（`packages/agent/src/dsh-adapter.ts`）；自订动效层 CRLF 归一后再算 CSP 哈希（`plugins/render-kit/src/custom-page.ts`）；高级模式未生效时给出可见原因（`kernelNote`）；全局免费模式（server `BILLING_MODE=free`、桌面 `billingFree`、`packages/office` 的 `freeMode`）；爆款复刻报错盘点与修复优先级见 `docs/KNOWN-ISSUES-CLONE.md`；`clone.build` 模板可选，支持直接 `events` 排动效或追加模板事件（`plugins/clone/src/build.ts`、`guard.ts`）；办公室侧栏最近任务改 `task=` 聚焦并兼容旧 `open=<taskId>`，完整产出记录随任务存档并在重启后恢复（`packages/office`、`OfficePage.tsx` / `OfficeRail.tsx`） | 待开 PR；P0 四项、P1-13、P2-11、模板硬闸门及 P1-7 / P1-8 产物只读检查与拒绝示例、办公室任务导航与产出持久化均已修复 |
| `wt-market-core` | 人才市场（一）岗位卡数据层与招聘链路：`packages/office/src/market.ts`（`JobCard` / `rosterOf` / `hire`·`fire`·`pause`·`updateHire`）、`main/office.ts` 的 `office:market` / `office:hire` / `office:pause` / `office:fire` / `office:updateHire` 与 `roster.changed` 事件、`settings['office.roster']` 只经 IPC 写、`FallbackOfficeEngine.prefer`（新招的人本次运行走 Direct）、hostGate 越权拒绝、`packages/office/test/market.test.ts`；见 docs/TASK-MARKET-CORE.md | 待接（2026-10-30 派单）；**不迁 DEFS 7 人**，缺 `office.roster` = 7 人在岗（老用户零回归） |
| `wt-market-xhs` | 人才市场（二）市场界面 + 第一张真卡「小红书文案」：`components/office/` 的市场入口 / 卡详情 / 招聘确认 / 停用解雇 / 动态工位、`packages/office/src/market/cards/xhs-writer.md`（由 `JuneYaooo/xhs-writer-skill` Apache-2.0 提炼，≤8KB）、`readRootsFor` 泛化（剪辑师行为逐字不变）、`lib/office-mock.ts` 与预览参数、`docs/THIRD-PARTY-NOTICES.md`；见 docs/TASK-MARKET-XHS-HIRE.md | 待接（等 `wt-market-core` 合并）；本单只出文案与卡片文案，**不出卡图**（字体子集 + 竖版内置模板另开单） |

开始新任务或做完时，更新这张表（单独一个小提交即可）。

## 公共文件（多人都会改，最容易冲突）

`apps/desktop/src/renderer/src/pages/Settings.tsx`、主进程 settings 结构、`apps/desktop/src/renderer/src/lib/mock.ts` / `mock-data.ts`、`server/src/` 的路由注册、`.env.example`、README.md、`pnpm-lock.yaml`。

- 只追加，不重排、不重命名、不格式化别人的代码。
- 设置页每个功能单独一个分区；settings 字段按功能加前缀或嵌套（如 `editor.tts`），不改已有字段。
- 新增 server 路由放在独立文件里，在入口只加一行注册。
- README 只改自己功能对应的小节；路线图只勾自己那几项。
- 能不加依赖就不加。`pnpm-lock.yaml` 冲突时不要手工合并：取 main 的版本后重新 `pnpm install`。

## Git 流程

- 不直接提交到 `main`，不 force push 到 `main` 或别人的分支。
- 开工前、开 PR 前：`git fetch && git rebase origin/main`。
- 一个功能做完就开 PR，不攒大改动；后合并的一方负责解决冲突。
- 提交信息用中文，格式 `类型(范围): 说明`，如 `feat(editor): ...`、`fix(server): ...`、`docs: ...`、`test(image): ...`。
- **2026-10-28 起强制执行**：多个执行者共用同一 checkout 已经发生过 `pull --rebase --autostash` 把别人未提交改动 stash 走的事故。派单文案里必须带 `git worktree add D:\dh\ai整合运行\wt-<任务名> -b wt-<任务名> fix/dsh-upstream-free-billing`，在 worktree 里改、推 `wt-<任务名>`，由 DSH 合并。
- 同一台机器上并行开发时，每个智能体用自己的 git worktree，不要在别人的工作目录里切分支：
  ```bash
  git worktree add ../ai-toolbox-<任务名> -b feat/<任务名> origin/main
  ```

## 合并前必须通过

```bash
pnpm -r --no-bail typecheck && pnpm build
pnpm --filter @toolbox/server test           # 改了 server 时
pnpm --filter @toolbox/plugin-image test     # 改了生图 / 生视频时
pnpm --filter @toolbox/plugin-editor test    # 改了剪辑时（需 ffmpeg/ffprobe 在 PATH 或 FFMPEG_PATH）
pnpm --filter @toolbox/plugin-service test   # 改了客服时（需 python3 + python-docx + reportlab）
```

测试失败要在 PR 里如实写出，不要跳过或删测试。

## 开发约定

- 环境：Node 22、pnpm 9.12.0（`corepack enable`）。只需类型检查 / 构建时用 `ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install`。
- 付费 API 的 Key 放在 server 环境变量里，桌面端经 server 中转并扣积分（参考 `/v1/llm/chat` 的预扣与结算）；exe 里不放任何 Key。用户自己填的 Key 例外：主进程用 safeStorage 加密保存，渲染进程只拿到掩码。
- 渲染进程不直接访问 `process` / Node API，一律走 preload 暴露的 `window.toolbox`；新增 IPC 时同步更新 `lib/mock.ts`，否则浏览器预览会白屏。
- 新功能要有可离线运行的测试：外部服务用本地 mock（参考 `pnpm --filter @toolbox/server mock`）。
- 代码风格跟随周围代码：TypeScript，注释少而准，界面文案用中文。
