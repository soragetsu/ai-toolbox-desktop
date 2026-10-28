---
name: render-custom-layer
description: 现成动画模板（render.templates 里的 13 个组件）都不合适时，自己写 HTML/JS 动画（数据图表、小动效、片内界面），render-kit 逐帧确定性渲成透明层叠进成片。写之前读这一篇，写完先 render.preview。
---

# 自定义动画层（render-kit custom layer）

先查 `render.templates` 的内置组件；**没有合适的**再写自定义层。流程：写目录 → `render.preview` 看几帧 → 按报告改 → 正式出片。

## 1. 目录（放在本任务工作区里，用相对路径）

```
motion/price-burst/
  layer.json    必需：清单
  main.js       必需：定义 window.__frame
  style.css     可选
  index.html    可选：只写 <body> 里的 DOM（不能有 <script>）
  assets/       可选：png / jpg / webp / svg / gif（只能引用这里的图，写 assets/xxx.png）
```

`layer.json`：

```json
{ "kind": "render-kit.custom", "version": 1, "name": "价格爆炸", "durationFrames": 45, "params": { "price": "39.9" }, "seekCss": false }
```

- `durationFrames`：层自己的长度（局部帧 0 起），1–900；fps 不写就继承时间线（一般 30）。
- `params`：默认参数，运行时是 `window.__params` / `ctx.params`，出片时可被覆盖（≤ 8 KB）。
- `seekCss: true`：允许 CSS `@keyframes`，运行时每帧把动画定到 `f / fps` 秒。否则 CSS 动画全部关掉。

## 2. main.js 契约

```js
window.__setup = (ctx) => { /* 可选，只调一次：建 DOM、准备 canvas */ }
window.__frame = (f, ctx) => { /* 必需：按帧号 f 把这一帧画出来 */ }
```

- `ctx = { frame, t (秒), fps, width, height, u (= width/1080), durationFrames, params, stage }`；`stage` 是画布元素 `#stage`。
- **纯函数**：同一个 f 永远画出同一张图。不要依赖上一帧留下的状态，每帧从 f 重新算（任意顺序、任意窗口都可能渲同一帧）。
- 随机：`const rnd = __rk.random(42)` 得到固定种子的伪随机函数，每帧在 `__frame` 里重建。
- 尺寸按 1080 宽写再乘 `ctx.u`；CSS 里用 `calc(64px * var(--rk-u))`。字体只有内置得意黑：`font-family: var(--rk-font)`，canvas 用 `getComputedStyle(ctx.stage).fontFamily`。
- `__frame` 可以返回 Promise，2 秒内必须完成；`__setup` 5 秒内。

## 3. 禁止（调用即报错，静态检查也会先拦）

**跨帧状态**（最常见的「不确定」来源）：`let` / `var` 声明在 `__frame` 外面、却在 `__frame`（或它调用的函数）里被改写——`t += 1`、`count++`、`last = f`、`trail.push(...)`、`cache[k] = cache[k] + 1`。出片前预检会直接报行号。每帧从 `f` 重新算：

```js
// ✗ 下一帧依赖上一帧
let x = 0
window.__frame = (f, ctx) => { x += 4; box.style.left = x + 'px' }

// ✓ 只由 f 决定
window.__frame = (f, ctx) => { const x = f * 4 * ctx.u; box.style.left = x + 'px' }
// ✓ 粒子 / 轨迹：按 f 重算，随机用固定种子
window.__frame = (f, ctx) => { const rnd = __rk.random(7); for (let i = 0; i < 20; i++) { const x = rnd() * ctx.width, y = ((rnd() * 400 + f * 6) % ctx.height); /* 画第 i 个点 */ } }
```

可以放外面的：`__setup` 里建好的元素 / canvas 引用、常量表、只读数据；`__frame` 里先赋值再用的临时变量不算。预检只报高置信的写法；误报时在 `layer.json` 写 `"prelint": false` 关掉（逐帧比对仍会检查，真不确定照样失败）。

`Math.random` / `crypto.getRandomValues`、`Date.now` / `new Date()`（含 `new (d.constructor)()`）/ 无参 `Intl.DateTimeFormat().format()`、`performance.*`、`setTimeout` / `setInterval` / `requestAnimationFrame`、`fetch` / `XMLHttpRequest` / `WebSocket` / `RTCPeerConnection` / `Worker`、`eval` / `new Function`、`import`、创建 `iframe` / `object` / `embed` / `script` / `link` / `meta`、`document.write`、本层 `assets/` 之外的地址（http / file / `//` / `../` / 盘符）、`@import`、`@font-face`。页面没有网络、没有 Node、不能嵌套页面，只能读本层 `assets/` 和内置字体；`document.timeline.currentTime` 返回当前帧时间。

## 4. 上限

源码合计 200 KB；图片单张 4 MB、合计 20 MB、最多 64 张；层 ≤ 900 帧；一次出片最多 6 个自定义层；DOM 节点 ≤ 5000（粒子多就用 canvas）；canvas 单边 ≤ 8192、面积 ≤ 4096²（按 `ctx.width` / `ctx.height` 设）；渲染进程内存 ≤ 1.5 GB（超了直接结束）；单帧 ≤ 2 秒；整层 ≤ max(60 秒, 帧数 × 0.5 秒)。

## 5. 预览与报错

`render.preview { dir: "motion/price-burst", frames?: [0, 20, 44], params? }`：渲几帧 PNG，并做**确定性自检**（首 / 中 / 尾 + 约 12 个抽样帧换窗口倒序再渲一遍，必须逐像素一致）和**全透明检查**。失败时返回 `{ ok: false, report }`，不算工具失败：

| stage | 含义 | 常见改法 |
| --- | --- | --- |
| path / load / lint | 路径不在工作区、文件缺失 / 超限、用了禁止的 API、预检发现跨帧状态 / 时钟 / 随机 / 定时器 | 照 message + where（main.js:行）改；预检的写法见第 3 节 |
| setup / frame | 脚本抛错（附 where、console 末尾几行） | 元素在 `__setup` / index.html 建好，`__frame` 只改样式 |
| timeout / setup-timeout / budget | 太慢或死循环 | 减少计算量 / DOM 数 |
| dom-limit | 元素太多 | 改用 canvas |
| blank | 抽样帧全透明 | 元素是否在 #stage 里、尺寸 / 颜色 / 位置 |
| nondeterministic | 同一帧两次不一样（`report.diffs` 给每帧的像素差异比例、差异范围、两次截图 `…/nondeterministic/f<帧>-a.png` / `-b.png`，以及同窗口重渲是否又变） | 打开两张截图看差在哪；「重渲又变了」= 每调一次就累积（计数器 / 不清空的 canvas）；「重渲不变」= 依赖之前渲过哪些帧；随机数用 `__rk.random` |
| load（编码） | main.js / layer.json 不是 UTF-8（报错写明 UTF-16LE / GBK 等） | 用写文件工具重写；命令行别用 PowerShell 5.1 的 `>` / Out-File / 默认 Set-Content |
| blocked | 请求被拦（附 URL）/ 建了 iframe 等 | 不能联网、不能嵌套页面；图片放 assets/ |
| memory / crashed | 内存超限 / 渲染进程退出 | canvas 别超画布、别每帧建大数组 |

## 6. 出片

- 单独渲：`render.layer { timeline, custom: [{ dir: "motion/price-burst", at: "e5" | startFrame: 120, z?: 40, params?: {...} }] }`。
- 复刻：模板事件写 `"component": "custom"`（读片识别出的 `motion` / `overlay-ui` 事件同样处理），`"params": { "dir": "motion/price-burst", ...覆盖参数 }`；或给 `clone.build` 传 `layer.params["e5"] = { dir: ... }` / `layer.custom: [...]`。clone.build 会把目录快照进构建目录。
- 叠放：默认 z = 40（在字幕下面，字幕 50），z ≥ 50 压在内置层上面。层比事件窗口长时超出部分不出现。

参考示例：`render.templates { example: "bar-chart" | "counter" | "shape-sequence" }` 返回源码；`render.templates { install: true }` 把示例复制到工作区 `_templates/custom/`、本说明复制到 `_skills/render-custom-layer/SKILL.md`。
