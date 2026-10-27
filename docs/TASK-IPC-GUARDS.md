# 任务书 · 应用启动时的 IPC 噪音 + `files:readText` 没有路径围栏

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude（账号 A） ｜ 开始：2026-10-28 ｜ 完成：2026-10-28（commit 61ac072；未跑 pnpm dev 人工项，符号链接逃逸用例本机跳过）

## 0. 一句话

两处主进程 IPC 的小问题：① 渲染层在办公室初始化前就调 `office:employees` / `office:listTasks`，启动日志刷两条红色报错；② `files:readText` 只校验扩展名与大小，**不校验路径**，任意文本文件都能被渲染层读。

## 1. 证据

启动日志（每次 `pnpm dev` 必现）：

```
Error occurred in handler for 'office:employees': Error: 办公室还没有初始化
Error occurred in handler for 'office:listTasks': Error: 办公室还没有初始化
```

`apps/desktop/src/main/media.ts:113`：

```ts
ipcMain.handle('files:readText', async (_e, p: string) => {
  const file = String(p ?? '')
  if (!TEXT_PREVIEW.test(file)) throw new Error('只支持预览文本类文件…')
  const info = await stat(file)   // ← 没有任何 root 校验
```

## 2. 目标

1. 初始化完成前调用办公室类 IPC 时，**返回空结果而不是抛错**（`employees` → 内置员工或空数组，`listTasks` → `[]`），启动日志不再有这两条 Error。
2. `files:readText` 增加只读根校验：只允许 `data/` 与 `workspaces/` 下（与 `toolbox-asset://` 的读根一致，见 `main/asset-roots.ts` 的 `isInsideAny`），越界抛「只能读取素材库或任务工作区内的文件」。
3. 现有文本预览（拆片报告 / analysis.json / 产出说明）行为不变。

## 3. 不要做

- 不要改 `office-outputs.ts` / `assets.ts` 的白名单结构
- 不要动 `packages/office`、`packages/agent`、`plugins/*`
- 不要把 `readText` 的 512KB 上限改掉
- 不要给办公室 IPC 加「自动初始化」（初始化时序是别处的事，这里只做守卫）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

人工：`pnpm dev` 启动后日志里不再出现上面两条 `Error occurred in handler for 'office:*'`；打开一条任务报告（md/json）仍能预览。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(desktop): 办公室 IPC 初始化前返回空结果；readText 加只读根校验`
- 更新 `docs/TASKS.md` 状态
