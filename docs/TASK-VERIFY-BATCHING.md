# 任务书 · 核对轮（R4）把 40 条结论塞进一批，预算撞长度上限整轮失败 → passed 恒为 0

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude（账号 B） ｜ 开始：2026-10-28 18:58 ｜ 完成：2026-10-28 19:08（c683416）

## 0. 一句话

这一轮读片 `checks = {passed: 0, dropped: 0, downgraded: 3, unverified: 61, reasons: {round-failed: 3, no-evidence: 21}}`，
`passed` 又是 0 —— 根因**不是**模型不配合，而是**核对轮把 40 条结论 + 6 张图塞进一次请求**，正文前就撞长度上限，两轮（4816 → 8912）都失败，于是整批 40 条全记 `round-failed`。

## 1. 证据（`task_mvrwgv37_1`，asset 目录 `ref_ai`）

`read-rounds/R4-verify-1.json`：

```
ok=false
error: 核对调用失败：「官方云端」还没输出正文就到了长度上限…
attempts: attempt=0 mt=4816 （callError 同上）
          attempt=1 mt=8912 （callError 同上）
pages  : p-t000..、p-t008..、p-overview-01、p-t005..、p-t008..-02、p-overview-02   ← 6 张图
```

`read-rounds/R4-claims.json`：**claims 数 = 40**（正等于 `CLAIM_LIMIT`）。

而 `MAX_VERIFY_BATCHES = 3` 的分批只在「图片不够覆盖」时才拆批（`pickImages` 的结果决定 `list`），
**40 条结论若都命中这 6 张图，就会被一次性送进同一批** —— 事实就是这样。

## 2. 目标

1. **按结论数量分批**：每批 claims 有硬上限（建议 ≤ 10，做成常量），批数上限相应从 3 提到能覆盖（如 6–8），
   保证 `passed` 有机会非 0，而不是「批太大必死」。
2. **R4 预算按批内容自适应**：现在 `readBudget({ images })` 只看图张数（6 张 → 4816）；
   要按「这批 claims 的字符数 + 图张数」计算，并在撞长度上限时按现有机制放大。
3. 核对轮失败的条目仍记 `round-failed`，但**不再让整批 40 条一起陪葬**（一批失败只影响这批）。
4. 在 `read-rounds/R4-claims.json` 里记录每条结论被分到第几批（便于事后核对）。

## 3. 不要做

- 不要放宽 schema 必填字段
- 不要动 `MAX_IMAGES_PER_CALL`（6 张是刻意的）
- 不要改 R2 细读 / R3 读字 / R5 迁移的逻辑（R2 这轮已经全绿，见 `R2-t1..t4 ok=true`，预算 5072→9904 起作用了）
- 不要为了 `passed` 好看而把 `verdict` 判据放宽

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

新增用例（`plugins/clone/test/`）：

| 用例 | 期望 |
| --- | --- |
| 40 条 claims + 6 张图 | 分成 ≥4 批，每批 ≤10 条 |
| 单批字符很多 | 该批 `maxTokens` 明显大于基础值 |
| 一批失败 | 其它批仍继续核对，失败的只影响本批 |
| claims ≤10 | 仍然 1 批（不无谓拆） |

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(clone): 核对按 claims 分批并在批次内自适应预算，避免整批全灭`
- 更新 `docs/adr/ADR-001-read-verification.md` 的复核条件（把「实测 `round-failed` 来自核对轮本身」这一条记上）；更新 `docs/TASKS.md`
