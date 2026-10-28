# 任务书 · `clone.buildViaHypit` + `.svml` 生成器（把我们的读片结果变成 hypit 的动效片）

> 状态：**已完成（代码与单测；真机待验）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude 子代理 ｜ 开始：2026-10-29 00:28 ｜ 完成：2026-10-29 00:42

> 交付记录：`plugins/clone/src/hypit/`（svml.ts / run.ts / tool.ts / svml.test.ts）+ `src/index.ts` 注册 `clone.buildViaHypit`。typecheck / plugin-clone test / build 全过，6 条单测过（`plugins/clone/src/hypit/svml.test.ts`，现已纳入 plugin-clone 的 test 脚本）。**真机未跑**：执行机没有真 hypit（只有 0.3.2 版本号桩脚本），也没有 `task_mvs2v6kg_1` 数据，须在装了 hypit 的机器上补跑 check → build → 帧截图。~~已知冲突：`apps/desktop/src/main/components.ts` 的 hypit 组件插件也注册同名 `clone.buildViaHypit`~~ 已解决（2026-10-29）：宿主那一个改名 `hypit.render`（只渲染现成 .svml/.svrun），`clone.buildViaHypit` 只剩本插件一个。

## 0. 一句话

我们已经有读片结果（`template.json` 的事件 + 词级时间）和素材（grsai 图 / 火山配音），也验证了 hypit 能**零外部费用**渲出中文动效片；
缺的是**把事件翻译成 `.svml` 并调 `hypit build`** 这一段。做完这条，「复刻动效」才算真的落地。

## 1. 已有的事实（别重新验证，直接用）

- 本机实测：`hypit 0.3.1`，纯动效片 `plan` 3 个请求全本地、43–60 秒出 450 帧 1080×1920
- 参考实现：`docs/CLONE-HYPIT-BRIDGE.md`
  - **§3 映射表**：我们的 9 类 `system` → hypit 组件（7 类可直接对上）
  - **§8 SVML 速查**：`during` 只能吃 `time:Window`；`within` 必须是 `space:Frame`；`font` 只能挂 `typo:Style`；
    easing 白名单只有 `linear|ease-in|ease-out|ease-in-out`；recipe 前缀用 `caption.*`；id 全局唯一；Sequence 需精确单元数
- 一条可跑的最小项目结构（照 `examples/semantic-composition` 精简）：
  ```
  <workspace>/hypit/
    package.json          { "hypit": { "project": true } }
    hypit.runtime.json    只含 html.local + media.local（无 provider）
    look.svs              film.main + caption.* 样式
    film.svml             由生成器产出
    film.svrun            author=film.svml, target=final.video
  ```

## 2. 要做什么

### 2.1 生成器（纯函数，可单测）

`plugins/clone/src/hypit/svml.ts`：

```ts
export interface HypitProjectInput {
  events: ClipEvent[]                 // 现有 template.json 的事件
  slots: Slot[]                       // 槽位 → 时间窗
  text: { slotId: string; text: string }[]   // 每段的文案（来自 script.json）
  canvas: { width: number; height: number }
  durationFrames: number
  fps: number
}
export function buildSvml(input: HypitProjectInput): { svml: string; warnings: string[] }
export function buildRuntimeProfile(): string   // 固定内容，本地 html.local + media.local
export function buildSvs(): string              // film.main + caption.hook/points/quote/accent
```

规则（v1 范围，别扩）：

| 我们的 system | 生成什么 |
| --- | --- |
| `sys-caption` / `caption` | `typo:Flow`（`caption.*` 样式，逐段窗口） |
| `headline` / `text-headline` | `typo:Flow`（大字样式 + `Motion`：上浮淡入） |
| `sticker` | `typo:Point`（小标签，跟随槽位） |
| `graphic` / `broll` / `person` | **v1 先跳过**，记 `warnings`（下一单接 visual clip） |
| 带 `motion.kind` 的事件 | 映射成 `typo:Motion`：`stagger→Sequence`（单元数已知时）、`reveal→clip-left/底`、`emphasis→color`、`count→（v1 跳过）`、`transition→（v1 跳过）`、`follow→（v1 跳过）` |

**必须处理的坑**（§8）：id 加前缀避免冲突（`ev-<id>`）、easing 只输出四个合法值、`during` 用 `time:Window`、
`within` 先声明 `space:Frame`、样式走 `caption.*`。

### 2.2 执行器

`plugins/clone/src/hypit/run.ts`：

```ts
export async function buildViaHypit(opts: {
  workDir: string                 // 我们的任务工作区
  input: HypitProjectInput
  onLog?: (line: string) => void
}): Promise<{ ok: true; mp4: string; buildId: string } | { ok: false; error: string; log: string }>
```

- 写项目文件到 `<workDir>/hypit/`（`package.json` / `hypit.runtime.json` / `look.svs` / `film.svml` / `film.svrun`）；
- 调 `hypit check` → `plan` → `build --follow` → `get --output final.video`；
- **全量 stdout/stderr 存** `hypit/build.log`，`buildId` 记进构建记录；
- `hypit` 不存在（`hypit version --json` 失败）→ 返回 `{ ok:false, error:'组件未安装' }`，**由调用方回退**。

### 2.3 工具注册与回退

`plugins/clone/src/index.ts` 注册 `clone.buildViaHypit`（`requiresApproval: false`，本地渲染不花钱）：

- 仅当检测到 hypit 时注册；未安装时不出现（避免模型乱调）；
- 失败或未安装 → 调用方回退现有 `clone.build`（render-kit），并在返回里说明用了哪条路。

## 3. 不要做

- **不生成素材**（不接 provider）：图和音由上游 `clone.assets` / `clone.voice` 出，本单不做
- 不碰 `plugins/clone/src/read.ts`（证据分组刚改完）
- 不碰 `plugins/render-kit`（运动语义刚合）
- 不做 Studio / 浏览器预览
- 不打包或代下载 hypit（红线见 ADR-003）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

单测（`plugins/clone/src/hypit/svml.test.ts`）：

| 用例 | 期望 |
| --- | --- |
| 3 段 caption + 1 headline | 生成 4 个 `typo:Flow`，id 不冲突，`during` 全指向 `time:Window` |
| 事件带 `motion.kind='reveal'` | 生成含 `clip-left` 的 `typo:Motion` |
| easing 非法值进输入 | 输出里被规整成合法值 + 一条 warning |
| graphic/broll 事件 | 不出现在 svml 里，进 `warnings` |
| 快照测试 | 同一输入两次生成逐字节相同 |
| hypit 不存在 | `buildViaHypit` 返回 `ok:false, error:'组件未安装'`，不抛错 |

**真机（必须）**：拿一条真实任务的 `template.json`（例如 `task_mvs2v6kg_1` 的）生成项目 → `hypit check` 通过 → build 出 mp4 →
贴路径与帧截图；确认三段里的动效**肉眼可见**（不是静态字）。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(clone): 事件生成 .svml 并调 hypit 渲染（失败回退 render-kit）`
- 更新 `docs/TASKS.md`、`docs/CLONE-HYPIT-BRIDGE.md`（§3 表格标注哪些已实现）、`docs/DSH.md` 一句话
