# ADR-002 工具产物的读取围栏：给只读通道（方案 A），不复制进工作区（方案 B）

## Status

**Accepted** — 2026-10-28。已实现并有单元测试；**未用真机（Electron + 真实 dsh + 真实模型）验证**。
工单：[TASK-ARTIFACT-READ-FENCE](../TASK-ARTIFACT-READ-FENCE.md)，对应 [KNOWN-ISSUES-CLONE](../KNOWN-ISSUES-CLONE.md) P2-10。

## Context

`analyze.video` / `clone.read` / `render.preview` 把产物写在 `<userData>/data/{assets,clone,render}/…`，
dsh 内置工具 `read` / `read_image` 的宿主侧围栏（`BuiltinPolicy`，经 `/tools/precheck`）只认本任务工作区 `<userData>/workspaces/<taskId>`，
于是智能体读工具刚产出的 `structure.json`、拼图帧、预览帧全被「路径不在工作区里」挡住（实测 `task_mvr3ptut_1` 4 条），只能 `Copy-Item` 绕路（要命令行能力 + 每条审批）。

事实（读代码 / docs/DSH.md「D0 实测结论」）：

1. dsh 的 `dsh-fs-sandbox` **只围写，读不受限**；读的唯一围栏就是我们的 `/tools/precheck`。所以放开读 = 只改宿主侧判断，不涉及 dsh 沙箱配置。
2. `data/` 不只有产物：还有 `service-config.json`（客服渠道 clientSecret / corpId secret 等）、`service-conversations.json`（客户对话）、`kb.json`、`leads-*.json`（获客数据）、`exports/`、`refs/`、`subtitles/` 等。
3. 工单禁止修改 `packages/agent/src/dsh/{shell-rules,builtin-policy}.ts`、`plugins/render-kit`、`toolbox-asset://` 协议，也不许放宽 pwsh「脚本必须是本任务写的」规则。

## Decision

采用 **方案 A：只读通道**。

1. `packages/plugin-sdk/src/workspace.ts`
   - 新增 `resolveInWorkspace(p, { workspace, mode, readRoots })`：默认 `mode: 'write'`，只认工作区，判断与 `outsideWorkspace` 完全相同（`outsideWorkspace` 只是把词法检查抽成共用函数，行为不变）；
     `mode: 'read'` 时，工作区之外再认 `readRoots`。
   - 新增 `artifactReadRoots(dataDir)`：先把 `data` realpath 规范化，再取 **`assets` / `clone` / `render` 三个产物子目录**（`ARTIFACT_READ_DIRS`）；
     子目录规范化后必须仍以「data 真实路径 + 分隔符」开头，否则丢弃该根（例如 `data/assets` 被换成指向用户目录的 junction）。
   - 防穿越：控制字符、UNC / `\\?\`、备用数据流、设备名先按词法拒绝（与写同一套）；目标与根都 realpath 最深的已存在祖先（解开软链接 / junction / 8.3 短名）；
     「前缀 + 分隔符」比较（`data-evil`、`assets-evil` 不会被当成 `data`、`assets`）；Windows 下不分大小写、斜杠归一，盘符不同直接不匹配；
     **走只读根时再拒绝任何 `..` 段**（含 `.. `、`...` 这种 Windows 会去掉段尾点 / 空格的写法）：词法回退与 POSIX 内核「先解链接再回退」的语义可能不一致，工具回传的本来就是绝对路径。
2. `packages/agent/src/dsh/artifact-read.ts`（新）：`ArtifactReadGate` 套在 `BuiltinPolicy` 外面（不改 builtin-policy.ts）。
   - 只拦 `read` / `read_image`，且只在「路径在工作区外、但在产物只读根里」时由它放行；放行前仍让 `BuiltinPolicy` 用工作区内占位路径过一遍会话授权、提权（`sandbox_permissions`）、没有工作区、工作区被换成 junction 等前置检查。
   - `file_path` 与 `path` 同时给且不一致 → 拒绝（不知道 dsh 实际读哪个）。
   - 其他一切（`write` / `edit` / `pwsh` / `bash`、工作区内的读、两边都不在的读）原样交给 `BuiltinPolicy`；读被拒时报错末尾追加「产物可以按回传的绝对路径只读查看」的提示。
3. `apps/desktop/src/main/office.ts`：`dsh.builtinGate = new ArtifactReadGate(new BuiltinPolicy(…), { workspaceOf, dataDir: () => host.ctx().dataDir })`。
4. `packages/agent/src/office/engines.ts` 的 `workspaceNote`：有 `writeFiles` 能力的员工被告知产物可只读查看、不能写、不必先复制。

**没有改**：写围栏（写 / 编辑仍只准本任务工作区）、`toolbox-asset://`、`shell-rules.ts` / `builtin-policy.ts`、`plugins/render-kit`、pwsh「脚本必须是本任务用 write / edit 写的」规则
（工单证据里的第 3 条 `pwsh … data\assets\ref_motion 不是本任务写的` **依旧会被拒**——那是审批安全，不属于本单）。

### 偏离工单字面的一点

工单写「只读根（`data/` 与任务工作区）」。实现里只读根是 **`data/` 下的三个产物子目录**，不是整个 `data/`：
事实 2 里 `data/` 根下有渠道密钥和客户数据，开放整个 `data/` 等于让一个可能被参考视频 / 网页内容注入的模型能读到密钥。三个子目录覆盖了工单列出的全部产物位置（`data/assets|clone|render`）。
以后要加目录（例如 `refs/`、`exports/`）只改 `ARTIFACT_READ_DIRS`，并在这里补一行理由。

## 为什么不选 B（工具把产物复制 / 链接进工作区，返回工作区相对路径）

| | A 只读通道（选用） | B 复制 / 链接进工作区 |
| --- | --- | --- |
| 改动面 | plugin-sdk 一个函数 + agent 一个包装类 + 主进程一行接线 | `analyze.video` / `analyze.tiles` / `analyze.frames` / `clone.read` / `clone.*` / `render.preview` 全部改返回值，`render-kit` 正被另一张单改（禁区） |
| 磁盘 | 不额外占用 | 复制：拼图 / 帧 / 预览帧每个任务再存一份（视频帧动辄几十到几百 MB）；链接：Windows 硬链接 / junction 本身就是围栏要防的东西 |
| 安全 | 新增一条读通道，靠 realpath + 前缀比较 + 拒 `..` 收口；写不变 | 读围栏不动（最干净）；但「工具往工作区里放链接」会和 `workspaceTampered` / 链接越界判定打架，复制则引入一致性问题（产物更新后副本过期） |
| 对其他工具的影响 | 无：返回值不变，`toolbox-asset://`、outputsOf、素材库照旧认 `data/` 路径 | 返回值变了，产出登记、素材库、报告里的路径都要跟着改 |
| 被放弃的好处 | — | ① 智能体**只**看得到本任务的产物（没有跨任务读）；② 围栏模型保持「一个任务一个根」，不用解释只读根；③ 产物与任务工作区一起归档 / 清理 |

B 的好处真实存在（尤其 ①），但代价是跨 4 个插件的返回值改动、额外磁盘、以及与正在进行的 render-kit 工单冲突；P2-10 的问题本身是「读不到」，A 以最小改动解决。

## Consequences

- 智能体可以直接 `read` / `read_image` 工具回传的 `data/assets|clone|render/...` 绝对路径；不再需要 `Copy-Item`（也就不再为此申请命令行能力）。
- 写入 `data/` 仍被拒；工作区外其他路径仍被拒；命令执行 `data/` 下的脚本仍被拒（规则未动）。
- 测试：`packages/agent/test/artifact-read.test.ts`（可读 `structure.json` / render 帧 / clone 报告；写 / 编辑 `data/` 拒；工作区外与 `data/` 根下非产物文件拒；`data-evil` / `assets-evil` 前缀伪装拒；`..` 穿越拒；Windows 大小写 / 斜杠放行、盘符 / UNC / `\\?\` / 备用数据流 / 设备名拒；产物目录里指向外面的 junction 拒；产物目录本身被换成 junction 时该根作废；工作区里指向产物的 junction 读放行、写拒；授权 / 提权 / 无工作区 / 参数不一致的前置检查）。

### 残留风险（如实列出）

1. **跨任务可读**：`data/assets/<id>`、`data/clone/<project>`、`data/render/<id>` 不按任务隔离，一个任务的员工能读到**其他任务**的产物（参考视频拆片、帧、读解报告、预览帧）。
   **判断：可接受**——单机单用户应用，所有任务都属于同一个老板，这些产物本来就在素材库里对老板可见；不含密钥 / 登录态。
   若以后多人共用一台机器或产物里出现敏感内容（例如客户素材），应改为按任务登记的产物白名单（`knownArtifacts` 那条路）或回到方案 B。
2. **读到的内容进入模型上下文**：只读也意味着产物内容（包括参考视频里被 ASR 出来的文字）会喂给模型，等同于工具结果本来就会回传的内容，没有新增外发渠道；但模型若被注入，可以把这些内容写进本任务工作区或经业务工具外发（外发类工具仍需审批）。
3. **检查与使用之间的竞态（TOCTOU）**：precheck 放行后 dsh 才真正读文件；若期间有人把产物目录里的某一段换成指向外面的 junction，读会跟过去。
   能这样做的只有：已获批准的命令（命令行默认关、每条审批）或本机其他进程。与工作区内读的既有风险同级（docs/DSH.md 残余风险），没有因为本单变大。
4. **硬链接**：realpath 解不开硬链接。`data/` 下的产物都由我们的工具写出，智能体不能写 `data/`，所以无法在只读根里造硬链接；工作区里的硬链接是既有风险，与本单无关。
5. **`data` 目录本身被设成链接**：`artifactReadRoots` 跟随 `data` 的真实路径（用户可能有意把数据目录放到别的盘），只读根随之落在那里的三个子目录；不会扩大到别的目录。
6. **真机未验证**：dsh 实际读文件时用的是 `file_path` 还是 `path`、是否会自己再做一次路径归一化，没有在真实 dsh 上确认；本单按 `BuiltinPolicy` 现有约定（`file_path ?? path`）并对两者不一致的情况直接拒绝。

### 复核条件

- 出现多用户 / 共享机器场景，或产物中出现需要隔离的内容 → 收紧到按任务登记的产物（或改 B）。
- 需要读 `refs/`、`exports/` 等新目录 → 只加进 `ARTIFACT_READ_DIRS` 并在本 ADR 写明；**不要**把只读根放宽成整个 `data/`。
