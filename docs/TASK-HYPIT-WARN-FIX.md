# 任务书 · 修误导性告警：有动效却报「脚手架静态版出片（无组件动效）」

> 状态：**正在做** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude Sonnet 5.5 账号 A ｜ 开始：2026-10-29 01:58 ｜ 完成：—

## 0. 一句话

`3352d80` 之后生成器会写规则化关键帧（`rise`/`wipe`/`pop`/`settle`），但 `run.ts` 的告警仍按「有没有组件实例」判断，
于是**明明有动效**却返回「本次用脚手架静态版出片（无组件动效）」。这会误导排障与验收，改成按真实情况说。

## 1. 证据（真机）

```json
RESULT: {"ok":true, "warnings":["员工还没按 hypit skill 写 film.svml：本次用脚手架静态版出片（无组件动效）"]}
```

而同一份 `film.svml` 里明确有：

```xml
<typo:Motion id="m-ev-h1">
  <typo:ItemKeyframe at="0"  y="60" opacity="0"/>
  <typo:ItemKeyframe at="13" y="0"  opacity="1" easing="ease-out"/>
</typo:Motion>
```

抽帧也证明元素在动（第 2 帧空白 → 第 7 帧半透明偏下 → 第 15 帧到位）。

## 2. 要做什么

`plugins/clone/src/hypit/run.ts`（及 `svml.ts` 若需要导出判定）：

| 情况 | 告警文案 |
| --- | --- |
| 自动模式，且 `film.svml` 含 `typo:Motion` | `本次用规则化关键帧出片（rise/wipe/pop/settle）` |
| 纯脚手架（`film.svml` 里还留着 `SCAFFOLD_PLACEHOLDER`） | `员工还没改写 film.svml：本次用脚手架静态版出片（无动效）` |
| 员工改写过（无占位）且无 motion | **不告警** |

要求：
- 判定改用「是否存在 `SCAFFOLD_PLACEHOLDER`」+「是否存在 `<typo:Motion`」，**不要**再用「有没有组件实例」
- 保持 `warnings` 数组语义不变（只影响说明文字），不影响 `ok` / `buildId`
- 顺带把 `svml.ts` 顶部注释里「脚手架静态版」的描述与新行为对齐

## 3. 不要做

- 不要改关键帧生成逻辑（`motionSpecOf` 等）
- 不要动 `plugins/render-kit`、`read.ts`
- 不要新增依赖

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

单测（三条，对应上表三行）：

| 用例 | 期望 |
| --- | --- |
| 自动模式 + 有 motion | 告警含「规则化关键帧」，**不含**「静态版」 |
| 只有占位注释 | 告警含「脚手架静态版」 |
| 员工改写 + 无 motion | `warnings` 为空 |

真机：跑一次 `buildViaHypit`，贴出 `warnings` 实际内容（应为「规则化关键帧」那条）。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(clone): 告警按实际出片方式说明（关键帧 / 脚手架静态 / 员工改写）`
- 更新 `docs/TASKS.md`
