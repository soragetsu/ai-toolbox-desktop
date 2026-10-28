# 任务书 · 审计主进程所有「能读本机文件」的入口，补上只读根围栏

> 状态：**正在做** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude Sonnet 5.5（本会话，2026-10-28 16:12 开始） ｜ 开始：2026-10-28 16:12 ｜ 完成：—

## 0. 一句话

上一张单只补了 `files:readText` 的围栏（`61ac072`）。但同一个主进程里还有别的读文件入口**完全没有路径校验**，
渲染层只要拿到一个绝对路径就能读任意文本/媒体。要做一次**盘点 + 逐个补围栏**，并给出清单。

## 1. 已知的洞（示例，不完整）

`apps/desktop/src/main/media.ts:31`：

```ts
export async function handleMedia(req: Request) {
  const path = new URL(req.url).searchParams.get('path') ?? ''
  const type = MIME[extname(path).toLowerCase()]
  if (!path || !type) return new Response('forbidden', { status: 403 })
  // ← 只校验扩展名与存在性，没有任何 root 校验
```

也就是说 `toolbox-media://local/?path=C:\任意\文件.mp4` 会被原样读出来（`accept-ranges` 都支持）。

其它待查入口：

- `files:isDir`（`media.ts:111`）—— 直接 `stat(String(p))`
- `files:saveCopy` / `files:openPath` / `files:showInFolder` 之类的写/打开类（这几个要的是**存在性**，但也要防止被用来探测任意路径）
- `assets:*` 系列（`assets.ts` 已有 `assertInside`，确认覆盖完整）
- 任何 `ipcMain.handle` 里出现 `readFile|createReadStream|stat|open(` 的地方

## 2. 目标

1. 产出一份清单（写进 commit message 或工单末尾）：**每个能读本机文件的入口 → 现在有没有围栏 → 补了什么**。
2. 读类入口统一只允许 `data/` 与 `workspaces/`（复用 `main/asset-roots.ts` 的 `isInsideAny`，`61ac072` 引入的 `read-guard.ts` 的 `assertReadable` 可直接用）。
3. 写/打开类入口（`showInFolder`、`openPath`、`saveCopy` 目标）保持「只允许已存在的、在白名单根内的路径」。
4. 每个补过围栏的入口都要有一条单测：根内放行、根外拒绝。

## 3. 不要做

- 不要放宽现有写操作限制
- 不要动 `apps/desktop/src/renderer/**`（BACKTOCCHAT 在做）
- 不要动 `plugins/*`、`packages/office`
- 不要改了行为却不写清单（这张单的价值一半在清单）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

人工：应用里正常预览一个 `data/` 内的视频（能播）、一个 `workspaces/` 内的视频（能播）；再用 DevTools 手动构造一个根外路径调用被拒。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(desktop): 主进程读文件入口统一只读根围栏（含 toolbox-media 协议）`
- commit message 里贴那份清单；更新 `docs/TASKS.md`
