# 任务书 · 生成器改为「按读片结果写关键帧」（原语动效，不做组件库）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude Opus 5.5（账号 B） ｜ 开始：2026-10-29 02:01 ｜ 完成：2026-10-29 02:51（`3352d80`）

## 0. 一句话

我们的目标是**复刻某一条具体参考片**，不是造组件库。所以生成器不该「选组件」，而该**把读片结果翻译成原语关键帧**：
`typo:Flow` + `typo:Motion`（位移/缩放/透明度/擦除 + 时序）/ `visual-track` 的 clip + Motion。

## 1. 事实（实测，别再查）

- hypit CLI 内置的只有**原语**：`text-fine`（Flow/Point/Path/**Motion**/Style）、`visual-track`（Track+clip+**Motion**）、`caption`、`film`、`html-program`
- **没有** `steps`/`points`/`chat`/`ranking`/`breakdown`/`balance`/`compare`/`quote`/`stat`/`transition` 这些场景组件
- 我们的 14 个组件在 hypit 里不存在（是 `adu-motion-video` 的移植）；hypit 的示例组件（`@example/chat-scene`）在 examples 里、未发布、不可分发
- **motion 可用**：同一条片，加回一个 `typo:Motion`（`at=0 y=60 opacity=0` → `at=20 y=0 opacity=1`）就看到了升起动画
- **唯一真 bug 是 `typo:Stroke`**（`width=4 placement=outside` 会吞掉字形填充）——已在 ② 移除

## 2. 要做什么

### 2.1 生成器：事件 → 关键帧

`plugins/clone/src/hypit/svml.ts`：

```ts
export interface MotionSpec {
  kind: 'rise' | 'wipe' | 'settle' | 'pop' | 'slide'
  from?: 'bottom' | 'top' | 'left' | 'right'
  startFrame: number        // 相对 occurrence 窗口
  durationFrames: number    // 由 420ms×fps/1000 换算，最少 6 帧
  easing?: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out'
}
export function motionSpecOf(e: ClipEvent, fps: number): MotionSpec | undefined
```

默认规则（v1，简单可预期；不是组件库）：

| 事件 | 关键帧序列 |
| --- | --- |
| `headline` / 大字 | `rise`：`at=start y=60 opacity=0` → `at=start+dur y=0 opacity=1` |
| `caption` | `wipe`：`at=start clip-left=100` → `at=start+dur clip-left=0` |
| `sticker` / 贴纸 | `pop`：`at=start scale=0.7 opacity=0` → `at=start+dur scale=1 opacity=1` |
| 段落首帧（每个 Window 的第 1 条） | `settle`：`at=start scale=0.94 opacity=0` → `at=start+dur scale=1 opacity=1` |
| 其它 | 无 motion（静态） |

要求：
- 输出 `<typo:Motion>` + `<typo:ItemKeyframe>`，**`at` 是窗口内的相对帧**，且 `start + duration ≤ 窗口帧数`（否则按窗口缩短并记 warning）
- **不输出 `typo:Stroke`**（保留 ② 的修复）
- easing 只能输出四个合法值
- 同一 `at.cue` 的多条事件，`startFrame` 依次错开 `durationFrames/2`，避免全挤在第 0 帧

### 2.2 保留脚手架模式

员工/人工想自己写时，`buildViaHypit({ scaffoldOnly: true })` 仍只出骨架 + 占位注释（② 已有）。本次只把「自动模式」从静态改为动效。

## 3. 不要做

- 不要做组件库、不要移植 `steps`/`points` 等场景组件
- 不要动 `render-kit`（冻结）
- 不要动 `read.ts`
- 不要输出 `typo:Stroke`、不要用非白名单 easing
- 不要试图做「按参考片逐帧比对」的自动校准（这版只做规则化关键帧）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

单测：

| 用例 | 期望 |
| --- | --- |
| 3 段（headline + caption + sticker） | 各自生成 motion，`at` 在窗口内、`start+dur ≤ 窗口` |
| 窗口很短（< 6 帧） | 缩短 duration 并记 warning，不生成越界关键帧 |
| 同 cue 两条事件 | `startFrame` 错开 |
| easing 非法输入 | 规整为 `ease-out` + warning |
| 输出扫描 | 不含 `typo:Stroke`、不含非法 easing 字符串 |

**真机（必须）**：跑一条 15 秒片，抽 3 个时间点（motion 前/中/后）证明**元素确实在动**；贴帧图与路径。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(clone): 事件按规则写原语关键帧（rise/wipe/pop/settle），不做组件库`
- 更新 `docs/TASKS.md`；`docs/CLONE-HYPIT-BRIDGE.md` 顶部加一行说明「复刻=原语关键帧，不是组件映射」
