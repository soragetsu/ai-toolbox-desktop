# 任务书 · 直连模式没有事件流水 + 取消后还在反复报「不再执行工具」

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：子代理 ｜ 开始：2026-10-28 ｜ 完成：2026-10-28（commit 见 TASKS.md；未用真机验证）

## 0. 一句话

两条都是可观测性 / 噪音问题：
① 直连（非 dsh）模式跑任务时，工具调用与报错没有任何结构化记录，复盘只能看智能体自己写的 summary；
② 老板点了取消之后，引擎还在一遍遍返回「任务已取消，不再执行工具」，日志里刷 5 条噪音。

## 1. 现状与证据

**P2-9（无流水）**：`packages/agent/src/direct-adapter.ts` 是直连实现。dsh 路径会把回合写进 `session.v4.jsonl`，
直连路径没有对应物 —— 实测「读图额度用完」那次，只能从 agent summary 反推发生了什么。

**P2-12（取消噪音）**：`packages/agent/src/office/engines.ts:37`

```
if (this.isEnded(req.sessionId)) return { ok: false, error: '任务已取消，不再执行工具' }
```

取消后每一轮工具调用都还走一遍，实测一次任务里刷了 5 条 `任务已取消，不再执行工具`。

## 2. 目标（可验收）

1. **直连也落事件流水**：与 dsh 相同的记录粒度（`tool_call` / `tool_result` / `tool_error` / `approval_request` / `step_end`），
   落到任务工作区（`workspaces/<taskId>/agent-events.jsonl` 或 office 现有目录），一行一个 JSON，可被 `read` 直接检查。
2. **取消即停**：取消后本轮直接结束（返回一个明确的终止事件），不再逐条返回「不再执行工具」；
   日志里最多 1 条终止记录。
3. 不改变任何工具行为与审批规则，只是记录与短路。

## 3. 不要做

- 不要动 `packages/agent/src/shell-rules.ts` / `builtin-policy.ts`（Kimi 正在改）
- 不要改 dsh 的 `session.v4.jsonl` 格式
- 不要动 `plugins/*`
- 不要把取消实现成「抛异常中断」（会把正常收尾也打断）；要**正常结束本轮**
- 不要在流水里写 Key / 完整 command（沿用现有的脱敏习惯）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/agent test
pnpm --filter @toolbox/office test
pnpm build
```

新增用例：

| 用例 | 期望 |
| --- | --- |
| 直连跑一次带工具调用的回合 | 生成 `agent-events.jsonl`，含 tool_call / tool_result 各至少 1 条，字段可解析 |
| 工具报错 | 流水里有 `tool_error` 且带错误原文（截断到合理长度） |
| 取消后再次请求工具 | 只产生 1 条终止记录，不产生 N 条「不再执行工具」 |
| 正常完成 | 流水最后一条是 step_end，内容与步骤状态一致 |

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`feat(agent): 直连模式落事件流水；取消后立即结束本轮不再刷拒绝`
- 更新 `docs/KNOWN-ISSUES-CLONE.md`（P2-9 / P2-12 标已修）+ `docs/TASKS.md` 状态
