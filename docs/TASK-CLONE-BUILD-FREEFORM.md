# 任务书 · 复刻自由化：`clone.build` 不强制模板，允许智能体直接排动效

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：K3.1 Pro ｜ 接手人：Kimi ｜ 开始：2026-10-28 04:55 ｜ 完成：2026-10-28（`d42341b`）

> 交接用**工单**。接手人不需要前面的对话。
> 分支：`fix/dsh-upstream-free-billing`。背景见 [KNOWN-ISSUES-CLONE.md](./KNOWN-ISSUES-CLONE.md)。

## 0. 一句话

现在 `clone.build` **必须有模板**才能出片，而模板只能由 `clone.template` 生成、且 0 事件就直接报错。
结果是「凑不出模板就复刻不了」——智能体只能手写 `template.json` 硬绕。
要做的是：**模板变成可选加速器**；没有模板时，智能体可以按读片结果自己给动效事件，照样出片。

## 1. 现状（代码定位）

| 位置 | 现在是什么 |
| --- | --- |
| `plugins/clone/src/build.ts:253` | `const loaded = await loadTemplateInput(i, ctx)` —— **无条件**，没有模板直接失败 |
| `plugins/clone/src/guard.ts` 的 `loadTemplateInput` | 既没 `template` 也没 `taskId` 时报「缺模板」；模板 `events` 为空时也报错 |
| `plugins/clone/src/generate.ts` | `if (!events.length) throw new ZeroEventsError(...)` |
| `plugins/clone/src/resolve.ts` 的 `resolveTemplate` | 把模板事件按槽位 / 字锚解析成绝对帧，**这套解析器是对的**，问题只是「上游必须有模板」 |

## 2. 实测证据（为什么要改）

任务 `task_mvr3ptut_1`（2026-10-28，导演会话原始日志）：

```
03:55:27  clone.read (full)         ok    ← 读片成功（12 次调用 / 31 张图）
04:00:46  read_image ×4             ok    ← 看得到画面
04:01:08  clone.template(ref_motion) ERR   ← 「读片结果里没有任何可迁移的事件（timeline 0 个事件）」
          之后 clone.build ×7 / clone.voice ×3 全部因「模板没有任何事件」失败
```

读片质量统计（`data/assets/ref_motion/analysis.json`）：

```json
"checks": {"passed": 0, "dropped": 0, "downgraded": 7, "unverified": 9}
```

即：看到 7 条画面文字/大字，核对阶段全被降级 → 模板 0 事件 → 整条链断在这里。
最终智能体**手写** `template.json` 与自定义层绕过，才出了片（`exports/AI温度_白底复刻_v1.mp4`）。

## 3. 目标（可验收）

1. `clone.build` 的 `template` 真正可选；不传模板、也没有 `taskId` 模板时，**只要给了 `events` 就能出片**。
2. `events` 与模板事件走**同一套校验与解析**（`validateTemplate` 的锚点规则 + `resolveTemplate` 的槽位解析），不允许出现第二套「手写就有错」的路径。
3. 「没有模板 + 没有 events」仍然报明确错误（**不静默出空片**）。
4. 构建记录里能看出动效来源：`templateOrigin: 'file' | 'task' | 'inline' | 'agent'`。
5. 现有「有模板」的路径**行为不变**（回归测试全绿）。

## 4. 设计

### 4.1 入参（`plugins/clone/src/index.ts` 的 `clone.build` schema）

```ts
template?: unknown        // 保持：路径 / 对象；不传时按 taskId 找
taskId?: string           // 保持
events?: unknown[]        // 新增：直接给动效事件（与模板里的 events 同形）
```

优先级（写进注释与错误文案）：

1. 有 `template`（路径或对象）→ 用它，`events` 若也给了，**追加**在模板事件之后（同 id 冲突则报错）
2. 只有 `taskId` → 用该任务目录的 `template.json`（现行为）
3. 都没有，但有 `events` → 用**从脚本推导的最小骨架**（slot 来自 `script.json` 的槽位）+ 传入事件
4. 都没有 → 报错（文案照抄 `ZeroEventsError` 的引导，但要说清「可以传 events 自己做」）

### 4.2 最小骨架从哪来

`script.json` 已经带槽位与文本（`clone.script` / `loadScriptInput` 的输出）。构造：

```ts
{ schemaVersion, fps, ratio, slots: script 的槽位（chars 按文本长度兜底）, marks: [], events: [] }
```

这样 `resolveTemplate` 不用改一行 —— 它只认 `template.slots` + `events`。

### 4.3 校验复用

`events` 必须过 `validateTemplate` 里 `anchor()` 的同一套规则（`cue` / `word` / `edge` / `offsetMs` / `text`；
不认识的字段报错并附**完整 `events[0]` 示例**——这段已有，直接复用）。
建议把 `validateTemplate` 拆出 `validateEvents(events, slots, marks, fps)`，`validateTemplate` 内部调用它。

### 4.4 来源标记

`build.ts` 的构建记录 `inputs` 增加 `eventsOrigin: 'template' | 'agent'`；返回结果与 `03_剪辑交付说明` 之类不强制改。

### 4.5 错误文案

「没有模板 + 没有 events」时：

```
这个任务没有可用模板，也没有给 events：复刻片至少要有动效事件才能出片。
两条路：① 用 clone.read（depth: full、force: true）重新读片后跑 clone.template；
② 直接按结构卡把动效写成 events 传进来（每项需要 at 锚点，见示例 {…}）。
```

## 5. 不在范围内

- **不要**改读片的核对逻辑（7 条全降级是另一个问题，会单独做）。
- **不要**让 `clone.template` 在 0 事件时静默返回空模板 —— 那是另一张单（降级模板 A）。
- **不要**动自定义层（`render.preview` / custom）的既有接口。
- **不要**改 `resolveTemplate` 的解析规则。

## 6. 测试要求（离线，不真调模型）

加在 `plugins/clone/test/`（参考 `build.test.ts` 现有 fake render host 用例）：

| 用例 | 断言 |
| --- | --- |
| 无模板 + 合法 `events` + 脚本 + 配音 | 出片成功；`inputs.eventsOrigin === 'agent'` |
| 无模板 + `events` 锚点写错（未知字段） | 报中文错误，且错误里带完整 `events[0]` 示例 |
| 无模板 + 无 events | 报「没有可用模板，也没有给 events」，**不产出任何 mp4** |
| 有模板 + 追加 `events` | 模板事件与追加事件都在最终时间线里；id 重复报错 |
| 有模板（不给 events） | 与改动前完全一致（回归） |

## 7. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

人工验收（真机 + 真模型）：跑一次读片 0 事件的片子，让智能体直接给 events 出片，确认成片有动效且构建记录标 `agent`。

## 8. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`feat(clone): clone.build 支持直接给事件，模板改为可选（复刻自由化）`
- 同步更新 `docs/KNOWN-ISSUES-CLONE.md`（新增一条「模板硬闸门」并标已修）
