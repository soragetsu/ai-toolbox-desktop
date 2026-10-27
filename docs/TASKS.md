# 工单总表

> **唯一权威**。派工与模型分配规则见 [AGENT-ASSIGNMENT.md](./AGENT-ASSIGNMENT.md)。
> 状态只有三个值：`待接` / `正在做` / `已完成`。
> **接单第一步**：把本表这一行与工单文件头的状态行一起改成「正在做」，填接手人与开始时间，**单独提交**，然后才动手。
> 完成时改「已完成」并写上 commit，同样单独提交。
> 发现某单已是「正在做」且不是自己 → 不要动。

| 工单 | 内容 | 执行者 | 建议模型 | 状态 | 接手人 | 完成 |
| --- | --- | --- | --- | --- | --- | --- |
| [TASK-OUTPUT-PREVIEW](./TASK-OUTPUT-PREVIEW.md) | 交付产出没有预览图、点击不能播（成片未登记 + 预览白名单只认 `data`） | Claude（账号 A） | Sonnet 5.5 | 待接 | — | — |
| [TASK-CLONE-BUILD-FREEFORM](./TASK-CLONE-BUILD-FREEFORM.md) | 复刻自由化：`clone.build` 收 `events`、模板改为可选 | Kimi | K3.1 Pro | 已完成 | Kimi | `d42341b` |
| [TASK-P2-11-READ-BUDGET](./TASK-P2-11-READ-BUDGET.md) | 读图撞输出长度上限时放大预算重试一次 | Kimi | K3.1 Pro | 已完成 | Kimi | `d8c0b56` |

（新的排在最上面；已完成的行保留，方便回溯谁做过什么。）

## 未开单的已知问题

见 [KNOWN-ISSUES-CLONE.md](./KNOWN-ISSUES-CLONE.md)：P0 四项、P1-13 会话轮换、P2-11 均已修。
剩余 P1（命令审批与产物冲突、工作区围栏）与 P2（直连模式无事件流水）尚未开单；
需要时由 DSH 按 [AGENT-ASSIGNMENT.md](./AGENT-ASSIGNMENT.md) 定模型后再开。
