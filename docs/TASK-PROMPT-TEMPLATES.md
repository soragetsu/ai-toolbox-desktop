# 任务书 · 提示词分块 + 轴（换一个轴值就是一个新变体）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude（账号 A） ｜ 开始：2026-10-28 ｜ 完成：2026-10-28

## 0. 一句话

我们生成素材的提示词是「每次自由写一段」，一致性靠模型自觉；hypit 的做法是**分块模板 + 轴参数**（实测它的 `speaker-v1.svs`）。
照它的思路自己实现一份（TS 常量，不抄它的 `.svs` 语法与原文）。

## 1. 现状

- `plugins/clone/src/script.ts`、`assets.ts` 里提示词是**运行时拼的散文**；
- 同一段文案重跑两次，镜头/机位描述会漂；
- 想「同表演、换机位出 100 条」时没有可用参数。

## 2. 要做什么

### 2.1 新增 `plugins/clone/src/prompts/`（模板 + 渲染器）

```ts
// prompts/types.ts
export interface PromptTemplate {
  id: string
  defaults: Record<string, string>            // 轴默认值
  blocks: Array<
    | { id: string; order: number; fixed: string }
    | { id: string; order: number; axis: string }
    | { id: string; order: number; slot: string }   // 运行时填空（如 dialogue）
  >
  choices: Record<string, Record<string, string>>   // axis -> value -> 文案
}

// prompts/render.ts
export function renderPrompt(t: PromptTemplate, values: Record<string, string>): string
//   - 按 order 升序拼段落；段落间空行
//   - axis 未给值走 defaults；缺 choice 报可执行错误（列出可用取值）
//   - slot 未给值报错
```

### 2.2 落地两个模板（够用即可，不要堆）

| 模板 | 用途 | 轴 |
| --- | --- | --- |
| `talk-head` | 人像口播镜头 | `composition`（soft-locked / flexible-ugc）、`camera`（none / handheld）、`performance`（natural-explainer / energetic） |
| `product-shot` | 商品/静物图卡 | `angle`（flat-lay / 45-degree）、`lighting`（soft / hard）、`mood`（clean / warm） |

文案自己写（中文或英文都行，**不要复制 hypit 的模板原文**）。

### 2.3 接入

- `clone.assets` 生成图片/视频时改为 `renderPrompt(...)`；
- `clone.script` 的「镜头描述」部分同样走模板；
- 事件/槽位里可以带 `axes` 覆盖默认值（例如 `"axes": { "camera": "handheld" }`）。

## 3. 不要做

- 不要动 `plugins/clone/src/read.ts`（另一张单在改）
- 不要动 `plugins/render-kit`（另一张单在改）
- 不要引入 hypit 的 `.svs` 语法或抄它的模板文本
- 不要改 `template.json` / `script.json` 的既有字段（只许追加 `axes`）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

新增单测：

| 用例 | 期望 |
| --- | --- |
| 两个模板默认值 | `renderPrompt` 输出稳定（快照测试，同一输入逐字节相同） |
| 换 `camera=handheld` | 只出现 1 处差异段落，其它段落与默认逐字节一致 |
| 缺 `choice` | 报错并列出可用取值 |
| 缺 `slot` | 报错说明哪个 slot |
| 连跑 5 次同输入 | 5 次输出完全一致（证明不再是模型自由发挥） |

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(clone): 提示词改分块模板 + 轴参数（同输入逐字节稳定）`
- 更新 `docs/TASKS.md`；在 `CLONE-HYPIT-BRIDGE.md` §5 补「已实现」
