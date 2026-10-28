# 任务书 · 组件引导的四个关键用例在 Windows 上被 skip（`skip: !posix`）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude（账号 A） ｜ 开始：2026-10-28 20:00 ｜ 完成：2026-10-28（20f3ea9）

## 0. 一句话

`4df58ae` 把组件引导做完了，但**最关键的四个用例在 Windows 上直接跳过**（`{ skip: !posix }`），
而 Windows 是我们的出货平台 —— 等于「确认令牌 / 安装 / 超时 / 已安装」这条安全路径**在真机平台上零覆盖**。

## 1. 现状（实测）

`pnpm --filter @toolbox/desktop test` → `skipped 5`（之前是 1），跳过的正是：

```
﹣ 伪造 / 过期 / 复用的 token 调 installOfficial：拒绝，不执行任何命令  # SKIP
﹣ 安装成功：写 install-<id>.log（installedBy + 命令 + stdout），返回 ok:true，并重新探测为已安装  # SKIP
﹣ 安装超时：返回 ok:false，日志保留，不卡住  # SKIP
﹣ 已安装：不再下发 confirmToken；installedBy 从日志读出  # SKIP
```

原因：`apps/desktop/src/main/components.test.ts:19` `const posix = process.platform !== 'win32'`。

实现侧其实是**跨平台**的（`components.ts:103` `IS_WIN`、`:135` 找 `.exe/.cmd`、`:149` 对非 `.exe` 用 `shell`），
所以跳过不是「不能测」，是「用例用了 POSIX 的假命令」。

## 2. 目标

1. 这四个用例在 **Windows 上真的跑起来**，且**不依赖网络、不依赖真装 hypit**：
   - 用「假命令」注入：把 `installOfficial` 实际执行的命令行改成可注入的（`opts.run?: (cmd) => Promise<ExecResult>` 或测试内改写清单里的 `installCommand` 为 `cmd /c echo …`）。
   - 断言 token 校验、日志落盘、超时、`installedBy` 三条路径。
2. 保留 POSIX 覆盖（CI 上跑同一份用例）。
3. 若某条确实只能 POSIX 跑，用 `skip: process.platform !== 'xx'` **并写明原因**，不要用 `!posix` 一刀切。

## 3. 不要做

- 不要为了让测试过而放宽 token 校验
- 不要真的执行 `npx skills add …`（联网安装）
- 不要动 `components.json` 里的官方命令
- 不要动渲染层

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test     # 期望 skipped ≤ 1（只剩真需要 POSIX 的那条，或全跑）
pnpm build
```

**必须贴出 Windows 上的测试输出**（证明那四条不再是 SKIP）。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`test(desktop): 组件引导四条关键用例在 Windows 上真跑（注入假命令）`
- 更新 `docs/TASKS.md`
