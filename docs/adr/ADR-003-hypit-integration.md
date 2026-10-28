# ADR-003 · 与 Hypit 的集成形态（本體包 / 組件包 / 授權邊界）

> 状态：**提议（Proposed）** ｜ 日期：2026-10-28 ｜ 关联：`docs/clone/SPEC-HYPIT-BEHAVIOR.md`、`docs/CLONE-PLAN.md:60`

## 1. 背景

- 我们的复刻管线（`clone.read` → `template` → `script` → `voice` → `build` + `render-kit`）跑得通，但**渲染表达力差一级**：
  实测一条 39 秒成片，53 个事件里 21 个是字幕、11/14 个组件从未被用、两个手写 custom 层覆盖全片 → 观感是「白板上写字」。
- Hypit（`github.com/hypit-ai/hypit`，v0.3.1）是同一件事的成熟实现：源语言 SVML（组件实例 + 依赖图）、
  语义时间轴、Studio 逐帧编辑与评论、变体体系。本机实测：纯动画片**零外部费用、43 秒**出 240 帧成片。
- 它的许可：**改良版 Apache-2.0**，允许「自己获取并在自有基础设施上运行」「用于本组织工作，含商业工作与为客户做的工作」「单租户部署」；
  禁止「多租户 SaaS」「作为产品组件打包供给第三方」「移除其名称/LOGO/版权信息」。

## 2. 决策（三档，按合规优先级）

### Tier A（默认）· 组件市场式集成 —— 分两包，但由**用户自己**安装组件

产品拆成两个包，这正是老板要的「本體一个包、组件一个包」，但**关键差别是分发动作由谁执行**：

| 包 | 内容 | 谁提供 |
| --- | --- | --- |
| 本體包（我们的 exe） | 办公室、员工、脚本、素材库、审批、交付、自研渲染管线（兜底） | 我们 |
| 组件包（第三方运行时） | Hypit Distribution（CLI + 依赖） | **官方源**，用户触发安装 |

实现要点：

1. `resources/components/` 目录留空（只放 `components.json` 清单与说明），**不预置任何 Hypit 二进制**。
2. 首次进入剪辑相关页面时检测：`hypit version`（PATH 或 `%APPDATA%\Hela\components\hypit\`）。
3. 未安装 → 显示「需要安装第三方渲染组件」卡片：
   - 按钮一：**打开官方安装页**（`https://github.com/hypit-ai/hypit`），由用户自己执行官方命令；
   - 按钮二：复制官方命令（`npx skills add hypit-ai/hypit -g`）到剪贴板，让用户在自己的终端里跑。
   - **我们不代下载、不镜像、不预置**。
4. 已安装 → 启用：调用其 CLI（`hypit check / plan / build / get`），并把**运行报告与署名原样保留**（条款 c）。
5. 未安装且用户不装 → 自动回退到自研管线（`clone.build` + `render-kit`），功能不中断。
6. 版本固定：清单里写推荐版本（`0.3.1`），只做「检测 + 提示升级」，不静默升级。

**为什么这不违规**：Hypit 是「用户自己获取、在自己机器上、单组织单租户运行」——许可明确允许的情形；
我们只做检测、引导、调用与呈现，没有「为商业利益供应/打包」。

### Tier B（现在就能用）· 代运营：Hypit 只在我们自己的机器上跑

不做分发，我们**自己用** Hypit 接单做片，交付成片给客户。
许可原文允许「your own organization's work, including commercial work and work performed for your clients」，
且「产出归你所有，包括商业使用，无附加条件」。

- 优点：**零法律风险**，质量立刻到位，今天就能接单。
- 缺点：模式是「卖服务」而不是「卖软件装机」。
- 建议：与 Tier A 并行 —— 软件卖给会自己折腾的客户，不想折腾的客户买我们代做。

### Tier C（要「装机即用、不装任何东西」时）· 谈商业授权

若产品必须把 Hypit 打进安装包、或做成多租户云服务，就按其条款向 Hypit.AI 申请商业授权。

- 询价邮件要点见本文件 §5。
- 谈成后 Tier A 的「用户自己装」可以直接简化成「随包安装」，架构不需要改（只是换安装来源）。

## 3. 明确不做的方案（以及为什么）

**「我们好心帮客户下载好、放在一起」= 条款 (b) 的商业再分发**（"as a component of, or bundled with, any product ... provided to third parties"）。
即使拆成两个包、即使客户端只负责拼装，只要**下载与供应由我们完成**，就落在这条里。

额外风险（不是吓唬，是实务）：

- 权利人可发 takedown / 律师函，产品线在发版前被掐断的成本远高于授权费；
- 故意规避条款在诉讼中会被认定为 **willful infringement**，赔偿与禁令风险都更高；
- 我们的仓库里已经写了洁净室记录（`CLONE-PLAN.md` T10 / R1），一旦反过来做灰色打包，内部文档会自证其罪。

## 4. 技术设计（Tier A 落地）

### 4.1 目录与清单

```
<安装目录>/resources/components/          # 随包发布，只有清单，没有二进制
  components.json                         # { "hypit": { "recommended": "0.3.1", "source": "official", "docs": "..." } }
%APPDATA%/Hela/components/                # 用户级安装目录（不随包）
  hypit/…                                 # 安装后由官方安装器写入
```

### 4.2 主进程接口（新增；安装动作由用户确认后执行，命令全文可见）

> **2026-10-28 修订（老板方案）**：引导卡改成「一键复制官方安装命令 → 粘给 agent 就能装」，
> 比原设计更顺，也不改变「谁下载」这条分界线。执行安装时必须满足三条收口：
> ① 命令是**官方原话**（不镜像、不自建 CDN）；② 执行前**把命令全文显示给用户**并确认；
> ③ 记录 `installedBy: 'user' | 'user-agent' | 'hela-confirmed'` 到组件旁路日志，可审计。

| IPC | 作用 |
| --- | --- |
| `components:status` | 返回每个组件的 `{ id, installed, version, path, installedBy }`（`hypit version --json` 探测，超时 2s） |
| `components:copyCommand(id)` | 把**官方**安装命令写进剪贴板，并回一条「已复制，可粘给 agent」 |
| `components:openOfficial(id)` | 用系统浏览器打开官方页面（**只开链接**） |
| `components:installOfficial(id, confirmToken)` | 用户确认后执行**同一条官方命令**（非交互、超时保护、stdout/stderr 全量留档到 `%APPDATA%\Hela\components\install-<id>.log`）；`confirmToken` 由 `components:status` 下发，防止绕过确认 |
| `components:runHypit(args)` | 仅在已安装时调用其 CLI（`check/plan/build/get`），输出原样回传 |

**不做**：自带下载源、镜像二进制、静默安装、批量安装其它第三方组件。

### 4.2.1 引导卡交互（用户视角）

```
需要第三方渲染组件 Hypit 0.3.1（约 40MB，官方源）
[ 复制安装命令 ]   一点即复制，弹「已复制，发给我（或你的 agent）就能装」
[ 打开官方页面 ]   浏览器打开官方仓库
[ 让 Hela 安装 ]   弹确认框：显示命令全文 + 目标目录，点确认才执行
[ 已装好，重新检测 ]
```

装完自动重新探测并启用 `clone.buildViaHypit`；未装 / 安装失败 → 明确提示并回退自研管线。


| IPC | 作用 |
| --- | --- |
| `components:status` | 返回每个组件的 `{ id, installed, version, path }`（`hypit version --json` 探测，超时 2s） |
| `components:openOfficial(id)` | 用系统浏览器打开官方安装页（**只开链接**） |
| `components:copyCommand(id)` | 把官方安装命令写进剪贴板（**不执行**） |
| `components:runHypit(args)` | 仅在已安装时调用其 CLI（`check/plan/build/get`），stdout/stderr 原样回传 |

**不做**：`components:install`（下载/解压/写盘）——这是红线，代码里不出现。

#### 4.2.2 多步非交互安装（2026-10-28，TASK-COMPONENT-INSTALL-FIX）

首版单条 `npx skills add hypit-ai/hypit -g` 在 Hela 里失败：命令是**交互式**的（非 TTY 直接取消），且只装 Skill、不装 `hypit` CLI。现改为清单里的 `installSteps`：

| 步骤 | 命令 | required |
| --- | --- | --- |
| `cli` | `npm i -g @hypit/hypit` | 是 |
| `skill` | `npx --yes skills add hypit-ai/hypit -g --agent '*' -y` | 否 |

- 所有命令必须非交互：清单加载时校验（`skills add` 缺 `-y` 或 `--agent`、`npx` 缺 `--yes` 直接报错），仍须是白名单里的官方原话；
- `installed` = 所有 required 步骤成功 **且** `hypit version --json` 检测通过（非 JSON 时退回正则找版本号）；
- 非 required 步骤失败（如部分 agent 不支持全局安装）只标 `partial`，不算失败；required 失败则后续步骤跳过，错误里带该步输出末 20 行；
- 每步在 `install-hypit.log` 里各写一块（各有一条 `result:`，skill 失败记 `partial`）；`confirmToken` 确认机制不变，一次确认覆盖全部步骤（确认框列出全部命令）。

### 4.3 员工工具

- 剪辑师新增 `clone.buildViaHypit`（仅在 `components:status.hypit.installed` 时注册；落地后宿主这一版改名 `hypit.render`，`clone.buildViaHypit` 归 `plugins/clone`，见 §实现）：
  - 输入：项目根、`.svml`/`.svrun` 路径、可选 provider 配置；
  - 行为：`hypit build --follow` → `hypit get --output final.video`；
  - **原样保存** `hypit` 的运行报告到 `builds/<id>/hypit-build.log`，界面上展示组件名与版本（条款 c）。
- 未安装 / 调用失败 → 明确报错并提示回退自研管线（不静默）。

### 4.4 观感要求（老板视角）

用户看到的是：进剪辑页 → 一张卡「需要安装第三方渲染组件 Hypit（约 40MB）」→ 点「打开官方页面」或「复制命令」→ 装完回来点「重新检测」→ 立刻可用。
**只多一次点击与一次粘贴，不出现「随便下个野包」的观感。**

## 5. 商业授权询价邮件（Tier C 用）

```
主题：Commercial license inquiry — desktop app bundling Hypit Distribution

你好，

我们是一家做短视频生产工具的公司，希望把 Hypit 作为「渲染组件」随桌面应用一起分发给我们的付费用户
（单机部署，每个用户在自己的电脑上运行，每个用户一个工作区，不存在多租户 SaaS 场景）。

想确认：
1) 商业授权（允许随产品打包分发）的价格与计费方式（按席位 / 按装机量 / 年费）；
2) 是否允许在应用内以「组件」形式安装而非用户手动安装；
3) 是否需要保留 CLI、运行报告与 manifest 中的 Hypit 名称与标识，有无具体呈现要求；
4) 是否提供 OEM / 白标（我们理解按 (c) 默认不允许，如有例外请说明）。

我们目前的用量预估：<填>。期待你的回复。

<签名>
```

## 6. 后果

- **正面**：质量对齐成熟实现；我们专注中文选题、脚本、客户管理、审批与交付；不触碰许可红线；Tier C 可平滑升级。
- **负面**：用户多一步安装；组件版本与官方同步（只提示，不静默升级）；`hypit` 缺省时体验降级到自研管线。
- **待办**：Tier A 落地后需补真机验证（装/不装两条路径）、以及「组件署名是否被我们的 UI 遮挡」的合规自查。

## 已实现（2026-10-28，TASK-COMPONENT-GATE）

- 主进程 `apps/desktop/src/main/components.ts`：`componentStatuses` / `copyInstallCommand` / `openOfficialPage` / `installOfficial` / `runHypit`，
  IPC `components:status` / `components:copyCommand` / `components:openOfficial` / `components:installOfficial` / `components:runHypit`（后两个只认主窗口），推送 `components:changed`。
- 清单 `apps/desktop/resources/components/components.json`，打进主进程 bundle；`validateManifest` 只认官方原话命令（`OFFICIAL_INSTALL_COMMANDS`）与 `https://github.com/hypit-ai/` 地址。electron-builder 未改，不带任何 hypit 字节。
- 探测：PATH 里的 `hypit` → `%APPDATA%\Hela\components\hypit\`（及 `bin/`、`node_modules/.bin/`），`hypit version --json`，超时 2s。
- confirmToken：仅未安装时由 status 下发，一次性、10 分钟过期、绑定组件 id；伪造 / 过期 / 复用一律拒绝且不执行。
- 安装：`cmd /d /s /c`（Windows）或 `/bin/sh -c`，`stdin: ignore`，`CI=1`、`npm_config_yes=true`（命令文本不改），超时 10 分钟杀进程树；
  `%APPDATA%\Hela\components\install-<id>.log` 追加 installedBy / 命令 / 目录 / stdout / stderr / 退出码 / result；「复制安装命令」也记一条。
- `hypit.render`（原名 `clone.buildViaHypit`，2026-10-29 改名：与 `plugins/clone` 从 template.json 生成项目的 `clone.buildViaHypit` 重名；本工具只渲染现成 .svml/.svrun）：独立插件 `component-hypit`，`tools` 是 getter，按最近一次探测决定是否出现；stdout 原样存 `<projectDir>/builds/<id>/hypit-build.log`，结果带组件名与版本。`plugins/clone` 与 `packages/office` 未改，回退路径不变。
- 界面：`components/ComponentGate.tsx`（剪辑页顶部，未安装才显示）+ 设置「组件」分区（常驻）。确认框显示命令全文与工作目录。
- 未验证：真实 `npx skills add hypit-ai/hypit -g` 会把 `hypit` 装到哪里（-g 位置由官方安装器决定，若不在 PATH 也不在组件目录，探测会认为未安装）；`hypit build/get` 的真实参数格式按本 ADR §4.3 写，未对照真 CLI。

## 7. 实测结论（2026-10-28，本机）

用 `github.com/hypit-ai/hypit`（v0.3.1）在本机跑通三条，全部**零外部费用**：

| 实验 | 命令 | 结果 |
| --- | --- | --- |
| A. 英文纯动画示例 | `plan/build/get`（`examples/semantic-composition`） | `Preflight ready`，3 个请求全本地，240 帧 / 8 秒，43 秒出片 |
| B. 中文纯动画（换成参考片台词） | 同上，字体换 `@fontsource-variable/noto-sans-sc` | 9 秒 / 270 帧，中文正常，气泡逐条弹出 |
| C. 中文大字 + 关键词变色 | `typo:Style` + `typo:Span` + `typo:Flow` | 出片成功，关键词按 `accent` style 变红 |

**结论：渲染与素材生成完全解耦** —— `plan` 里 29 个请求中 14 个是 Provider（生成素材），15 个是本地（渲染/对齐/混流）。
「只复刻动效」不需要任何 provider，因此**不花钱也能验证质量**。

**尚未跑通的三点（写给自己，别当成已支持）**：

1. 版式：`typo:Flow within={canvas.bounds}` 默认贴左上并被裁切，正确做法要走 `spatial:Frame/Point` 定位（未摸到写法）。
2. 入场动效：`motion={...}` 存在但 README 没给完整示例；Studio 可逐帧调，说明 API 在。
3. 分段时序：`during` 要传 Window，`Instant` 不能直接用。

**这三点正是它 skill 文档覆盖的内容**（`skills/hypit/references/creation/script-and-time.md` 16KB、`reference-video.md` 16KB），
所以落点不是「我们自己学会 SVML」，而是**让员工通过 skill 学会**（对应 §2 Tier B / Tier A）。