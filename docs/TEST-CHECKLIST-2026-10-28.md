# 真机验证清单 · 2026-10-28

> 用途：把「代码已完成、真机未验」的 8 张单一次性验掉。按 A → B → C 顺序做，A/B 加起来约 10 分钟。
> 每条只要回一句「过 / 不过 + 截图或原文」，我据此改工单状态。失败**不要自己改代码**，把现象贴给我。

---

## A 组 · 纯点击（约 3 分钟）

> **2026-10-28 20:2x 实测：A1 / A2 / A3 / A4 全过**（浮层+窗内播放可用、产出折叠正常、回到对话连点两次都聚焦、取消任务生效）。
> 对应工单已从「未真机验证」改为「真机已验」：OUTPUT-PREVIEW、OFFICE-CLICKTHROUGH、EVENT-LOG-AND-CANCEL、BACKTOCCHAT。


### A1 产出浮层与播放（TASK-OUTPUT-PREVIEW / TASK-OUTPUT-ANCHOR）

1. 侧栏「最近」→ 点 `task_mvrwgv37_1`（今天 17:16 那条复刻）
2. 右栏「产出」标题点「**26 条 · 展开**」
3. 滚到**第 9 条以后**的任意一条 `composite.mp4` 点开

**预期**：浮层出现在老板桌附近（不是空白），里面能点「**播放 / 查看**」；点了之后**窗内出现播放器**，能播、能拖进度条。
打不开时应该显示「文件：<完整路径>」+「用默认应用打开 / 在文件夹中显示」两个按钮，而不是一片空白。

**不过时告诉我**：是「浮层没出现」还是「浮层出现但播放器黑屏/转圈」。

### A2 产出折叠（TASK-OFFICE-CLICKTHROUGH 的折叠部分）

**预期**：产出默认收起，标题显示「N 条 · 展开」；点一下展开，再点收起。收起状态下「回到对话」按钮**不用滚动就能看到**。

### A3 回到对话 · 连点两次（TASK-BACKTOCCHAT / TASK-CHAT-DEEPLINK）

1. 办公室里点任务卡「**回到对话**」→ 应跳到对话页，输入框里有任务目标
2. 回办公室，**再点同一个任务**的「回到对话」

**预期**：第二次仍然跳过去并聚焦同一段对话（不新建空会话、不卡住）。

### A4 取消任务（TASK-EVENT-LOG-AND-CANCEL）

随便起一个任务（可以让它先跑 10 秒），点「**取消**」。

**预期**：任务卡变「已取消」，没有一直转圈；办公室里的员工回到待命（不再坐工位忙）。

---

## B 组 · DevTools 三行命令（约 5 分钟）

打开：菜单 → 视图 → 切换开发者工具（或 `Ctrl+Shift+I`），切到 **Console**，逐条粘贴回车。

> **2026-10-28 20:1x 实测结果：B 组全过。**
> B1 `isDir('C:\Windows')` → `false`；
> B2' `readText(桌面\fence-test.txt)` → 报错「只能读取素材库或任务工作区内的文件」；
> B3' `showInFolder(data\clone\…\v7-qc\composite.mp4)` → `undefined`（正常打开，无误伤）；
> B4' `showInFolder(C:\Windows\System32\drivers\etc\hosts)` → 报错「只能访问素材库、任务工作区或你亲自选择过的文件」。
>
> **两个踩过的坑（下次别再用错方法）**：
> 1. 用 `win.ini` 测 `readText` 不行 —— 它先被扩展名白名单挡掉，走不到路径围栏；要用 `.txt`。
> 2. 用 `fetch('toolbox-media://…')` 测协议围栏不行 —— 会被 DevTools 页面自己的 CSP 挡住（`Refused to connect … CSP`），跟我们的 `handleMedia` 无关。
>    → 改用走主进程 `assertReadable` 的 IPC（`files:showInFolder` / `files:openPath`）来验，一正一反。

### B1 越界读目录应被拒（TASK-MAIN-READ-FENCE-AUDIT）

```js
await window.toolbox.files.isDir('C:\\Windows')
```

**预期**：`false`（不是 `true`）。

### B2 越界读文本应被拒

```js
await window.toolbox.files.readText('C:\\Windows\\win.ini')
```

**预期**：抛错，文案含「只能访问素材库、任务工作区或你亲自选择过的文件」。

### B3 只允许的媒体路径要能正常读（别把正常功能关死了）

```js
const p = 'C:\\Users\\ASUS\\AppData\\Roaming\\AI 工具箱\\data\\clone\\ref_ai_clone\\builds\\v7-qc\\composite.mp4'
const r = await fetch(window.toolbox.files.mediaUrl(p))
r.status
```

**预期**：`200`（带 Range 时会 `206`）。若返回 `403`，说明围栏误伤了正常路径，**必须报给我**。

### B4 越界媒体应被拒

```js
const bad = window.toolbox.files.mediaUrl('C:\\Windows\\System32\\drivers\\etc\\hosts')
;await fetch(bad).then(r => r.status)
```

**预期**：`403`（`hosts` 无扩展名会被 MIME 白名单挡，也算对）。

---

## C 组 · 再跑一条复刻（约 1 小时，最有价值）

目标与参考片跟今天一样：

| 项 | 值 |
| --- | --- |
| 目标 | `复刻一下这条视频，要bgm，文案帮我改一个关于ai的，然后视频就先用白底代替` |
| 参考片 | `C:\Users\ASUS\Downloads\13437512110985717.mp4` |
| 指派 | 爆款导演 |

跑完**先别急着重跑**，告诉我一声，我去读：

| 要看什么 | 为什么 |
| --- | --- |
| `checks.passed` | 今天那次是 **0**（核对轮整批失败），这轮修了分批+预算，应该 > 0 |
| `checks.reasons` | 应该不再出现 `round-failed: 3`；剩 `no-evidence` 可接受 |
| `read-rounds/R2-t5.json` / `R2-t7.json` | 今天唯一还挂的两段（截断 + `openQuestions` 缺 q），这轮应该 `ok=true` |
| `read-rounds/R4-claims.json` | 40 条应该被拆成 ≥4 批，且每条记了属于第几批 |
| `dsh/sessions/…/chat-*` | 对话车道（今天已验，跑任务时顺带确认没被污染） |
| 事件日志 `logs/agent-events.jsonl` | 取消与事件记录是否完整 |

**另外看眼**：这轮还建了几个 `builds/vN`（今天建了 7 个才出片）。

---

## 回执格式（省事版）

```text
A1 过 / 不过（现象）
A2 过 / 不过
A3 过 / 不过
A4 过 / 不过
B1 false / true
B2 报错文案：…
B3 200 / 403
B4 403 / 其他
C  跑完了，任务 id：task_xxx
```
