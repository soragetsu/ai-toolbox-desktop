# 获客 · 浏览器模式 v2 分工（独立窗口 / 识别）

> 背景：v1（PR #13）把抖音嵌在获客页 470px 的框里，太小；识别规则里的选择器是猜的，登录后识别不到内容、状态一直显示「请扫码登录」。
> 「不做的部分」照旧（见 [LEADS-BROWSER-PLAN.md](LEADS-BROWSER-PLAN.md)）：不改指纹、不模拟真人、不躲检测；B 档只填入不发送。
> 共享契约：`plugins/leads/src/browser/types.ts`（`BrowserHost.diagnose`、`CapturedData`）与 `apps/desktop/src/main/douyin-capture.ts` 的导出签名。改契约要先在对方的分支 / PR 里说明。

## 分支

```
main
└─ feat/leads-browser-v2          本文档 + 契约 + 接线桩（基线）
   ├─ feat/leads-window           W：独立抖音窗口 + 悬浮助手面板
   └─ feat/leads-capture          R：网络数据识别 + 诊断导出 + 选择器校准
```

```bash
git fetch
git worktree add ../ai-toolbox-leads-window  -b feat/leads-window  origin/feat/leads-browser-v2
git worktree add ../ai-toolbox-leads-capture -b feat/leads-capture origin/feat/leads-browser-v2
```

两条线文件不重叠，谁先做完谁先合，另一条 rebase。

## 基线已接好的线（两边都不要删）

- `douyin-browser.ts`：创建页面时 `capture = attachCapture(webContents)`；`extract()` 返回 `mergeSnapshot(dom, capture.snapshot())`；关闭时 `capture.dispose()`；`diagnose()` 把 preload 返回的对象写到下载目录并在文件夹中显示。
- `douyin-capture.ts`：空实现（`snapshot()` 返回空数据），签名固定。
- `douyin-view.ts`：`case 'diagnose'` 只返回 url / title 的占位。
- 工具 `leads.browser.diagnose`。

## W：独立窗口 + 悬浮面板（`feat/leads-window`）

| 文件 | 内容 |
| --- | --- |
| `apps/desktop/src/main/douyin-browser.ts` | `WebContentsView` 换成独立 `BrowserWindow`「抖音工作台」：默认 1280×860、最小 1000×700，记住位置大小；分区、preload、域名白名单、UA 规范化、capture / diagnose 接线保持不变。`open()` 创建或聚焦窗口；用户关掉窗口等同 `close()`（`isOpen()` 为 false，托管自动暂停）。去掉 `douyin-browser:bounds` |
| `apps/desktop/src/main/douyin-panel.ts`（新） | 助手面板窗口：无边框、`parent` 为抖音窗口、宽约 340；默认贴在抖音窗口右侧并跟随移动 / 缩放（右侧放不下就贴在窗口内右边缘）；拖动标题栏即脱离，可一键贴回；可收起成小圆点。加载渲染层 `#/float/assist`，用主 preload（`window.toolbox`） |
| `apps/desktop/src/preload/index.ts` | `douyinView` 改为面板需要的 IPC（贴回 / 收起 / 展开），去掉 `setBounds` |
| `apps/desktop/src/renderer/src/App.tsx` | `#/float/*` 只渲染面板，不带侧栏 |
| `renderer/src/pages/leads/FloatPanel.tsx`（新） | 面板内容：登录 / 验证码状态、相关度、评论 / 回复 / 私信目标选择、AI 起草、填入、同步互动、今日计数、「导出页面结构」按钮（调 `leads.browser.diagnose`） |
| `renderer/src/pages/leads/AssistMode.tsx` / `AutoMode.tsx` | 不再内嵌浏览器：改为「打开抖音工作台」按钮 + 状态 + 商户画像 + 统计；托管档保留队列与风险确认，只去掉嵌入框 |

## R：识别（`feat/leads-capture`）

| 文件 | 内容 |
| --- | --- |
| `apps/desktop/src/main/douyin-capture.ts` | 用 `webContents.debugger` 只读监听页面自己的网络响应（作品详情、评论列表含滚动加载、通知、私信会话、当前用户），解析成 `CapturedData`；`loggedIn` 由当前用户接口 / cookie 判断。只读，不发请求、不改请求、不注入脚本 |
| `apps/desktop/src/preload/douyin-view.ts` | `diagnose` 导出结构骨架：所有 `data-e2e` 值及其层级路径、评论区 / 输入框 / 私信区附近的标签 + class 骨架；不含 cookie、localStorage、文本内容只截前 20 字。按真实页面校准 DOM 侧逻辑（找输入框、点开回复框） |
| `plugins/leads/src/browser/rules.ts`、`server/src/routes/leads-browser-rules.ts` | 用诊断导出校准内置规则与服务端规则，`version` 递增 |
| `plugins/leads/test/`、`server/test/` | 用脱敏后的接口响应 / 诊断样本做 fixture 单测 |

R 需要用户在自己机器上登录后点「导出页面结构」（W 合并前可先用基线的 `leads.browser.diagnose` 工具或临时按钮），把文件交给 R 校准。

## 契约补充（2026-10-22，R 提出后拍板）

- **回复定位**：`DraftTarget.hint?: { user?, text? }`。产生 reply 目标的一方（W 的 `FloatPanel`、C 的 `runner`）从 `PageComment` 填入昵称和正文；页面端先按 `cid` 找，找不到再按昵称 + 正文前缀匹配，匹配到多条时返回 `not-found`，不猜。`douyin-browser.ts` 原样转发 target，无需改动。
- **私信正文**：不解析 IM 长连接。私信只识别会话和对方昵称；若会话已打开，页面端可从已渲染的消息气泡读最近一条对方消息作为起草上下文（可选）。
- **诊断摘要**：`DouyinCapture.summary(): CaptureSummary`（接口路径、命中次数、字段名，不含值）；`diagnose()` 导出 `{ dom, network }`。
