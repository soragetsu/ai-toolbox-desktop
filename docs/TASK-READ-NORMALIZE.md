# 任务书 · 细读（R2）6 段全失败：schema 不肯兼容 null / 字符串，预算不够就截断

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：**K3.1 Pro** ｜ 接手人：Kimi ｜ 开始：2026-10-28 15:38 +0800 ｜ 完成：2026-10-28 15:46 +0800

## 0. 一句话

读片核对已经能通过（`passed: 9`），但**细读 6 段全失败**（`round-failed: 6`），读片手里只剩粗读；
原因不是模型不听话，而是**校验太死**（`detail.text` 给 `null`、`openQuestions` 给字符串就判错）和**预算不够**（8432 仍截断）。

## 1. 真实数据（`task_mvr8kr83_1` 这一轮，`data/assets/analyze-20261027220738-73b4f8/read-rounds/`）

```json
"checks": {"passed": 9, "dropped": 0, "downgraded": 6, "unverified": 0, "reasons": {"round-failed": 6}}
"meta": {"depth": "full", "calls": 17, "images": 46}
```

6 个 `R2-*.json` 的失败原因分三类：

| 段 | 原因 | 具体 |
| --- | --- | --- |
| t1「提问钩子」 | schema | `$.events[0].detail.text 应为 string，实际是 null`（第 0/5/6 条） |
| t2「反常识翻转」 | schema | 同上（`detail.text` 为 null）+ `openQuestions` 类型不对 |
| t4「香味即电台」 | schema | 同上（第 1/2/… 条 `detail.text` 为 null） |
| t6「互利闭环」 | schema | `$.openQuestions[0] 应为 object，实际是 string`（第 0/1/… 条） |
| t3「色素调色盘」 | 预算 | `还没输出正文就到了长度上限`（第二轮 mt=8432 仍然不够） |
| t5「香气如电台」 | 截断 | `Expected ',' or ']' after array element in JSON at position 2303`（两轮都是 mt=4336，第二轮**没有**放大预算） |

## 2. 目标

1. **归一化再校验**（不动 schema 的必填语义，只容错可选字段）：
   - `detail.text: null` → 视为缺省（不要判错），`detail` 里其它键保留
   - `openQuestions: ["纯字符串"]` → 归一成 `{ q: "纯字符串" }`
   - 其它同类：`evidence: null`、`style: null` 等按同一策略（`null` → 缺省）
   原则：**可选字段的 `null` 不阻断整段**；必填字段缺失才报错。
2. **截断也要放大预算**：`Expected ',' or ']'` / `Unterminated string` 这类 JSON 截断错误，应当按「输出不够」处理，和 `isLengthLimitError` 走同一条重试路径（当前只有 `finish_reason=length` 才放大）。
3. 重跑同一段素材时，`R2-*.json` 的 `ok` 应为 `true`（或至少失败原因只剩真正的模型错误）。

## 3. 不要做

- 不要放宽 `events` 的**必填**字段（`at` / `system` / `kind` 缺了就该失败）
- 不要改核对（R4）逻辑与 `MAX_VERIFY_BATCHES`
- 不要改 `read-rounds` 的落盘格式（诊断链要靠它）
- 不要动 `apps/desktop/src/main/*`、`plugins/render-kit`、`packages/agent`

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

新增用例（`plugins/clone/test/read-diagnostics.test.ts` 或新文件）——**用本工单表格里的真实报错形状做 fixture**：

| 用例 | 期望 |
| --- | --- |
| `events[0].detail.text = null` | 该事件保留，`detail` 里没有 text 也不报错 |
| `openQuestions: ["为什么…"]` | 归一成 `[{ q: "为什么…" }]`，校验通过 |
| 输出被截断（`Expected ',' or ']'`） | 触发放大预算重试（断言第二次 `maxTokens` 更大） |
| `events[0]` 缺 `at` | 仍然失败（必填不放宽） |

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(clone): 细读输出归一化（null / 字符串容错）并把 JSON 截断纳入预算重试`
- 更新 `docs/TASKS.md`；在 `docs/adr/ADR-001-read-verification.md` 的「复核条件」下补一行：**实测 `round-failed` 为主，已按该条修细读预算与格式**
