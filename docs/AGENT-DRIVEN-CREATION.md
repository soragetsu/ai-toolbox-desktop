# 创作类功能改为「智能体做判断」设计稿

> 状态：设计 spike（只写文档，不改代码），2026-10-27，分支 `docs/agent-driven-creation`（基于 main `bcb0fa8`）。
> 范围：复刻 / 爆款导演 / 剪辑 / 生图 / 生视频 / 动效这些**创作类**功能。获客、计费不在范围内。
> 方向（用户定）：产品是建在 dsh 上的智能体加各种集成。创作上的判断交给智能体，我们只提供**工具、好用的模板和工作流经验**；dsh 自带的 fs / shell / 写代码能力要能**安全地**重新用起来。
> 标记约定：**[已核]** = 对着本仓库代码或文档核过（附 文件:行）；**[元数据]** = 只看了 npm 注册表的包描述 / 锁文件依赖，没读源码；**[未核]** = 推断，要靠 spike 实测。

---

## 0. 一页结论

1. **把「词表 / 枚举 / 映射表」从关卡改成提示**：读片的格式、系统种类，模板事件的 component，动画层的组件映射，现在都是写死的封闭集合。认不出的东西要么让 Schema 重试，要么被静默丢弃。改法是：词表照样给模型做参考，碰到集合外的值就**保留下来，并给出能照着改的警告**，不再丢。保留不动、继续写死的只有三类：确定性渲染、防止重复扣费和编造事实、安全边界。
2. **dsh 原生能力分两层放开**：
   - P1：自己做「任务工作区」工具（`workspace.*`，按任务限定在一个目录里，Direct 和 dsh 两条路都能用），配合动效预览工具，先把「智能体写动效代码」这件事跑通。
   - P2：先做一个 spike，读到 dsh 沙箱 / skill 的源码并在 Windows 上实测，确认没问题后，**只给创作类员工**开放 dsh 的 `tool-fs`（模式用 workspace-write）。`bash` / `pwsh` 在 Windows 上没有网络隔离，P2 仍然**不开**。
   - 理由：dsh 是可选组件，默认关（DSH.md「默认直连」），默认用户走的是 DirectAdapter。只靠 dsh 内置工具，大多数用户用不到这个能力。
3. **动画层加「自定义层」**：智能体写一份 HTML/CSS/JS，页面暴露 `window.__frame(f)`。渲染方式是在独立的离屏窗口里按帧 seek 截图，单独编成一条透明层，再按顺序 overlay 到成片上。CSP 禁一切网络，不给 Node，每帧、总量、体积都有上限。出错时返回结构化报告（第几帧、哪一类错、控制台末尾几行、建议怎么改），智能体看了能直接改。
4. **模板靠工具查，不靠读代码**：新增 `render.templates`，列出每个组件的参数说明、默认值、示例和适用场景，内容直接从 `COMPONENTS` 生成，不会过期。工作流经验做成 `creative.guide` 工具，同时在任务工作区里放一份只读副本。7 个整场组件接进模板事件和 `clone.build`，5 个新模板照同一套契约来写。
5. 实施拆成 13 个 PR 大小的任务（§5）。opus 做安全、渲染宿主和跨模块的部分，sonnet 做照现有写法补的部分。

---

## 1. 创作链里写死的决定点（审计）

处理方式：**放开** = 改成模型 / 智能体决定，词表只做参考；**提示** = 保留判断，但从静默丢弃 / 截断改成可照着改的警告；**保留** = 继续写死（确定性 / 防扣费 / 防编造 / 安全）。

### 1.1 读片（L1）

| # | 位置 [已核] | 现在怎么做 | 处理 | 改法 |
| --- | --- | --- | --- | --- |
| R1 | `plugins/clone/src/formats.ts:31-219`、`:221` `FORMAT_IDS`；`schema.ts:76` `format.id` enum | 格式只能在 7 类里选；集合外的值 Schema 校验不过，重试后退回 `fallbackR1`（`read.ts:296`） | 放开 | enum 改成「7 类 + `custom`」，`custom` 时必须带 `def`（一句定义）。`generate.ts:73-74` 本来就能处理格式库外的格式（按自定义），不用改 |
| R2 | `formats.ts:230` `SYSTEM_KINDS`（9 种）；`schema.ts:79` kind enum；`prompts.ts:25,69` | 系统种类封闭，没有 ranking / transition / 数据图表 / 小动画；榜单类参考片读出来只能落到 `graphic` 或 `other` | 放开 + 补词 | 词表补上 `ranking`、`transition`、`chart`、`motion`（小动效 / 装饰动画）、`overlay-ui`（片内界面）。Schema 改成 `type: string`，`kind` 不在词表里时保留原值，同时记 `openQuestions`。`PROMPT_VERSION` 加一（`prompts.ts:6`，它进缓存键） |
| R3 | `formats.ts:235,237,239` `EVENT_KINDS` / `FRAMINGS` / `TEXT_ROLES`；`schema.ts:99,105,122` | 封闭枚举 | 保留 EVENT_KINDS、FRAMINGS；TEXT_ROLES 提示 | 事件种类和景别是模板解析要用的结构词，保留。文字角色加 `other`，避免把花字硬塞成 `sticker` |
| R4 | `read.ts:304-305,337-339,361-363` | 没有证据 id 的结论直接丢（只计 `checks.dropped`） | 保留 | 「证据先行」是 CLONE-PLAN §2 第 1 条原则，不动 |
| R5 | `read.ts:21-23` `MAX_IMAGES_PER_CALL=6` / `MAX_SECTIONS=6` / `MAX_WORDS_IN_PROMPT=1500` | 成本上限写死 | 保留 | 这是扣费护栏。可以考虑做成设置项，但不交给智能体决定 |

### 1.2 模板（L2）

| # | 位置 [已核] | 现在怎么做 | 处理 | 改法 |
| --- | --- | --- | --- | --- |
| T1 | `generate.ts:26-28` `COMPONENT_OF` + `:191-192` | 系统种类到组件是一一对应的写死表，没有 ranking / transition，读片永远生成不出榜单和转场事件。只有 `formats.ts` 的默认事件（`:83-85`、`:187`）里有 | 放开 | 表里补 R2 新增的种类（`ranking→ranking`、`transition→transition`、`chart→stat`、`motion→custom`）。认不出的种类不再一律落到 `other`，原样保留种类名，交给 L4 去判断 |
| T2 | `template.ts:74`（注释写明 11 种）、`:234` `component: s(x.component, 40) \|\| 'other'` | 只截到 40 字，**不检查**能不能渲染；写错名字（例如 `headine`）一路畅通，直到 L4 才被放进 `skipped` | 提示 | clone 不能 import render-kit（render-kit 依赖 clone，见 `render-kit/src/index.ts:5`），所以在 clone 里放一份 `LAYER_COMPONENT_HINTS` 常量（render-kit 测试校验两边一致）。不认识的名字进 `notes`：「事件 e3 的 component『headine』动画层不认识，可用：…；是素材 / 音乐 / 人物就写 broll / music / person」 |
| T3 | `template.ts:80` `style` 原样透传；`:65-84` 只认 position / sizeTier / color / motion / box / stroke | 事件没法给组件传参数，7 个整场组件（steps / points…）需要的结构化参数（步骤列表、指标卡）写不进模板 | 放开 | `TemplateEvent` 加可选 `params: Record<string, unknown>`。`validateTemplate` 只检查它是对象、序列化后不超过 8 KB，具体字段交给组件的 `normalize` 去校验（报错已经是中文、带字段名，`types.ts:40`）。`resolve.ts:279-281` 原样带到 `ResolvedEvent` |
| T4 | `template-tool.ts:86` 快速粗读拒绝；`guard.ts:84` 0 事件拒绝；`generate.ts:241` `ZeroEventsError` | 硬拒绝 | 保留 | 这是 #85 防跑偏的成果（实测出过「只有字幕没有动效」的片） |
| T5 | `guard.ts:26` `SCRIPT_SIMILARITY_LIMIT=0.8`；`guard.ts:162` 文案必须来自 clone.script；`script.ts:124` `unsupportedNumbers` | 硬拒绝 | 保留 | 防抄原文、防编造数据，属于合规，不交给智能体 |
| T6 | `template.ts:16` `MAX_OFFSET_MS=1500`；`generate.ts:170-173` 超出就清零 | 静默清零 | 提示 | 清零时记进 `meta.warnings`：「事件 eN 离锚词 2.1 秒，偏移已清零，请核对锚词」 |
| T7 | `resolve.ts:327` `ONE_FRAME_OK`；`:295` 同帧顺延；`:313` 放不下就丢 | 都已经进 warnings | 保留 | 这里已经是「提示」的写法，可以当样板 |

### 1.3 动画层（L4）

| # | 位置 [已核] | 现在怎么做 | 处理 | 改法 |
| --- | --- | --- | --- | --- |
| L1 | `render-kit/src/layer.ts:18-20` `TEMPLATE_COMPONENT` 只映射 6 个名字（caption / headline / ranking / sticker / graphic / transition） | 13 个组件里有 7 个模板到不了 | 放开 | 改成「组件 id 本身 + 别名」：13 个 id 都能直接写；别名 `caption→captions`、`graphic→progress`、`chart→stat`、`list→points`、`flow→steps`、`compare→balance`（新模板 `compare` 上线后改成指向它）、`dialog→chat`。整场组件的文字从 `event.params` 取，没有 params 时按 §4.3 从 `text` 推导 |
| L2 | `layer.ts:161` 不认识的 component 全部放进 `skipped`，理由固定写「不属于动画层（素材 / 音乐 / 人物…）」 | **静默**：`render.layer` 只把它放在返回值的 `skipped` 里（`index.ts:87`）；`clone.build` 把它拼进 warnings（`build.ts:205`），但理由写错了（拼错的组件名也说成「素材」） | 提示 | 分三种情况：① `broll/music/person/other` 照现在的理由；② 名字和已知组件只差一两个字（编辑距离 ≤2），报「是不是想写 X」；③ 其他情况报「动画层不认识，可用：13 个 id + custom」。②③ 进 `warnings`，并在结果里加 `unknownComponents` 字段 |
| L3 | `layer.ts:34`、`:215-218` `extra` 是整场组件的**唯一**入口；`components/index.ts:30` 注释写明「只由 extra 手加」 | 智能体只能在 `render.layer` 里手算帧号来加；`clone.build` 根本不传 extra | 放开 | 见 L1 + L4 |
| L4 | `clone/src/build.ts:198` `planLayer(timeline, { width, height })` | `clone.build` 不透传 `captions / params / defaults / progressBar / extra`，复刻成片的动画层参数完全调不了 | 放开 | `BuildInput` 加 `layer?: Omit<LayerOptions,'width'\|'height'>`，原样传进 `planLayer`；`index.ts:136-153` 的工具 Schema 同步加上 |
| L5 | `layer.ts:61-84` `styleParams`：motion 只认几个单词（headline 只认 pop / slam / rise / fade），位置只认几个中英文词 | 认不出就静默忽略 | 提示 | 忽略时进 warnings：「e5 的 motion『zoom-blur』headline 不支持，可选 pop/slam/rise/fade；要自定义动效用 custom」 |
| L6 | `layer.ts:15` `Z` 叠放次序写死 | 写死 | 放开（小） | 实例可以带 `z` 覆盖（夹在 0–99 之间）；不写就用默认 |
| L7 | `layer.ts:176` 转场默认 10 帧；`:188-190` 榜单揭晓最多 1 秒 | 写死的经验值 | 保留默认，可覆盖 | 本来就能用 `params` / `defaults` 覆盖，只需要在 `render.templates` 里写出来 |
| L8 | `layer.ts:232-248` / `page.ts:15,20,67-72` 禁时钟 / 随机数 / 网络、关掉 CSS 动画 | 确定性 | **保留** | 自定义层也照这套规矩，见 §3 |
| L9 | `page.ts:35-36` `stage.innerHTML = html` | 帧快照用 innerHTML 塞进页面，**脚本不会执行** | — | 说明现有页面跑不了智能体写的 JS，自定义层要单独一张页面（§3） |
| L10 | `render-kit/src/index.ts:98,113` 工具说明里硬编码组件清单 | 说明里只有名字，没有参数 | 放开 | 改由 `render.templates` 提供（§4） |

### 1.4 员工与引擎

| # | 位置 [已核] | 现在怎么做 | 处理 | 改法 |
| --- | --- | --- | --- | --- |
| E1 | `packages/agent/src/dsh/bridge.ts:268` | `builtinTools=false` 时禁用 `persistent-bash / persistent-pwsh / tool-fs / tool-working-directory` | 分层放开 | 见 §2 |
| E2 | `bridge.ts:203-210` `known = config.tools` | restrict 白名单只认桥接工具名。**就算打开 builtinTools，`office-*` 员工也拿不到内置工具**（名字被过滤掉）；反过来，非 `office-` 会话（`agent:chat` 的指纹会话）不受 restrict，打开后会拿到**全部**内置工具 | 必须改 | 插件配置加 `builtin: { allow: string[] }`，把它并进 known；所有会话默认 `deny` 内置工具，只有白名单里的员工会话放行（§2.3） |
| E3 | `dsh-adapter.ts:115`、`main/index.ts:137` `workspace: dataDir` | 所有会话共用 `dataDir` 当 cwd（里面有 clone / render / 素材库） | 必须改 | 按任务分目录（§2.2） |
| E4 | `dsh-adapter.ts:147-148` `env: { ...process.env, ... }` | 主进程的环境变量全部传给 dsh | 必须改 | 改成白名单（§2.4） |
| E5 | `packages/office/src/employees.ts:33,47,52,57` | 每个员工的职责文本里写死了工作流（「先 clone.voice 再 clone.build」） | 部分放开 | 职责里只留**护栏**（扣费、审批、不绕过模板）；工作流挪到 `creative.guide`（§4），员工按需查 |

---

## 2. 安全地重新启用 dsh 原生能力（只给创作类员工）

### 2.1 现状与核实情况

- [已核] patch 叠在 `sdk-minimal` 上，默认禁用 4 个内置插件（`bridge.ts:268`）。DSH.md §3 说明了禁用原因：`sdk-minimal` 的 sandbox 是 `danger-full-access`。
- [已核] `tools/pre-execute` 瀑布钩子对内置 bash 生效，返回 deny 时命令不执行（DSH.md §3 实测）。SDK 协议**没有审批通道**，`ask` 会退化成拒绝。
- [已核] 本机 `node_modules` 里**没有安装 dsh**（主仓库 `node_modules/.pnpm` 没有 `@deepseek-ai/*`，`apps/desktop/resources/bin/dsh` 也不存在），所以**没法读 dsh 源码**。下面关于沙箱和 skill 的说法只来自锁文件和 npm 注册表元数据。按任务要求，没有下载 tarball。
- [元数据] `pnpm-lock.yaml` 里有这些包（0.2.1-rc.3），npm 描述如下：

| 包 | npm 描述（原文要点） | 对我们意味着什么 |
| --- | --- | --- |
| `dsh-sandbox` | 抽象的进程沙箱接缝 `ctx.sandbox`，定义「限制范围词汇」和 SandboxProvider 契约 | 有统一的沙箱模式概念 |
| `dsh-sandbox-policy` | 按每次调用解析沙箱策略：部署级兜底 + **每个会话的 mode 和 workspace root** | 每个会话可能可以有自己的工作区根目录 **[未核]** |
| `dsh-fs-sandbox` | 文件系统接缝的沙箱实现：read-only 禁止修改；workspace-write 把写 / 编辑限制在**工作区 + 临时目录**；**读不受限** | 文件读取**不受限**：打开 `tool-fs` 后，模型能读用户目录下任何文件 |
| `dsh-sandbox-local` | 本地后端：bwrap、landlock-run、macOS Seatbelt、Windows ACL restricted-token；经过功能探测，探测失败就拒绝执行（fail-closed） | 各平台的后端都有 |
| `dsh-sandbox-windows-acl` | Windows **写入限制**沙箱（restricted token + 能力 SID 写白名单） | Windows 上只限制写，**不限制读、也不限制网络** |
| `dsh-bash-sandbox` / `dsh-pwsh-sandbox` | 每条命令都经过 `ctx.sandbox` 限制 | shell 能被限制写，但网络不在描述里 |
| `dsh-http-proxy` | 根据启动环境给整个进程设置 undici 全局代理 | 只管 dsh 进程自己的 fetch，管不到子进程 |
| `dsh-skill` / `dsh-skill-filesystem` / `dsh-tool-skill` / `dsh-skill-office` | skill 注册表 / 本地文件系统 skill 提供方（依赖 `dsh-home-paths`、`dsh-fs`）/ 模型侧的 skill 工具（依赖 tools、working-directory）/ 内置的 Office 工作流 | **dsh 有原生 skill 机制**。但目录约定、文件格式、`sdk-minimal` 有没有带上这些包，**都没核实** |

- [未核] `danger-full-access` 是什么意思：按上面的词汇推断（read-only / workspace-write / danger-full-access 三档），它表示**不做任何限制**，内置工具以 Electron 用户的完整权限运行。
  - **Windows**：能读写用户目录下的一切。包括 `userData/llm-keys.bin`、`auth.bin`：safeStorage 在 Windows 上用的是 DPAPI，同一用户的进程可以直接解密。这是推断，按常识判断，没有实测。还能访问网络、启动任意程序。
  - **macOS**：没有 Seatbelt 限制，能读写用户目录；受 TCC 保护的目录（桌面 / 文稿 / 下载等）第一次访问会弹授权框，提示的主体会是我们的 App。Keychain 里 safeStorage 的条目，其他进程读取时一般会弹框，具体以实测为准。网络同样不受限。
  - 结论：`danger-full-access` 下打开内置工具，等于把用户账户交给模型。哪怕提示词注入只来自一条参考片的标题，也能读走密钥。**任何情况下都不能和 danger-full-access 一起开。**

### 2.2 分两层：P1 自建工作区工具，P2 有条件开放 dsh `tool-fs`

**P1（推荐先做，不依赖 dsh）：`workspace.*` 工具（新插件 `plugins/workspace`）**

- 每个任务一个目录：`<dataDir>/workspaces/<taskId>/`。taskId 从 `ApprovalGate` 的 `lookup(sessionId)` 拿（`approval-gate.ts:10-14,75` [已核]，可以复用同一套查找）。不是办公室任务时（专家团聊天），用 `<dataDir>/workspaces/chat-<会话指纹>/`。
- 工具（全部本机、不扣积分）：
  - `workspace.list` / `workspace.read`：只读工作区内部，外加 `_guides/`、`_templates/`（只读副本）。
  - `workspace.write`：只能写工作区，单文件不超过 512 KB，整个工作区不超过 50 MB，文件数不超过 500。
  - `workspace.import`：把老板给的素材路径或之前工具的产出**复制**进工作区，不建软链接。只认 `dataDir` 下的产出，或者老板这次任务附件里给过的路径。
- 路径限制（opus 要重点审）：`realpath(resolve(root, p))` 必须以 `realpath(root) + sep` 开头。拒绝 `..`、绝对路径、Windows 设备名（`CON`、`\\?\`、`\\.\`）、ADS（`a.txt:stream`）、硬链接 / junction（写之前 `lstat`，遇到 reparse point 就拒绝）。只允许白名单扩展名（`.html .css .js .json .svg .png .jpg .webp .md .txt`）。
- 好处：DirectAdapter（默认路径）和 dsh 都能用；`ApprovalGate` 自然生效；不需要 shell。智能体写动效代码只需要「写文件 + 预览渲染」两步（§3.5）。

**P2（等 spike D0 核实后再做）：给创作类员工开放 dsh `tool-fs`**

前提条件（D0 必须全部核实并写回 DSH.md）：

1. 能不能在 patch 里把 sandbox 模式设成 `workspace-write`，并且**按会话**设置 workspace root（`dsh-sandbox-policy` 描述里说「每个会话」）。做不到按会话，就退一步：每个任务单独起一个 dsh 进程（成本是冷启动约 1–2 秒，DSH.md §2）。
2. `dsh-fs-sandbox` 读不受限：要在 `tools/pre-execute` 钩子里自己补上读路径检查（钩子能看到 `args`，DSH.md §3 [已核]），工作区外的路径一律 deny。
3. `sdk-minimal` 里 `tool-fs` 实际注册的工具名（DSH.md §2 的探针只看到 `bash`、`read_image`、`working_directory` 这几个，`tool-fs` 的读 / 写 / 编辑工具叫什么 [未核]）。

开放范围：只开 `tool-fs`（读 / 写 / 编辑）。`tool-working-directory` 不开（防止切出工作区）。`persistent-bash` / `persistent-pwsh` **继续禁用**：Windows ACL 后端只限制写、不限制读和网络 [元数据]，shell 能直接把工作区外的文件内容发出去。等以后有网络隔离的方案（例如 Windows AppContainer，或者只给特定命令的工具）再议。

### 2.3 只给创作类员工：会话粒度控制

- `Employee` 加 `capabilities?: ('workspace' | 'dsh-fs')[]`（`packages/office/src/types.ts`）。内置员工里 `director`、`painter`、`editor` 有 `workspace`。`dsh-fs` 一开始只给 `editor`（动效作者），等 P2 落地后再加。`leads`、`service`、`butler` 永远不给。自建员工（`cust-*`）默认不给，需要老板在成员编辑器里勾选，并看到一行风险说明。
- 插件改动（`BRIDGE_PLUGIN_SOURCE`，`bridge.ts:196-246`）：
  - 配置加 `builtin: { names: string[], allowBySession: Record<sid, string[]> }`。restrict 的 `known` 并入 `builtin.names`（修复 §1.4 E2）。
  - 注册一个 `tools/pre-execute` 钩子：只要是内置工具，会话不在 `allowBySession` 里就 **deny**。这一条也覆盖非 `office-` 的会话，修复「专家团 / 助手会话拿到全部内置工具」的问题。会话在白名单里，就 POST `<bridge>/tools/precheck { sessionId, name, args }`，由宿主做路径检查和审批。
  - DSH.md §3 提醒过：子集外的工具也会先触发 `pre-execute`。所以钩子**只处理**这个会话白名单里的内置工具名，其他的直接放行给后续可见性检查（让它以 `UNKNOWN_TOOL` 失败），不弹审批。
- 宿主 `DshBridge` 加 `/tools/precheck` 路由，复用 `this.gate`（`bridge.ts:90-103` 的写法），伪造一个 `ToolDefinition`：`{ name: 'dsh.fs.write', requiresApproval: (i) => 写到工作区外 }`。实际上越界的写在 precheck 里**直接拒绝**，不走审批。工作区内的写不审批，因为本机、不扣费、不外发，和 `render.layer` 一样。

### 2.4 环境变量与网络

- 环境变量白名单（`dsh-adapter.ts:147`）：只传 `PATH`、`SystemRoot`、`TEMP/TMP`（指向 `<workspace>/.tmp`）、`HOME/USERPROFILE`（指向工作区，防止内置工具写 `~`）、`LANG`、`DSH_HOME`、`DSH_SYSTEM_PROMPT`、`TOOLBOX_BRIDGE_KEY`，再加 `opts.env`。去掉 `ELECTRON_*`、`NODE_OPTIONS`、代理以外的各种 `*_KEY` / `*_TOKEN`。注意：把 HOME 改到工作区以后，dsh 自己的 home-paths 是否还依赖它 [未核]，D0 要验证。
- 网络：dsh 进程只需要访问 `127.0.0.1:<桥端口>`。可以设 `HTTPS_PROXY=http://127.0.0.1:1`（一个不存在的代理）加 `NO_PROXY=127.0.0.1`，配合 `dsh-http-proxy` 挡住 dsh 进程里的意外外联 [未核]。联网搜索仍然走桥（DSH.md §4 的方案），不受影响。shell 子进程不受这个限制，这也是 shell 不开的原因之一。

### 2.5 dsh skill 机制怎么用

- 结论：**有**（[元数据]：`dsh-skill`、`dsh-skill-filesystem`、`dsh-tool-skill`）。格式、目录、`sdk-minimal` 是否带上，**都没核实**。
- 建议：P1 不依赖 dsh skill，用 `creative.guide` 工具加工作区里的 `_guides/`（§4），这样 Direct 模式也能用。D0 核实以后，如果 skill 就是「目录 + Markdown」的形式，就让 `_guides/` 的生成器顺带输出一份 dsh skill 目录（同一份内容），在 patch 里插入 `dsh-skill-filesystem` 和 `dsh-tool-skill`。只做加法，不改别的。

---

## 3. render-kit「自定义层」契约

### 3.1 形状

一个自定义层 = 工作区里的一个目录，例如 `motion/price-burst/`：

```
motion/price-burst/
  layer.json      # 清单（必需）
  index.html      # 只有 <body> 片段，或者一个完整文档（可选；没有就用空 #stage）
  main.js         # 必需：定义 window.__frame
  style.css       # 可选
  assets/*.png|svg|webp   # 可选，只能是目录内文件
```

`layer.json`：

```jsonc
{
  "kind": "render-kit.custom", "version": 1,
  "name": "价格爆炸",
  "fps": 30,                       // 必须等于时间线 fps；不写就继承
  "durationFrames": 45,            // 层自己的长度（局部帧 0..44）
  "params": { "price": "39.9" },   // 运行时作为 window.__params 注入（JSON，≤ 8 KB）
  "seekCss": true                  // 可选：允许写 CSS @keyframes，由运行时按帧 seek
}
```

### 3.2 页面运行时（新文件 `plugins/render-kit/src/custom-page.ts`）

- 页面由宿主**拼装成一个静态 HTML 文件**：`main.js` 和 `style.css` 内联进去，并在 CSP 里写上它们的 sha256，不用 `'unsafe-inline'`。图片复制到 `render/<id>/custom/<name>/assets/`，用 `file:` 引用。CSP 写成：
  `default-src 'none'; script-src 'sha256-…'; style-src 'sha256-…' 'unsafe-inline'; img-src file: data:; font-src file:; media-src 'none'; connect-src 'none'; worker-src 'none'; frame-src 'none'`
  内联 style 属性要能用，所以 style 保留 `'unsafe-inline'`。CSP 里没有 `'unsafe-eval'`，`eval` / `new Function` 自然被禁止。
- 运行时先于用户脚本执行，提供：
  - `window.__rk.stage`（#stage 元素，尺寸 = 画布）、`__params`、`__stage = { width, height, fps, u }`（`u = width/1080`，和 `types.ts:12` 一致）。
  - `__rk.random(seed)`：带种子的 mulberry32 伪随机，结果确定。全局的 `Math.random` / `Date.now` / `performance.now` 调用即抛错（照搬 `page.ts:67-72`）。
  - `requestAnimationFrame` / `setTimeout` / `setInterval` 调用即抛错，提示「用 __frame(f) 按帧画」。
  - `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource` / `Worker` / `import()` 一律禁用（CSP 兜底）。
  - 字体只用内置得意黑（`page.ts:17` 的 `@font-face`），`font-synthesis: none`。
- 智能体写的契约：

  ```js
  // main.js
  window.__frame = (f, ctx) => {        // f = 局部帧号（0 起），ctx = { t: f / fps 秒, fps, width, height, u, params }
    // 只依赖 f 和 params，同步改 DOM / SVG / <canvas>；也可以返回 Promise（例如等图片 decode），最多等 2 秒
  }
  window.__setup = async (ctx) => {}    // 可选：只调用一次，用来建 DOM、预载图片
  ```

- `seekCss: true` 时，运行时不挂 `page.ts:20` 那条 `animation: none !important`，改成每帧把 `document.getAnimations()` 全部 `pause()`，再设 `currentTime = f*1000/fps`。这是 hypit 的「临时动画求值」思路的简化版（SPEC Q6 [已核]）。CSS `transition` 仍然关掉。
- 每帧渲染流程（宿主调用 `__rk.customFrame(f)`）：清掉上一帧的错误标记 → `await __frame(f)` → 等本帧可见图片 decode 完（复用 `page.ts:37-60` 的逻辑）→ `document.fonts.ready` → 强制一次布局。

### 3.3 确定性与资源上限（全部由宿主强制执行）

| 项 | 上限 | 超了怎么办 |
| --- | --- | --- |
| 源码（js + css + html） | 合计 200 KB | 加载前拒绝 |
| 图片资源 | 单张 ≤ 4 MB，合计 ≤ 20 MB，只能是目录内文件 | 加载前拒绝 |
| 层长度 | ≤ 900 帧（30 fps 下 30 秒），每段复刻里最多 6 个自定义层 | 计划阶段报错 |
| 每帧耗时 | `__frame` 加就绪等待 ≤ 2 秒（`Promise.race`） | 第 f 帧超时，报 `timeout` |
| `__setup` | ≤ 5 秒 | 报 `setup-timeout` |
| DOM 节点数 | ≤ 5000（每 30 帧采样一次） | 报 `dom-limit` |
| 整层渲染 | ≤ 层帧数 × 0.5 秒，至少 60 秒 | 中止，报 `budget` |
| 内存 | 每个窗口单独一个 partition `render-kit-custom-<id>`，用完就 destroy | — |

- 窗口和 `host.ts:37-39` 一样：`sandbox: true`、`contextIsolation`、`nodeIntegration: false`，拒绝 `window.open`、拦截 `will-navigate`。另外在 `session.webRequest.onBeforeRequest` 里只放行 `file://<本层目录>/` 和 `file://<字体路径>`，其他请求一律取消。这是 CSP 之外的第二道防线，`file:` 也被限定在本目录里。**[未核]**：Electron 对 `file:` 请求能不能可靠触发 `onBeforeRequest`，实现时要测；不行就退回到 `protocol.handle` 自定义协议 `rk-custom://`。
- 确定性自检（预览和正式渲染都做）：抽 3 帧（0、中间、最后一帧），先按顺序渲一遍，再**用另一个新窗口倒序**渲一遍，比较 PNG 的哈希。不一致就报 `nondeterministic`，附上不一致的帧号。原理同 `render.ts:84-85`：Chromium 局部重绘可能让抗锯齿差 1，每批开头先摆一张空白帧。

### 3.4 失败时返回什么（智能体要能照着改）

所有错误都**不抛异常**，而是作为工具结果返回 `{ ok: false, report }`。原因是 `task-service.ts:58` 的 `SAME_TOOL_FAILURES_BEFORE_STOP = 3` [已核]：如果算作工具失败，智能体改三版就会被刹车。正式的 `render.layer` / `clone.build` 遇到自定义层错误时，仍然抛中文错误，但错误信息里带上同一份 report 的摘要。

```jsonc
{
  "ok": false,
  "report": {
    "layer": "motion/price-burst",
    "stage": "lint | load | setup | frame | timeout | dom-limit | blank | nondeterministic | budget",
    "frame": 17,                          // 有就给
    "message": "TypeError: Cannot read properties of null (reading 'style')",
    "where": "main.js:23:9",              // 能拿到就给（从 Runtime.exceptionThrown 的 stackTrace 取）
    "console": ["…最后 20 行 console.error / warn…"],
    "hint": "第 17 帧 #bar 不存在：DOM 请在 __setup 里建好，__frame 里只改样式",
    "snapshot": "render/preview-…/f000017.png"   // 出错前最后一张能截出来的帧
  }
}
```

`blank` 的判定：抽样帧全部透明，而且层长度 > 0。这多半是画到了 #stage 外面，或者忘了设尺寸。`lint` 是加载前的静态检查：出现 `Math.random(`、`Date.now(`、`fetch(`、`setTimeout(`、`requestAnimationFrame(` 时给出友好提示。真正挡住这些调用的是运行时和 CSP，lint 只是让错误更早、更好懂。

### 3.5 怎么接进 render.layer 和 clone.build

- **类型**：`ComponentId` 不加 `custom`，因为 `COMPONENTS` 是 Node 侧的纯函数表（`types.ts:34-42`），自定义层不在 Node 里执行。`LayerPlan` 加一个字段 `customs: { id, dir, startFrame, endFrame, z, params, hash }[]`。`planId`（`layer.ts:264-266`）把 `customs` 的 hash 一起算进去（源码 + 资源 + params 的 sha256）。
- **来源**：
  1. `render.layer` 的输入加 `custom: [{ dir, startFrame | at: <事件 id>, endFrame?, z?, params? }]`；
  2. 模板事件 `component: "custom"`，`params: { dir: "motion/price-burst", …覆盖 layer.json 的 params }`，窗口用事件的 `at/until` 解析出来（`resolve.ts` 不用改，按 T3 透传 params）；
  3. `clone.build` 的 `layer.custom`（L4 改完后自然透传）。
  - `dir` 必须在**当前任务工作区**里（§2.2 的路径检查，复用同一个函数）。clone.build 会把整个目录快照到 `builds/<id>/input/custom/`，保证可复现（和 `build.ts:240-243` 的快照一样）。
- **渲染**（`render.ts`）：
  1. 内置组件照旧渲成 `layer.mov`；
  2. 每个自定义层只渲染自己窗口内的帧，单独编成 `custom-<k>.mov`（qtrle，复用 `alphaEncodeArgs`），并发和分片复用 `shard.ts`；
  3. overlay 链按 z 排：`base → custom(z<50) → 内置层 → custom(z≥50)`，默认 z=40，让字幕始终压在上面。每个自定义层用 `setpts=PTS+start/(fps*TB)` 加 `overlay=…:eof_action=pass` 对齐到全片时间。`ffmpeg.ts` 的 `overlayArgs` 改成接收一个层列表。
  4. 自定义层没有音效排期。要音效就在模板里加 `sfx` 事件（现有机制，`layer.ts:157-159`）。
- **预览工具**（新增，只读、免费）：`render.preview { dir, frames?: number[], width?, height?, params? }`。返回 `{ ok, frames: [png 路径], sheet: 拼图 png, determinism: 'ok'|… , report? }`。智能体写完代码先预览，再正式出片。`editor` 员工的工具列表（`employees.ts:57`）加上 `render.preview`、`render.templates`、`workspace.*`。

---

## 4. 模板和参考示例放在哪里，智能体怎么找到

### 4.1 选择：工具为主，工作区文件为辅

| 方式 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| 工具 `render.templates` / `creative.guide` | Direct 和 dsh 都能用；内容从代码生成，不会过期；能按任务过滤 | 每次查都占一轮工具调用 | **主路径** |
| 工作区里放 `_templates/`、`_guides/` 只读副本 | 智能体写自定义层时能参考示例源码；dsh skill 可以直接指向 | 需要生成器；要防止被改（只读，写工具拒绝 `_` 开头的目录） | **辅路径**，P1 就生成 |
| 只写在员工职责提示词里 | 零成本 | 越写越长，换模板就要改提示词（`employees.ts:58` 已经很长了） | 只留护栏 |

### 4.2 `render.templates`（render-kit，本机、免费）

- 输入：`{ category?, component?, includeExamples?: boolean }`。
- 输出每个组件：`{ id, label, category, use: 一句话适用场景, params: ParamDoc（types.ts:28 现成的）, defaults, example: { params, window: 建议时长帧数, preview?: 预渲 png 路径 }, aliases: [...], status }`。最后再附一条 `custom` 的契约摘要（§3）和最小示例。
- `Component` 接口加可选字段 `category`、`use`、`example`（`types.ts:34`）。13 个现有组件各补一个 `example`；`TEMPLATES.md` 改为由测试校验和代码一致（表格里的 id 和类别要与 `COMPONENTS` 对上）。
- 自定义层的参考示例放在 `plugins/render-kit/examples/custom/<name>/`：3 个起步示例，分别是「数字滚动 + 粒子」（canvas）、「SVG 描边生长」（seekCss）、「卡片翻转」（DOM）。新任务创建工作区时复制到 `_templates/custom/`。

### 4.3 7 个整场组件接进模板事件

- 前提是 L1（13 个 id 和别名都能直接映射）和 T3（`event.params`）。
- 参数来源，优先级从高到低：`LayerOptions.params[eventId]` → `event.params` → **从文字推导**：
  - `points` / `steps`：按 `，、；|` 拆 `event.text`，或者拆标记区间对应的显示单元；
  - `stat`：把 `event.text` 按「标签|数值|变化」拆开，或者用 `parseCounterText`（`layer.ts:172` 已经在用）；
  - `quote`：整段 `text`；
  - `chat` / `balance` / `breakdown`：结构太复杂，**必须给 params**。缺了就报错（不跳过），报错里带上 `render.templates` 的示例。
- 窗口：用事件的 `at/until`。整场组件一般要 2–6 秒，窗口不到组件建议最小帧数时给警告（组件 `normalize` 本来就会报，`types.ts:40`）。
- `formats.ts` 的默认事件只加不改：`listicle` 可以给中间几条加一个 `points` 的可选示例。这个由 B1 PR 顺手做，或者不做，交给智能体。

### 4.4 5 个新模板（hook / outro / chapter / countdown / compare）

> 这 5 个名字来自用户的方向说明，仓库里还没有对应的文档（grep 过 [已核]）。

- 全部按现有契约写：纯函数 `renderFrame` + `doc` + `defaults` + `normalize` + `example`，放在 `components/<id>.ts`，在 `COMPONENTS` 注册，`TEMPLATES.md` 加一行，`ComponentId` 联合类型加上（`types.ts:25`）。
- 建议的参数和用途（给实现者的起点，最终由用户定）：

| id | 用途 | 关键参数 | 默认锚点建议 |
| --- | --- | --- | --- |
| `hook` | 开场 0–3 秒的强钩子：大字砸入 + 背景闪 / 抖 + 可选数字 | `text`、`accent`（高亮词）、`style: slam\|glitch\|zoom` | `hook` 槽位起点到 `hook` 标记结束 |
| `outro` | 片尾号召卡：头像位 / 账号名 / 关注按钮动效 / 评论引导 | `title`、`handle`、`cta`、`avatar?`（工作区图片） | `cta` 槽位整段 |
| `chapter` | 章节标题条：「01 / 选材」滑入后常驻角标 | `index`、`title`、`total?`、`dock: corner\|none` | 每个槽位的起点 |
| `countdown` | 倒计时 / 计数：3-2-1 或「还剩 N 个」 | `from`、`to`、`unit?`、`style: digits\|ring` | 标记区间 |
| `compare` | 左右 / 前后对比（A vs B 两栏、要点逐条对照） | `left: {title, items[]}`、`right`、`winner?` | 测评格式的 `tests` 槽位 |

- `compare` 和现有的 `balance`（天平，`TEMPLATES.md:76`）定位有重叠：`balance` 偏「哪边更好」的象征表达，`compare` 偏逐条对照的表格。需要用户确认两个都要（§6 Q5）。
- 5 个模板互不依赖，可以拆成 5 个 sonnet PR 并行做。前提是 B1（`example` 字段）已经合并，否则每个 PR 都会改 `types.ts` 和 `index.ts`，容易冲突。

### 4.5 `creative.guide`（工作流经验）

- 新插件或放在 `plugins/clone` 里，工具是 `creative.guide { topic?: 'clone'|'motion'|'image'|'video'|'edit' }`，返回 Markdown（≤ 6 KB 一篇）。源文件放在 `plugins/creative-guides/guides/*.md`，内容是这次从员工职责里挪出来的工作流：复刻六步、动效「先查模板，没有合适的再写 custom，先预览再出片」、白底复刻、生图模板库（`image.templates`，`employees.ts:52`）等。
- 员工职责只留：一句角色说明 + 护栏（扣费 / 审批 / 不绕过模板和文案关口）+「不确定怎么做时先调 `creative.guide`」。

---

## 5. 分期实施（PR 大小，按依赖排序）

依赖图：

```
A1 ─┐
A2 ─┼─> A3 ─> B2(×5)
B1 ─┘          │
     └────────> C1 ─> C2
D0 ─> D1 ─> D2 ─> D3
B1 ─> E1
D1 ─> C2（custom 的 dir 路径检查复用 D1 的函数）
```

| # | 任务 | 模型 | 主要改动文件 | 依赖 | 验收 |
| --- | --- | --- | --- | --- | --- |
| A1 | 读片词表放开：格式加 `custom`、系统种类补词、Schema 改成「词表 + 保留未知值」、`COMPONENT_OF` 补映射、`PROMPT_VERSION` 加一、TEXT_ROLES 加 `other` | sonnet | `plugins/clone/src/formats.ts`、`schema.ts`、`prompts.ts`、`generate.ts`、`read.ts`（只改 kind 透传）、clone 测试 | — | 假模型返回 `kind:"chart"` / `format:"custom"` 时不重试，生成的模板事件 component 为 `stat` / 保留原值；旧缓存失效 |
| A2 | 动画层映射放开 + 未知组件改成提示：`TEMPLATE_COMPONENT` 改成 13 个 id 加别名、编辑距离提示、`unknownComponents`、`styleParams` 忽略时给警告、实例 `z` 覆盖；clone 侧加 `LAYER_COMPONENT_HINTS` 和 `validateTemplate` 的 notes；`TemplateEvent.params` 透传到 `ResolvedEvent` | sonnet | `plugins/render-kit/src/layer.ts`、`types.ts`；`plugins/clone/src/template.ts`、`resolve.ts`；两边测试（含 hints 一致性测试） | — | `component:"headine"` 进 warnings 并提示 headline；`component:"points"` 加 params 能渲；`chat` 缺 params 时报中文错误，不再跳过 |
| A3 | `clone.build` 透传 `layer` 选项 | sonnet | `plugins/clone/src/build.ts`（`BuildInput`、`BuildDeps.render`、`defaultRender`）、`src/index.ts` 的 Schema、`apps/desktop/src/renderer/src/lib/mock.ts`（只追加） | A2 | 构建记录 `params` 里能看到 `layer`；`extra` 和 `defaults` 生效 |
| B1 | `render.templates` 工具 + `Component.category/use/example`；13 个组件各补示例；TEMPLATES.md 一致性测试；`editor` 员工加工具、`TOOL_LABELS` 追加 | sonnet | `plugins/render-kit/src/types.ts`、`index.ts`、`components/*.ts`、`TEMPLATES.md`、`packages/office/src/employees.ts`、`cost-router.ts`（TOOL_LABELS）、`lib/mock.ts` | — | 工具返回 13 个组件，每个都有 params 和 example；改了组件而文档没改时测试失败 |
| B2 | 5 个新模板 hook / outro / chapter / countdown / compare（**5 个独立 PR**） | sonnet | 各自的 `components/<id>.ts`，`components/index.ts`、`types.ts` 的 `ComponentId`、`layer.ts` 的 `Z`、`TEMPLATES.md`（每个 PR 只追加一行） | B1、A2 | 每个都通过真渲染截图检查和确定性测试（同一计划渲两次帧哈希一致） |
| C1 | 自定义层运行时：`custom-page.ts`、宿主窗口加 webRequest 白名单、`render.preview`、`LayerPlan.customs`、多层 overlay、资源上限、报告结构、确定性自检 | **opus** | `plugins/render-kit/src/custom-page.ts`（新）、`host.ts`、`render.ts`、`ffmpeg.ts`、`layer.ts`、`index.ts`、`apps/desktop/src/main/index.ts`（离屏宿主注入，追加）、测试（假宿主 + 真 Electron 冒烟脚本） | B1（复用工具注册写法） | 3 个示例都能渲；`Math.random` / `fetch` / 超时 / 空白 / 不确定这几种情况都能返回 report；`file:` 读工作区外的文件被拦 |
| C2 | custom 接进模板和复刻：事件 `component:"custom"`、`dir` 路径检查（复用 D1）、构建快照 `input/custom/`、员工工具和职责调整 | sonnet | `plugins/render-kit/src/layer.ts`、`plugins/clone/src/build.ts`、`guard.ts`、`packages/office/src/employees.ts` | C1、D1、A3 | 同一个构建重跑，自定义层快照哈希一致；`dir` 在工作区外时报错 |
| D0 | **dsh 沙箱 / skill spike**（只写文档 + 探针脚本）：装 rc.3，读 `dsh-sandbox-policy`、`dsh-fs-sandbox`、`dsh-sandbox-local`、`dsh-sandbox-windows-acl`、`dsh-skill*`、`sdk-minimal` 的源码；Windows / macOS 实测 workspace-write、按会话设 root、读越界、网络、skill 目录格式；结论写回 DSH.md | **opus** | `docs/DSH.md`、`packages/agent/scripts/dsh-probe.ts`（追加） | — | 回答 §2.2 P2 的 3 个前提和 §2.5 的问题；没核实的继续标注 |
| D1 | `workspace.*` 工具（任务工作区、路径限制、配额、只读的 `_guides`/`_templates`）+ taskId 解析 + `Employee.capabilities` | **opus** | `plugins/workspace/`（新）、`packages/office/src/types.ts`、`employees.ts`、`apps/desktop/src/main/office.ts`（注入 lookup，追加）、`main/index.ts` 一行 import、`lib/mock.ts` | — | 路径穿越 / 设备名 / ADS / junction / 软链接 / 超配额都有单测；Direct 和 dsh 两条路都能调用 |
| D2 | dsh 会话级内置工具管控：插件 `builtin` 配置、`pre-execute` 默认拒绝、`/tools/precheck`、环境变量白名单、按任务的 cwd（不再是 dataDir） | **opus** | `packages/agent/src/dsh/bridge.ts`、`dsh-adapter.ts`、`packages/agent/src/office/engines.ts`、`apps/desktop/src/main/index.ts`、`scripts/dsh-smoke.ts`（追加用例） | D0、D1 | 冒烟测试：非白名单会话调内置工具被拒；白名单会话写工作区外被拒；环境变量里没有 `ELECTRON_*` 和其他密钥 |
| D3 | 开放 dsh `tool-fs`（workspace-write）给 `editor`；按 D0 结论决定按会话还是按任务进程；设置页「高级 Agent 模式」下加一行说明 | **opus** | `bridge.ts`（`buildPatch`）、`dsh-adapter.ts`、`components/settings/` 对应分区（只追加） | D2 | `pnpm test:dsh` 通过；探针证明读写越界都被拦 |
| E1 | `creative.guide` + 精简员工职责（工作流挪进 guides） | sonnet | `plugins/creative-guides/`（新）、`packages/office/src/employees.ts`、`lib/mock.ts` | B1 | 员工职责长度下降；`task-service.test.ts` 的人设断言照常通过 |

建议顺序：先并行做 **A1、A2、B1、D0**（互不相干）→ A3、D1 → C1 → B2（5 个并行）、C2、D2 → D3、E1。第一个能给用户实测的里程碑是 **A1+A2+A3+B1**：复刻成片里能出现整场组件，未知组件会给提示。第二个里程碑是 **C1+C2+D1**：智能体能在 Direct 模式下写动效代码并出片。

合并前照 CLAUDE.md 跑 `pnpm -r --no-bail typecheck && pnpm build`；改到 dsh 时加跑 `pnpm test:dsh`。每完成一个任务，就在 CLAUDE.md 分工表里更新一行。

---

## 6. 需要用户拍板的问题

| # | 问题 | 建议 |
| --- | --- | --- |
| Q1 | 智能体写代码 / 动效的能力要不要在**默认的直连模式**下就能用（也就是不依赖 dsh）？ | 要。先做 D1 的 `workspace.*` + C1，dsh 内置工具作为高级模式的增强 |
| Q2 | 创作员工能不能有 shell？ | P1、P2 都**不给**。Windows 上 dsh 沙箱只限制写，不限制读和网络 [元数据]。需要 ffmpeg 等能力时做成专门的工具 |
| Q3 | 哪些员工能写代码 / 写文件？自建员工能不能勾选？ | `editor` 有 workspace + dsh-fs；`director`、`painter` 只有 workspace；自建员工默认没有，老板可以勾选，勾选时看到风险说明 |
| Q4 | 读片的格式 / 系统种类放开后，未知值是**保留并提示**，还是**交给智能体映射成已知值**？ | 保留并提示（模板里看得到原值），L4 再按别名表或 `custom` 处理 |
| Q5 | 5 个新模板的具体样式，以及 `compare` 和现有 `balance` 是否都要 | 都要。`compare` 做逐条对照、`balance` 做象征性的胜负；样式先按 §4.4 的表做，用户实测后再调 |
| Q6 | 自定义层默认叠在字幕**下面**（z=40）可以吗？要不要允许遮罩主轨画面？ | 默认在字幕下面，可以改 z。不做遮罩主轨，那需要换成 hypit 式的整帧路线（SPEC Q6） |
| Q7 | 智能体写好的动效要不要沉淀成「我的模板」，跨任务复用？ | 先不做跨任务复用（共享代码等于共享风险）。只允许老板手动「收藏」到素材库，收藏后作为只读示例出现在 `_templates/` |
| Q8 | `render.preview` / 自定义层渲染要不要审批？ | 不要：本机、免费、不外发，和 `render.layer` 一致。越界写直接拒绝，不弹审批 |
| Q9 | D0 能不能下载 dsh rc.3 的 tarball 读源码？（本次按要求没下载） | 允许，在单独的 worktree 里装，只读不执行；探针只在本地假模型下跑 |


## D0 实测后修订

本节覆盖上文与 D0 实测（见 docs/DSH.md「D0 实测结论」）和用户决定不一致的说法；冲突时以本节为准。

实测结论：

- dsh 内置工具为 `read` / `write` / `edit` / `read_image` / `pwsh`（非 Windows 为 `bash`）。
- skill 格式为 `<root>/<name>/SKILL.md`，带 YAML frontmatter（`name`、`description`）。
- TEMP 目录不能放在工作区内。
- shell 默认关闭，受 `settings['creative.shell']` 控制。

用户决定：

- 直接使用 dsh 内置工具，不再自建 `workspace.*` 工具集（取代 §2.2 P1 与 Q1 中的自建方案）。
- 所有创作类员工都可以写文件（取代 §2.3 / Q3 中「仅 editor」的限制）。
- 允许使用 shell，但默认关闭（取代 Q2「不给 shell」）。
- 遇到未知枚举值：保留原值并告警。
- 只做 `compare`，不额外做 `balance`（取代 Q5「都要」）。

## C1+C2 对抗评审后修订（自定义层隔离）

本节覆盖 §3.2 / §3.3 里「页面用 loadFile 加载、file: 白名单 + CSP 两道防线」的说法；冲突时以本节为准。

改动：

- **不再用 file:**：页面经独立内存分区上的 `rk-layer://layer/` 协议加载（`plugins/render-kit/src/custom-protocol.ts`），只伺服 `page.html`、本层 `assets/<白名单文件名>`、内置字体；拒绝 `..`、编码穿越、反斜杠、冒号（盘符 / 备用数据流）、别的 host；读文件时逐级 lstat 拒绝链接 / junction / 硬链接，并比较 realpath。同一分区上 `file:` / `http:` / `https:` 一律 403，CSP 去掉 `file:`（图片 / 字体只认 `rk-layer://layer` 与 `data:`），page.html 另带 CSP 响应头；webRequest 白名单保留为额外一层。
- **网络在进程层面关掉**：分区代理设黑洞（`socks5://127.0.0.1:9`，`<-loopback>`），`resolveProxy` 复核不是 DIRECT；WebRTC 策略 `disable_non_proxied_udp`；`x-dns-prefetch-control: off`；权限 / 下载 / 导航 / 重定向 / 新窗口 / webview 全拒；`webgl` / `plugins` / `webviewTag` 关闭。任何一项缺失都拒绝渲染（失败即关闭）。
- **新 realm**：宿主收到子 frame 的 `frame-created` 立即杀渲染进程；页面运行时拦 `createElement(NS)`、所有节点插入与 HTML 字符串入口（插入前扫描 + 插入后用 `window.length` 复核）、`contentWindow`、`document.write` / `execCommand` / `setHTMLUnsafe`，closed shadow root 一律开成 open；lint 也拦。
- **时钟 / 随机**：`Date.prototype.constructor` 指向安全构造器（堵 `new (new Date(0).constructor)()`），Performance.prototype、`crypto.getRandomValues` / `randomUUID` / `subtle`、`Event.timeStamp`、`document.lastModified`、Intl 无参格式化、Temporal 都处理；`document.timeline.currentTime` 返回当前帧时间；调用原件一律走预先取到的 `Reflect.apply`，`Function.prototype` 与 `Reflect` 冻结；任何一处锁失败 `ready()` 报错。
- **路径穿越**：实例 id 必须匹配 `^[\w-]{1,40}$` 且不是设备名（`addCustom`、`custom[].id`、`attachCustoms` / `prepareCustoms`），每个拼接点（`render.ts` 的 `custom/<id>` 与 `custom-<id>`、`writeCustomSnapshot`、`assembleCustom`、`seq`）在 rm / 写入前断言在父目录内；要清理的目录是链接时拒绝。
- **资源**：settle 额外等 CSS 背景 / 遮罩图（样式表与 style 属性里的 `url()`）、SVG `<image>`，只认本层 `assets/`，失败明确报错；字体加载失败也报错。canvas 单边 ≤ 8192、面积 ≤ 4096²（lint + 运行时）；渲染进程 working set 超 1.5 GB 由看门狗杀进程；不再给渲染进程加全局 `--max-old-space-size`（会连主界面一起限制，收益只是兜底，已移除）；超时用 `forcefullyCrashRenderer`（没有就按 pid 杀）再 destroy；同时最多 3 个自定义层窗口。
- **确定性自检**：首 / 中 / 尾 + 均匀 8 帧 + 按层 hash 定种子 4 帧，两遍合计 30 秒预算，超出后只保证首 / 中 / 尾。
- **报错去路径**：`render.preview` / `render.layer` / `clone.build` 的报错里工作区、数据目录、字体目录换成 `<workspace>` / `<data>` / `<fonts>`（帧截图路径是结果，保留）。

残余风险（未在真 Electron 上验证，本机没有 Electron 二进制；`custom-e2e.test.ts` 跳过）：

1. `session.protocol.handle` 接管 `file:` / `http(s):`、黑洞代理对 WebSocket / WebRTC TCP 回退 / DNS 预取是否全部生效，`frame-created` 对 about:blank 子 frame 是否触发，`forcefullyCrashRenderer` 对离屏窗口是否立即生效——都只在设计与假 Electron 控制流测试里成立。
2. 页面运行时只在本机 Chrome（headless，file: 加载）里验证过；Electron 内置 Chromium 版本不同，新增的 DOM 插入入口（例如以后的新 API）可能绕过 JS 层守卫——此时靠 `frame-created` 杀进程、CSP（about:blank 继承）与进程层网络隔离兜底，最坏结果是读到真实时间（不确定）而不是外传数据。
3. 若本机有进程监听 127.0.0.1:9，被拦的流量会发到它（只在本机）。
4. 内存看门狗是 500ms 轮询 working set，快速分配可能先触发 V8 / 系统 OOM（进程崩溃，返回 crashed）。
5. 没有 V8 堆上限兜底（已移除全局 `--max-old-space-size`），内存只靠 1.5 GB working set 看门狗与 canvas 尺寸上限。
## 自定义层确定性自检：不一致从哪来（2026-10-28，TASK-CUSTOM-LAYER-DETERMINISM）

本节覆盖 §3.3「比较 PNG 的哈希」的说法；冲突时以本节为准。

背景：任务 `task_mvr3ptut_1` 里 `motion/ai-temp` 被判「第 263、293、302 帧两次渲染不一致（共比了 15 帧）」，成片失败；同一目录的 `main.js` 随后被读成 `invalid UTF-8 text`。

**两类来源的区别**（报错里要能分开）：

| | (a) 脚本有跨帧状态 | (b) 自检本身的比较有 bug |
| --- | --- | --- |
| 例子 | 模块级计数器 / 累加变量、`__frame` 里记「上一帧」或「第一次到达某帧」的值、不 `clearRect` 的 canvas、每帧 append 元素、画进 canvas 的 `new Image()` 没等加载 | 两遍窗口尺寸 / DPI 不同、滚动位置不同、PNG 编码参数不同（像素相同字节不同）、字体 / 图片没 settle、局部重绘让抗锯齿差 1 |
| 同一窗口紧接着重渲同一帧 | 计数器类：**又变了**；顺序依赖类：不变 | 不变 |
| 新窗口、**同样顺序**再渲 | 与第一遍**一致**（状态只取决于渲过哪些帧） | 窗口 / 编码类问题：仍可能不一致 |
| 像素差异 | 差异集中在某个元素的范围里，最大通道差通常很大（255） | 零星像素、最大通道差 1–2（抗锯齿），或整幅（尺寸 / DPI） |

**证据（本机 Chrome 156 headless，按 `host.ts` 的截帧参数：`setDeviceMetricsOverride` 1 倍、透明底、`captureScreenshot fromSurface + optimizeForSpeed`、每帧前 `__rk.blank()`；1080×1920、303 帧、15 个抽样帧；窗口 A 顺序、新窗口 B 倒序、第三个新窗口 A2 与 A 同序）：**

- 纯函数层（文字 + 阴影 + 旋转缩放、渐变圆角盒 + box-shadow、canvas 80 个 `__rk.random` 粒子、SVG）：A / B / A2 三遍 **PNG 字节与像素全部相同**——换窗口、换顺序、尺寸 / DPI、PNG 编码在 Chromium 上都不产生假差异；
- 元素写在 `#stage` 外（`document.body`）或子元素显式 `visibility: visible`（`blank()` 藏不住）：同样全部相同，没观察到局部重绘抖动；
- 模块级计数器、不清空的 canvas：A vs B **全部不同**（最大通道差 255），A vs A2 **全部相同**——差异来自渲染顺序（脚本状态），与换窗口无关；
- 只在后段生效的计数器（`f > 250` 才显示 `n`）：303 帧的层只有最后几个抽样帧（268、282、302）判不一致，**与实测「15 帧里只有 263、293、302 不一致」的形态一致**。

**结论**：现有证据指向 (a)。`ai-temp/main.js` 原件在另一台机器上（而且当时已经读不出来），本机拿不到，所以**这一条没有用原脚本复核**；(b) 里只找到一个理论缺陷——旧版比 PNG 字节哈希，像素相同而编码不同时会误判——实测 Chromium 下字节是稳定的，不是这次的成因，但已改掉。Electron 内置 Chromium 版本不同，A/B/A2 实验还没在 Electron 上跑过（本机没有 Electron 二进制）。

**改动**（`plugins/render-kit/src/custom-render.ts`、`png.ts`、`custom.ts`）：

- 比较改为「先比字节，不同再解码逐像素比」，判定仍是**像素完全相同**（没有容差、抽样帧数不变、不降级为告警）；
- 不一致时在窗口 B 里紧接着再渲一次这一帧做定性（`repeat: changed | stable`），A / B（以及变化了的 B2）截图写到渲染目录旁的 `nondeterministic/f<帧>-a.png`、`-b.png`、`-b2.png`；
- `report.diffs` 给每帧的像素差异比例、差异像素数、最大通道差、差异外接框与「在画面哪个角」，`message` 里也带同样的摘要与路径；`hint` 按定性给出不同改法（每调一次就变 / 依赖渲染顺序 / 零星 1–2 级像素像抗锯齿，交给开发者）；
- `render.preview` 的 `report.diffs` 保留绝对路径（同 `snapshot`，是结果）；`render.layer` / `clone.build` 的抛错文本照旧去本机路径，截图路径显示为 `<data>/render/…/nondeterministic/f263-a.png`。

**main.js 编码**：`invalid UTF-8 text` 是读文件工具的报错，不在 render-kit；最常见的成因是智能体用 Windows PowerShell 5.1 写文件（`>` / `Out-File` 默认 UTF-16LE 带 BOM，`Set-Content` 默认本地 ANSI = GBK）。render-kit 加载自定义层时现在检测 UTF-16LE / BE（带或不带 BOM）、UTF-32、非法 UTF-8（多半 GBK，附行号），报 `load` 错误写明具体编码，并给出改法（用写文件工具重写；命令行用 `Set-Content -Encoding utf8` 或 `[IO.File]::WriteAllText(…, UTF8Encoding($false))`）。不自动转码：工作区里的文件本身要改对，读文件工具才读得了。UTF-8 带 BOM 照常加载。

回归：`plugins/render-kit/test/custom-determinism.test.ts`（假宿主 + 本机 Chrome CDP 真截图，`test/chromium.ts` 的 `chromiumHost`）。
