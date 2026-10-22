# 宣传片专用极简界面（promo/v3/ui）

HTML/CSS 矢量重建的 Helabogen 界面，不用截图。亮 `.hb-light`（宣）/ 墨 `.hb-ink` 两套主题。

- `theme.css`：字体、主题变量、全部组件样式（窗口描边微光、卡片、输入框、生成卡、专家消息卡、背景光团）。
- `components.js`：可复用组件 `Wordmark` `Rail` `Greeting` `Card`/`Thumb.*` `SuggestionCards` `Composer` `GenCard` `Ask` `ExpertAvatar` `ExpertMsg` `Backdrop` `Window` `HomeScreen`，先 `await preload()`。
- `icons.js`：5 个侧栏细线图标（生图/生视频/剪辑/专家团/获客）及小图标。
- 字标：风车 + Inter 500、字距 -0.0167em，与 `scenes/particle.js` 粒子字标同字重/字距/风车比例（改 `--wm-weight` 即可同步调整）。
- 流动渐变：`.flow` 用 `--phase`（0–1）驱动。
- `assets/`：真实素材缩小版（A0、A4 竖/横、V1 第 2.2s 帧、V2 封面 01/04/07）。

## 静帧
`stills.html?s=1|2|3` + `stills.js`（镜头 `cam()`：把窗口内一点放到屏幕某处，再给深度/旋转/缩放）。

```
cd promo/v3
node ui/render-stills.js            # 1080p + 4K，输出 out/stills/，约 2 分钟（2 核无 GPU）
ui/compare.sh                       # 与参考片同类镜头左右对比
```
景深在 `post.py` 做（屏幕空间、按深度方向分级高斯），参数在各场景返回的 dof 里。
