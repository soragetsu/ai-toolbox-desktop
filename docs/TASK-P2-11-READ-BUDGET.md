# 任务书 · P2-11：读图（clone.read）输出预算自适应

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：K3.1 Pro ｜ 接手人：Kimi ｜ 完成：2026-10-28（`d8c0b56`）

> 交接用**工单**。接手人不需要前面几轮对话，照这里做即可。
> 分支：`fix/dsh-upstream-free-billing`。相关背景见 [KNOWN-ISSUES-CLONE.md](./KNOWN-ISSUES-CLONE.md)。

## 0. 一句话

`clone.read` 读片时，模型把输出预算全花在思考上（正文 0 字、`finish_reason=length`），
现在这种错误**一次都不重试**就直接把整个读片判失败；要改成「撞长度上限就换更大预算重试一次」。

## 1. 现象与证据

实测（2026-10-28 03:xx，任务 `task_mvr1j3xf_7`，「爆款复刻」）：

```
[出错] clone.read 出错
{"error":"Error: 「官方云端」还没输出正文就到了长度上限，多半是推理模型的思考占满了输出长度：
 请换非推理模型，或在 设置 → 模型 调大该提供方的最大输出长度"}
```

按工具归属统计该任务的导演会话（`%APPDATA%\AI 工具箱\dsh\sessions\office-director~0040task_mvr1j3xf_7\session.v4.jsonl`）：

```
clone__read   ok=0  err=3     ← 三次读片全失败
read_image    ok=0  err=2     ← 另一个已修的 bug（patch 没声明 image 输入），与本任务无关
```

后果：导演拿不到任何画面证据，只能靠 `analyze.video` 的数值（切点 / 字数 / 词级时间）推结构卡，
「画面怎么动、哪里有大字贴纸」都是猜的。

## 2. 根因（代码定位）

| 位置 | 现在是什么 |
| --- | --- |
| `plugins/clone/src/read.ts:145` | 每一轮读图都用**固定** `maxTokens: 4096`，不随轮次 / 图量 / 重试变化 |
| `plugins/clone/src/read.ts:139-168` | `ask()` 的 `attempt` 循环**只重试格式错误**；`this.llm(...)` 抛错时（149-154）直接 `return { ok: false }`，**一次都不重试** |
| `apps/desktop/src/main/llm.ts` | `llmCall()` 检测到「正文为空 + `finishReason` 含 length」时抛那句中文错 |

也就是说：思考型模型一旦把 4096 花在思考上，这一轮直接判死，整次读片失败。

## 3. 目标（可验收）

1. 读图某轮撞「长度上限」时：**自动把该轮预算放大后重试一次**，并给模型一条「不要思考、直接输出 JSON」的提示。
2. 重试成功则读片整体成功，`warnings` 里留一条记录（例如「第 3 轮撞长度上限，已放大预算到 8192 重试」）。
3. 两次都撞才失败，且错误文案要给出可执行下一步（现有文字已够，补上最近一次预算值）。
4. **不引入重复付费风险**：每轮最多重试 1 次；配额（读图次数）按实际发送次数计。
5. 非长度类错误、配额用尽、429 的行为**保持原样**。

## 4. 设计要点

### 4.1 预算函数（放 `plugins/clone/src/read.ts`）

```ts
export const READ_MIN_TOKENS = 4096
export const READ_MAX_TOKENS = 16384   // 上限，防跑飞

/** 读图一轮的输出预算：按「图张数 + 轮次」给基础值，重试时把思考余量翻倍 */
export function readBudget(o: { images?: number; attempt?: number } = {}): number
```

建议基础值随图量线性增长（每张图约 `120` 输出 token 的余量 + 固定 4096 起步），
`attempt >= 1` 时余量 ×2，最后 `Math.min(READ_MAX_TOKENS, ...)`。

> 参考实现：`plugins/clone/src/script.ts` 的 `scriptBudget()`（第 22 行）与
> `plugins/editor/src/copywrite.ts` 的 `copywriteBudget()`（第 57 行），同一套手法。

### 4.2 长度错误判定（复用现成正则）

```ts
// plugins/clone/src/script.ts:31 与 plugins/editor/src/copywrite.ts:70 已有同款
const isLengthError = (msg: string) => /长度上限|max[_\s]?tokens?|finish[_\s]?reason.*length|length limit|truncat/i.test(msg)
```

建议提取成公用函数（放 `plugins/clone/src/script.ts` 导出，`read.ts` import），避免第三份拷贝。

### 4.3 `ask()` 的改造

把现在的 `catch` 分支拆成：

```
catch (e) {
  if (e instanceof VisionQuotaError) throw e
  const msg = String(e?.message ?? e)
  if (/429|上限/.test(msg)) throw new VisionQuotaError(msg)
  if (isLengthError(msg) && attempt === 0) {
    // 不 return：把 budget 放大、往 messages 里补一条「不要写思考，直接输出 JSON」
    budget = readBudget({ images: nImg, attempt: 1 })
    messages.push({ role: 'user', content: '上一次在正文前就撞到输出长度上限。这次不要写任何思考过程，直接输出完整的 JSON 本体。' })
    this.warnings.push(`第 ${round} 轮撞长度上限，已放大预算到 ${budget} 重试`)
    continue
  }
  return { ok: false, error: `${round}调用失败：${msg.slice(0, 200)}` }
}
```

注意 `this.quota.take()` / `this.calls++` / `this.images += nImg` 在循环开头，重试会再计一次 —— **这是对的**（确实又发了一次带图请求），别改成只计一次。

### 4.4 预算用在哪

`this.llm({ messages, temperature: 0.2, maxTokens: budget })`，`budget` 初值 `readBudget({ images: nImg })`。

### 4.5 失败文案

把现有那句（`read.ts:294` 附近）补上最近一次的 `maxTokens` 与「已自动重试过一次」，
让老板知道不是没尝试：

```
${r1.error}。已自动放大输出预算重试过一次（最近一次 maxTokens=${budget}）。
下一步：在 设置 → 模型 →「拆片 · 读图」换一个非推理模型（或用自选提供方里支持图片的模型），
或调大该提供方的「最大输出长度」。
```

## 5. 不在范围内（别顺手改）

- **不要**改 `read_image`（dsh 内置读图）—— 那个「没声明 image 输入」的 bug 已由 `2a3958e` 修掉。
- **不要**改读图路由（`clone.vision` 是否跟随机型）—— 那是另一个决定。
- **不要**动用 `1M` 上下文相关设置（`contextWindow`），它和输出预算无关。
- **不要**为了让测试过而放宽 `ask()` 的格式校验。

## 6. 测试要求（全部离线，不真调 API）

加在 `plugins/clone/test/`（参考同目录 `build.test.ts` 里 `clone.script` 的预算用例，手法一样）：

| 用例 | 断言 |
| --- | --- |
| 第 1 次抛长度错误、第 2 次成功 | 读片成功；`calls` 计到 2；`warnings` 里有「放大预算」；第二次数到的 `maxTokens` > 第一次 |
| 两次都抛长度错误 | 失败；错误文案含 `maxTokens=`；`warnings` 至少有 1 条 |
| 抛配额错误（`VisionQuotaError`） | 直接上抛，**不重试**（`calls` 计到 1） |
| 抛非长度错误（如 500） | 不重试，返回 `ok:false`，文案保留原文 |
| `readBudget` 纯函数 | `attempt:1` 的结果 > `attempt:0`；不超过 `READ_MAX_TOKENS`；图越多越大 |

## 7. 验收标准

在仓库根目录跑：

```bash
pnpm -r --no-bail typecheck          # 全过
pnpm --filter @toolbox/plugin-clone test   # 全过（含新增用例）
pnpm build                            # 过
```

再加一条人工验收（有 Electron + 真实模型的机器）：

1. 设置 → 模型 →「拆片 · 读图」保持官方云端 `deepseek-flash`（推理型，最容易复现）
2. 跑一次 `clone.read`（`depth: "full"`）
3. 期望：要么一次成功；要么**只**在 warnings 里看到一行「放大预算重试」，最终成功
4. 看 `%APPDATA%\AI 工具箱\dsh\sessions\office-director*\session.v4.jsonl` 里 `clone.read` 的 `isError` 次数应为 0

## 8. 风险与注意事项

- **每次重试都是真金白银**（带图请求，token 照算）。所以严格限制「每轮最多 1 次」，别做成循环。
- 自选提供方如果自己填了「最大输出长度」，`main/llm.ts` 的 `llmCall` 会**以提供方配置为准**覆盖我们传的 `maxTokens` —— 这时预算放大可能不起作用，错误文案要把这一点说出来。
- 读图有每日配额（`clone.vision.dailyLimit`，默认 50 次/天）；重试会多占 1 次，属预期。
- 免费模式（`BILLING_MODE=free` / `billingFree`）下不扣积分，但上游额度照烧。

## 9. 交付

- 分支：`fix/dsh-upstream-free-billing`（直接在上面加提交）
- 提交信息：`fix(clone): 读图撞输出长度上限时放大预算重试一次（P2-11）`
- 同时把 `docs/KNOWN-ISSUES-CLONE.md` 里 P2-11 那行标成已修，并写清改在哪
- 改了 `plugins/clone` 就别忘了 `pnpm --filter @toolbox/plugin-clone test`
