# 宣 / 墨主题

取自新图标的一对主题：**宣**（浅，对应晨雾）/ **墨**（深，对应夜幕）。

只改 `styles/themes.css` 的配色变量，页面布局、组件、圆角、毛玻璃层和动效都沿用原设计，前端组件不用改。下面的截图都是真实应用在浏览器预览里截的（`?theme=` 切换），左边是原主题，右边是新主题。

| 变量 | 宣 | 墨 |
| --- | --- | --- |
| 文字 `--c-ink` | `#18181B` 墨 | `#F2EDE4` 米白 |
| 主按钮 `--c-primary` / `--c-on-primary` | 墨底米白字 | 米白底墨字 |
| 点缀 `--c-accent` | `#B8432B` 朱砂 | `#E0674B` 亮朱砂 |
| 壁纸 `--wall` / `--blob-*` | `#EFE8DC` + 沙 / 浅朱 / 石 / 米 | `#121213` + 赭 / 暗朱 / 墨灰 / 褐 |
| 玻璃层 `--card-bg` 等 | 暖白玻璃（白色换成 `#FDFAF4`） | 深色玻璃，透明度同夜幕 |
| 侧栏 logo `--logo-bg` | 墨 | 米白 |

## 工作台

| 晨雾（原） | 宣（新） |
| --- | --- |
| ![](screenshots/theme-ink/home-mist.png) | ![](screenshots/theme-ink/home-paper.png) |

| 夜幕（原） | 墨（新） |
| --- | --- |
| ![](screenshots/theme-ink/home-night.png) | ![](screenshots/theme-ink/home-ink.png) |

## AI 生图

| 晨雾（原） | 宣（新） |
| --- | --- |
| ![](screenshots/theme-ink/image-mist.png) | ![](screenshots/theme-ink/image-paper.png) |

| 夜幕（原） | 墨（新） |
| --- | --- |
| ![](screenshots/theme-ink/image-night.png) | ![](screenshots/theme-ink/image-ink.png) |

## 信息流剪辑

| 晨雾（原） | 宣（新） |
| --- | --- |
| ![](screenshots/theme-ink/editor-mist.png) | ![](screenshots/theme-ink/editor-paper.png) |

| 夜幕（原） | 墨（新） |
| --- | --- |
| ![](screenshots/theme-ink/editor-night.png) | ![](screenshots/theme-ink/editor-ink.png) |

## 设置 · 外观

| 晨雾（原） | 宣（新） |
| --- | --- |
| ![](screenshots/theme-ink/settings-mist.png) | ![](screenshots/theme-ink/settings-paper.png) |

| 夜幕（原） | 墨（新） |
| --- | --- |
| ![](screenshots/theme-ink/settings-night.png) | ![](screenshots/theme-ink/settings-ink.png) |

## 登录

| 晨雾（原） | 宣（新） |
| --- | --- |
| ![](screenshots/theme-ink/login-mist.png) | ![](screenshots/theme-ink/login-paper.png) |

| 夜幕（原） | 墨（新） |
| --- | --- |
| ![](screenshots/theme-ink/login-night.png) | ![](screenshots/theme-ink/login-ink.png) |

## 没做的（需要改组件，不属于主题）

- 侧栏 logo 仍是闪电图标；换成新图标要改组件和 `build/icon.*`，另开分支。
- 风车加载动画、风车背景水印：属于组件 / 动效改动，没做。
- 专家团入口卡的光晕跟随 `--c-accent`，在宣 / 墨下呈朱砂色。
