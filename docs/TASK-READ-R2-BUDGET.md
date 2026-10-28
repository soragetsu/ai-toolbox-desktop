# 任务书 · 细读（R2）预算按段落长度自适应，撞长度上限还能再放大一次

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：**K3.1 Pro** ｜ 接手人：Kimi ｜ 开始：2026-10-28 16:12 +0800 ｜ 完成：2026-10-28 16:21 +0800

## 0. 一句话

细读 6 段里有一段（`R2-t3`）失败原因是「还没输出正文就到了长度上限」，而它第二轮用的 `maxTokens` 只有 **8432**，
离上限 `READ_MAX_TOKENS = 16384` 还很远 —— 预算**没有按段落长度走**，也没用满允许的上限。

## 1. 证据（`read-rounds/R2-t3.json`，任务 `task_mvr8kr83_1`）

```
R2-t3.json  ok=False  a0/mt4336 a1/mt8432
  细读「机制一：色素调色盘」调用失败：「官方云端」还没输出正文就到了长度上限…
```

- `readBudget()` 现在是「基础 4096 + 每图 120，重试 ×2，封顶 16384」——**没有考虑转写/段落文本长度**。
- 另一段 `R2-t5` 的 JSON 还被截断（`Expected ',' or ']'`），两轮都是 `mt=4336`。

## 2. 目标

1. `readBudget` 增加「输入长度」维度：把该段转写与提示词的字数折成额外余量（给出经验系数并写注释）。
2. 细读撞长度上限时，**最多可以放大两轮**（4336 → 8432 → 直到 `READ_MAX_TOKENS`），每轮都在 `read-rounds` 的 `attempts[].maxTokens` 里留痕。
3. 不改 `READ_MAX_TOKENS` 的数值本身（16384 上限保持），只是别在 8432 就放弃。
4. 报价侧**不需要**改（`expectedCalls` 与 token 无关），但如果 `estimate` 里有 maxTokens 的说明，同步一句。

## 3. 不要做

- 不要改 R4 核对 / R5 迁移的逻辑
- 不要动 `schema.ts` 的归一化（刚做完）
- 不要动 `MAX_IMAGES_PER_CALL` / `MAX_SECTIONS`
- 不要为了过而把 `READ_MAX_TOKENS` 抬到很大（16k 是刻意设的）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

新增用例（`plugins/clone/test/`）：

| 用例 | 期望 |
| --- | --- |
| 转写很长（如 800 字） | `readBudget` 明显大于 4096，且不超 16384 |
| 第一次撞长度上限 | 第二次 `maxTokens` 更大；再撞第三次仍更大（最多两次放大） |
| 第三次仍失败 | 报错文案里带最近一次的 `maxTokens` |
| 转写很短 | 预算接近基础值（不被无脑抬大） |

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(clone): 细读预算按转写长度自适应，撞长度上限最多放大两轮`
- 更新 `docs/TASKS.md`
