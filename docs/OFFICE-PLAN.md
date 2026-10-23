# AI 办公室方案（Office）

> 状态：方案，2026-10-23 定稿，未开工。清上下文后从这里接手。
> 一句话：把"工具箱"改成"老板 + AI 员工团队"。dsh 当引擎；任务、审批、计费和界面留在宿主；前端可以切换"精简版"和"像素版"两种场景。

## 0. 已定的决定

| # | 决定 | 备注 |
| --- | --- | --- |
| 1 | 产品形态是**办公室**：用户是老板，专家团是员工，派活 → 报价/审批 → 执行 → 汇报 → 成果 | 专家团（#20–#22）是员工的基础 |
| 2 | 引擎用 **DeepSeek Harness**，员工 ≈ dsh 会话 / 子代理；**DirectAdapter 保留**，作为轻量版兜底 | 见 [DSH.md](DSH.md) 的已知限制 |
| 3 | **任务层、审批、计费、界面在宿主**，不放进 dsh | dsh 是开发预览版：没有取消接口，重启后会话不恢复 |
| 4 | 前端两个场景共用一份状态：**精简版**（参考腾讯 Marvis，信息更丰富，面向成人）和**像素版**（小螃蟹风格） | 场景可以改布局，和 themes.css 换皮是两回事 |
| 5 | 像素版的员工**用同一个小生物身体，靠装饰区分**（帽子、眼镜、耳机、配色、手持道具） | 美术成本低，自建角色只需选装饰；形象必须原创，不能照搬 Anthropic 的 Clawd |
| 6 | **少儿模式只隐藏工具和员工**，扣费、审批逻辑**和标准版完全一样**；积分照样用卡密充值（课程赠送或家长购买） | 保留家长周报 |
| 7 | 每个能力都要同时支持**官方云端（扣积分）**和**自用 API（直连、不扣积分）** | 现在云端没有低成本的 API 途径；两条路都要做 |
| 8 | 风格和年龄分开：`officeScene: 'studio' \| 'pixel'` 和 `kidMode: boolean` 是两个独立设置；开少儿模式时默认切到像素版 | 成年人也能选像素版 |
| 9 | CLONE-PIPELINE.md（暂在仓库外）（爆款拆片 / 仿写）做成**新员工"爆款导演"**：能力放在插件（`plugins/analyze` 拆片取证、`plugins/clone` 结构卡 / 改写 / 批量），人设和读片方法放在专家定义里；导演出结构卡和新文案，交接给剪辑师出片 | 排在办公室 P1 之后；少儿模式默认隐藏 |

教训：Marvis 的公开评价是"动画有趣，执行令人失望"。**执行质量排在皮肤前面**，像素版排在核心跑通之后。

## 1. 总体架构

```
办公室前端（renderer）
  场景：StudioScene（React DOM） | PixelScene（Canvas，按需加载）
  共用：老板收件箱 / 审批卡 / 员工操作窗口 / 任务输入 / 简报
        ↑ OfficeState + 表演指令
packages/office（新增，纯逻辑，无 Node / DOM 依赖，可测、可 mock）
  reducer(AgentEvent | TaskEvent) → OfficeState
  choreographer(event) → Cue[]（谁、做什么动作、带什么道具）
        ↑
主进程
  TaskService：派活、拆解、状态、持久化（userData/office/tasks/*.json）、失败槽位重跑
  ApprovalGate：在工具执行入口拦截 requiresApproval → 推送收件箱 → 等批准
  CostRouter：按能力解析走 cloud 还是 own，给出报价
  AgentCore → DshAdapter（主力） / DirectAdapter（兜底、轻量版）
        ↑
dsh 子进程：经理会话 + 员工子代理；内置联网搜索；toolbox-bridge 挂我们的插件
```

## 2. 引擎层：dsh

### P0 摸底（1–2 天，先做，结果决定"员工 = 会话"还是"员工 = 进程"）

- [x] 把 `DSH_VERSION`（原为 `0.2.1-rc.2`）升到最新，重跑 `pnpm test:dsh`，记录协议变化 → 已升到 `0.2.1-rc.3`，SDK 协议零变化，测试通过（升级须先清锁文件里的 dsh 条目）
- [x] 一个 dsh 进程里能否**并行**跑多个会话，各会话能否有**不同工具子集**？子代理（`subagent.*`）事件长什么样？ → 能并行；插件里 `agent.ctx.tools.restrict` 可按会话限定工具；**员工 = 会话**（同进程），事件样例见 DSH.md
- [x] 内置 bash / 文件工具不经过本地桥：有没有权限钩子？没有的话继续禁用，只开放我们的插件和联网搜索 → 有 `tools/pre-execute` 钩子（实测能拦 bash），但 SDK 无审批通道；内置工具继续禁用，ApprovalGate 放 `DshBridge.invokeTool`
- [x] 联网搜索：直连 DeepSeek 时怎么开（Responses API / Anthropic 兼容接口的 web_search，具体支持哪个模型以官方文档为准）；云端中转（现在是非流式 `chat/completions`）要改哪里。**2026-11-01 北京时间起按次计费**，积分要算进去 → 用 Search / Fetch API（`/v1/tools/search`），改动清单见 DSH.md；**单价待在官方页确认**（沙箱打不开官方文档，第三方称 $0.75 / 1000 次）
- [x] 量安装体积，实现 `agent:installDsh` 按需下载（现在只是占位） → 解压后约 980 MB、下载约 200–225 MB；已实现（产物未上传 CDN，mac 产物未做）
- [x] 结论写回 [DSH.md](DSH.md)（「P0 摸底结论」一节）

### 员工映射

- 员工 = `{ expertId, sessionId, tools[], persona, decor }`。
- 经理（管家）收到老板的任务后拆解，派给员工（子代理或交接）。
- 员工的操作窗口就是这个会话的事件流。SDK 协议没有逐字输出，窗口里是一步一步更新，可以接受。

## 3. 宿主层

### 3.1 任务（TaskService）

```ts
interface Task {
  id: string; title: string; goal: string
  owner: string              // 负责员工 expertId
  status: 'draft' | 'quoted' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'canceled'
  steps: { id: string; expert: string; tool?: string; status: TaskStatus; output?: OutputRef[]; error?: string }[]
  quote?: Quote              // 开工前报价
  spent: Spend               // 实际花费（积分 + 自用 API 调用次数）
  outputs: OutputRef[]       // 指向素材库，不复制文件
  createdAt: number; updatedAt: number
}
```

- 持久化在宿主。dsh 崩溃或重启后，任务还在，能从失败步骤继续。
- 取消：SDK 没有 cancel，所以取消 = 结束该员工的会话或进程，并把任务标为 canceled。

### 3.2 审批（ApprovalGate）

- plugin-sdk 的工具定义里新增可选字段：`requiresApproval?: boolean | ((input) => boolean)`（会扣积分、会对外发送）、`estimate?: (input, route) => Quote`。
- 拦截点：dsh 走本地桥 `/tools/invoke`，Direct 走工具执行入口。两条路都调同一个 `ApprovalGate.check()`。
- 批准方式：单次批准；或者"这个任务内同类操作都批准"，用于批量出片。
- 少儿模式**不改**这套逻辑。

### 3.3 计费路由（CostRouter）——云端和自用 API 都要支持

现在各能力已有自己的切换开关，统一收口，不改各自的设置格式：

| 能力 | 现有设置 | 云端 | 自用 |
| --- | --- | --- | --- |
| 大模型 | `llmAssistant` / `llmProviders`（`llmTarget()`） | `cloud`，扣积分 | 自定义提供方直连 |
| 生图 / 视频 | `image.grsai.mode` | `cloud` | `own`（`grsai-direct.ts`） |
| 语音 | 剪辑语音设置 | `cloud` | `volc` / `openai` |
| 联网搜索 | 新增 | 云端中转（待做，见 §2） | DeepSeek Key 直连 |

```ts
type Route = 'cloud' | 'own'
interface Quote { items: { tool: string; route: Route; credits?: number; note?: string }[]; totalCredits: number }
```

- 走 `cloud` 的显示"约 X 积分"，走 `own` 的显示"自用 API，不扣积分"（可以附上调用次数）。两条路的审批流程完全相同。
- dsh 的模型请求：pi-ai → 本地桥。本地桥按 `llmTarget('assistant')` 决定转发到云端，还是用 `net.fetch` 直连用户的提供方。**现在只会转云端，要补上直连**。
- 现状：云端没有低成本的 API 途径。这是**服务端的独立工作项**（例如给云端接便宜的上游），不阻塞办公室开发；自用 API 这条路要先能完整跑通。

## 4. packages/office

```ts
interface OfficeState {
  employees: Record<string, { id: string; name: string; decor: Decor; status: 'idle' | 'working' | 'waiting' | 'handoff' | 'offline'; taskId?: string; activity?: string /* "生成海报 3/10" */ }>
  tasks: Record<string, Task>
  inbox: InboxItem[]          // 待审批 / 汇报 / 成果
  today: { credits: number; ownCalls: number; outputs: number }
}
type Cue =
  | { actor: string; do: 'idle' }
  | { actor: string; do: 'work'; prop: string }
  | { actor: string; do: 'handoff'; to: string }
  | { actor: string; do: 'needApproval'; inboxId: string }
  | { actor: string; do: 'deliver'; outputId: string }
```

- `AgentEvent` 新增 `employeeId` / `taskId`，主进程透传。
- 自带一个**假事件脚本**（`office/fixtures`），浏览器预览和 `lib/mock.ts` 都用它，两个场景都能离线演示。

## 5. 场景

### 5.1 精简版（StudioScene，成人）

- **左侧团队栏**：头像 + 实时状态；需要审批的员工头像上有提示点。
- **中间**：任务输入 → 经理拆成卡片（负责人、报价、进度）；可以在**对话视图和看板视图**之间切换。
- **右侧**：员工操作窗口（思考 / 工具调用 / 中间产物 / 日志）。
- **顶栏**：老板收件箱（带角标）和今日简报（积分、自用调用次数、产出数量）。
- 动画克制：呼吸、状态过渡；支持"减少动画"。

### 5.2 像素版（PixelScene，小螃蟹风格）

- **角色**：一个原创的像素小生物身体（几十像素见方），可以用代码按像素矩阵绘制，不依赖美术外包。员工靠装饰区分：帽子 / 眼镜 / 耳机 / 围巾 / 手持道具，加上身体配色。自建角色就是选装饰。
- **房间**（单屏或小地图）：老板室（收件箱，员工来敲门 = 待审批）、会议室（拆解、群聊）、工作区（每人一个工位）、展厅（成果上墙）、茶水间和小院（空闲时去）。
- **状态机**：闲逛（按路点走动、偶尔冒气泡）→ 接活回工位打字，头顶显示工具图标 → 交接时拿着文件走到对方工位 → 待审批时站在老板门口冒 `!` → 交付后成果出现在展厅。
- **技术**：先用原生 Canvas 2D + 简单网格寻路，能满足就不引入游戏引擎；房间多了再评估 Phaser。窗口不可见时暂停渲染。
- 点击小人 → 打开员工操作窗口（用和精简版相同的组件，换像素风样式）。

## 6. 少儿模式（`kidMode`）

- **只做隐藏**：隐藏获客、客服、对外发布这类工具和对应员工；可以另外提供少儿向的员工预设（故事、画画、学习、编程），本质上只是不同的提示词和装饰。
- **计费和审批不变**，积分由卡密充值（课程赠送或家长购买）。
- **家长周报**：本周做了什么、用了多少积分、产出了哪些成果。可以导出或分享。
- 内容安全按现有规则执行，上线前再单独评估要不要加严。

## 7. 简报与周报

- 今日简报（精简版顶栏 / 像素版"早会"）：昨天和今天的产出、花费、待办。
- 周报：按任务汇总，少儿模式下标题改成"家长周报"。数据来源都是 TaskService，不额外埋点。

## 8. 分期

| 期 | 内容 | 依赖 | 分支建议 |
| --- | --- | --- | --- |
| P0-a | dsh 摸底（§2），结论写回 DSH.md | — | `spike/dsh-latest` |
| P0-b | `demos/office/index.html`：单文件原型，两个场景可切换，用同一个假事件脚本驱动 | — | `docs/office-demo` |
| P1 | `packages/office` + TaskService + ApprovalGate + CostRouter（含本地桥直连自用模型）+ 精简版场景 | P0 | `feat/office-core`、`feat/office-studio` |
| P2 | 像素场景：小生物 + 装饰系统 + 5 个房间 + 状态机 | P1 | `feat/office-pixel` |
| P3 | 少儿模式 + 家长周报 | P1 | `feat/office-kid` |
| 独立 | 云端低成本 API 途径；云端中转联网搜索并计费 | — | 服务端 |
| 之后 | 员工"爆款导演"：`plugins/analyze`（L0+L1）→ `plugins/clone`（L2+L3，FFmpeg 出片，ASS 逐字字幕）→ 视需要再做 HTML 动画层；详见 CLONE-PIPELINE.md（暂在仓库外） | P1 | `feat/analyze`、`feat/clone` |

约定沿用仓库规则：新增 IPC 要同步 `lib/mock.ts`；进度 note 写具体数字；部署顺序是先服务端、后桌面端。

## 9. 风险与待定

- ~~dsh 并发会话和工具子集的能力（P0 定）。~~ 已定：员工 = 会话，见 DSH.md「P0 摸底结论」。
- 联网搜索 11 月起收费，云端中转的计价要定。
- 像素小生物的原创形象由谁来定稿。
- 现有五个工具页的去留：建议保留为"专业模式"入口，放在办公室之外。
