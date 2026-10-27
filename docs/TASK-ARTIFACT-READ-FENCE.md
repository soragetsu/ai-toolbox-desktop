# 任务书 · 工作区围栏与产物位置矛盾（P2-10）：智能体读不到工具产出的文件

> 状态：**已完成**（未用真机验证：Electron + 真实 dsh + 真实模型没跑） ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude Sonnet 5.5（本会话，2026-10-28 06:16 开始） ｜ 开始：2026-10-28 06:16 ｜ 完成：2026-10-28，commit 见下一提交补 hash
>
> 结论：采用方案 A（只读通道），只读根收窄为 `data/{assets,clone,render}`（不是整个 `data/`），理由见 [ADR-002](./adr/ADR-002-artifact-read-fence.md)。

## 0. 一句话

`analyze.video` / `clone.read` / `render.preview` 把产物写在 `data/assets|clone|render` 下，智能体随后想 `read` / `read_image` 它们，
被「路径不在工作区里」拒绝 —— 要么让它能按只读方式读这些目录，要么让工具回传**工作区内的副本路径**。二选一，写 ADR 说明。

## 1. 证据（task_mvr3ptut_1 实测）

```
read_image 出错：路径不在工作区里：C:\…\data\assets\ref_motion\frames\grid_01.jpg。只能读写本任务工作区：C:\…\workspaces\task_mvr3ptut_1
read_image 出错：路径不在工作区里：C:\…\data\render\preview-1cbd6a7fe7a4\f000050.png
pwsh 出错：脚本 / 可执行文件 C:\…\data\assets\ref_motion 不是本任务用 write / edit 写的…
```

同类错误 4 条；智能体的绕法是 `Copy-Item` 到工作区再读（多一步、易失败）。

代码：围栏在 `packages/plugin-sdk/src/workspace.ts`（`ctx.workspace` 的解析与校验）；dsh 内置工具的白名单在 `packages/agent/src/dsh/`。

## 2. 方案（二选一，写 ADR）

- **A（推荐，改动小）**：给智能体一条**只读**通道 —— 允许 `read` / `read_image` 读 `data/` 下工具产物，写入仍只准工作区。
  实现点：`packages/plugin-sdk/src/workspace.ts` 增加「只读根」概念（`data/` 与工作区），`resolveInWorkspace(p, {mode:'read'})`；dsh 内置工具按该 mode 放行。
- **B（更干净，改动大）**：工具把产物**复制/链接**进工作区，并在返回值里给工作区相对路径（`analyze.video` / `render.preview` / `clone.*` 都要改）。

不论 A/B：`pwsh` 的「脚本必须是本任务写的」规则**不放宽**（那条是审批安全，另一张单已处理只读检查）。

## 3. 不要做

- 不要放开**写**到 `data/`
- 不要改 `toolbox-asset://` 协议（渲染层预览已单独修好）
- 不要动 `packages/agent/src/dsh/{shell-rules,builtin-policy}.ts`（刚改过）
- 不要动 `plugins/render-kit`（另一张单在改）

## 4. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/agent test
pnpm --filter @toolbox/plugin-analyze test
pnpm build
```

新增用例：`data/assets/<id>/structure.json` 可 `read`（只读）；工作区外任意路径仍拒；写入 `data/` 仍拒。

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`feat(plugin-sdk): 工具产物支持只读读取，写入仍限工作区（P2-10）`
- 新增 `docs/adr/ADR-002-artifact-read-fence.md`，更新 `docs/KNOWN-ISSUES-CLONE.md`（P2-10 标已修）+ `docs/TASKS.md`
