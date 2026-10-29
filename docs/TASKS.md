# 工单总表

> **唯一权威**。派工与模型分配规则见 [AGENT-ASSIGNMENT.md](./AGENT-ASSIGNMENT.md)。
> 状态只有三个值：`待接` / `正在做` / `已完成`。
> **派发 = 推进云端 git**：执行端在另一台机器 `git pull` 后照单执行，模型已写死在工单头部。
> **接单第一步**：`git pull` → 把本表这一行与工单文件头的状态行改成「正在做」，填接手人与开始时间，**先推送再动手**。
> 完成时改「已完成」并写 commit，同样先推送。
> 发现某单已是「正在做」且不是自己 → 不要动。

| 工单 | 内容 | 执行者 | 模型 | 状态 | 接手人 | 完成 |
| --- | --- | --- | --- | --- | --- | --- |
| [TASK-MARKET-CORE](./TASK-MARKET-CORE.md) | 人才市场（一）：岗位卡数据层 + 招聘链路 + 权限收口（不碰界面） | Claude（账号 B） | Opus 5.5 | 待接 | — | — |
| [TASK-MARKET-XHS-HIRE](./TASK-MARKET-XHS-HIRE.md) | 人才市场（二）：市场界面 + 第一张真卡「小红书文案」招聘到派活全链路（依赖 MARKET-CORE） | Claude（账号 A） | Sonnet 5.5 | 待接（等 MARKET-CORE 合并） | — | — |
| [TASK-HOME-SEND](./TASK-HOME-SEND.md) | 首页 @成员跳回历史会话；发任务只生成草稿不发送 | Claude（账号 A） | Sonnet 5.5 | 已完成（真机待验） | — | — |
| [TASK-EDITOR-OWNERSHIP](./TASK-EDITOR-OWNERSHIP.md) | 画面编排权交给剪辑师（按读片证据选素材与工具）+ 出片自检 | Claude（账号 B） | Opus 5.5 | 已完成（代码与单测；真机两条未做：本机无 Electron / hypit / 真实模型） | Claude Opus 5.5（账号 B），开始 2026-10-29 03:57 | 2026-10-29 04:07 `bebeccb` |
| [TASK-QUOTE-SKIP-FREE](./TASK-QUOTE-SKIP-FREE.md) | 免费模式下跳过「确认报价」阻塞卡，拆完直接开工 | Claude（账号 A） | Sonnet 5.5 | 已完成（代码与单测；真机截图待验） | Claude Sonnet 5.5 账号 A · 2026-10-29 | 2026-10-29 |
| [TASK-PROGRESS-AND-CANCEL](./TASK-PROGRESS-AND-CANCEL.md) | 进度条改「已用时间」+ 读片阶段上报；取消/交接不进审批 | Claude（账号 A） | Sonnet 5.5 | 已完成（代码与单测；真机待验） | Claude Sonnet 5.5 账号 A · 2026-10-29 | 2026-10-29 |
| [TASK-HYPIT-WARN-FIX](./TASK-HYPIT-WARN-FIX.md) | 有动效却报「脚手架静态版出片」（告警判定错） | Claude（账号 A） | Sonnet 5.5 | 已完成（8701195） | Claude Sonnet 5.5 账号 A · 2026-10-29 01:58 | — |
| [TASK-SVML-PRIMITIVE-MOTION](./TASK-SVML-PRIMITIVE-MOTION.md) | 生成器改「按读片结果写原语关键帧」（rise/wipe/pop/settle），不做组件库 | Claude（账号 B） | Opus 5.5 | 已完成（单测 + 真机 15s 片已验） | Claude Opus 5.5（账号 B），开始 2026-10-29 02:01 | 2026-10-29 02:51 `3352d80` |
| [TASK-HYPIT-SKILL-EMPLOYEE](./TASK-HYPIT-SKILL-EMPLOYEE.md) | `.svml` 改脚手架，组件编排由 hypit skill 指导（员工写） | Claude（账号 B） | Opus 5.5 | 已完成（代码与单测；真机待验） | Claude Opus 5.5（账号 B），开始 2026-10-29 01:21 | 2026-10-29 `f83aee3` |
| [TASK-HYPIT-NO-MOTION](./TASK-HYPIT-NO-MOTION.md) | 生成器不再生成 motion（静态但清晰，动效交给组件） | Claude（账号 A） | Sonnet 5.5 | 已完成（1f589a0） | 2026-10-29 00:06 | — |
| [TASK-COMPONENT-INSTALL-FIX](./TASK-COMPONENT-INSTALL-FIX.md) | 组件安装失败：命令交互式 + 只装 skill 没装 CLI（改多步非交互） | Claude（账号 A） | Sonnet 5.5 | 已完成（未真机验证） | Claude（账号 A，2026-10-28 开始） | 2026-10-28 |
| [TASK-HYPIT-BUILD](./TASK-HYPIT-BUILD.md) | `clone.buildViaHypit` + `.svml` 生成器（事件→组件，失败回退 render-kit） | Claude（账号 B） | Opus 5.5 | 已完成（4139c68） | — | — |
| [TASK-MOTION-SEMANTICS](./TASK-MOTION-SEMANTICS.md) | 运动语义六态（stagger/reveal/emphasis/transition/count/follow） | Kimi | K3.1 Pro | 已完成 | Kimi（2026-10-28 22:27 开始） | 2026-10-28 22:55 |
| [TASK-PROMPT-TEMPLATES](./TASK-PROMPT-TEMPLATES.md) | 提示词分块模板 + 轴参数（同输入逐字节稳定） | Claude（账号 A） | Sonnet 5.5 | 已完成 | Claude（账号 A） | 2026-10-28 |
| [TASK-COMPONENT-CATALOG](./TASK-COMPONENT-CATALOG.md) | 组件库入口（检测+引导+能力发现） | — | — | **暂缓**（等复刻闭环，见工单 §5） | — | — |
| [TASK-REVIEW-MIN](./TASK-REVIEW-MIN.md) | 交付审阅最小版：逐帧步进 + 时间点评论 | DeepSeek（另一窗口） | deepseek-flash | 已完成（真机已验：逐帧 / 时间轴 / 3.2s 评论重开仍在） | DeepSeek（deepseek-flash，本会话，2026-10-28 22:35 开始） | 2026-10-28 22:45（e991114） |
| [TASK-COMPONENT-TESTS-WIN](./TASK-COMPONENT-TESTS-WIN.md) | 组件引导四条关键用例在 Windows 被 skip（`skip: !posix`） | Claude（账号 A） | Sonnet 5.5 | 已完成 | Claude（账号 A） | 2026-10-28 |
| [TASK-COMPONENT-GATE](./TASK-COMPONENT-GATE.md) | 第三方渲染组件引导：复制官方安装命令 → agent 自动装 → 自动启用 | Claude（账号 B） | Opus 5.5 | 已完成（未真机验证） | Claude（账号 B，2026-10-28 22:51 开始） | 2026-10-28 23:01（4df58ae） |
| [TASK-VERIFY-EVIDENCE-POOL](./TASK-VERIFY-EVIDENCE-POOL.md) | 核对覆盖率：44 条因证据页不在本批被判 no-evidence | Claude（账号 B） | Opus 5.5 | 已完成（未真机验证） | Claude（账号 B，2026-10-28 22:27 开始） | 2026-10-28 22:40 |
| [TASK-CHAT-LANE-WIRING](./TASK-CHAT-LANE-WIRING.md) | 对话 dsh 车道没接上：主进程未把 `sessions` 注入 `agent:chat` | Claude（账号 A） | Sonnet 5.5 | 已完成（真机由 DSH 补验） | Claude（账号 A） | 2026-10-28 |
| [TASK-CHAT-FIRST-SAVE](./TASK-CHAT-FIRST-SAVE.md) | 全新用户首启不写盘：hydrate 后强制落盘一次 | Claude（账号 A） | Sonnet 5.5 | 已完成 | Claude（账号 A） | 2026-10-28 |
| [TASK-CHAT-DSH-ENGINE](./TASK-CHAT-DSH-ENGINE.md) | 架构：对话（专家团）改走 dsh 会话（ADR-002 + 生命周期 + 回退） | Claude（账号 B） | Opus 5.5 | 已完成 | Claude（账号 B，2026-10-28 20:03 开始） | 2026-10-28 20:21（21241df） |
| [TASK-CHAT-PERSIST](./TASK-CHAT-PERSIST.md) | 对话落盘到 `userData/chat`，发送时裁剪历史 | Claude（账号 A） | Sonnet 5.5 | 已完成 | Claude（账号 A） | 2026-10-28 |
| [TASK-VERIFY-BATCHING](./TASK-VERIFY-BATCHING.md) | 核对轮把 40 条结论塞一批 → 撞长度上限整批全灭，`passed` 恒为 0 | Claude（账号 B） | Opus 5.5 | 已完成 | Claude（账号 B，2026-10-28 18:58 开始） | 2026-10-28 19:08（c683416） |
| [TASK-READ-TRUNC-QUESTIONS](./TASK-READ-TRUNC-QUESTIONS.md) | 细读残留：截断类错误没放大预算 + `openQuestions` 缺 q 归一化兜不住 | Kimi | K3.1 Pro | 已完成 | Kimi（2026-10-28 17:58 开始） | 2026-10-28 18:07 |
| [TASK-PRELINT-FIXTURES](./TASK-PRELINT-FIXTURES.md) | 预检把两个「故意非确定」的夹具拦死，render-kit 套件变红 | Claude（账号 B） | Opus 5.5 | 已完成 | Claude（账号 B，2026-10-28 17:41 开始） | 2026-10-28 17:53（2417d1b） |
| [TASK-OUTPUT-ANCHOR](./TASK-OUTPUT-ANCHOR.md) | 产出第 9 条以后点了没反应（浮层锚点 `gallery:N` 只有 8 个画框） | DeepSeek（另一窗口） | deepseek-flash | 已完成 | DeepSeek（deepseek-flash，本会话，2026-10-28 16:26 开始） | 2026-10-28 16:47 |
| [TASK-CHAT-DEEPLINK](./TASK-CHAT-DEEPLINK.md) | `#/chat?task=` 在对话页内不触发 adoptTask（同页改 query 失效） | Claude（账号 A） | Sonnet 5.5 | 已完成（未真机验证） | Claude Sonnet 5.5（本会话，2026-10-28 17:05 开始） | 982ac25 |
| [TASK-CUSTOM-PRELINT](./TASK-CUSTOM-PRELINT.md) | 自定义动效层跨帧状态：静态预检 + SKILL 正确写法 | Claude（账号 B） | Opus 5.5 | 已完成 | Claude（账号 B） | 2026-10-28 |
| [TASK-READ-R2-BUDGET](./TASK-READ-R2-BUDGET.md) | 细读预算按转写长度自适应，撞长度上限最多放大两轮 | Kimi | K3.1 Pro | 已完成 | Kimi（2026-10-28 16:12 开始） | 2026-10-28 16:21 |
| [TASK-MAIN-READ-FENCE-AUDIT](./TASK-MAIN-READ-FENCE-AUDIT.md) | 审计主进程所有读文件入口（含 toolbox-media 协议）补只读根围栏 | Claude（账号 A） | Sonnet 5.5 | 已完成（真机已验：越界读/打开被拒，正常路径可用） | Claude Sonnet 5.5（本会话，2026-10-28 16:12 开始） | `d68c06e` |
| [TASK-BACKTOCCHAT](./TASK-BACKTOCCHAT.md) | 「回到对话」点了仍然没反应（已改一版，需现场定位断点） | DeepSeek（另一窗口） | deepseek-flash | 已完成 | DeepSeek（2026-10-28 16:08 开始） | d150000 |
| [TASK-READ-NORMALIZE](./TASK-READ-NORMALIZE.md) | 细读 6 段全失败：schema 不容 null/字符串 + JSON 截断没放大预算 | Kimi | K3.1 Pro | 已完成 | Kimi（2026-10-28 15:38 开始） | 2026-10-28 15:46 |
| [TASK-OFFICE-CLICKTHROUGH](./TASK-OFFICE-CLICKTHROUGH.md) | 产出卡点开没反应 / 回不到原始对话 / 最近任务不聚焦 | Claude（账号 A） | Sonnet 5.5 | 已完成（真机已验：产出折叠+点击正常） | Claude Sonnet 5.5（本会话，2026-10-28 15:37 开始） | 9397e80 |
| [TASK-IPC-GUARDS](./TASK-IPC-GUARDS.md) | 启动时 office IPC 噪音 + `files:readText` 无路径围栏 | Claude（账号 A） | Sonnet 5.5 | 已完成（未跑 dev 人工项） | Claude（账号 A） | `61ac072` |
| [TASK-ARTIFACT-READ-FENCE](./TASK-ARTIFACT-READ-FENCE.md) | 工作区围栏与产物位置矛盾（P2-10）：智能体读不到工具产出 | Claude（账号 B） | Opus 5.5 | 已完成（任务内读产物路径已随复刻跑通） | Claude Sonnet 5.5（本会话，2026-10-28 06:16 开始） | `b8df0fc` |
| [TASK-E2E-MEMORY-CLASSIFY](./TASK-E2E-MEMORY-CLASSIFY.md) | custom-e2e 的 g-memory 用例一直红（分配失败被记成 frame） | Kimi | K3.1 Pro | 已完成 | Kimi | `3332179` |
| [TASK-READ-ESTIMATE](./TASK-READ-ESTIMATE.md) | 读片调用次数预估偏低（报价不准）：把分批核对计入 | Kimi | K3.1 Pro | 已完成 | Kimi | `19e9d96` |
| [TASK-OFFICE-NAV-AND-OUTPUTS](./TASK-OFFICE-NAV-AND-OUTPUTS.md) | 侧栏「最近」点任务没反应 + 已完成任务产出栏空（无持久化） | Kimi | K3.1 Pro | 已完成 | Kimi | `adfb148` |
| [TASK-CUSTOM-LAYER-DETERMINISM](./TASK-CUSTOM-LAYER-DETERMINISM.md) | 自定义动效层「同一帧两次渲染不一致」+ main.js 编码错误说明 | Claude（账号 B） | Opus 5.5 | 已完成（定性指向脚本跨帧状态，原脚本未复核；未在 Electron 上跑） | Claude（账号 B） | 本分支 `fix(render-kit): 自定义层不确定性给出差异证据…` |
| [TASK-EVENT-LOG-AND-CANCEL](./TASK-EVENT-LOG-AND-CANCEL.md) | 直连模式落事件流水（P2-9）+ 取消后不再刷「不再执行工具」（P2-12） | Claude（账号 A） | Sonnet 5.5 | 已完成（真机已验：取消任务生效） | 2026-10-28 | 4084d32 |
| [TASK-SHELL-ARTIFACT-INSPECT](./TASK-SHELL-ARTIFACT-INSPECT.md) | 审批把本任务产物当可疑文件，只读检查过不了（P1-7 + P1-8） | Kimi | K3.1 Pro | 已完成 | Kimi | `7aa6f08` |
| [TASK-OUTPUT-PREVIEW](./TASK-OUTPUT-PREVIEW.md) | 交付产出没有预览图、点击不能播（成片未登记 + 预览白名单只认 `data`） | Claude（账号 A） | Sonnet 5.5 | 已完成（真机已验：浮层+窗内播放） | Claude（账号 A） | `81e5685` |
| [TASK-CLONE-READ-QUALITY](./TASK-CLONE-READ-QUALITY.md) | 读片「画面文字」核对全部降级（复刻看不出动效的根） | Claude（账号 B） | Opus 5.5 | 已完成（真机已验：passed 0→39，round-failed 归零）| Claude（账号 B） | `ace4112` |
| [TASK-CLONE-BUILD-FREEFORM](./TASK-CLONE-BUILD-FREEFORM.md) | 复刻自由化：`clone.build` 收 `events`、模板改为可选 | Kimi | K3.1 Pro | 已完成 | Kimi | `d42341b` |
| [TASK-P2-11-READ-BUDGET](./TASK-P2-11-READ-BUDGET.md) | 读图撞输出长度上限时放大预算重试一次 | Kimi | K3.1 Pro | 已完成 | Kimi | `d8c0b56` |

（待接的排最上面，已完成的行保留，方便回溯谁做过什么。）

## 并行分组（避免撞文件）
## 并行分组（只有两张待接，互不撞文件）

| 组 | 工单 | 执行者 / 模型 | 独占目录 |
| --- | --- | --- | --- |
| A | OFFICE-CLICKTHROUGH | Claude 账号 A / Sonnet 5.5 | `components/office/*`、`components/Sidebar.tsx`、`App.tsx`、`lib/route-query.ts` |
| B | READ-NORMALIZE | Kimi / K3.1 Pro | `plugins/clone/src/{read,schema}.ts`、`plugins/clone/test/`、`docs/adr/ADR-001*` |

两张没有交集，可以同时开工。

## 下一批候选（等有人交单再派，别提前开工）

- 自定义动效层「定性为脚本跨帧状态」这条要复核（`plugins/render-kit`，建议 Opus）
- 读片 `expectedCalls` 之外，读图预算上限是否要跟着 R2 长度一起提（`plugins/clone`，建议 Sonnet）
- `files:readText` 之外的其它 IPC 是否也缺路径围栏（`apps/desktop/src/main`，建议 Sonnet）