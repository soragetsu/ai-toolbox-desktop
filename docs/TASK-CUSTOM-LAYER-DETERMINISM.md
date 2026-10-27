# 任务书 · 自定义动效层「同一帧两次渲染不一致」与 main.js 编码问题

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude（账号 B） ｜ 开始：2026-10-28 ｜ 完成：2026-10-28（结论与证据见 AGENT-DRIVEN-CREATION.md「自定义层确定性自检：不一致从哪来」）

## 0. 一句话

智能体手写的动效层（`window.__frame(f, ctx)`）在出片前的确定性自检里被判「同一帧两次渲染不一致」，成片直接失败；
同时 `main.js` 被读成 `invalid UTF-8`。要做的是**查清到底是脚本有跨帧状态，还是自检本身有 bug**，并让报错能定位。

## 1. 现状与证据（任务 task_mvr3ptut_1，2026-10-28 04:1x）

```
[出错] clone.build 出错
{"error":"Error: 自定义层 motion/ai-temp 不确定（同一帧两次渲染不一致）失败（第 263、293、302 帧）：
 第 263、293、302 帧两次渲染结果不一致（换窗口、倒序渲染；共比了 15 帧）；
 建议：同一帧两次画得不一样：__frame 不要依赖上一帧留下的状态（每帧从 f 重新算…"}
```

```
[出错] read 出错
{"error":"Error: cannot read \"…\\motion\\ai-temp\\main.js\": invalid UTF-8 text"}
```

代码位置：`plugins/render-kit/src/custom.ts`（`nondeterministic: '不确定（同一帧两次渲染不一致）'`，约 174 行标签，检查逻辑在同一文件）；
页面运行时在 `custom-page.ts`，宿主在 `host.ts`，截帧在 `png.ts`。

## 2. 目标（可验收）

1. **定性**：判断不一致的来源并用证据支撑（两者的区别要写进代码注释或 `docs/AGENT-DRIVEN-CREATION.md`）：
   - (a) 脚本确实有跨帧状态（例如 `__frame` 里用了模块级变量 / `Date.now()` / 上一帧残留 canvas）
   - (b) 自检本身的比较有 bug（两次渲染用了不同尺寸 / DPI / 不同滚动位置 / PNG 编码差异 / 窗口未等字体与图片 settle）
2. **报错可定位**：失败时给出每帧的**像素差异比例**与两次截图的落盘路径（`…/nondeterministic/f263-a.png`、`f263-b.png`），
   让智能体自己能看出「差在哪个角」。当前只有帧号，没法自查。
3. **编码问题说清**：读 `main.js` 时检测 BOM / UTF-16 并给出可执行提示
   （「这个文件是 UTF-16LE，请用 UTF-8 保存」），不要只说 `invalid UTF-8 text`。
4. 纯确定性脚本必须照常通过（回归），且**不要**改成「差异小就放过」——除非写 ADR 说明阈值依据。

## 3. 不要做

- 不要动 `packages/agent/src/shell-rules.ts` / `builtin-policy.ts`（Kimi 正在改，见 TASK-SHELL-ARTIFACT-INSPECT）
- 不要动 `plugins/clone`、`plugins/office`
- 不要为了「让它通过」而放宽确定性抽样帧数或差异阈值
- 不要把这两条错误降级成 warning（出片质量依赖它）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-render-kit test
pnpm build
```

新增用例（`plugins/render-kit/test/custom*.test.ts`，用现有假 Electron / Chrome 夹具）：

| 用例 | 期望 |
| --- | --- |
| `__frame` 里用模块级计数器 | 判不确定，错误含「像素差异 x%」与两次 PNG 路径 |
| `__frame` 纯函数、只依赖 `f` | 通过（回归） |
| `main.js` 存成 UTF-16LE（带 BOM） | 报错明确说是 UTF-16 并给出处理建议 |
| 两次渲染使用同一窗口、同一尺寸 | 不再出现「换窗口」造成的假差异（若确实是这个原因） |

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(render-kit): 自定义层不确定性给出差异证据，main.js 编码错误说明具体编码`
- 更新 `docs/KNOWN-ISSUES-CLONE.md` + `docs/TASKS.md` 状态
