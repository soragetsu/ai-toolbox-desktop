# 任务书 · 审计主进程所有「能读本机文件」的入口，补上只读根围栏

> 状态：**已完成（未真机验证）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude Sonnet 5.5（本会话，2026-10-28 16:12 开始） ｜ 开始：2026-10-28 16:12 ｜ 完成：2026-10-28（commit 见下一条 docs 提交）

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

## 审计清单（2026-10-28，Claude 执行；未真机验证）

盘点范围：`apps/desktop/src/main/**` 与 `apps/desktop/src/preload/**` 全部 `ipcMain.handle / ipcMain.on / protocol.handle / registerSchemesAsPrivileged`，
以及 `readFile* / createReadStream / stat / open / readdir / existsSync / realpath / shell.openPath / shell.showItemInFolder / nativeImage.createFromPath / net.fetch(file:)` 调用点。
「只读根」= `<userData>/data` 与 `<userData>/workspaces`；「用户授权」= 用户经系统文件选择框（`files:open` / `files:pickFile` / `files:pickDir`）选中、或拖进窗口（preload `files.pathOf`）的路径，本身及其内放行，持久化在 `<userData>/read-grants.json`（上限 500 条，不收相对路径与文件系统根）。
统一实现：`main/file-fence.ts`（`serveMedia` / `serveAsset` / `fencedFileOps`）→ `main/read-guard.ts` 的 `assertReadable`（字面 `isInside` / `isSameOrInside` 先挡 `..`、前缀伪装 `data-evil`、跨盘、UNC、`\\?\`；再 realpath 解开符号连结 / junction，对字面命中的根复核；越界、根本身、不存在同一句错）。

| # | 入口 | 路径从哪来（渲染层可控？） | 原来有没有围栏 | 补了什么 / 为什么不需要 |
| --- | --- | --- | --- | --- |
| 1 | `toolbox-media://` 协议（`media.ts`） | URL 的 `?path=`，**可控** | 只校验扩展名 + stat 存在，任意盘都能读 | `serveMedia`：扩展名白名单照旧 + `assertReadable(只读根 + 用户授权)`；根外 / 穿越 / junction / 不存在一律 **403**（不泄露存在与否），流读真实路径；Range / 206 / 416 逻辑不变 |
| 2 | `toolbox-asset://` 协议（`assets.ts`） | URL 路径，**可控** | 字面 `isInsideAny(data, workspaces)` + `existsSync`，**无 realpath**（根内 junction 可逃逸） | `serveAsset`：`assertReadable(data, workspaces)`（不接用户授权），失败照旧 404，fetch 真实路径的 `file:` URL |
| 3 | `files:isDir` | 参数，**可控** | 无，直接 `stat`（任意路径存在性 / 类型探测） | `fencedFileOps.isDir`：根外、不存在、非目录一律 `false`，三者不可区分 |
| 4 | `files:showInFolder` | 参数，**可控** | 无 | 只对已存在、在只读根或用户授权内的路径生效，否则抛「只能访问素材库、任务工作区或你亲自选择过的文件」（不存在与根外同一句） |
| 5 | `files:openPath` | 参数，**可控** | 无（任意路径用默认程序打开） | 同 4 |
| 6 | `files:openDir`（preload 未暴露，仍注册） | 参数，**可控** | 无 | 同 4，打开真实路径的上级目录 |
| 7 | `files:readText` | 参数，**可控** | 已有（`61ac072`，`assertReadable(data, workspaces)` + 文本扩展名 + 512KB） | 行为不变、**不接用户授权**；`assertReadable` 复核改为只对字面命中的根做 realpath（更严、更省） |
| 8 | `assets:reveal` | 参数，**可控** | 字面 `isInsideAny`，无 realpath、不查存在 | `assertReadable(data, workspaces)`：须存在且 realpath 仍在根内 |
| 9 | `assets:copy` | 参数，**可控** | 字面 `isInside(dataDir)`，无 realpath（`nativeImage.createFromPath` 会读根外 junction 目标） | 仍只认 dataDir，加 `assertReadable([dataDir])` 后读真实路径；不存在现在报错（原来把路径文本写进剪贴板） |
| 10 | `files:open` / `files:pickFile` / `files:pickDir` | 系统对话框，用户亲选 | 不需要 | 不读文件；结果登记进用户授权 |
| 11 | `files:grantDropped`（新增，`ipcMain.on` + preload `sendSync`） | preload `files.pathOf(File)` 用 `webUtils.getPathForFile` 从真实 File 求得；渲染层只能传 File，不能传字符串 | — | 只认应用自己页面（`isAppUrl(senderFrame.url)`）发来的；只收绝对路径、不收文件系统根 |
| 12 | `assets:list` | 无路径参数（固定 dataDir） | 不需要 | — |
| 13 | `agent:saveExpert` 头像 | 参数，可控 | 字面 `isInside(dataDir)` | 只存路径不读文件，展示走 `toolbox-asset://`（已有 realpath 复核），不改 |
| 14 | `tools:invoke` | 工具名 + 输入，**可控**（含 `editor.probe` / `scanFolder` / `thumbs`、`analyze.*`、`clone.*` 等路径参数） | 主进程无围栏 | **未改**（插件内读写，`plugins/*` 本单禁改；需按工具 schema 逐个设计），列为残留风险 |
| 15 | `office:createTask` 的 `files` / `workDir` | 参数，**可控** | 无 | **未改**（路径交给员工 / 插件使用，同 14），列为残留风险 |
| 16 | 抖音诊断导出 `showItemInFolder`（`douyin-browser.ts`） | 主进程生成的 downloads 路径 | 不需要 | — |
| 17 | 固定路径读：`settings.json`、`auth` token、`llm` / `speech` / `grsai` / `search` Key 文件、抖音窗口位置、`dshInstalled` 的 `existsSync`、`loadFile(index.html)`、`dsh-install` | 主进程固定 | 不需要 | — |
| 18 | `protocol.registerSchemesAsPrivileged` | — | — | 只登记 scheme，不读文件 |
| 19 | `rk-layer:` 协议（`plugins/render-kit/src/custom-protocol.ts`） | 独立分区、路径来自渲染宿主实例目录，不来自主窗口 | 自带围栏 | 范围外（plugins/*），未改 |
| 20 | 其余 IPC：`win:*`、`settings:*`、`auth:*`、`llm:*`、`speech:*`、`grsai:*`、`search:*`、`update:*`、`creative:*`、`office:*`（其余）、`douyin-panel:*`、`douyin-view:response`、`agent:*`（其余） | — | — | 不涉及本机路径读取 |

可能影响正常功能的点：

- 渲染层的根外合法用法（参考图 / 首帧图预览、剪辑导入的外部素材与缩略、导出到自选目录、办公室项目文件夹里的产出）依赖「用户授权」放行；**升级前就选过的外部文件 / 项目文件夹不在授权表里**，升级后这些旧记录的预览会 403、打开 / 定位会被拒，需要重新选择或拖入一次。
- 智能体自己编造的根外输出目录（不在只读根、也不是用户选过的路径）里的产出，预览 / 打开 / 定位都会被拒。
- `files:readText` 仍只认只读根：项目文件夹里的报告文本预览照旧不可用（`61ac072` 起即如此）。
- 被拒时 `showInFolder` / `openPath` 返回 rejected Promise，渲染层调用方是 `void`，只在控制台报错、界面无提示。

残留风险：

- `tools:invoke` / `office:createTask` 可把任意路径交给插件读取（#14、#15），是目前最大的读洞。
- 用户授权持久化、文件夹授权含其下全部内容；选过 `C:\Users\<me>` 这种大目录等于长期放开。
- 硬链接无法用 realpath 识别；realpath 校验与 open 之间存在 TOCTOU（根内有写权限的智能体可竞争替换 junction）。
- `files:openPath` 仍可用默认程序打开只读根内的可执行文件 / 脚本（如智能体写进 workspaces 的 `.bat`），需用户点击，建议后续加扩展名拒绝表。
- 未真机验证：本机无 Electron，`protocol.handle` / `webUtils.getPathForFile` / `sendSync` 与 `<video>` 拖动进度只在 Node 单测里覆盖了纯函数部分。
