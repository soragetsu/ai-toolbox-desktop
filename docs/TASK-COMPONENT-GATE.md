# 任务书 · 第三方渲染组件引导（复制官方安装命令 → 粘给 agent 就能装）

> 状态：**已完成（未真机验证）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude（账号 B） ｜ 开始：2026-10-28 22:51 ｜ 完成：2026-10-28 23:01（4df58ae）

## 0. 一句话

Hypit 是成熟的开源复刻引擎（渲染与 Studio 都比我们强），但它许可**禁止我们把二进制打包分发**。
所以做成「组件」：本包只放清单，用户看到引导卡 → **一键复制官方安装命令** → 粘给 agent 就能装 → 装完自动启用。

设计见 [ADR-003](./adr/ADR-003-hypit-integration.md) §4（含三条收口与红线）。

## 1. 必须遵守的红线（写进代码注释与测试）

1. **不代下载、不镜像**：任何字节都不能由我们供应；安装命令必须是官方原话（`npx skills add hypit-ai/hypit -g` 或官方 installer）。
2. **命令全文可见**：执行安装前必须把命令与目标目录完整显示给用户，点确认才执行。
3. **可审计**：`installedBy: 'user' | 'user-agent' | 'hela-confirmed'` + `install-<id>.log` 全量留档。
4. **保留其署名**：调用 CLI 的 stdout 原样保存（`builds/<id>/hypit-build.log`），界面显示组件名与版本；不得抹掉其名称/LOGO/版权（许可条款 c）。

## 2. 要做什么

### 2.1 主进程 `apps/desktop/src/main/components.ts`（新建）

```ts
export interface ComponentStatus {
  id: 'hypit'
  installed: boolean
  version?: string
  path?: string
  recommended: string        // 从 resources/components/components.json 读
  source: 'official'
  officialUrl: string
  installCommand: string     // 官方原话
  installedBy?: 'user' | 'user-agent' | 'hela-confirmed'
  confirmToken?: string      // 仅在 installed=false 时下发，供 installOfficial 校验
}
export function componentStatuses(): Promise<ComponentStatus[]>
export function copyInstallCommand(id: string): string          // 返回被复制的命令
export function openOfficialPage(id: string): void
export function installOfficial(id: string, token: string): Promise<{ ok: boolean; log: string }>
```

- 探测：先查 PATH 里的 `hypit`，再查 `%APPDATA%\Hela\components\hypit\`；执行 `hypit version --json`，超时 2s，失败视为未安装。
- `installOfficial`：校验 `token` → 以**非交互**方式执行 `installCommand`（Windows 用 `cmd /c`，超时 10 分钟，`stdin: ignore`）→ stdout/stderr 写 `install-<id>.log` → 重新探测 → 返回状态。
- **不得**自己 `fetch` 任何下载地址。

### 2.2 清单 `apps/desktop/resources/components/components.json`

```json
{ "hypit": {
    "recommended": "0.3.1",
    "source": "official",
    "officialUrl": "https://github.com/hypit-ai/hypit",
    "installCommand": "npx skills add hypit-ai/hypit -g"
} }
```
（安装器/打包配置里**不要**把 hypit 二进制放进 `resources/`；只带这个 json。）

### 2.3 IPC + preload + mock

`components:status` / `components:copyCommand` / `components:openOfficial` / `components:installOfficial` / `components:runHypit`，
preload 暴露 `window.toolbox.components.*`，`lib/mock.ts` 补浏览器预览用的假数据（`installed: false`）。

### 2.4 引导卡（渲染层）

`components/assistant/ComponentGate.tsx`（或 `components/settings/ComponentsSection.tsx`）：

```
需要第三方渲染组件 Hypit 0.3.1（约 40MB，官方源）
[ 复制安装命令 ]  一点即复制，弹「已复制，发给我（或你的 agent）就能装」
[ 打开官方页面 ]
[ 让 Hela 安装 ]  弹确认框：命令全文 + 目标目录 → 确认执行
[ 已装好，重新检测 ]
```

挂载点：剪辑/复刻相关页面顶部（未安装时）+ 设置页「组件」分区（常驻可见）。

### 2.5 员工工具（可选，若时间允许）

剪辑师 `hypit.render`（原名 `clone.buildViaHypit`，因与 `plugins/clone` 同名工具冲突已改名；仅在 `status.installed` 时注册）：`hypit build --follow` → `hypit get`，
stdout 原样存 `builds/<id>/hypit-build.log`。**未安装时不注册**，避免误导模型。

## 3. 不要做

- 不要实现「下载 hypit 二进制 / 解压 / 写入 resources」的任何代码路径
- 不要静默安装（必须用户确认 + 命令可见）
- 不要动 `packages/office`、`plugins/clone` 的现有管线（回退路径要保留）
- 不要在 UI 上把 Hypit 显示成「我们的引擎」

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

新增用例（`apps/desktop/src/main/components.test.ts`）：

| 用例 | 期望 |
| --- | --- |
| 未安装 | `installed:false`，带 `confirmToken`，`installCommand` 与清单一致 |
| 伪造/过期 token 调 `installOfficial` | 拒绝，不执行任何命令 |
| 安装成功（用本机 `echo` 伪造脚本模拟） | 写 `install-<id>.log`，返回 `ok:true`，重新探测 |
| 安装超时 | 返回 `ok:false`，日志保留，不卡界面 |
| 已安装 | 反过来不再下发 `confirmToken`；`installedBy` 可从日志读出 |

真机：未装 → 引导卡出现 → 点「复制安装命令」→ 剪贴板确有该命令 → 手动装好后点「重新检测」→ 卡片消失、`hypit.render` 出现。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`feat(desktop): 第三方渲染组件引导（复制官方安装命令 / 确认后安装 / 可审计）`
- 更新 `docs/TASKS.md`；在 `docs/DSH.md` 或 ADR-003 末尾补「已实现」小节
