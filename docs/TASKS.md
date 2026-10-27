# 工单总表

> **唯一权威**。派工与模型分配规则见 [AGENT-ASSIGNMENT.md](./AGENT-ASSIGNMENT.md)。
> 状态只有三个值：`待接` / `正在做` / `已完成`。
> **派发 = 推进云端 git**：执行端在另一台机器 `git pull` 后照单执行，模型已写死在工单头部。
> **接单第一步**：`git pull` → 把本表这一行与工单文件头的状态行改成「正在做」，填接手人与开始时间，**先推送再动手**。
> 完成时改「已完成」并写 commit，同样先推送。
> 发现某单已是「正在做」且不是自己 → 不要动。

| 工单 | 内容 | 执行者 | 模型 | 状态 | 接手人 | 完成 |
| --- | --- | --- | --- | --- | --- | --- |
| [TASK-SHELL-ARTIFACT-INSPECT](./TASK-SHELL-ARTIFACT-INSPECT.md) | 审批把本任务产物当可疑文件，只读检查过不了（P1-7 + P1-8） | Kimi | K3.1 Pro | 已完成 | Kimi | `7aa6f08` |
| [TASK-OUTPUT-PREVIEW](./TASK-OUTPUT-PREVIEW.md) | 交付产出没有预览图、点击不能播（成片未登记 + 预览白名单只认 `data`） | Claude（账号 A） | Sonnet 5.5 | 已完成（真机手动验收待做） | Claude Sonnet 5.5（本会话，2026-10-28 05:02 开始） | 81e5685 |
| [TASK-CLONE-READ-QUALITY](./TASK-CLONE-READ-QUALITY.md) | 读片「画面文字」核对全部降级（复刻看不出动效的根） | Claude（账号 B） | Opus 5.5 | 已完成（待真机复核） | Claude Sonnet 5.5（本会话，2026-10-28 05:06 开始） | `ace4112` |
| [TASK-CLONE-BUILD-FREEFORM](./TASK-CLONE-BUILD-FREEFORM.md) | 复刻自由化：`clone.build` 收 `events`、模板改为可选 | Kimi | K3.1 Pro | 已完成 | Kimi | `d42341b` |
| [TASK-P2-11-READ-BUDGET](./TASK-P2-11-READ-BUDGET.md) | 读图撞输出长度上限时放大预算重试一次 | Kimi | K3.1 Pro | 已完成 | Kimi | `d8c0b56` |

（进行中的排最上面，已完成的行保留，方便回溯谁做过什么。）

## 并行分组（避免撞文件）

| 组 | 工单 | 独占目录 |
| --- | --- | --- |
| A | OUTPUT-PREVIEW | `apps/desktop/src/main/{office,assets,index}.ts`、渲染层预览组件 |
| B | CLONE-READ-QUALITY | `plugins/clone/src/`、`docs/adr/` |
| C | SHELL-ARTIFACT-INSPECT | `packages/agent/src/{shell-rules,builtin-policy}.ts` |

**三组互不重叠，可同时开工**（不同机器 / 不同终端，各自 `git pull` 同一分支）。

下一批（P2-9 直连事件流水、P2-12 取消噪音、自定义层不确定性、`g-memory` 断言、工作区围栏策略）
都在 `plugins/render-kit`、`packages/office/src/task-service.ts`、`packages/plugin-sdk/src/workspace.ts`，
与上面三组不冲突，等有人交单后再派。
