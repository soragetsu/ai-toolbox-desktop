# 任务书 · 自定义动效层「跨帧状态」防在出片前（静态预检 + SKILL 写法）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude（账号 B） ｜ 开始：2026-10-28 17:12 ｜ 完成：2026-10-28

## 0. 一句话

上次只**定性**了「智能体写的 `__frame` 有跨帧状态」，就到此为止；现在要让它**一次写对**：
出片前静态扫一遍脚本，命中可疑模式就直接给可执行的中文错误，并把正确写法写进 SKILL。

## 1. 证据

`docs/TASKS.md` 的 CUSTOM-LAYER-DETERMINISM（已完成）结论：

> 定性指向脚本跨帧状态，原脚本未复核。

实测报错（`task_mvr3ptut_1`）：

```
自定义层 motion/ai-temp 不确定（同一帧两次渲染不一致）失败（第 263、293、302 帧）：
第 263、293、302 帧两次渲染结果不一致（换窗口、倒序渲染；共比了 15 帧）
```

逐帧比对的成本很高（要渲两遍、还要判差异），而「脚本里有没有跨帧状态」是**静态就能查**的。

## 2. 目标

1. 在 `plugins/render-kit` 里加一个纯函数静态预检（例如 `lintCustomScript(source: string): {line:number; code:string; message:string}[]`），
   扫 `layer.json` 指向的脚本（默认 `main.js`），只报**高置信**模式：
   - 模块级可变状态被 `__frame` 读或写（`let` / `var` 在顶层声明，`__frame` 内部读写）
   - `Date.now()` / `new Date()` / `performance.now()` / `Math.random()` / `crypto.randomUUID()`
   - `requestAnimationFrame` / `setTimeout` / `setInterval`（跨帧时序）
2. `render.preview` 与 `render.layer` 的 custom 路径**先跑预检**：命中就抛可执行错误（带行号与修正建议），不要等到逐帧比对失败。
3. 更新 `plugins/render-kit/skills/render-custom-layer/SKILL.md`：加「禁止清单」与「每帧从 `f` 重算」的最小正确写法。
4. 预检可关（参数或设置），且**纯函数脚本不得误报**（回归）。

## 3. 不要做

- 不要改逐帧比对的抽样帧数 / 差异阈值（那是上一次的结论）
- 不要改编码与 overlay
- 不要动 `plugins/clone`、`plugins/office`、`apps/desktop/src/renderer`（别人在做）
- 不要用正则做粗糙匹配就上线：误报会让正常脚本写不了（要有白名单与测试）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-render-kit test
pnpm build
```

新增用例：

| 用例 | 期望 |
| --- | --- |
| 顶层 `let t = 0`，`__frame` 里 `t += 1` | 命中并给出行号 |
| `__frame` 里 `Math.random()` | 命中 |
| 纯函数 `__frame(f)`（只读 `f`，不碰外部） | 不误报 |
| `requestAnimationFrame` 出现在脚本里 | 命中 |
| 预检关闭时 | 直接放行 |

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`feat(render-kit): 自定义层脚本静态预检（跨帧状态/随机/时钟）+ SKILL 写法`
- 更新 `docs/TASKS.md`；如果发现「逐帧比对」本身还有假阳性，一并写进 commit message
