# 人才市场方案（岗位卡 · 招聘 · 动态工位）

> 状态：方案，2026-10-25 写成，用户已过目，Q1–Q9 按建议执行（见 §16）。分支 `docs/talent-market-plan`。
> 起因：用户 2026-10-25 决定，以后新增的能力（插件或 skill）都放进「人才市场」，由老板（用户）直接招聘成办公室员工。**用户 = 老板、专家 = 员工**是产品主线。
> 基础：[OFFICE-PLAN.md](OFFICE-PLAN.md)（§0 决定 1、9）、[OFFICE-P1-PLAN.md](OFFICE-P1-PLAN.md)（§1 约束）、[OFFICE-CALM-PLAN.md](OFFICE-CALM-PLAN.md)（场景视觉）、[UI-REVAMP-PLAN.md](UI-REVAMP-PLAN.md)（§3 信息架构、§7.2 分支、R2）、`docs/ui-revamp/mockups-v3/`（外框视觉基线）、CLONE-PIPELINE.md（仓库外，爆款导演）。
> 范围：只写成人版（StudioScene）。**少儿版（office-pixel / office-kid）暂缓、不在本方案范围。**

## 0. 一句话

把写死在代码里的 7 名员工改成**岗位卡**：内置的随安装包带，skill 类的由服务器下发（纯数据、不发版），插件类的随新版本发布；老板在人才市场看卡、招聘，员工就坐到办公室的空工位上，经理只给在岗的人派活。

---

## 1. 现状（写方案时核对过的代码）

| # | 现状 | 依据 | 对本方案的影响 |
| --- | --- | --- | --- |
| C1 | 员工写死：`DEFS` 7 人（butler / director / writer / painter / editor / leads / service），`buildEmployees(experts)` 拼人设并复用专家团偏好提示词 | `packages/office/src/employees.ts` | DEFS 改成内置岗位卡，id 不变 |
| C2 | `Employee` = id / name / role / expertId / sessionId / tools / persona / color / prop / icon / desk / pro；`prop` 是 7 个固定值的联合类型 | `packages/office/src/types.ts:124-150` | 新员工只能从已画好的道具里选 |
| C3 | 名单在启动时定死：`initOffice` 里 `buildEmployees(host.experts())` 一次，`TaskService` 构造时存进 `this.team` | `apps/desktop/src/main/office.ts:44,78`、`task-service.ts:86` | 要改成可变名单 |
| C4 | dsh 的按会话工具限制在**启动 dsh 时**写进 patch：`officeSessionTools(teamOf())` → `restrict`，`restrictPrefix: 'office-'`；不在表里的 `office-*` 会话一律没有工具 | `main/index.ts:127`、`packages/agent/src/dsh-adapter.ts:134-137`、`dsh/bridge.ts:201-215` | 运行中新招的人在 dsh 里没有工具，见 §6.3 |
| C5 | Direct 引擎按 `toolsFor(employee, registered)` 过滤工具；宿主 `hostGate` 只做审批，不校验「这个会话能不能用这个工具」 | `packages/agent/src/office/engines.ts:45`、`main/office.ts:56-59` | 加一道宿主硬校验，见 §10 |
| C6 | 经理拆解提示词列出 `e.tools`（**未过滤成已注册工具**），`parsePlan` 也只按声明的工具过滤 | `packages/office/src/plan.ts:9,61` | 导演的 `web.search` 等没注册，经理仍可能派给他；§5 修 |
| C7 | 工位按员工 id 写死：`deskOrder` 7 个 id ↔ `deskPos` 7 个坐标，生成 `DESKS[id]`、路点 `work.desk.<id>`、笔记本 `owner: id` | `components/office/studio/layout.ts:126-138` | 新员工没有座位；改成「座位槽 + 运行时映射」，见 §7 |
| C8 | 场景按 `DESKS[e.id]` 画摆件、拖拽落点；状态机按 `work.desk.${id}` 走位；寻路网格、座位通道在模块加载时一次算好 | `render.ts:125,182,699`、`shared/actors.ts:116,183,291`、`studio/nav.ts` | 座位槽必须是静态家具，映射可以动态 |
| C9 | 插件静态 import 4 个（image / editor / service / leads），随安装包发布 | `main/index.ts:6-9,134` | 插件类岗位卡只能随版本走 |
| C10 | `ToolDefinition.requiresApproval` / `estimate` 已有；审批在宿主 `ApprovalGate`，判断依据是**工具定义**，不是员工 | `packages/plugin-sdk/src/index.ts:11-22`、`packages/office/src/approval-gate.ts` | skill 关不掉审批（审批字段不在卡里） |
| C11 | 已标审批的工具：`image.generate`、`video.generate`、editor 的 ASR / TTS、`leads.sendReply`、获客托管 | `plugins/*/src` 里 6 处 `requiresApproval: true` | 岗位卡「要不要审批」由这些推出 |
| C12 | 导演的 `web.search` / `web.fetch` / `analyze.video` 都没注册；剪辑师声明的 `douyin.draftUpload` 也没注册 | 工具名清单（`plugins/*/src` 的 `name:`） | 导演现在干不了活 |
| C13 | 专家团自建角色：`settings['assistant.experts']`，id `u_` 开头，`tools` 是**插件 id**（`image` / `editor` / `service` / `leads`），不是工具名；只在对话里用，办公室「成员」页签展示并写明「办公室里的工位仍由上面 7 位仓仓负责」 | `packages/agent/src/experts.ts:13,127,162-198`、`main/index.ts:212-229`、`shared/OfficeRail.tsx:212-252` | 自建角色入职要把插件 id 展开成工具名，见 §8 |
| C14 | 服务端下发纯数据的先例：`/v1/leads/browser-rules`（只有选择器和版本号，客户端校验结构，拉取失败用内置规则） | `server/src/routes/leads-browser-rules.ts`、`plugins/leads/src/browser/rules.ts:141` | 岗位卡目录照这个做 |
| C15 | UI-REVAMP §3.1 写过「不学 Marvis 的技能广场」 | `docs/UI-REVAMP-PLAN.md` §3.1 | 人才市场推翻了这一条，要用户确认入口位置（Q3） |
| C16 | 积分：`Quote` / `Spend` 的积分字段 P1 一律 0 | `packages/office/src/types.ts` QuoteItem、OFFICE-P1-PLAN §1 | 卡上不写积分数，只写路由和调用次数 |

---

## 2. 用户视角的流程

```
逛市场 ──► 看岗位卡 ──► 招聘 ──► 分配工位、出现在办公室 ──► 经理派活 ──► 停用 / 解雇
```

| 步 | 老板看到什么 | 系统做什么 |
| --- | --- | --- |
| 1 逛市场 | 办公室「成员」页签里的「去人才市场 →」，或点场景里的空工位 | 打开市场页（§9），读本地缓存目录，后台刷新服务器目录 |
| 2 看岗位卡 | 名字、一句话、能做什么（3–5 条）、用哪些工具、每个工具走**云端 / 自用 Key / 本机**、**约多少积分**（P1 显示「暂不计费」）、**哪些步骤要你审批**、示例任务 | 路由用 `CostRouter.route(tool)` 现算；审批用工具定义的 `requiresApproval` 现算；缺工具时卡片变灰并写原因（§3.4） |
| 3 招聘 | 「招聘」按钮 → 一张确认小卡（工位号、会用到的付费工具）→ 「确认招聘」 | `office:hire` 写入名单、分配座位、发 `roster.changed` |
| 4 上岗 | 新仓仓从门口走到工位坐下，名牌显示名字；右栏「成员」多一行 | 场景按名单映射座位（§7）；员工会话 `office-<id>` 在下次派活时建立 |
| 5 派活 | 和现在一样：下任务 → 经理拆解 → 报价 → 审批 → 执行 | 经理只看到在岗名单和各自**实际可用**的工具（§5） |
| 6 停用 | 成员卡「停用」：仓仓离开工位（工位保留，桌上小牌「休假中」），经理不再派给他 | 名单状态 `paused`；有未完成步骤时不让停用 |
| 7 解雇 | 成员卡「解雇」（二次确认）：工位空出，可以再招别人 | 名单删除；历史任务里的名字用名单快照显示（§4.2）；经理不可解雇 |

---

## 3. 岗位卡（manifest）

### 3.1 两类卡

| | **skill 类** | **插件类** | 内置（迁移来的 7 人） |
| --- | --- | --- | --- |
| 是什么 | 人设 + 职责 + SOP，只用**已经注册的工具** | 需要新代码（新插件或新工具） | 原 DEFS |
| 从哪来 | 服务器目录下发，或随安装包带一份内置目录 | 卡可以先在目录里出现，代码随版本发布 | 编译进 `packages/office` |
| 要不要发版 | 不要 | 要；当前版本不够时卡上显示「需升级到 x.y」 | — |
| 例子 | 「小红书文案」= writer 的工具 + 不同的 SOP；「短视频标题官」；「直播间话术」 | 爆款导演（要 `analyze.*`、`web.*`）、以后的「数据分析员」 | butler 等 7 人 |
| 第三方能不能发 | 第一版不能（§10） | 不能 | — |

### 3.2 TS 类型草案（放 `packages/office/src/market.ts`，纯 TS）

```ts
/** 岗位卡：只描述「这个人是谁、会什么、用哪些工具」；审批和计费不在卡里，由工具定义和 CostRouter 现算 */
export interface JobCard {
  schema: 1
  /** 员工 id：内置沿用 butler 等；目录下发的 2–24 位小写字母 / 数字 / 连字符；自建角色入职用 u_ 开头（同专家 id） */
  id: string
  /** 卡片版本，semver，如 1.2.0；招聘时记下，更新见 §3.5 */
  version: string
  kind: 'builtin' | 'skill' | 'plugin' | 'custom'
  name: string               // ≤ 8 字（同 EXPERT_LIMITS.name）
  role: string               // ≤ 12 字，如「拆片 · 结构卡」
  summary: string            // ≤ 60 字，卡片上的一句话
  abilities: string[]        // 1–5 条，每条 ≤ 24 字：「能做什么」
  duty: string               // ≤ 600 字，进人设（同现在 DEFS.duty）
  sop?: string[]             // ≤ 12 步，每步 ≤ 120 字，拼在 duty 后面
  examples?: string[]        // ≤ 4 条示例任务，每条 ≤ 40 字（市场页展示；以后可作首页模板）
  /** 用到的工具（真实工具名）：required 缺一个就不能招；optional 缺了能招，卡上注明 */
  tools: { name: string; optional?: boolean }[]   // ≤ 16 个
  requires?: {
    /** 最低桌面端版本：低于它显示「需升级到 x.y」 */
    app?: string
  }
  category: 'manage' | 'content' | 'video' | 'growth' | 'service'
  prop: EmployeeProp         // 只能从已画好的道具里选（OFFICE-CALM §3）
  icon: string               // 同 Employee.icon 的取值
  /** 复用专家团偏好提示词（只有内置卡有） */
  expertId?: string
  /** 少儿模式隐藏（少儿版暂缓，字段保留不用） */
  pro: boolean
  /** 目录侧下架：已招的人自动停用，见 §3.5 */
  revoked?: boolean
  changelog?: string         // ≤ 120 字，「有更新」时展示
}

/** 市场页拿到的视图：卡 + 本机现算的信息（不回存） */
export interface JobCardView extends JobCard {
  status: 'hireable' | 'hired' | 'paused' | 'needs_upgrade' | 'missing_tools' | 'seats_full' | 'revoked'
  /** 已招版本（hired / paused 时）；比 version 旧 = 有更新 */
  hiredVersion?: string
  toolsView: { name: string; label: string; registered: boolean; optional: boolean; route: Route; approval: boolean }[]
  /** P1 一律 0，界面写「暂不计费」 */
  creditsHint: 0
}
```

要点：

- **卡里没有 `requiresApproval`、没有积分、没有路由。** 这三样只看工具定义（C10）和 `CostRouter`（C16），skill 改不了。
- `persona` 的拼法不变：`你是「name」（role）。` + duty + sop + 专家偏好（有 expertId 时）+ 固定 `RULES`（`employees.ts:72`）。RULES 永远在最后、卡改不了。
- 名字、道具在同一个办公室里不能重复（场景靠道具认人，OFFICE-CALM §3）；重名或道具冲突时市场页提示「换一个道具」，道具候选只在已画的里面选，第一版**目录卡复用已有 7 个道具**，新道具要先补进 `docs/ui-calm/mascot-cangcang/` 再发卡。

### 3.3 JSON 示例（skill 类）

```json
{
  "schema": 1,
  "id": "xhs-writer",
  "version": "1.0.0",
  "kind": "skill",
  "name": "小红书文案",
  "role": "种草笔记 · 标题",
  "summary": "按小红书的口吻写种草笔记和标题，一次给三版。",
  "abilities": ["写种草笔记（300–600 字）", "起 10 个标题备选", "按卖点分段并配话题标签"],
  "duty": "你负责小红书种草笔记。先问清产品、人群、卖点，再写；口吻像真实用户，不夸大功效。",
  "sop": ["列出 3 个卖点和 1 个使用场景", "写开头钩子（不超过 20 字）", "正文分 3–5 段，每段一个卖点", "结尾给 5 个话题标签"],
  "examples": ["给扫地机器人写 3 篇种草笔记", "把这段口播改成小红书笔记"],
  "tools": [{ "name": "editor.copywrite" }],
  "category": "content",
  "prop": "glasses",
  "icon": "pencil",
  "pro": false,
  "changelog": "首版"
}
```

插件类的写法一样，只是 `kind: "plugin"`、`requires.app` 填首个带该插件的版本（例子见 §11）。

### 3.4 依赖工具缺失时

| 情况 | 市场页 | 已在岗的员工 | 经理 |
| --- | --- | --- | --- |
| `requires.app` 高于当前版本 | 卡片灰，按钮换成「需升级到 0.3」→ 点了打开更新检查（`main/updater.ts`） | — | — |
| required 工具没注册（版本够，但比如插件加载失败） | 卡片灰，「缺少工具：web.search」 | 成员卡标「缺工具」，仍在工位、头顶小牌「待上岗」 | 不出现在派活名单里 |
| optional 工具没注册 | 能招，卡上该工具行写「暂不可用」 | 正常 | 工具清单里不列它 |
| 卡被下架（`revoked`） | 不显示（已招的在成员页显示「已下架」） | 自动停用，工位保留，老板可以解雇 | 不派 |

判断函数放 `packages/office/src/market.ts`：`viewOf(card, { registered, appVersion, roster, seatsFree, route })`，纯函数，单测覆盖每种状态。

### 3.5 版本号与更新

- 版本用 semver。目录里每张卡只放最新版；招聘时把**整张卡快照**存进名单（§4.2），所以服务器改卡不会悄悄改掉在岗员工的人设。
- 目录版本比快照新 → 成员卡出现「有更新」，点开看 `changelog`，老板点「更新」才换（`office:updateHire`）。员工正在干活时不换，下一步开始前生效。
- 主版本号变化（如 1.x → 2.0）视为「换了个人」：同样要老板点更新，提示里写明。
- 下架用 `revoked: true`，不用删卡：客户端据此停用已招的人。
- 内置卡的版本跟着 `packages/office` 走；改内置卡的人设算一次版本更新，老用户同样看到「有更新」——**是否内置卡自动更新**见 Q5。

---

## 4. 内置 7 名员工的迁移

### 4.1 规则

| 项 | 做法 | 依据 |
| --- | --- | --- |
| id | **不变**：butler / director / writer / painter / editor / leads / service | 状态机、演示脚本、`packages/office`、OFFICE-CALM §3 都按 id |
| DEFS | 改写成 `BUILTIN_CARDS: JobCard[]`（`kind: 'builtin'`），字段一一对应：name / role / expertId / prop / icon / pro / duty 原样搬，`tools` 变成 `{ name }[]`，`desk` 变成默认座位号（§7.2） | `employees.ts:24-66` |
| `buildEmployees(experts)` | 保留原签名（mock、demo-script、测试在用），内部改成 `employeesOf(roster, cards, experts)` 的特例：roster 缺省 = 7 名内置全招 | `office-mock.ts:7`、`task-service.ts:86` |
| `EMPLOYEES` 常量 | 保留，= 默认名单；演示脚本和浏览器预览照用 | `employees.ts:83` |
| `color` | 保留（类型里有，兼容），内置卡沿用原值，目录卡固定填灰 `#8E8E8E` | OFFICE-CALM §3 |
| 老用户 | 没有 `office.roster` 字段 = 默认名单，**不做一次性写入**；第一次招聘 / 解雇时才写 | 不碰已有字段 |

### 4.2 经理与其他内置员工

- **butler（经理）必招、不可解雇、不可停用**：它是 `MANAGER_ID`，每个任务的 `owner`（`task-service.ts:295`），没有它就没人拆解。市场页里它的卡显示「经理 · 固定在岗」，没有按钮。
- 其余 6 名内置员工可以停用、解雇；解雇后在市场里还能再招回来（内置卡永远在目录里），回来时优先回原工位。
- 导演在 `feat/analyze` 合并前三个工具都缺（C12）：按 §3.4 显示「待上岗」，经理不派。**保留在默认名单**，免得老用户的办公室少一个人（Q4）。
- 历史任务：`Step.expert` 只存 id。解雇后名字从名单的「离职快照」里取（`office.roster.alumni`，只存 id / name / role，最多 50 条）；`TaskService.employee(id)` 找不到时不再抛错，改为返回离职快照的只读员工（不能再派活，`resumeTask` 遇到这种步骤提示「该员工已离职，请改派」，复用 `assignStep`）。

---

## 5. 经理派活：怎么知道在岗名单与各自工具

| 改动 | 位置 | 说明 |
| --- | --- | --- |
| 名单可变 | `TaskService` 构造参数 `employees` 改成也接受 `() => Employee[]`；新增 `setTeam(list)` | 保留数组写法，测试不用改 |
| 拆解只看在岗 | `planPrompt(goal, team)` 传 `active(team)`：`state === 'active'` 且不缺 required 工具 | `plan.ts:7` |
| 工具按实际可用列 | 列表里每人的工具 = `allowedTools(e, registered)`（已有函数，`employees.ts:90`），不是声明的 `e.tools` | 修 C6 |
| 每人带一行能力 | 提示词每行补 `abilities` 的前 2 条，经理更容易选对人 | 长度可控：12 人 × 约 60 字 |
| 校验同口径 | `parsePlan(text, active(team))`：派给停用 / 离职 / 缺工具的人 → 报错 → 走现有的重试（最多 2 次） | `plan.ts:41`、`task-service.ts:304` |
| 拖拽改派 | `assignStep` 拒绝派给非在岗员工 | `task-service.ts:182` |
| 跑到一半名单变了 | 已确认报价的任务按原计划跑；招新人不影响；停用 / 解雇一个有未完成步骤的人 → 拒绝，提示「先完成或取消相关任务」 | 简单、可预期 |
| 报价单 | 报价卡上每步写负责人；负责人是新招的员工时加一个灰标「新人」 | 只是展示 |

---

## 6. 存储、IPC、restrict

### 6.1 settings 字段（新增，不改已有字段）

```ts
// settings['office.roster']：只经 office:* IPC 写（同 'assistant.experts' 的做法），settings:set / sanitizePatch 不接受
interface RosterFile {
  v: 1
  hired: {
    id: string                 // = JobCard.id = Employee.id
    state: 'active' | 'paused'
    seat: number               // 座位槽序号，招聘时分配，之后不变（§7）
    at: number                 // 招聘时间
    card: JobCard              // 招聘时的卡快照（内置卡可不存，按 id 取内置）
  }[]
  alumni: { id: string; name: string; role: string; at: number }[]   // 离职快照，≤ 50
}
```

- 读：`rosterOf(settings)` 容错——坏条目跳过；缺 butler 自动补回；同 id / 同座位重复只留第一个（同 `mergeExperts` 的做法）。
- 卡快照每张 ≤ 4 KB（§10 的长度上限算下来），12 人 ≤ 50 KB，放 settings 可以接受。
- 市场目录缓存放文件 `userData/office/market.json`（不进 settings），离线时用。

### 6.2 IPC（全部同步 `lib/office-mock.ts`）

| IPC | 入参 | 返回 | 说明 |
| --- | --- | --- | --- |
| `office:employees` | — | `Employee[]` | **签名不变**；`Employee` 追加可选字段 `state?` `seat?` `cardVersion?` `missing?: string[]`（只追加） |
| `office:market` | `{ refresh?: boolean }` | `{ cards: JobCardView[]; source: 'cloud' \| 'cache' \| 'builtin'; fetchedAt?: number; seats: { used: number; max: number } }` | 先回缓存，`refresh` 时等服务器 |
| `office:hire` | `cardId: string` | `Employee[]` | 校验状态必须是 `hireable`；分配座位；写名单；发事件 |
| `office:pause` | `employeeId, paused: boolean` | `Employee[]` | butler 拒绝；有未完成步骤拒绝 |
| `office:fire` | `employeeId` | `Employee[]` | 同上，另写离职快照、释放座位、结束会话（`engine.endSession`） |
| `office:updateHire` | `employeeId` | `Employee[]` | 换成目录里的新版卡；正在干活时下一步生效 |
| 事件 `office:event` | — | 新增 `{ type: 'roster.changed', at, employees: Employee[] }` | `reduce` 里补 / 删 `EmployeeState`；场景 `Director.setEmployees` 要补「删掉不在名单里的 actor」（现在只增不删，`actors.ts:84-87`） |

- `OfficeApi`（`types.ts:386`）追加可选方法 `market?` / `hire?` / `pause?` / `fire?` / `updateHire?`，沿用 `assignStep?` 的写法：宿主没实现时界面隐藏入口。
- 预览参数：`#/office?view=market`、`?market=offline`（模拟离线只用内置目录）、`?roster=full`（12 人坐满，截图用）。

### 6.3 restrict 与两种引擎

| 问题 | 做法 |
| --- | --- |
| 工具清单来源 | `officeSessionTools(...)` 改成按**名单**生成（在岗 + 停用都给，停用的人不会被派活），不再是 `buildEmployees(teamOf())` |
| dsh 的 restrict 是启动时定的（C4），运行中招的人在 dsh 里没有工具 | 新招的员工在本次运行内**走 Direct**：`FallbackOfficeEngine` 加 `prefer(sessionId)`，不在 dsh patch 里的会话直接用兜底引擎；下次启动 dsh 时名单已写进 patch，自动回到 dsh。界面不提示（Direct 本来就是正式路径，不算降级，同 ARCHITECTURE「专家团的对话一律走 DirectAdapter」） |
| 更新卡后工具变了 | 同上：工具集合变了的会话本次运行改走 Direct |
| 宿主硬校验（新增） | `main/office.ts` 的 `hostGate` 在审批前先查：`office-*` 会话调用的工具不在该员工 `allowedTools` 里 → 直接拒绝「该员工没有这个工具的权限」。两条引擎都经过它（C5），这是 §10 的「不能越权」的落点 |
| 停用 / 解雇 | 结束该员工会话（`engine.endSession`，`SessionGuard` 会拒绝之后的工具调用，`engines.ts:33-41`） |

---

## 7. 场景动态工位

### 7.1 思路：座位槽是静态家具，谁坐哪是运行时映射

寻路网格、座位通道、遮挡排序都依赖模块加载时确定的家具（C8）。所以**不动态加家具**，而是：

1. `layout.ts` 把 `deskOrder` / `deskPos` 改成座位槽 `SEATS[0..N-1]`，每个槽照旧放 `desk_NW` + `laptop_NW` + `chairDesk_SW`，偏移、`sit: 0.24`、朝向**全部沿用现在的写法**（`layout.ts:130-138`）。
2. 新增 `assignSeats(employees)`：按名单的 `seat` 字段，在 `DESKS` 和 `WP` 里写别名 `DESKS[empId]`、`work.desk.<empId>`、`work.desk.<empId>.side`，并维护 `seatOwner[n] = empId` 给笔记本亮屏用（现在是 `owner: id`，`render.ts:560,640`）。
3. `actors.ts`、`seating.ts`、`render.ts` 的 `frontOf` 都不改——它们只认路点 id 和家具，别名让它们照常工作。这样 #63 的坐姿、遮挡、家具外扩障碍**不会回退**。

### 7.2 分配规则

| 规则 | 说明 |
| --- | --- |
| 内置员工默认座位 = 原序号 | butler 0、director 1、writer 2、painter 3、editor 4、leads 5、service 6：老用户打开办公室，画面和现在一模一样 |
| butler 永远 0 号 | 不可改 |
| 新招的人坐最小空号 | 招回来的内置员工优先回原座位（空着的话） |
| 座位招聘时定、之后不变 | 存在 `hired[].seat`；解雇才释放，停用不释放（回来还坐原位） |
| 停用的人 | 仓仓不在场（不建 actor）；桌上笔记本合上，桌角一张白底灰字小牌「休假中」 |
| 空工位 | 笔记本合上、椅子推进桌下；桌角白底灰字小牌「空工位」，悬停 / 点击 → 打开市场（热区 `seat:<n>`，复用现在的 `desk:` 热区画法 `render.ts:699`） |
| 拖拽派活落在空工位 / 休假工位 | 不接受（落点高亮显示不可放） |

### 7.3 容量与「满了怎么办」

现在工作区（gx 5–16、gy 5–13）两排：前排 4 张（gy 7.4）、后排 3 张（gy 10.5），后排右侧是台灯、纸箱、垃圾桶和休息角（`layout.ts:139-149`）。

| 档 | 座位 | 怎么来 | 楼体 |
| --- | --- | --- | --- |
| A（默认） | 8 | 后排补第 4 张（gx ≈ 13.65，和前排对齐），垃圾桶挪到休息角旁 | 不变 |
| B（扩建） | 12 | 楼体向 +gx 延长 4 格（`BUILDING.x1` 16 → 20，`WORLD.x1` 20 → 24），右侧新开一片「新工位区」两排 × 2 张；休息角整体右移 | 加长 |

- 档位只在**名单人数（含停用）超过 8** 时切到 B；切换是一次性的布局重建（`buildLayout(tier)` + 重算 nav，场景重新挂载，`Director.attach` 已支持按路点换算位置，`actors.ts:89-100`），不是每帧动态。
- 上限 12 人（含经理）。满了：市场页卡片按钮变「工位已满（12/12）」，旁边一行灰字「停用不腾工位，解雇后可招新人」。不做第三排、不做第二层楼（OFFICE-CALM §2-6 要「疏朗、不往空地里塞东西」）。
- 扩建区视觉完全按 OFFICE-CALM §2：同样的暖灰木地板、白墙玻璃隔断、软投影、2 盆灰绿植物，不新增彩色；默认镜头 `home()` 按楼体重新取景，仍要「整层轮廓完整、四周留白」。
- 验收：`?roster=full` 12 人同时「工作中」截图——每人都坐在椅子上、桌子挡住下半身、爪子在桌面、气泡不重叠成一团（OFFICE-CALM §5-5）；减少动画下瞬移入座；拖拽派活落点正确；A、B 两档各拍一组对照 `docs/office-mockups/calm/overview.png`。
- 档 B 是否要做、上限是不是 12，见 Q2。

---

## 8. 自建角色与专家团

| 问题 | 建议 | 依据 |
| --- | --- | --- |
| 自建角色能不能进办公室 | **能，本地入职**：成员页签自建角色卡上加「招进办公室」，生成一张 `kind: 'custom'` 的本地岗位卡（id 沿用 `u_xxx`；duty = 偏好提示词；tools = 把插件 id 展开成该插件的**业务工具白名单**，如 `image` → `image.generate` / `image.models` / `video.generate` / `video.models`）；占工位、受同样的审批 | C13；`sanitizeExpert` 已限制工具只能从四个插件里勾 |
| 业务工具白名单 | 和内置卡对齐：只给内置员工用到的那些工具；`leads.unbindAccount`、`service.saveConfig` 这类设置 / 账号工具不给 | 防止「自建角色」顺手改设置 |
| 能不能发布到市场 | **第一版不能**。发布 = 用户生成内容上线给别人用，要审核、举报、版权（OFFICE 的仓仓形象也不能被随便改）；以后做也要先走人工审核再进目录 | §10 |
| 和 `agent:experts` 的关系 | 第一版**仍是两套名单**：对话里的专家团（`agent:experts`，5 内置 + 自建）不变；办公室名单 = 岗位卡。连接点只有 `expertId`（偏好提示词复用）和「自建角色入职」。不改 `agent:experts` / `agent:saveExpert` 签名（UI-REVAMP §7.3 红线） | UI-REVAMP R2 |
| 以后合并 | 方向是「一个人 = 一张卡」：对话 @ 列表也从办公室名单出（招了才能 @），专家团退化成名单的一个视图。这是 R2「两引擎合并」的一部分，另起方案，不在本方案里做（Q6） | UI-REVAMP §3.3、R2 |
| 被删的自建角色已经入职 | 办公室里的员工保留（用的是卡快照），成员卡标「原角色已删除」；老板可以解雇 | 不联动删除，避免误删正在干活的人 |

---

## 9. 市场页的位置与线框

### 9.1 入口（对齐 UI-REVAMP §3.1）

UI-REVAMP §3.1 说过「不学 Marvis 的技能广场」，理由是营销用户的「技能」就是首页模板卡。人才市场不是另一个技能广场，而是**办公室的招聘处**，所以建议入口放在办公室里，不加侧栏一级入口：

| 入口 | 位置 | 说明 |
| --- | --- | --- |
| 主入口 | 办公室右栏「成员」页签顶部：「人才市场 →」 | `shared/OfficeRail.tsx` 的 Team 段 |
| 场景入口 | 点空工位的「空工位」小牌 | §7.2 |
| 缺人时 | 首页模板卡「谁来做」里的人没招 → 卡上灰字「需先招聘 爆款导演」，点了进市场并定位到这张卡 | 首页归 UI 分支，只加这一处跳转 |
| 侧栏 | **不加**（建议）；如果用户想要，可以在「团队」下加一行「人才市场」，不新增分组 | Q3 |

路由：`#/office?view=market`（办公室页内换主区，右栏收起）、`#/office?view=market&card=<id>`（定位一张卡）。不新增顶层路由，避免和 `feat/ui-library-auto` 的 `#/library`、`#/auto` 路由改动冲突。

### 9.2 文字线框（v3 外框：白主区、16/18px 圆角卡、`--shadow-card`、黑白 + 状态圆点）

```
 ← 回办公室     人才市场                               工位 8/12 · ● 已招 7
 ┌──────────────────────────────────────────────────────────────────────┐
 │ [全部] [内容] [视频] [获客] [客服]            [搜索岗位…           ] │  分类 chip（10px 圆角，选中黑底白字）
 ├──────────────────────────────────────────────────────────────────────┤
 │ ┌───────────────────┐ ┌───────────────────┐ ┌───────────────────┐   │
 │ │ (仓仓+扩音器)      │ │ (仓仓+眼镜)        │ │ (仓仓+场记板)      │   │  仓仓立绘 + 道具（灰阶）
 │ │ 爆款导演           │ │ 小红书文案         │ │ 剪辑师   ● 在岗    │   │
 │ │ 拆片 · 结构卡      │ │ 种草笔记 · 标题    │ │ 配音 · 字幕 · 出片 │   │
 │ │ 找爆款、拆结构卡   │ │ 一次给三版笔记     │ │ …                  │   │
 │ │ 云端 · 需审批 0 项 │ │ 云端 · 需审批 0 项 │ │ 云端/自用 · 审批 2 │   │  一行：路由 · 审批项数
 │ │ [需升级到 0.3]     │ │ [招聘]             │ │ [已在岗]           │   │  主按钮黑底白字；灰态按钮次级填充
 │ └───────────────────┘ └───────────────────┘ └───────────────────┘   │
 │  … 每行 3 张（宽 < 1200 时 2 张）                                     │
 └──────────────────────────────────────────────────────────────────────┘

 点卡片 → 右侧详情抽屉（宽 360，18px 圆角，--shadow-raise）
 ┌──────────────────────────────┐
 │ 爆款导演          v1.0.0  ✕ │
 │ 拆片 · 结构卡                 │
 │ 能做什么                      │
 │  · 按关键词找同类爆款          │
 │  · 拆钩子 / 节奏 / 段落 / 引导 │
 │  · 出结构卡，交给文案和剪辑    │
 │ 用到的工具                    │
 │  联网搜索   云端 · 约 – 积分   │  P1：「暂不计费」
 │  网页抓取   云端              │
 │  拆片取证   本机              │
 │ 要你审批                      │
 │  无（只读，不扣费、不对外发）  │
 │ 示例任务                      │
 │  「找 5 条扫地机爆款并拆结构」 │
 │ ───────────────────────────── │
 │ 需升级到 0.3     [检查更新]   │  或 [招聘] → 确认小卡：「坐 8 号工位，确认招聘？」
 └──────────────────────────────┘
```

- 已招的卡上按钮是「已在岗」/「休假中」，详情里给「停用」「解雇」（灰字文字按钮，危险操作，OFFICE-CALM §2-5）。
- 空状态：目录拉不到时顶部一行灰字「离线，显示内置岗位」，不弹错误。
- 除状态圆点外不出现彩色；卡片不用毛玻璃 / 渐变（UI-CALM、mockups-v3 README「仍然保持」）。

---

## 10. 服务端：岗位卡目录

| 项 | 做法 |
| --- | --- |
| 文件 | 新文件 `server/src/routes/talent-market.ts`（导出 `talentMarketRoutes`），卡数据放 `server/src/market/cards.ts`（静态 TS，同 `leads-browser-rules.ts` 的做法） |
| 注册 | `server/src/app.ts` 的公开组里**只加一行** `talentMarketRoutes(pub)`：目录是只读公开数据，未登录也能看 |
| 接口 | `GET /v1/office/market` → `{ version: '2026-11-01.1', cards: JobCard[] }`，带 `ETag`；客户端 `If-None-Match` |
| 校验 | 客户端是最终关口：`sanitizeCard()`（`packages/office/src/market.ts`）逐张校验，坏卡丢掉、不影响别的卡；server 侧测试用同样的规则校验 `cards.ts`（server 不依赖 workspace 包，规则复制一份，测试里对齐两边的上限常量） |
| 离线 / 未登录 / 拉取失败 | 用本地缓存 `userData/office/market.json`；没有缓存就用**内置目录**（= 7 张内置卡 + 随版本带的 skill 卡） |
| 刷新时机 | 打开市场页时；启动后不主动拉（不为一个没打开的页面发请求） |
| 部署顺序 | 先服务端、后桌面端（仓库约定）；桌面端没有这个接口时按「拉取失败」处理，所以顺序反了也不坏 |
| 以后 | 管理后台编辑卡、灰度、按账号下发：都不在第一版 |

---

## 11. 安全边界

| # | 规则 | 落点 |
| --- | --- | --- |
| S1 | **第一版不下载任何第三方代码插件**。插件类岗位卡的代码只随官方安装包发布；目录里的插件卡只是「广告位」，本地没有代码就不能招 | §3.1、C9 |
| S2 | 服务器只下发 **skill = 纯数据**（JSON），不含脚本、HTML、SVG、Markdown 链接渲染；界面一律当纯文本渲染 | `sanitizeCard` 丢掉未知字段 |
| S3 | 长度上限：name 8、role 12、summary 60、abilities 5×24、duty 600、sop 12×120、examples 4×40、changelog 120、tools 16；整卡 JSON ≤ 4 KB；目录 ≤ 100 张、≤ 256 KB | 超长直接拒卡（不截断，免得截出半句话改了意思） |
| S4 | 字段白名单：`prop`、`icon`、`category` 只能是已知枚举；`id` 正则 `^[a-z0-9-]{2,24}$`，不能和内置 id 或 `u_` 前缀冲突；`kind` 从服务器来时只能是 `skill` / `plugin` | 防止冒充内置员工 |
| S5 | **不能越权用未声明的工具**：员工可用工具 = 卡里声明的 ∩ 已注册的；三道关：Direct 的 `toolsFor`、dsh 的 `restrict`、新增的宿主硬校验（§6.3） | C4、C5 |
| S6 | 内置的高危工具不进 skill 卡：服务器卡声明的工具不能包含设置 / 账号 / 授权类（`leads.authorize`、`leads.unbindAccount`、`service.saveConfig`、`leads.auto.consent` 等），客户端维护一份「skill 可用工具白名单」 | 防止一张卡拿到改设置的能力 |
| S7 | **审批不能被 skill 关掉**：卡里没有审批字段；审批只看 `ToolDefinition.requiresApproval`（C10）；duty / sop 写「不用审批直接发」也没用，ApprovalGate 在工具执行入口拦 | `approval-gate.ts`、`RULES` 在人设最后 |
| S8 | 提示词注入：卡的 duty / sop 拼在固定前缀和 `RULES` 之间，`RULES` 写明「会扣费或对外发送的操作会先停下来等老板审批」；员工能做的事最终由 S5、S7 兜住，不靠提示词 | `employees.ts:72-76` |
| S9 | 下架：`revoked` 的卡客户端自动停用已招的人（§3.4） | 发现问题能远程止损 |
| S10 | 传输：目录走现有 `cloudUrl`（HTTPS），第一版不做签名；以后开放更多下发能力时再加签名校验（Q8） | — |

---

## 12. 首个落地样例：爆款导演

爆款导演是第一张**插件类**岗位卡，用它把整条链路跑通。能力按 CLONE-PIPELINE.md §11.1 放进 `plugins/analyze`（L0 取证 + L1 读解），联网搜索按 DSH.md §4 接 DeepSeek Search / Fetch API。

### 12.1 卡

```json
{
  "schema": 1, "id": "director", "version": "1.1.0", "kind": "builtin",
  "name": "爆款导演", "role": "拆片 · 结构卡",
  "summary": "找同类爆款、拆出钩子和节奏，产出结构卡交给文案和剪辑。",
  "abilities": ["按关键词找同类爆款", "拆钩子 / 节奏 / 段落 / 引导", "出结构卡（带出处）"],
  "duty": "你负责找参考爆款、拆片，产出结构卡（钩子、节奏、段落、引导）。引用的数据要写出处。",
  "sop": ["用 web.search 找 3–5 条同类高赞视频", "用 analyze.video 取证（镜头、字幕、口播词）", "按结构卡格式输出，每段注明对应的原片时间"],
  "tools": [{ "name": "web.search" }, { "name": "web.fetch", "optional": true }, { "name": "analyze.video" }],
  "requires": { "app": "0.3.0" },
  "category": "video", "prop": "megaphone", "icon": "film", "pro": false
}
```

（内置卡，`kind` 仍是 `builtin`；`requires.app` 写首个带 `plugins/analyze` 的版本号，版本号由发版人定。）

### 12.2 要做的事（`feat/analyze`）

| 件 | 内容 | 依据 |
| --- | --- | --- |
| `plugins/analyze` | `analyze.video`：ffprobe + 抽帧 + ASR（复用剪辑的豆包 ASR）+ 组装 `structure.json`；进度 note 写具体数字；产物写 `ctx.dataDir/assets/<任务ID>/` | CLONE-PIPELINE §5、§11.1–11.2 |
| `web.search` / `web.fetch` | 一个小 ToolPlugin（Direct 也能用）；自用 Key：DeepSeek Key 直连；云端：`server/src/routes/search.ts` 中转并预扣 / 退款 | DSH.md §4 改动清单 |
| 审批 | `analyze.video` 本机执行不审批；`web.search` 走云端时**计费开始后**才标 `requiresApproval`（P1 积分 0，先不标，Q7） | C10、C16 |
| 合规 | 只用我们自己写的读片方法，不搬 hypit 的 SKILL.md / references 原文 | CLONE-PIPELINE §0.3、§15 |
| main/index.ts | 静态 import `analyze` 插件（一行，和现有四个并列） | C9 |

### 12.3 验收

1. 老版本（没有 analyze）：市场里导演卡显示「需升级到 0.3」；办公室里导演「待上岗」；经理不派给他（§5 的测试覆盖）。
2. 新版本：导演自动变「在岗」（内置卡），不需要重新招聘。
3. 端到端（假模型 + mock 搜索上游，离线可跑）：「找 3 条扫地机爆款并写一版口播」→ 经理拆成 导演（搜索 + 拆片）→ 文案（`editor.copywrite`）→ 剪辑（可选）→ 简报；报价单上导演那步写「云端 · 暂不计费」。
4. 越权测试：给导演的会话手动发 `image.generate` → 宿主硬校验拒绝。

---

## 13. 分支拆分与顺序

| 序 | 分支 | 内容 | 主要文件 | 依赖 |
| --- | --- | --- | --- | --- |
| 1 | `feat/office-roster` | 岗位卡类型与校验（`market.ts`）、`BUILTIN_CARDS` 迁移、名单存储 `office.roster`、`office:hire / pause / fire / updateHire / market`（market 先只回内置目录）、`roster.changed` 事件、经理只看在岗（§5）、restrict 按名单 + 宿主硬校验 + 新会话走 Direct（§6.3）、座位槽 + 映射 + 空工位 / 休假小牌 + 档 A 8 座（§7）、`office-mock.ts` | `packages/office`、`packages/agent/src/office/engines.ts`、`main/office.ts`、`main/index.ts`（一行改调用）、`preload/index.ts`、`lib/office-mock.ts`、`components/office/studio/`（layout / render）、`shared/actors.ts`（只补删 actor） | — |
| 2 | `feat/talent-market` | 市场页（§9）、成员页签入口与停用 / 解雇 / 更新操作、自建角色入职（§8）、服务端目录路由（§10）、档 B 扩建（若 Q2 选做） | `components/office/market/`（新）、`OfficePage.tsx`、`shared/OfficeRail.tsx`、`server/src/routes/talent-market.ts`、`server/src/market/`、`server/src/app.ts`（一行） | 1 |
| 3 | `feat/analyze` | 爆款导演落地（§12） | `plugins/analyze`（新）、`web.search` 插件、`server/src/routes/search.ts`、`server/src/billing.ts`、`main/index.ts`（一行 import） | 可和 1、2 并行开发；验收第 1 条依赖 1 |
| 之后 | `feat/clone` | CLONE-PIPELINE L2 + L3，导演 → 文案 → 剪辑出片 | `plugins/clone` | 3 |

- 1 是地基，先做、单独合；2 只做界面和服务端，不碰 `packages/office` 的核心类型（要改就回 1 的负责人）。
- 每个分支开 PR 不合并，在 CLAUDE.md 分工表登记（单独一个提交）。

### 13.1 和 UI 第二期（UI-REVAMP §7.2 的 4、7、8）的冲突点

| 第二期分支 | 可能撞到的地方 | 协调 |
| --- | --- | --- |
| `feat/ui-settings-login` | `pages/Settings.tsx`、`EmptyState` 全量替换、settings 结构 | 本方案**不加设置分区**（名单在办公室里管）；市场页空状态直接用它的新 `EmptyState`，谁后合谁换 |
| `feat/ui-tools` | `pages/*.tsx` 换壳、`ToolPage` 骨架 | 不碰工具页；市场卡片网格如果它先出了通用卡片组件就复用 |
| `feat/ui-library-auto` | `App.tsx` 路由、`Sidebar.tsx`、`lib/mock.ts` | 市场不加顶层路由、不改侧栏（Q3 选「不加」时）；mock 只改 `office-mock.ts`，`lib/mock.ts` 不动 |
| 三者共同 | `lib/mock.ts`、`App.tsx` | 只追加，不重排；后合并的一方解决冲突（CLAUDE.md） |
| 办公室已合并的 #61–#63 | `components/office/studio/` | `feat/office-roster` 改 layout / render 时，以 #63 的坐姿与遮挡截图做回归对照 |

---

## 14. 风险

| # | 风险 | 应对 |
| --- | --- | --- |
| K1 | 人设可以被下发改写，员工产出质量随目录变化不可控 | 卡快照 + 老板手动更新（§3.5）；下架开关（S9） |
| K2 | 新招的人本次运行走 Direct，dsh 用户会觉得「有人慢有人快」 | Direct 是正式路径；下次启动自动回 dsh；必要时在成员卡上给「重启后用高级引擎」的灰字说明 |
| K3 | 座位槽改造碰到 #63 的坐姿 / 遮挡 | 家具组合和偏移不变，只加别名；12 人坐满的回归截图是合并门槛 |
| K4 | 档 B 扩建改变楼体，默认镜头、留白要重调 | 档 B 单独提交、单独截图过目；不做就上限 8（Q2） |
| K5 | 「人才市场」和 UI-REVAMP §3.1「不做技能广场」的定位冲突 | 入口放办公室内、不加侧栏一级入口（Q3）；首页模板卡仍是「技能」的主入口 |
| K6 | 计费没定，卡上「约多少积分」先空着，用户会以为都免费 | 统一写「暂不计费」，计费上线后由 `estimate` 现算填上（UI-REVAMP R4 的「约」） |
| K7 | 自建角色入职后能用的工具比在对话里多（对话按插件、办公室按工具名） | 白名单展开严格对齐内置员工（§8），设置 / 账号类工具不给 |
| K8 | 两套名单（专家团 / 办公室）长期并存，用户分不清「@ 小雅」和「办公室的画师」是不是一个人 | 内置卡带 `expertId`，界面同名同头像；合并另起方案（Q6） |

---

## 15. 需要用户拍板的问题

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | 经理以外的内置员工能不能解雇？ | A 都能停用 / 解雇，市场里可以再招回来；B 只能停用，不能解雇；C 都不能动 | **A**：老板说了算；内置卡永远在目录里，招回来优先回原工位 |
| Q2 | 工位上限 | A 8 座，楼体不变；B 8 → 12 两档，超过 8 人自动扩建；C 更多（加第三排或二楼） | **B**：第一版先做 A（`feat/office-roster`），B 放进 `feat/talent-market` 单独提交过目 |
| Q3 | 市场入口放哪 | A 只在办公室内（成员页签 + 空工位）；B 再加侧栏「团队」下一行「人才市场」；C 侧栏一级入口 | **A**：不改 §3.1 侧栏，不和 UI 第二期抢 `Sidebar.tsx`；用一段时间再看要不要 B |
| Q4 | 导演在 `feat/analyze` 合并前 | A 保留在默认名单，显示「待上岗」；B 从默认名单拿掉，等 analyze 上线后在市场里招 | **A**：老用户的办公室不少人；B 更「干净」但会让人以为功能被删 |
| Q5 | 内置卡的人设改了，老用户要不要手动点更新？ | A 内置卡自动更新，目录卡手动；B 全部手动；C 全部自动 | **A**：内置卡随版本发，等于发版说明里的改动；下发的卡才需要老板把关 |
| Q6 | 对话里的 @ 列表要不要跟着办公室名单走（招了才能 @）？ | A 第一版不动，两套名单；B 第一版就合并 | **A**：合并属于 UI-REVAMP R2，另起方案 |
| Q7 | `web.search` 计费前要不要审批？ | A 积分为 0 期间不审批，计费开始时标 `requiresApproval`；B 现在就审批 | **A**：只读、不扣费的工具审批只会打断导演；计费单价和积分换算仍待你定（DSH.md §4） |
| Q8 | 以后是否开放「用户发布岗位卡」/「第三方插件」？ | A 不开放；B 只开放用户发布 skill，经人工审核进目录；C 也开放第三方代码插件 | **第一版 A**；B 需要审核后台和举报流程，C 需要代码签名与沙箱，都单独立项 |
| Q9 | 自建角色能不能招进办公室占工位？ | A 能（§8）；B 不能，自建角色只在对话里用 | **A**：符合「老板招人」的主线，成本低（本地生成卡） |
| Q10 | 市场里第一批 skill 卡做哪些？ | 例如「小红书文案」「短视频标题官」「直播间话术」「评论区回复官」（都只用现有工具） | 先出 **2–3 张**验证下发链路，具体人选由你定 |

---

## 16. 已拍板（2026-10-25）

用户确认 Q1–Q9 全部按「建议」列执行（Q2 先做 8 座，12 座扩建放进 `feat/talent-market` 单独过目）。

- **Q10**：第一批 skill 卡暂不做，skill 随时可以加；**先做爆款导演**（§12）。
- 顺序调整：`feat/analyze`（爆款导演落地）排第一，`feat/office-roster` 随后或并行；§12.3 验收第 1 条（老版本显示「需升级」）等 `feat/office-roster` 合并后再补。
