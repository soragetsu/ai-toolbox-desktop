# 宣传片专用极简界面（promo/v3/ui）

HTML/CSS 矢量重建的 Helabogen 界面，不用截图。亮 `.hb-light`（宣）/ 墨 `.hb-ink` 两套主题；动效全部是 t 的纯函数（`motion.js`）。

## 文件
- `theme.css`：字体、主题变量、全部组件样式；`.hb-3d`（卡片可离开窗口平面）、`.hb-sweep`（描边光扫）、`.hb-composer.xl`（特写输入框）、`.hb-fog`（淡雾）。
- `components.js`：组件（都返回 DOM 元素，先 `await preload()`，它返回 `{ a0, t1, l1 }`）。
- `motion.js`：动效函数（下文「动效 API」）。
- `icons.js`：5 个侧栏细线图标（生图/生视频/剪辑/专家团/获客）+ 小图标。
- `assets/`：真实素材缩小版（A0 3200×1800、A4 竖 1800×2400 / 横 1800×1013，够 2K 大特写；V1 第 2.2s 帧、V2 封面 01/04/07 为 900/420 宽，只适合小卡，2K 下放大用要从 `v2/assets` 重新导出）。
- 静帧：`stills.html?s=1|2a|2b|3` + `stills.js`，`node ui/render-stills.js`（1080p + 4K → `out/stills/`），`ui/compare.sh` 出对比图。景深在 `post.py`（屏幕空间分级高斯）。
- 动效小样：`motion.html?demo=home|expand|team&t=秒` + `motion-demo.js`，`NODE_PATH=/vercel/sandbox/node_modules node ui/render-motion.js [--demos home,expand,team] [--fps 30] [--stills 0.5,1.6]` → `out/T2/`（playwright 装在 /vercel/sandbox/node_modules）。
  - `home`：工作台卡片错落浮入 + 倾斜视差 + 描边光扫 + 第一张拉近成焦点（参考 18–20s）。
  - `expand`：选中卡片展开为结果卡，海报由虚到实长出来，结果卡光扫（参考 22–26s 结果出现）。
  - `team`：墨主题专家卡一排，镜头沿排横移，焦点 小管→小雅→阿剪 递过去，焦点卡底边光 + 卡内逐字，阿剪的卡翻转成成片（参考 56–64s）。
  耗时：2 核无 GPU 约 2.7 s/帧（1080p，含逐帧截图），3 秒 30fps ≈ 4–5 分钟。

## 组件
| 组件 | 说明 |
| --- | --- |
| `Window({ active, children, three, style })` | 整窗 1440×900：左上字标 + 左侧 5 图标栏 + 主区（宽 1364）。`three: true` 开 3D 模式 |
| `HomeScreen({ l1, phase, three })` | 工作台：问候语（top 210）+ 4 张建议卡（top 406，列宽 940，卡 223×252，间距 16）+ 底部输入框 |
| `Wordmark({ size })` | 风车 + Inter 500 字距 -0.0167em，与粒子字标一致；改 `--wm-weight` 同步 |
| `Rail({ active })` / `Greeting()` | 图标栏 / 「晚上好，」+ 流动渐变「今天想做点什么？」（`.flow` 用 `--phase`） |
| `Card({ title, thumb })`、`Thumb.poster/motion/batch/leads`、`SuggestionCards(l1)` | 建议卡 |
| `Composer({ text, caret, xl })` | 输入框；`el.setText(s, caret)` 逐帧更新 |
| `GenCard({ src, grow, label, style })` | 结果卡；给 `grow`（0–1）时为「长出来」模式，`el.setGrow(g)` 逐帧更新 |
| `Ask({ text })` | 用户提问行 |
| `ExpertMsg({ m, body, imgs, accent })`、`ExpertAvatar(color)` | 专家消息卡（m 为 T1 条目），头像 = 风车 + 专家原色 |
| `Backdrop(theme)`、`Fog(spots)` | 背景虚化光团 / 墨主题淡雾 |
| `sweepable(el)` | 给卡片加描边光扫层，之后用 `setSweep(el, v)` |
| `glowable(el, color?)` | 给卡片加底边光层（亮线 + 向下辉光），颜色默认取卡片 `--c`（专家色）或朱砂，之后用 `setGlow(el, v)` |
| `FlipCard({ front, back, style })` | 可翻转卡：两面叠放（`.face.front/.back`，背面预转 180°），整卡尺寸由 style 给；配 `flip` + `applyFlip` |

## 动效 API（motion.js）
所有函数只由 `t`（秒）和参数决定，不读时钟，不用 CSS transition/animation；同一 t 任意顺序 seek 结果相同。

**姿态** `pose = { x, y, z, rx, ry, rz, s, o, blur }`（px/度/倍/0–1/px）。
- `addPose(...ps)`：位移、角度、模糊相加，`s`、`o` 相乘；`mixPose(a, b, k)`；`POSE0`。
- `applyPose(el, pose, baseTransform?)`：写 transform / opacity / filter。
- `seg(t, t0, dur, ease)`：区间进度 0→1；缓动 `E.linear/inOutSine/inOutCubic/outCubic/outQuart/outExpo/outSoft`（outSoft 有轻微过冲）。

**镜头**
- `cam({ at, to, z, rx, ry, rz, scale }, persp=1500)`：把窗口内点 `at` 放到屏幕点 `to`，深度 z，绕该点旋转再缩放。返回 rig 元素的 transform（rig：`transform-origin: 0 0`，父级 `perspective: persp; perspective-origin: 960px 540px`，见 `motion.html`）。
- `camAt(t, keys, ease)`：关键帧 `[{ t, at, to, z, rx, ry, rz, scale }]` 插值。

**卡片**
- `floatIn(t, { t0, i, stagger=0.09, dur=0.9, from })`：错落浮入。第 i 张晚 `i*stagger` 秒，从 `from`（默认偏下 90、抬高 50、前倾 16°、透明、虚 12px）落到原位，透明度和模糊先到位。
- `drift(t, { i, depth, amp=8, tilt=1.1, speed })`：悬浮微动，depth 越大动得越多。`parallax(pan, lift)`：镜头横移的手动视差。在 `.hb-3d` 里给卡片不同 z（lift）后转镜头，会自然产生真视差。
- `sweep(t, { t0, i, stagger=0.07, dur=0.8 })` → `--sw` 值（-1 为不显示），配 `setSweep(el, v)` 和 `sweepable(el)`：一道亮光沿描边从左上斜扫到右下，带内侧淡光。
- `focusPull(t, { t0, dur, i, focus, lift=160, scale=1.14, toward=[dx,dy], recede=-40, dim=.55, blur=7, spread=40 })`：近处卡片放大成焦点。focus 号卡抬起、放大、移向 toward，其余卡片向两侧让开、退后、变淡、变虚。
- `expand(t, { t0, dur, from, to })` → `{ x, y, w, h, r, k }`，配 `applyRect(el, r)`：卡片展开为结果（矩形同一坐标系，如窗口 `.hb-main` 内）。
- `flip(t, { t0, dur, axis='y' })` → `{ ry|rx, back, k }`：翻转；`back` 为 true 时显示背面（两面各自 `backface-visibility: hidden`，背面先 rotateY(180deg)）。
- `focusTrack(t, [{ t, f }, ...], ease)` → 焦点位置 f（小数）：焦点沿一排卡片递过去（参考暗场 56–64s）。
- `trackPose(i, f, { lift=120, scale=1.06, dim=.5, blur=5, spread=26, turn=7, reach=1 })` → `{ pose, k }`：第 i 张卡相对焦点 f 的姿态。焦点卡抬起放大正对，旁边的卡让开、退暗、变虚、朝焦点微转；`k`（0–1）是当焦点的程度，可直接喂 `setGlow`。与 `floatIn`/`drift`/基础 z 用 `addPose` 叠加。镜头跟焦点：`cam({ at: [卡心x(f), y], ... })`。
- `setGlow(el, v)`、`glowEnv(t, { t0, dur, hold, out })`：底边光强度 / 亮起-保持-熄灭包络。
- `applyFlip(el, flip(...))`：按 `back` 切换 FlipCard 正反面可见（不依赖 backface-visibility，祖先被压平也不穿帮）。翻转角 `fl.ry` 加到卡片姿态里：`addPose(p, { ry: fl.ry, z: 30*Math.sin(Math.PI*fl.k) })`（翻到一半略抬起，避免和窗口相交）。
- `typeInto(el, t, { t0, text, cps=30 })`：卡内文字逐字出现，未打出的字透明占位，排版不跳。`stepIn(t, els, { t0, stagger, dur, dy, blur })`：子元素（行、图片）逐个浮现。
- `animateCards(t, cards, { inAt, stagger, sweepAt, focusAt, focus, focusOpt, lifts, driftAmp, from })`：常用组合（浮入 + 微动 + 抬高 + 光扫 + 焦点），直接写入元素，返回各卡姿态。

**文字 / 生成**
- `typeOn(t, { t0, text, cps=24, pause=.12 })`：已打出的字（标点后略停）。`caretOn(t, { typingUntil, period })`：光标闪烁。
- `grow(t, { t0, dur=1.4 })`：配 `GenCard.setGrow`。海报由虚到实、由中心向外清晰，带暖色辉光，饱和度逐渐恢复。
- `flowPhase(t, { base, speed })`：渐变流动相位，写到 `--phase`。
- `backdropDrift(bd, t)`：背景光团漂移。

**景深**
- `depthOfField(els, poses, { focus, k=9, max=12, near=.6 })`：量出焦点元素的屏幕放大率，其余元素按放大率的对数差加模糊，叠在姿态模糊上。必须在本帧所有 transform 写完之后调用。`focus` 可为小数（配 `focusTrack`），焦点放大率在相邻两张间插值，换焦点时模糊连续。`depthBlur(el, { focusMag })` 是单个元素的版本。
- 静帧另有屏幕空间后期景深 `post.py`。动效里只用 `depthOfField`（逐卡模糊）。

**分辨率无关（2K60 交付）**
- 所有组件和动效按逻辑 1920×1080 排版、以 CSS px 计；出 2K 只改 Playwright 的 `deviceScaleFactor`（2560/1920 = 4/3），文字、SVG 图标、描边、blur、阴影都由浏览器按 DPR 矢量重绘，不要先截 1080p 再放大。`render-motion.js --dpr 1.3333333` 即出 2560×1440（已抽帧验证：`out/T2/*_1440p.jpg`）。
- motion.js 里的模糊/位移都是 CSS px，自动随 DPR 换算；`depthOfField` 用的是放大率比值，与 DPR 无关。
- 2K 渲染约 1.3× 于 1080p 的耗时（本机 team 单帧约 8 s）。

**注意**
- `.hb-3d` 窗口里卡片的 z 要始终大于约 20px，并大于倾斜时半边下沉的量（≈ 半高 × sin 倾角），否则会和窗口底面相交、被切成三角。`focusPull` 的 `recede` 在 3D 窗口里设 0。
- 两层叠在同一位置（如卡片 → 结果卡交接）时，上层至少高 40px 以上，避免相交。
- 在 3D 链路上的祖先不要设 opacity / filter / overflow:hidden（会压平 3D）；要整体淡出时，对叶子元素各自设。
- 加了 `glowable` 的卡片不要设 `overflow:hidden`，否则向下的辉光会被切掉（要裁内容就裁内层）。
- 光扫层是 300% 宽的渐变背景，必须 `background-repeat: no-repeat`（theme.css 已设）；否则 `--sw=-1` 时会平铺漏出一道亮带（墨主题尤其明显）。

## 用法示例（场景里）
```js
import { preload, HomeScreen, sweepable } from '../ui/components.js'
import * as M from '../ui/motion.js'
const { l1 } = await preload()
const win = HomeScreen({ l1, three: true }); rig.append(win)          // rig 见 motion.html
const cards = [...win.querySelectorAll('.hb-card')].map(sweepable)
function render(t) {                                                    // 每帧由 __seek(t) 调用
  rig.style.transform = M.cam(M.camAt(t, CAM), 1500)
  const poses = M.animateCards(t, cards, { inAt: 0.2, sweepAt: 1.25, focusAt: 2.05, lifts: [24, 50, 85, 130], focusOpt: { recede: 0 } })
  M.depthOfField(cards, poses, { focus: 0, k: 7, max: 9 })
}
```
界面是 DOM 层：叠在 WebGL 画布上方（`position:absolute` 同尺寸容器）即可，Playwright 截图会一起截到。

### 卡片排 + 焦点递进（team 小样的核心，T6 直接照抄）
```js
const FOCUS = [{ t: 0, f: 0.55 }, { t: 1.0, f: 1 }, { t: 1.65, f: 1 }, { t: 2.3, f: 2 }]
const cards = els.map((el) => glowable(sweepable(el)))                 // 先 sweepable 再 glowable
function render(t) {
  const f = M.focusTrack(t, FOCUS)
  rig.style.transform = M.cam({ at: [cardX(f), rowY], to: [940, 560], z: 380, scale: 1.16, rx: 7, ry: -20, rz: -5 }, 1500)
  const fl = M.flip(t, { t0: 2.2, dur: 0.75 })
  const poses = cards.map((el, i) => {
    const tr = M.trackPose(i, f, { lift: 130, dim: 0.45, blur: 4 })
    const p = M.addPose(M.floatIn(t, { t0: 0, i, stagger: 0.1, from: { x: 140, y: 40, z: 40, ry: -18, o: 0, blur: 10 } }),
      M.drift(t, { i, amp: 4, tilt: 0.8 }), { z: 40 }, tr.pose, i === 2 ? { ry: fl.ry } : null)
    M.applyPose(el, p); M.setGlow(el, tr.k)
    M.typeInto(bodyEls[i], t, { t0: ARRIVE[i], text: bodies[i] })
    return p
  })
  M.applyFlip(cards[2], fl)
  M.depthOfField(cards, poses, { focus: f, k: 6, max: 8 })
}
```
