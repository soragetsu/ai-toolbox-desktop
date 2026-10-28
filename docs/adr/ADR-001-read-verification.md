# ADR-001 读片核对：怎么处理「降级」，以及先不动门槛

## Status

**Accepted（部分）** — 2026-10-28。观测与分批已落地；「放宽门槛 / 改提示词」**刻意没做**，等真机数据再定（见 Consequences 的复核条件）。
工单：[TASK-CLONE-READ-QUALITY](../TASK-CLONE-READ-QUALITY.md)。

## Context

实测任务 `task_mvr3ptut_1`：读片成功（`full / calls 12 / images 31`），但 `checks = {passed 0, dropped 0, downgraded 7, unverified 9}`，
模板因此没有事件、成片没有动效。工单要求判断是「门槛太严」「证据不足」还是「模型太保守」。

**限制：原始 `data/assets/ref_motion/` 不在这台机器上，本机也没有 ffmpeg**（`clone.read` 的 full 端到端测试全部被跳过），
所以下面是**读代码得出的判断，不是用 `ref_motion` 重跑得出的结论**。

读代码得到的事实（`plugins/clone/src/read.ts`，改前）：

1. **`downgraded` 不是「被降级的结论数」**。它在三处自增：`downgrade()`（**整轮**失败：细读某段、读字、核对、迁移、粗读）、引用了不存在的字 id（`word-missing`）、以及 R4 之外没有别的。
   `passed` 只在 R4 回了 `keep / fix` 时才加。所以 `passed: 0` 的充分条件是 **R4 没给出任何可用判定**，与「单条证据弱」无关。
2. **没有「门槛太严」这条规则**：代码里不存在「≥N 页证据」「同一帧两次一致」之类的要求。结论通过的唯一条件是 R4 对它回 `keep / fix`。
3. **R5 不是核对**。工单里说的「R5 提示词要求不确定就降级」对不上代码：R5 是迁移建议（不带图）；核对是 **R4**（`R4_PROMPT` 里也没有「不确定就降级」的话）。本 ADR 沿用代码里的轮次编号（R1 粗读 / R2 细读 / R3 读字 / R4 核对 / R5 迁移）。
4. **R4 有两个静默上限**：每次请求最多 6 张图（`MAX_IMAGES_PER_CALL`）、最多 40 条结论（`buildClaims` 的 `slice(0, 40)`）。引用没进这 6 张图的结论根本没被送去核对，直接记「未核对」；超过 40 条的连计数都没有。这是**证据不足**的一种，而且不是模型的问题。
5. 事件（`events`）只来自 R2 细读；R2 某段失败（两次都不符合格式 / 撞长度上限）该段就没有事件。`downgraded 7 ≈ 最多 6 个细读段 + 1 次读字` 与这组数字吻合，但**只是推测**。P2-11（读图输出预算重试，`d8c0b56`）发生在这次实测前后，也可能已经消掉了其中一部分。

## Decision

1. **先让问题可见，不改任何判定阈值**：
   - 每一轮（含重试）的原始输出、schema 校验错误、用到的拼图页 id、实际 `maxTokens` 落盘到 `data/assets/<taskId>/read-rounds/`：
     `R1-overview.json`、`R2-<段id>.json`、`R3-text.json`、`R4-verify-<批>.json`、`R5-transfer.json`，另有 `R4-claims.json`（每条结论属于哪一批、模型的判定、最终去向）。
   - **结构化原因码**写进 `analysis.checks.reasons`（计数）和每个条目的 `downgrade: { code, note }`，并显示在 `拆片报告.md` 里：

     | 码 | 含义 |
     | --- | --- |
     | `no-evidence` | 这条没进核对用的图（超出每批 6 张 / 超出 40 条上限 / 没有可核对的证据） |
     | `word-missing` | 引用了不存在的字 id，锚点退到按时间 |
     | `out-of-range` | 模型给的时间落在片长之外，已夹回片内 |
     | `unverifiable` | 核对轮回应了，但回应里没有这一条 |
     | `conflict` | 核对轮对同一条给出互相矛盾的判定 |
     | `round-failed` | **整轮**没出结果（调用失败 / 两次都不符合格式）——这是轮次问题，不是单条结论的问题 |

     `round-failed` 是在工单的 5 个码之外**新增**的：不拆出来，「7 条全降级」就还是分不清是 7 条结论被否，还是 7 轮没跑出来。
2. **修「证据不足」这一类（确定性的、与模型无关）**：R4 分批，每批 ≤ 6 张图，引用不同拼图页的结论各有机会被核对；超出上限的条目明确记 `no-evidence`，不再静默。（批数上限原为 3，2026-10-28 起按结论数分批后放到 8，见下节。）
3. **schema 校验字段、`unverified` 条目保留在 analysis 里（不删）、「0 事件」不报错**——这三条保持原样（工单明令不动）。

### 补充（2026-10-28，[TASK-VERIFY-BATCHING](../TASK-VERIFY-BATCHING.md)）：R4 按结论数分批，批内预算按内容算

**为什么**：实测 `task_mvrwgv37_1` 的 `R4-verify-1.json` 显示 40 条结论（正好 `CLAIM_LIMIT`）+ 6 张图被送进**同一批**——旧逻辑只在「6 张图覆盖不了」时才拆批，40 条都命中这 6 张图就一次全送。
预算只看图数（6 张 → 4816，长度重试 → 8912），两次都「正文前就到长度上限」，整批 40 条全记 `round-failed`，`passed` 必然为 0。
这正是下面复核条件里「以 `round-failed` 为主」的情形，但根因**在核对轮自身**（批太大 + 预算不随内容涨），不在细读 / 读字，也不是门槛问题。

**怎么做**（`plugins/clone/src/read.ts`）：

1. **按条数硬上限分批**：每轮先按引用次数挑 ≤ 6 张图（`pickImages`，不变），这组图能覆盖的结论再按 `VERIFY_CLAIMS_PER_BATCH = 10` 条切，只送这批结论实际引用到的图。
   批数上限 `MAX_VERIFY_BATCHES` 从 3 提到 **8**：40 条都落在同组 6 张图里 → 4 批；每条引用不同页的最坏情况 → ⌈40 / 6⌉ = 7 批，8 批仍能覆盖。≤ 10 条时仍是 1 批，不无谓拆。
2. **批内预算**：`maxTokens = readBudget({ images: 本批图数, textChars: 本批结论行字符数, attempt })`，即
   `min(16384, (4096 + ⌈字符数 / 2⌉) × 2^attempt + 120 × 图数)`。与 R2 细读同一公式，只是字符数**只算本批的结论行**（`[cN] 结论；证据：…`）：
   核对的输出是逐条判定（含理由 / 修正），输出量随结论条数与长度涨；转写每批都一样、不需要逐条回写，计入只会让每批都顶到上限。
   撞长度上限 / JSON 截断时沿用现有机制按 `attempt` 翻倍重试一次（每批独立）。
3. **失败隔离**：某批两次都失败只把**这批**的结论记 `round-failed`（`downgraded` / `reasons.round-failed` 各 +1，提示里写明第几批），其它批照常发、照常判定。配额 / 429 仍整体上抛（与其它轮一致）。
4. `read-rounds/R4-claims.json` 的 `batch` 记每条结论在第几批核对（未进任何批为 `null`），`R4-verify-<批>.json` 与之一一对应。
5. 调用估算：`expectedCalls` 的 R4 部分按「40 条 / 每批 10 条 = 4 批」计（quick 2–6 次、full 2–13 次）；图很分散时可能多出几批，报价说明里「证据不足时可能多 1–2 次」的措辞未改。

**没做**：没放宽 schema 必填、没动 `MAX_IMAGES_PER_CALL`、没改 R2 / R3 / R5、没改 `verdict` 判据与 R4 提示词。

### 补充（2026-10-28，[TASK-VERIFY-EVIDENCE-POOL](../TASK-VERIFY-EVIDENCE-POOL.md)）：按证据页成组排批，无证据 / 超上限如实记原因

**为什么**：分批后 `task_mvs2v6kg_1` 为 `passed 39 / dropped 1 / unverified 44（全是 no-evidence）`。逐批看 `R4-verify-1..4` 的判定数是 10 + 10 + 10 + 10 = 40，
即**进了核对的 40 条全部拿到了判定**；84 个条目里剩下的 44 条是被 `buildClaims` 的 `CLAIM_LIMIT = 40` 截掉的（注释是「超出核对上限（40 条）」），根本没进任何批。
工单把原因归为「证据页不在本批图里」只说对了一半：旧选图逻辑确有「结论只要有**一个**证据页在池里就进批」的问题（跨页结论可能只带到一部分证据），但这次的 44 条主因是条数上限。

**改了什么**（`plugins/clone/src/read.ts`）：

1. `buildClaims` 不再截断，所有条目都生成结论并记 `pages`（证据引用的图）与 `checkable`（有图或有字可查）；钩子无证据时沿用旧行为（不生成结论、不计入统计）。
2. 新增纯函数 `planVerifyBatches`：确定性贪心——每批以剩下的第一条起头，反复挑「加进来新增页最少」的结论，直到 10 条或再加就超 6 张图；**每条结论的证据页都 ⊆ 本批的图**，图 = 这批证据页的并集（同页结论只带 1 页，不凑满 6 张）。
3. 没进批的原因分三类，不占批次、不发请求，统一记 `no-evidence`（原因码不新增），说明写在 `downgrade.note` 和 `R4-claims.json` 的新字段 `skip` 里：
   `no-evidence`（本来就没有可核对证据，比如只引用镜头 id）、`pages-over-call`（一条结论证据就跨 > 6 张图）、`over-limit`（排满 `MAX_VERIFY_BATCHES` 批后剩下的，另记 `unsentPages`）。
4. `CLAIM_LIMIT` = `MAX_VERIFY_BATCHES × VERIFY_CLAIMS_PER_BATCH` = **80**（原 40）。`expectedCalls` 的 R4 部分随之按 8 批报价：quick 2–10 次、full 2–17 次（原 2–6 / 2–13）。**代价**：80 条以上的片子核对轮从 4 次涨到 8 次，每批仍带全文转写。
5. `R4-claims.json` 只增字段（`pages`、`skip`），已有字段与 `R4-verify-<批>.json` 格式不变。

**没做**：没放宽 `verdict` 判据、没动 `MAX_IMAGES_PER_CALL` / `VERIFY_CLAIMS_PER_BATCH` / `MAX_VERIFY_BATCHES`、没动 R2 / R3 / R5 与提示词。

### 否决 / 暂缓的方案

- **放宽到「1 页证据 + low confidence」**：代码里没有这个门槛可放宽（事实 2）；加一个「low」档只会再制造一种状态，却不会让 `passed` 变大。
- **改 R4 提示词为「不确定也保留」**：当前提示词没有要求保守（事实 3），没有数据证明模型过于保守，先改提示词等于盲调。
- **提高 `analyze.tiles` 分辨率 / 按需补拍局部帧**：成本高（要 ffmpeg + 更多图），而且要先确认是不是真的「看不清」——这需要 `read-rounds/R4-claims.json` 里的 `reason`。
- **模板默认排除 `unverified` 事件**：会让「R4 没跑成」直接等于「成片没动效」，正是这次故障的放大器。保留在 analysis 里由智能体自己判断。

## Consequences

- 下次读片出现大面积降级时，打开 `read-rounds/` 和报告里的 `降级原因` 一行就能区分：`round-failed`（模型 / 格式 / 预算问题）、`no-evidence`（取证不足）、`unverifiable` / `conflict`（核对质量）。
- **预估偏差已修**：`expectedCalls()` 按 R1/R2/R3/R4/R5 的正常调用流程返回区间（`quick` 2–5 次、`full` 2–12 次），`estimate` 的 `ownCalls` / `cloudCalls` 使用区间上限报价，note 同时展示区间与「最多 N 次」。核对仍可能因分批比单批多 1–2 次调用，图数不变（每批仍 ≤ 6）；失败重试不包含在区间内。
- `checks.downgraded` 的含义没变（仍含整轮失败），只是现在有 `reasons` 可拆。
- **未验证**：真实素材重跑。`checks.passed > 0` 这条验收**没有达成证据**——本机没有 `ref_motion` 原素材，也没有 ffmpeg，细读 / 读字路径只有类型检查，没有运行时测试；新增测试（`plugins/clone/test/read-diagnostics.test.ts`）只覆盖粗读 + 核对 + 迁移（quick）与报告。
- **复核条件（有真机数据后）**：看 `analysis.checks.reasons`。
  - 以 `round-failed` 为主 → 去修细读 / 读字的预算与格式（P2-11 之后的残留），**不要**动核对门槛；
  - 以 `unverifiable` / `conflict` 为主 → 才轮到改 R4 提示词或让核对按页逐条问；
  - 以 `no-evidence` 为主 → 先看 `R4-claims.json` 的 `skip.why`：`over-limit` 多 → 条目超过 80 条，考虑先合并 / 去重事件再核对，或加大 `MAX_VERIFY_BATCHES`；`no-evidence` 多 → 细读 / 读字给的证据不是图也不是字，回去修取证；`pages-over-call` 多 → 单条结论证据过散，考虑让模型只引用最关键的页；
  - 若 R4 全是 `keep` 而 `passed` 仍为 0 → 说明是统计 / 流程 bug，回来改本 ADR。
  - **实测 `round-failed` 为主，已按该条修细读预算与格式**
  - **实测 `round-failed` 也来自核对轮本身**（`task_mvrwgv37_1`：40 条 + 6 张图一批、预算 4816 → 8912 均在正文前撞上限）→ 已改为按结论数分批 + 批内预算（见 Decision「补充」）。下次复核：先看 `R4-verify-*.json` 是否还有 `ok=false`，再看 `R4-claims.json` 里 `round-failed` 是否只集中在个别批；若分批后仍各批都撞上限，再考虑减小 `VERIFY_CLAIMS_PER_BATCH` 或单独抬核对的基础预算，**仍不动判定门槛**
  - **实测 `no-evidence` 44 条来自条数上限**（`task_mvs2v6kg_1`：84 条只核 40 条）→ 已改为按证据页成组排批 + 上限 80（见 Decision「补充 · EVIDENCE-POOL」）。下次复核：`no-evidence` 应只剩 `skip.why` 可解释的条目，`passed` 应接近「进批条数 − drop」；若进了批仍大量 `unverifiable`，再轮到看 R4 提示词。**未真机验证**
