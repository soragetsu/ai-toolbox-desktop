# 宣传片专用极简界面（promo/v3/ui）

HTML/CSS 矢量重建的 Helabogen 界面，不用截图。亮 `.hb-light`（宣）/ 墨 `.hb-ink` 两套主题；动效全部是 t 的纯函数（`motion.js`）。

## 文件
- `theme.css`：字体、主题变量、全部组件样式；`.hb-3d`（卡片可离开窗口平面）、`.hb-sweep`（描边光扫）、`.hb-composer.xl`（特写输入框）、`.hb-fog`（淡雾）。
- `components.js`：组件（都返回 DOM 元素，先 `await preload()`，它返回 `{ a0, t1, l1 }`）。
- `motion.js`：动效函数（下文「动效 API」）。
- `icons.js`：5 个侧栏细线图标（生图/生视频/剪辑/专家团/获客）+ 小图标。
- `assets/`：真实素材缩小版（A0、A4 竖/横、V1 第 2.2s 帧、V2 封面 01/04/07）。
- 静帧：`stills.html?s=1|2a|2b|3` + `stills.js`，`node ui/render-stills.js`（1080p + 4K → `out/stills/`），`ui/compare.sh` 出对比图。景深在 `post.py`（屏幕空间分级高斯）。
- 动效小样：`motion.html?demo=home|expand&t=秒` + `motion-demo.js`，`node ui/render-motion.js [--demos home,expand] [--fps 30] [--stills 0.5,1.6]` → `out/T2/`。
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
- `animateCards(t, cards, { inAt, stagger, sweepAt, focusAt, focus, focusOpt, lifts, driftAmp, from })`：常用组合（浮入 + 微动 + 抬高 + 光扫 + 焦点），直接写入元素，返回各卡姿态。

**文字 / 生成**
- `typeOn(t, { t0, text, cps=24, pause=.12 })`：已打出的字（标点后略停）。`caretOn(t, { typingUntil, period })`：光标闪烁。
- `grow(t, { t0, dur=1.4 })`：配 `GenCard.setGrow`。海报由虚到实、由中心向外清晰，带暖色辉光，饱和度逐渐恢复。
- `flowPhase(t, { base, speed })`：渐变流动相位，写到 `--phase`。
- `backdropDrift(bd, t)`：背景光团漂移。

**景深**
- `depthOfField(els, poses, { focus, k=9, max=12, near=.6 })`：量出焦点元素的屏幕放大率，其余元素按放大率的对数差加模糊，叠在姿态模糊上。必须在本帧所有 transform 写完之后调用。`depthBlur(el, { focusMag })` 是单个元素的版本。
- 静帧另有屏幕空间后期景深 `post.py`。动效里只用 `depthOfField`（逐卡模糊）。

**注意**
- `.hb-3d` 窗口里卡片的 z 要始终大于约 20px，并大于倾斜时半边下沉的量（≈ 半高 × sin 倾角），否则会和窗口底面相交、被切成三角。`focusPull` 的 `recede` 在 3D 窗口里设 0。
- 两层叠在同一位置（如卡片 → 结果卡交接）时，上层至少高 40px 以上，避免相交。
- 在 3D 链路上的祖先不要设 opacity / filter / overflow:hidden（会压平 3D）；要整体淡出时，对叶子元素各自设。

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
