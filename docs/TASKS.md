# 工单总表

> **多 agent 协作约定**：接单前必须先认领（见 `CLAUDE.md`「工单状态」）。
> 状态只有三个值：`待接` / `正在做` / `已完成`。改状态时**同时改本表与文件头的状态行**，并在同一个提交里完成。

| 工单 | 内容 | 状态 | 接手人 | 开始 | 完成 |
| --- | --- | --- | --- | --- | --- |
| [TASK-P2-11-READ-BUDGET](./TASK-P2-11-READ-BUDGET.md) | 读图撞输出长度上限时放大预算重试一次 | 已完成 | — | 2026-10-28 | `d8c0b56` |
| [TASK-CLONE-BUILD-FREEFORM](./TASK-CLONE-BUILD-FREEFORM.md) | 复刻自由化：`clone.build` 收 `events`、模板改为可选 | **正在做** | Kimi | 2026-10-28 04:55 | — |
| [TASK-OUTPUT-PREVIEW](./TASK-OUTPUT-PREVIEW.md) | 交付产出没有预览图、点击不能播（成片未登记 + 预览白名单只认 `data`） | 待接 | — | — | — |

## 历史（已合并前的问题记录）

见 [KNOWN-ISSUES-CLONE.md](./KNOWN-ISSUES-CLONE.md)：P0 四项、P1-13 会话轮换、P2-11 均已修；
剩余 P1 / P2 条目尚未开单。
