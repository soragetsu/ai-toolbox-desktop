# 任务书 · 审批把「本任务产物」当成可疑文件，只读检查永远过不了

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Kimi ｜ 模型：K3.1 Pro ｜ 接手人：Kimi ｜ 开始：2026-10-28 05:06 ｜ 完成：2026-10-28 05:18

## 0. 一句话

智能体想检查自己刚生成的东西（`ffprobe` 看成片、看一张导出的 PNG），审批一律以「不是本任务用 write / edit 写的」拒绝；
再叠上「执行脚本的命令只能单独一条」这类规则，它就永远绕不过去，只能瞎猜。
要做的是：**允许对本任务已知产物的只读检查**，并把拒绝文案补成「照着写就能过」的最小示例。

## 1. 现状与证据（原文摘录）

`packages/agent/src/shell-rules.ts:37`：

```
脚本 / 可执行文件 C:\…\data\assets\ref_motion 不是本任务用 write / edit 写的
（或不在本任务工作区里、或不存在），审批卡没法展示它的内容，已拒绝。
请先用 write 把脚本写进本任务工作区…
```

`packages/agent/src/shell-rules.ts:333-335`：

```
执行脚本的命令只能单独一条（例如 & .\run.ps1 参数），不能和下载 / 改写文件等其它语句写在一起…
```

`packages/agent/src/builtin-policy.ts:101`：

```
第 15 行有一大段连续空白，可能把后面的内容挤出视线，已拒绝。请删掉多余空白
```

实测（任务 `task_mvr3ptut_1`）这几类共出现 4~6 次，其中两次是「想对产物做只读检查」被拒。

## 2. 目标

1. **只读检查放行**：当命令的目标是「本任务已知产物」时允许执行只读操作，不再要求它由 `write` / `edit` 写出来。
2. **仍然拒绝**：把产物当脚本执行（例如 `& .\输出.mp4`、`iex (Get-Content 产物)`）—— 只读≠可执行。
3. **拒绝文案带最小示例**：每条规则在被拒时给 3–5 行「✅ 正确写法」，让智能体一次就能改对。
4. 现有安全规则一条都不放松（`iex` / `-EncodedCommand` / 后台进程 / 双语句 / 空白上限全保留）。

## 3. 设计

### 3.1 「本任务已知产物」从哪来

`main/office.ts` 已经把每步的工具产出记进步骤（`StepService` / step outputs）。
新增一个只读集合传给 shell 规则：

```ts
// main/office.ts 里起任务 / 执行步骤时
const knownArtifacts = new Set<string>(本任务所有 step 的 output refs + workspace 目录下的绝对路径)
```

判据（三条任一即可）：

- 路径在 `workspaces/<taskId>/` 下（工作区内的文件本来就可信）
- 路径出现在本任务已记录的 step outputs 里（`data/assets`、`data/clone`、`data/render` 下的产物）
- 路径在 `data/` 下且 `existsSync`（只读命令才放行，见 3.2）

### 3.2 只读命令白名单

允许的目标命令（仅当参数命中的**全部**是可读文件）：

- `ffprobe`、`ffmpeg -i`（只读探测）
- `Get-Item`、`Get-ChildItem`（受控 `-LiteralPath`）、`Test-Path`、`Get-Content -TotalCount <n>`
- `& .\<本任务 write 过的脚本>`（脚本必须仍是「本任务写的」才满足原有条件）

实现建议：在 `shell-rules.ts` 里加一个 `readOnlyTargets(cmd)` 解析出被读的路径集合；
若全部命中 `knownArtifacts` 且命令属于白名单，则跳过 `unwritten()` 那条拒绝，但**继续**跑其它所有检查。

### 3.3 文案

每条拒绝理由后面加：

```
✅ 正确写法（只读检查产物）：
  & ffprobe -v error -show_entries format=duration -of csv=p=0 'C:\…\composite.mp4'
✅ 正确写法（脚本要单独一条）：
  & .\check.ps1 -Path 'C:\…\composite.mp4'
```

## 4. 不要做

- 不改 `SHELL_MAX_WS_RUN` / 行数上限等阈值
- 不放开 `iex`、`-EncodedCommand`、后台进程、双语句
- 不动 `packages/office/src/approval-gate.ts` 的审批分类
- 不动 `apps/desktop/src/main/{office,assets}.ts` 的预览逻辑（另一张单在做）
- 不动 `plugins/clone`

## 5. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/agent test
pnpm build
```

新增单测（`packages/agent/test/` 里已有的 shell-rules 用例旁）：

| 用例 | 期望 |
| --- | --- |
| `ffprobe` 读本任务产物 | 放行 |
| `ffprobe` 读工作区外的任意系统文件 | 仍拒（不是本任务产物） |
| `& .\产物.mp4` | 仍拒（产物不能当脚本） |
| `Get-Content -TotalCount 5 本任务产物` | 放行；但不带 `-TotalCount` 且体积大时按原规则拒 |
| 双语句命令 | 仍拒，且文案含「✅ 正确写法」 |
| `iex` / `-EncodedCommand` | 仍拒（回归） |

## 6. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`feat(agent): 允许只读检查本任务产物，审批拒绝文案补最小示例`
- 更新 `docs/KNOWN-ISSUES-CLONE.md`（P1-7 / P1-8 标已修）+ `docs/TASKS.md` 状态
