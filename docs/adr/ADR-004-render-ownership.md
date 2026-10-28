# ADR-004 · 渲染归属：交给 hypit，我们自己的渲染冻结

> 状态：**已采纳（Accepted）** ｜ 日期：2026-10-28 ｜ 关联：ADR-003、`docs/CLONE-HYPIT-BRIDGE.md`

## Context

复刻链路里「动效」反复返工了三次：我们的 `render-kit` 补六态运动语义 → 改走 hypit 生成 `.svml` → 又发现生成器的时间曲线/颜色映射坏了。

根因不是某一处 bug，而是**同时在维护两套渲染**：我们自己的 14 个组件（移植的，缺 `circle-layout`、缺过程动画）
和 hypit 的完整组件库。补我们那一套要几周，而且追不上。

## Decision

1. **渲染归 hypit**：组件编排、动效、Studio 审阅都由 hypit 提供。我们不再手写 motion keyframes。
2. **我们自己的 `render-kit` 冻结**：已完成的能力（六态运动语义、逐帧确定性、自定义层）保留可用，但**不再新增特性**，只作离线兜底（hypit 没装 / 调用失败时）。
3. **`clone.buildViaHypit` 不生成 `motion`**：只生成「静态但正确」的 `.svml`（文字、时间窗、样式、组件选择），动效由 hypit 组件自带。
   - 生成器里 `motion` 相关映射与关键帧生成**移除**（保留类型与解析，便于将来重开）。
4. **组件不全不是要补的事**：我们缺的组件由 hypit 生态提供；`sys-graphic` / `broll` / `person` / `circle-layout` 等先不进 `.svml`，记 `warnings`。

## Consequences

- 正面：不再有「两套渲染」的重复投入；hypit 的组件完整度直接可用；我们的精力回到读片、脚本、素材、审批与交付。
- 负面：依赖用户装 hypit 组件（未装则回退到我们冻结的渲染，画质与动效会明显下降，需在界面上说明）。
- 负面：`.svml` 的能力上限由 hypit 决定，我们无法单方面加新动效类型。
- 待办：`HYPIT-BUILD` 里那两个已复现的 bug（`emphasis` 生成 color 关键帧导致 plan 失败、opacity 曲线未在窗口内到达 1）**不再修**，改为移除 motion 生成后自然消失。

## 明确不做

- 不补我们自己的组件库（不做 `circle-layout` 等）
- 不再给 `render-kit` 加新动效/新组件
- 不为生成器写复杂的 motion 曲线映射

## Skill 结合方式（2026-10-28 追加）

hypit 的 `skills/hypit`（28.7KB SKILL.md + references）就是给 agent 用的**组件知识库**：
`reference-video.md`（怎么读片）、`script-and-time.md`（怎么拆时间）、`component-design.md`（怎么划组件边界）、
`vocabulary` 命令（查已安装 Surface 的属性）。

所以「结合 skill」= **让员工自己写 `.svml`**，而不是我们把这套知识硬编码进生成器：

| 环节 | 谁做 |
| --- | --- |
| 读片 / 文案 / 时间锚点 | 我们（`clone.read` 输出 events + 词级时间） |
| 组件选择与编排（`.svml`） | **员工 + hypit skill**（照 references 写） |
| 渲染 | hypit CLI |
| 生成器（`svml.ts`） | 降级为**脚手架**：给骨架（canvas / Frame / 时间窗 / 样式 / runtime），组件实例由员工补 |

这样：
- 我们不维护组件知识与 motion 曲线（那是 skill + 组件包的事）；
- 换 hypit 版本时，skill 自带迁移说明，我们不用跟；
- 员工的所有产物（`.svml`）留在任务工作区，可审阅、可复用、可 diff。