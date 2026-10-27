# 任务书 · 读片的调用次数预估与实际不符（报价会偏低）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：**K3.1 Pro** ｜ 接手人：Kimi ｜ 开始：2026-10-28 05:58 ｜ 完成：2026-10-28 06:06

## 0. 一句话

`clone.read` 现在会按需多开 1–2 批核对（`MAX_VERIFY_BATCHES = 3`，见 `ace4112`），但对外报的「预计调用次数」`expectedCalls()` 没跟着改，
老板在审批卡上看到的次数 / 费用比实际低 —— 报价不准比多花几毛更伤信任。

## 1. 现状与证据

- `plugins/clone/src/read.ts` 的 ADR（`docs/adr/ADR-001-read-verification.md` §Consequences）自己写了：
  > 核对多 1–2 次调用（有多页证据时），`expectedCalls()` 的预估偏低；`quick` 约 +0~2，`full` 约 +0~2。图数不变（每批仍 ≤ 6）。
- `expectedCalls()` 被 `plugins/clone/src/index.ts` 的 `estimate` 引用，报价卡与任务预算都取它
- 实测 `full` 一次读片是 12 次调用（`analysis.json` 的 `meta.calls`），而预估里没有这批增量

## 2. 目标

1. `expectedCalls(depth)` 与实际一致：按 `MAX_VERIFY_BATCHES` 与「有结论要核对」的实际情况给区间，不要写死最小值。
2. 报价卡（`estimate`）显示的是**区间**或**上限**，并说明「实际可能因证据不足多 1–2 次」。
3. 真实跑一次之后，`analysis.json` 的 `meta.calls` 应当落在预估区间内（或超出时能解释）。

## 3. 设计建议

- 把「核对批次数」做成可测的纯函数：`verifyBatches(claims, pages)` → 预计批数（1..`MAX_VERIFY_BATCHES`）
- `expectedCalls = 粗读(1) + 细读段数 + 读字(0..1) + 核对批数 + 迁移(1)`，并按 `quick` / `full` 分别给
- `estimate` 的 `ownCalls` / `cloudCalls` 直接用这个函数；若原来是定值，改成区间时同步改 `packages/office` 里展示的文案（**只改文案与数值，不改审批逻辑**）
- 若区间会让人看不懂，退一步：报「上限」，并在 note 里写「通常 10–12 次」

## 4. 不要做

- 不要改 `MAX_VERIFY_BATCHES` / `MAX_IMAGES_PER_CALL` / 抽样帧数等阈值（那是 ADR-001 的决策）
- 不要改 `clone.read` 的判定与降级逻辑
- 不要动 `packages/agent`、`plugins/render-kit`、`components/office/*`（其他单在做）
- 不要为了「让预估对上」而在读片里少跑核对

## 5. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm --filter @toolbox/office test
pnpm build
```

新增用例：

| 用例 | 期望 |
| --- | --- |
| `quick` / `full` 的 `expectedCalls` | 不返回定值；`full` 的下限 ≤ 12 ≤ 上限（用 `ace4112` 记录的 12 次作参照） |
| `verifyBatches` 纯函数 | 结论 0 条 → 0 批；结论很多但页少 → 封顶 `MAX_VERIFY_BATCHES` |
| `estimate` 文本 | 含区间或「最多 N 次」，且不再出现「不扣积分」之类的旧表述错误 |

## 6. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(clone): expectedCalls 计入分批核对，报价改为区间`
- 更新 `docs/TASKS.md` 状态；在 `docs/adr/ADR-001-read-verification.md` 的 Consequences 里把这条已知偏差标为已修
