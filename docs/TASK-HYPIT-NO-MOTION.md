# 任务书 · `.svml` 生成器不再生成 motion（静态但清晰）

> 状态：**正在做** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude Sonnet 5.5（账号 A） ｜ 开始：2026-10-29 00:06 ｜ 完成：—

## 0. 一句话

按 [ADR-004](./adr/ADR-004-render-ownership.md)：渲染归 hypit、组件自带动效；我们的生成器**只生成静态但正确的 `.svml`**。
现在它还会生成 motion 关键帧，导致两个真 bug（文字发暗、`emphasis` 直接让 plan 失败）。本单把 motion 生成去掉。

## 1. 证据（真实复现）

**① `emphasis` 让 hypit 直接拒绝出片**（干净输入 `3 段文案 + 正确时间窗`）：

```
× ev-h2:text:render: Producer @hypit/text-fine@1#render-fine-text-occurrence failed:
  ev-h2.ev-h2.motion animation cannot change color.
```
（text-fine 只允许在 `Sequence` 单元级改 color，不允许 occurrence 级）

**② 白字被渲染成深灰（≈10% 不透明度）**：
- 干净输入 → 深色文字；
- 再把 `look.svs` 加 `fill: #ffffff` 重渲 → **依然深色**；
- 结论：不是 fill，是 motion 的 opacity 曲线没落在 `during` 窗口内（keyframe 的 `at` 写死 14/16 帧，窗口却是 0–112）。

## 2. 要做什么

`plugins/clone/src/hypit/svml.ts`：

1. **停止输出 `<typo:Motion>` 与所有 keyframe**（`motion` 映射整体关闭）。
   - 保留 `ClipMotion` 类型与 `normalizeEasing`（将来重开要用）；
   - 调用方传入 `motion` 时忽略并在 `warnings` 记一条：`「motion 已按 ADR-004 忽略：<event id>」`。
2. 文字样式改为**静态高对比**：`typo:Style` 里 `<typo:Fill color="#ffffff"/>`（caption 用 `#ffd400` 时保持），
   去掉 `Stroke` 的极端值（`width<=4`，`placement="outside"`）。
3. 更新 `svml.test.ts`：
   - 之前断言「生成 motion」的用例删掉或改为断言「**不**生成 motion」（同输入不含 `<typo:Motion`）；
   - 新增：`motion` 传入时 `warnings` 含一条说明、输出里无 `typo:Keyframe`。

## 3. 不要做

- 不要动 `plugins/render-kit`（ADR-004 已冻结）
- 不要动 `plugins/clone/src/read.ts`
- 不要试图「修好」opacity 曲线或 color 动画（那是 hypit 组件的事）
- 不要改 `run.ts` 的调用/回退逻辑

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-clone test
pnpm build
```

**真机**（必须，命令已可用）：

```powershell
# 干净输入（3 段文案 + 正确时间窗），用真实 hypit 出片
node --import tsx <driver>.mts <workDir>
```
期望：`plan` 通过（`Producer failures 0`）、`build` 成功、抽帧**文字为白色且清晰可见**（不是深灰）。
把抽帧图路径与 `RESULT: {"ok":true,...}` 贴进 commit message。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(clone): 按 ADR-004 停止生成 motion，SVML 只出静态高对比文字`
- 更新 `docs/TASKS.md`
