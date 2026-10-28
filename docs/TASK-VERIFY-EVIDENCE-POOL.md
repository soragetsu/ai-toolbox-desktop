# 任务书 · 核对覆盖率：44 条结论因「证据页不在本批图片里」被判 no-evidence

> 状态：**已完成（未真机验证）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude（账号 B） ｜ 开始：2026-10-28 22:27 ｜ 完成：2026-10-28 22:40

## 0. 一句话

分批修好后 `passed` 从 **0 → 39**（大成功），但剩下 44 条全部因为**它们引用的证据图没跟着进这一批**被判 `no-evidence`。
要让「一条结论只跟它证据页所在的那一批走」，没有证据的结论单独归类，不要占批次名额。

## 1. 真机证据（`task_mvs2v6kg_1`，asset `ref_ai_replica`）

```json
"checks": {"passed":39,"dropped":1,"downgraded":0,"unverified":44,"reasons":{"no-evidence":44}}
"meta": {"depth":"full","calls":21,"images":49}
```

四批全部 `ok=true`（分批与预算都生效）：

| 批 | 用的图 | verdicts |
| --- | --- | --- |
| R4-verify-1 | `p-t000..-01`, `p-overview-01`, `p-overview-04` | fix 9 / keep 1 |
| R4-verify-2 | `p-t000..-01`, `p-t000..-02`, `p-overview-02` | fix 2 / keep 8 |
| R4-verify-3 | `p-t008..-01`, `p-t000..-02` | keep 9 / fix 1 |
| R4-verify-4 | `p-t008..-01`, `p-t008..-02` | keep 8 / fix 1 / drop 1 |

结论里的证据形如 `p-overview-01#3`（页 + 图块序号）。**每批只带 2–3 页**，而结论引用的页分散在更多页上 → 落在别的页的结论就 `no-evidence`。

例如 `c1` 的证据是 `p-overview-01#1..#3`，而第 2 批带的是 `p-overview-02`，如果它被排进第 2 批就必然 no-evidence。

## 2. 目标

1. **按证据页成组**：一批只放「证据页全部 ⊆ 本批图片」的结论；`pickImages` 也按「这批结论引用的页」来选，而不是固定抓 3 页。
2. **无证据的结论不占批次**：`evidence` 为空的结论直接记 `no-evidence`（带 count），不要混进核对请求。
3. **批次数**：仍受 `MAX_VERIFY_BATCHES`（现在 8）限制；如果结论太多，宁可多批也别把没有图证据的塞进去。
4. `R4-claims.json` 的 `batch` 字段保留（这轮已经做了，`c1.batch = 1`），并且 no-evidence 的条目要能看出**为什么**（缺哪几页 / 本来就无证据）。

## 3. 不要做

- 不要放宽 `verdict` 判据去「制造」passed
- 不要减少 `MAX_IMAGES_PER_CALL`（6 张是刻意的）
- 不要动 R2 / R3 / R5
- 不要改 `read-rounds` 落盘格式（只增字段可以）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

新增用例：

| 用例 | 期望 |
| --- | --- |
| 10 条结论，证据分散在 3 页 | 分成 ≥2 批，每批的结论证据页都在本批图里 |
| 3 条结论无证据 | 不进行核对请求，直接记 `no-evidence: 3` |
| 同一批结论证据页一致 | 只带 1 页也够（不为凑页数多塞图） |
| 结论数 > 批数×上限 | 超出部分如实记 `no-evidence`/未核对，不静默丢 |

**真机**：再跑一条复刻，期望 `no-evidence` 明显下降、`passed` 上升（现在是 39/84）。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(clone): 核对按证据页成组选图，无证据结论不再占批次`
- 更新 `docs/adr/ADR-001-read-verification.md` 的复核条件；更新 `docs/TASKS.md`
