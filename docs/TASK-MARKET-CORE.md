# 任务书 · 人才市场（一）：岗位卡数据层与招聘链路

> 状态：**待接** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：— ｜ 开始：— ｜ 完成：—

## 0. 一句话

把「新能力 = 新员工」落成数据链路：岗位卡存在目录里、在岗名单存在 `settings['office.roster']`，老板招了谁，谁才有会话、有工位、有工具权限。**本单不写任何界面。**

## 1. 现状与证据

| # | 事实 | 证据 |
| --- | --- | --- |
| 1 | 7 名员工写死在一个数组里，加人就是改代码 | `packages/office/src/employees.ts:93` `const DEFS: Def[]` |
| 2 | 但「自建员工」通道已存在，说明动态员工不是新概念 | `employees.ts:173` `CUSTOM_EMPLOYEE_PREFIX`、`:185` `sanitizeEmployee`、`:212` `mergeEmployees` |
| 3 | 员工相关 IPC 只有 4 个，没有招聘 / 解雇 / 市场 | `apps/desktop/src/main/office.ts:211` `office:employees`、`:212` `office:tools`、`:213` `office:saveEmployee`、`:226` `office:deleteEmployee` |
| 4 | 审批门存在，但**只审批、不校验权限**：任何一个 `office-*` 会话都能调任何已注册工具 | `apps/desktop/src/main/office.ts:129` `const hostGate` |
| 5 | 引擎兜底类在这里；dsh 的 restrict 是启动时定的，运行中招的人进不去 | `packages/agent/src/office/engines.ts:219` `FallbackOfficeEngine`、`:143` `DshOfficeEngine` |
| 6 | 方案、类型草案、settings 字段、IPC 表都已写好，**照抄，不要另起一套** | `docs/TALENT-MARKET-PLAN.md` §3.2 / §6.1 / §6.2 |
| 7 | 员工职责有 2000 字上限，方法论塞不进去（本单不受影响，下一单才碰到） | `employees.ts:174` `EMPLOYEE_LIMITS` |

## 2. 要做什么

### 2.1 新文件 `packages/office/src/market.ts`（纯 TS）

不许 import electron / fs / net / fetch，这个包必须能在浏览器预览里跑。

- 类型按 `TALENT-MARKET-PLAN.md` §3.2、§6.1 抄：`JobCard`、`JobCardView`、`RosterFile`
- `BUILTIN_CARDS`：本单只放**一张占位卡** `xhs-writer` —— 名字、role、duty 写 20 字左右的占位文案 + `state: 'hireable'`。真内容在 `TASK-MARKET-XHS-HIRE` 里补，不要在这里写长文
- `viewOf(card, ctx)`：按宿主已注册工具算 `missing[]`、按工具定义的 `requiresApproval` 算「哪些步骤要审批」、按 `CostRouter.route()` 算路由与积分（P1 一律 0）
- `rosterOf(settings)` 容错：坏条目跳过；同 id / 同座位只留第一个；缺 `butler` 自动补回；**没有 `office.roster` 字段 = 7 人默认在岗**（老用户零回归，这一条最重要）
- `hire` / `fire` / `pause` / `updateHire` 纯函数：分配座位、卡快照 ≤ 4 KB、`alumni` ≤ 50

### 2.2 `settings['office.roster']` 只经 IPC 写

照 `'assistant.experts'` 的做法：`settings:set` 与 `sanitizePatch` 不接受这个字段，只能由 `office:*` 写。

### 2.3 五个 IPC + 一个事件（`apps/desktop/src/main/office.ts`）

`office:market` / `office:hire` / `office:pause` / `office:fire` / `office:updateHire`，签名与返回照 `TALENT-MARKET-PLAN.md` §6.2 的表。

`office:employees` 的返回**只追加**可选字段 `state?` / `seat?` / `cardVersion?` / `missing?`，签名与既有字段一律不动。

事件走既有的 `office:event`，新增 `{ type: 'roster.changed', at, employees }`。

### 2.4 本次运行走 Direct

`FallbackOfficeEngine` 加 `prefer(sessionId)`：新招的人、改过卡的人，本次运行走 Direct（因为 dsh 的 restrict 在启动时才定，改它不在本单范围）。界面上不提示 —— Direct 本来就是正式路径，不算降级。

### 2.5 权限收口（安全项，不许省）

`hostGate` 在审批之前加一层校验：`office-*` 会话调用的工具不在该员工 `allowedTools` 里 → 直接拒绝，中文报错「该员工没有这个工具的权限」。两条引擎都经过这个门，这是「不能越权」的落点。

### 2.6 单测 `packages/office/test/market.test.ts`

必须覆盖：

1. 招聘 → 名单 +1、座位不与在岗的人重复
2. 解雇 → 释放座位、写 alumni、同上限
3. 坏 settings（JSON 形状错 / 重复 id / 越界座位）不崩，能自愈
4. 越权调用被拒（这条挂在 hostGate 的测试里，别只测纯函数）
5. 卡快照 > 4 KB 拒绝
6. 没有 `office.roster` 字段时 = 7 人在岗（老用户零回归）

## 3. 不要做什么

- **不要迁移 DEFS 那 7 个人**（`TALENT-MARKET-PLAN.md` §4 是另一件大活）。缺 roster 就按「7 人都在岗」处理，保证老用户零回归
- 不要写界面、不要改 `lib/office-mock.ts`、不要加预览参数（下一单）
- 不要接服务器下发卡目录（本单只有内置卡）
- 不要动 `render-kit` / `plugins` / 字体 / `clone`
- 不要改 `office:employees` 的既有签名与字段（只加可选字段）
- 不要碰工作区里别人未提交的 `apps/desktop/probe_*.jpg`

## 4. 验收命令

```bash
git worktree add D:\dh\ai整合运行\wt-market-core -b wt-market-core fix/dsh-upstream-free-billing
cd D:\dh\ai整合运行\wt-market-core
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/office test
pnpm build
```

三条全绿才能推分支开 PR。测试跑不了要在 PR 里写明为什么，不要跳过或删测试。

## 5. 已知取舍（照做，不要自己改）

| 取舍 | 理由 |
| --- | --- |
| 不迁 DEFS，缺 roster = 7 人在岗 | 迁 DEFS 要连带 `toSkill`、工位布局、专家团偏好，回归面太大；本单目标只是「招进来的人能用」 |
| 新招的人本次运行走 Direct | dsh restrict 启动时定（`TALENT-MARKET-PLAN.md` §6.3 已拍板）；改它不在本单 |
| 卡快照存 settings | §6.1 已算过体积：12 人 ≤ 50 KB |
| 座位招聘时定、之后不变 | §7.2：解雇才释放，停用不释放 |
