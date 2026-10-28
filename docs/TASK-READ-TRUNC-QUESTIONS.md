# 任务书 · 细读两处残留：截断类错误没放大预算 + `openQuestions` 归一化没兜住

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：**K3.1 Pro** ｜ 接手人：Kimi ｜ 开始：2026-10-28 17:58 +0800 ｜ 完成：2026-10-28 18:07 +0800

## 0. 一句话

R2 细读这轮 4/6 段已经修好（预算翻倍生效），但还剩两种失败形态没覆盖：
**JSON 截断**（第二次没放大预算）和 **`openQuestions` 对象缺 `q`**（归一化只处理了「字符串」这一种）。

## 1. 证据（`ref_ai`，`read-rounds/`）

**修好的（作为回归基准，别破坏）：**

```
R2-t1  ok=True  mt=5072→9904
R2-t2  ok=True  mt=4898
R2-t3  ok=True  mt=5123→10006
R2-t4  ok=True  mt=4940→9760
```

**还坏的：**

```
R2-t5  ok=False  mt=5264→5264
  细读「类比：香气＝空中电台」输出两次都不符合格式：Expected ',' or '}' after property value in JSON at position 4311

R2-t7  ok=False  mt=4988→9856
  细读「升华收尾·行动号召」输出两次都不符合格式：$.openQuestions[0].q 缺失；$.openQuestions[1].q 缺失；$.openQuestions[2]…
```

两处问题：

1. **t5 的预算两轮一样（5264→5264）** —— 说明「JSON 截断」这一类错误**没有**被识别成「输出不够」，
   上一次的修复只覆盖了部分形态，`after property value` 这种漏了。
2. **t7 的 `openQuestions[].q` 缺失** —— 归一化只把「字符串」转成 `{q}`，模型给的对象可能用了别的键（如 `question` / `text`），
   或者给了空对象，结果校验仍失败。

## 2. 目标

1. 截断类错误的识别覆盖到：`Expected ',' or ']'`、`Expected ',' or '}'`、`Unterminated string`、
   `Unexpected end of JSON input`、`after property value` —— 命中即视为「输出不够」，走放大预算重试（最多两轮，封顶 `READ_MAX_TOKENS`）。
2. `openQuestions` 归一化兜底：字符串 → `{q}`；对象缺 `q` 时依次尝试 `question` / `text` / `title`；
   仍然没有文本的对象**丢弃并计入 `checks.dropped`**（不要整段失败）。
3. 这两类都在 `read-rounds/*.json` 的 `attempts[].maxTokens` / `errors` 里可追溯。

## 3. 不要做

- 不要动 R4 核对（另一张单在做分批）
- 不要动 `events` 的必填校验（`at` / `system` / `kind` 缺了仍要失败）
- 不要抬 `READ_MAX_TOKENS`
- 不要改 `read-rounds` 落盘格式

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

新增用例：

| 用例 | 期望 |
| --- | --- |
| `Expected ',' or '}' after property value` | 触发放大预算重试（第二次 `maxTokens` 更大） |
| `Unexpected end of JSON input` | 同上 |
| `openQuestions: [{question:'x'}]` | 归一成 `{q:'x'}`，校验通过 |
| `openQuestions: [{}]` | 丢弃该条并计入 `dropped`，整段不失败 |
| 回归：`R2-t1` 那种长转写 | 一次通过（预算自适应仍然生效） |

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(clone): 截断类错误统一放大预算；openQuestions 归一化兜住缺 q 的对象`
- 更新 `docs/TASKS.md`
