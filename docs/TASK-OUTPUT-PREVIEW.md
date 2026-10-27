# 任务书 · 交付产出在界面上没有预览图、点了也不能播

> 状态：**已完成（真机手动验收待做）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：Sonnet 5.5 ｜ 接手人：Claude Sonnet 5.5（本会话） ｜ 开始：2026-10-28 05:02 ｜ 完成：2026-10-28 05:06，commit 81e5685

> 交接用**工单**。接手人不需要前面的对话。
> 分支：`fix/dsh-upstream-free-billing`。

## 0. 一句话

办公室任务交付的成片，产出卡上看不到缩略图、点了也播不了，只能「在文件夹中显示」后用播放器打开。
原因两条：**成片没被登记成产出**，而且**预览协议不服务它所在的目录**。

## 1. 现象与证据

任务 `task_mvr3ptut_1`（2026-10-28）交付的成片：

```
C:\Users\ASUS\AppData\Roaming\AI 工具箱\workspaces\task_mvr3ptut_1\exports\AI温度_白底复刻_v1.mp4
```

界面缩略图与播放都走这条链：

```
<video src={assetUrl(path)}>            apps/desktop/src/renderer/src/components/AssetPreview.tsx (assetUrl)
  → window.toolbox.assets.url(p)
  → toolbox-asset://local/<encodeURIComponent(绝对路径)>
  → 主进程 apps/desktop/src/main/assets.ts   if (!isInside(dataDir, p) || !existsSync(p)) return 404
```

`dataDir` = `%APPDATA%\AI 工具箱\data`。成片在 **`workspaces\`** 下 → 不在白名单 → **404** → 没有缩略图、点了播不了。

第二条：主进程把工具产出转成产出卡时只认这几个字段：

```ts
// apps/desktop/src/main/office.ts  outputsOf()
for (const v of [o?.images, o?.outputs, o?.videos]) …
if (typeof o?.path === 'string') paths.push(o.path)
```

`clone.build` 返回的是 `{ composite, layer, sfxTrack, warnings }`（见 `plugins/clone/src/build.ts`）——
**`composite` 不在名单里**，所以主成片压根没进产出列表；卡片上的 18 条都是中间产物 / `exports` 下的副本。

### 反证检查（验收时先做这一步）

`data\clone\<project>\builds\<id>\composite.mp4` 在 `data` 内，**应该**能预览。
如果它能播、`workspaces\...\exports\*.mp4` 不能 → 确认是白名单问题，不是渲染组件问题。

## 2. 目标（可验收）

1. 产出卡能显示成片的缩略图，点击能在应用内播放（不再依赖「在文件夹中显示」）。
2. `clone.build` 的成片（`composite`）一定出现在产出列表里，`kind` 判为 `video`。
3. 只读展示：**不新增任何写入能力**，`copyAsset` 等写操作仍只允许 `data/`。
4. 现有 `data/` 内的图片 / 视频 / 文本预览行为不变。

## 3. 设计

### 3.1 补登记（`apps/desktop/src/main/office.ts` 的 `outputsOf`）

按优先级收集，去重，最多 20 条：

```ts
// 成片优先
if (typeof o?.composite === 'string') paths.push(o.composite)
if (typeof o?.layer === 'string') paths.push(o.layer)      // 可选：动画层
if (typeof o?.sfxTrack === 'string') paths.push(o.sfxTrack)
// 其余保持原样
for (const v of [o?.images, o?.outputs, o?.videos]) …
if (typeof o?.path === 'string') paths.push(o.path)
```

`kind` 仍按扩展名（`mp4|mov|webm` → `video`）；`name` 用 `basename`。
**注意**：`layer` 常是 `.mov`（透明层），也是视频，登记没问题；如果产物太多导致卡片噪音，可只登记 `composite`（决策点，写进 PR 说明）。

### 3.2 放宽预览白名单（`apps/desktop/src/main/assets.ts`）

现状：

```ts
export function handleAssetProtocol(dataDir: string) { … isInside(dataDir, p) … }
```

改成接受**多个只读根**：

```ts
export function handleAssetProtocol(roots: { dataDir: string; extraReadRoots?: string[] })
export function isInsideAny(roots: string[], p: string): boolean   // 纯函数，可单测
```

要求：

- 额外根只有 **`<userData>/workspaces`**（agent 产物目录），由 `main/index.ts` 传入
- **只读**：`read` 放开到所有根；`revealAsset` 放开到所有根；**`copyAsset` / `assertInside` 仍只认 `dataDir`**
- 仍然要求 `existsSync`，仍然只允许 `toolbox-asset://local/...` 这一条路径形态（不接受目录、不接受 `..`）
- 不要放开目录列举（协议本来就只返回单个文件）

### 3.3 缩略图（可选，若时间允许）

现在 `<video preload="metadata">` 在部分文件上取不到首帧。若验收时发现「能播但无缩略图」，再加：
`assets.thumb(p)` → 主进程用 ffmpeg 抽第 1 帧到 `data/.thumbs/<hash>.jpg` 并缓存。
**先不做**，等 3.1 + 3.2 落地看效果。

## 4. 不在范围内

- **不要**改「成片落点」（把 `exports/` 改到 `data/outputs/`）——那是更干净但更大的改动，另开工单。
- **不要**改 `render-kit` / `clone.build` 的返回结构（只改消费端）。
- **不要**放开写操作（`copyAsset` / `reveal` 之外的 IPC）。
- **不要**把 `toolbox-asset://` 暴露给 web 内容（协议只挂在主窗口）。

## 5. 测试要求

| 层 | 用例 |
| --- | --- |
| 主进程纯函数 | `isInsideAny(['C:\\a','D:\\b'], 'C:\\a\\x.mp4')` true；`..` 越界 false；大小写 / 尾分隔符边界 |
| `outputsOf` | 给定 `{ composite, images: [...], path }` → 顺序为 composite → images → path，且去重、上限 20 |
| 手动（真机） | ① `data\clone\...\composite.mp4` 能预览可播；② `workspaces\...\exports\*.mp4` 也能预览可播；③ 产出卡里能看到主成片（不再只有中间档） |

## 6. 验收命令

```bash
pnpm -r --no-bail typecheck
pnpm build
```

（改动集中在主进程，`apps/desktop` 没有自动化测试框架，靠上面三条手动验收 + 纯函数单测。）

## 7. 风险

- 放开 `workspaces/` 的只读展示 = agent 写进去的东西可以被界面读取展示。**这是有意的**（那本来就是它的产物），但要在 PR 里写明「只是读」，并确保 `copyAsset` 等写操作没跟着放开。
- `outputsOf` 多登记 `layer` / `sfxTrack` 会让产出卡变多；如果太吵，退回只登记 `composite`。

## 8. 交付

- 分支：`fix/dsh-upstream-free-billing`
- 提交信息：`fix(desktop): 成片登记为产出并把预览白名单扩到工作区（只读）`
- 同步更新 `docs/KNOWN-ISSUES-CLONE.md`（新增「交付产出无法预览」一条并标已修）
