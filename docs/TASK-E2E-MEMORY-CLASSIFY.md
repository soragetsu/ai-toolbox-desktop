# 任务书 · `custom-e2e` 的 `g-memory` 用例一直红（内存分配失败被当成 frame 失败）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：**K3.1 Pro** ｜ 接手人：Kimi ｜ 开始：2026-10-28 06:17 ｜ 完成：2026-10-28 06:32

## 0. 一句话

`plugins/render-kit` 的测试套件现在**整体是红的**，唯一失败的是已知的 `g-memory` 用例：
V8 抛 `RangeError: Array buffer allocation failed`，被记成 `stage: "frame"` 的错误，
而断言允许的是 `memory / crashed / timeout`。要么把它归类为 `memory`，要么放宽断言 —— 选一个并写清理由。

## 1. 证据（本机实测，`pnpm --filter @toolbox/plugin-render-kit test`）

```
✖ 自定义层端到端：示例预览 + 守卫 / 拦截 / 超时报告 + 叠进成片两次一致
AssertionError: {"layer":"g-memory","stage":"frame","frame":0,
  "message":"RangeError: Array buffer allocation failed","where":…}
```

这在 `docs/KNOWN-ISSUES-CLONE.md` §4「已知取舍」里就写着（自定义层真机阻塞项），一直没清。
**它会让任何人跑这套测试都看到红**，等于把真回归和已知噪音混在一起。

## 2. 目标

1. 判定并实现：`Array buffer allocation failed`（以及同类 OOM / allocation 失败）应归到 `memory` 阶段还是在 `frame` 阶段带 `memory` 标记。
2. 该用例恢复绿色，且**仍然能抓到真正的 frame 失败**（不要为了绿就删断言）。
3. 在 `docs/KNOWN-ISSUES-CLONE.md` §4 把这条从「已知取舍」移到「已修」。

## 3. 建议做法

- `plugins/render-kit/src/custom-render.ts`（或产生 stage 的那处）：捕获渲染异常时按错误类型映射，
  `RangeError` + `/allocation|out of memory|heap/i` → `stage: 'memory'`（保留原 message 与 frame）。
- 测试里保留原断言（`memory|crashed|timeout`），并新增一条：人为注入一个真正的 frame 错误 → 仍报 `frame`。
- 若判断「归到 memory 会掩盖真问题」，就改成断言接受 `frame` 但要求 `message` 含 allocation —— **必须在提交信息里说明为什么选这个**。

## 4. 不要做

- 不要删用例、不要 `skip`
- 不要降低抽样帧数或超时上限
- 不要动 `custom.ts` / `png.ts` 的确定性检查逻辑（另一张单刚改完）
- 不要动 `plugins/clone`、`packages/agent`

## 5. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/plugin-render-kit test      # 必须全绿
pnpm build
```

## 6. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(render-kit): 分配失败归为 memory 阶段，custom-e2e 恢复绿色`
- 更新 `docs/KNOWN-ISSUES-CLONE.md` §4 与 `docs/TASKS.md`
