# 任务书 · 运动语义六态（让「逐个点亮 / 逐字变红 / 数字滚动」能被表达）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：**K3.1 Pro** ｜ 接手人：Kimi ｜ 开始：2026-10-28 22:27 +0800 ｜ 完成：2026-10-28 22:55 +0800

## 0. 一句话

我们的复刻只能表达「出现 / 切换 / 保持」，所以原片的「色点逐个点亮、关键词逐字变红、数字滚到目标」全丢了 ——
给事件加一个可选 `motion` 字段，先让**渲染侧真的会做这六种动效**。设计见 [CLONE-HYPIT-BRIDGE](./CLONE-HYPIT-BRIDGE.md) §4。

## 1. 现状（真机数据）

`task_mvs2v6kg_1` 的 `template.json`：53 个事件，kind 只有 `enter 16 / change 31 / hold 6`；
`settings` 里 9 种 `system`，**没有任何字段描述「怎么动」**。所以 `render-kit` 只能画静态帧序列。

## 2. 要做什么（只碰渲染侧，不碰读片）

### 2.1 事件 schema（**只加可选字段**，向后兼容）

```ts
export interface EventMotion {
  kind: 'stagger' | 'reveal' | 'emphasis' | 'transition' | 'count' | 'follow'
  staggerMs?: number      // stagger：子元素间隔，默认 60
  from?: 'bottom' | 'top' | 'left' | 'right' | 'center' | 'scale'
  durationMs?: number     // 默认 420
  easing?: string         // 复用 render-kit 现有 easing 名；默认 'out-quint'
  target?: 'block' | 'items' | 'words'   // 作用对象
}
// ClipEvent 增加 motion?: EventMotion
```

放在 `plugins/render-kit/src/types.ts`（或现有事件类型所在文件），**不要改 `plugins/clone/src/read.ts`**（另一张单正在改它）。

### 2.2 六种实现（`plugins/render-kit/src/`）

| kind | 行为 | 作用对象 |
| --- | --- | --- |
| `stagger` | 子元素按 `staggerMs` 依次入场 | `items` |
| `reveal` | 遮罩内逐字/逐行揭开 | `words` |
| `emphasis` | 关键词变色/加粗/脉冲一次 | `words` |
| `transition` | 两屏之间推/擦/叠 | `block` |
| `count` | 数字 0 → 目标滚动 | `block` |
| `follow` | 元素跟随主体位置（给坐标即可） | `block` |

未指定 `motion` 时行为与现在完全一致（关键回归点）。

### 2.3 `clone.build` 透传

`plugins/clone/src/build.ts` 把事件里的 `motion` 原样传给 render-kit（不解释、不校验语义，只做结构校验）。

## 3. 不要做

- 不要动 `plugins/clone/src/read.ts`（`TASK-VERIFY-EVIDENCE-POOL` 正在改这个文件）
- 不要让 `motion` 变成必填，也不要改现有事件的渲染结果
- 不要引入第三方动画库（现有 easing 够用）
- 不要碰 `packages/office` 与渲染层

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-render-kit test
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

新增单测：六种 kind 各一条（**帧号可断言**：例如 `stagger` 第 3 个子元素在第 2×`staggerMs`+`durationMs` 内完成），
外加一条「无 motion 时输出与旧版逐帧一致」的回归。

**样片（人工，必须贴路径）**：用同一段文案各渲一条 3 秒 mp4（六条），放在 `docs/samples/motion/`，在工单末尾列出路径。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(render-kit): 事件运动语义六态（stagger/reveal/emphasis/transition/count/follow）`
- 更新 `docs/TASKS.md`；在 `CLONE-HYPIT-BRIDGE.md` §4 末尾补「已实现」与样片路径

## 6. 三秒样片

- `docs/samples/motion/stagger.mp4`
- `docs/samples/motion/reveal.mp4`
- `docs/samples/motion/emphasis.mp4`
- `docs/samples/motion/transition.mp4`
- `docs/samples/motion/count.mp4`
- `docs/samples/motion/follow.mp4`
