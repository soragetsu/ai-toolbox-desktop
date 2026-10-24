# UI 重做第一期 · 示例图 v3（待用户过目）

替代 #53，以及本 PR 之前的 v2（v2 的图和源文件在提交 `2ccffb8` 的 `docs/ui-revamp/mockups-v2/`）。信息架构不变（[UI-REVAMP-PLAN.md](../../UI-REVAMP-PLAN.md) §3.1 §4.1 §4.2），这一版针对用户对 v2「有点 low」的反馈，改了素材、材质、层级和圆角。仓仓用 `docs/ui-calm/mascot-cangcang/svg/` 的定稿 SVG，风车用 `apps/desktop/build/icon-src/mark.svg`。

| 图 | 内容 |
| --- | --- |
| `home.png` / `home@2x.png` | Windows 11 窗口：新侧栏 + 首页（大仓仓 + 问候语、大输入框、分类标签、1 大 2 小带预览的模板卡、待你处理 + 最近产出） |
| `chat.png` / `chat@2x.png` | Windows 11 窗口：对话页（任务卡、小雅回传的真实产品图、生成中占位）+ 右侧执行栏（积分、步骤、合并审批卡、产出） |

画布 1440×900，浅色；窗口 1384×848，浮在浅灰桌面上。

## 相比 v2 改了什么

1. **圆角放大**：窗口 20；大卡片 / 大输入框 / 审批卡 / 执行栏卡片 18；普通卡片 16；缩略图 14；按钮 / 侧栏条目 / chip 10；标签 8。
2. **两张图都是 Windows 11 窗口**：右上最小化 / 最大化 / 关闭，去掉红绿灯。
3. **真实素材**：扫地机从 CSS 画的黑椭圆换成 AI 生成的产品图（3 张白底、3 张居家场景，无品牌、无 logo，在 `src/assets/`）。白底图用正片叠底压到 `--bg-sunken`，在白卡片上像摄影棚底图，也能看出边界。
4. **模板卡**：6 张等权重卡改成「1 大 + 2 小」，上图下字。大卡是一套主图的拼图预览，小卡分别是带播放键的视频封面和评论意向预览。去掉了灰方块图标和 ↗ 箭头，每张卡只留标题、一行说明、谁来做、约多少积分。其余模板在分类标签和「全部模板」里。
5. **仓仓做主视觉**：首页放大到 148px，去掉灰色圆底座，直接站在留白里，脚下一道柔影；右边是 30px 的问候语和一行状态，两者构成主视觉。
6. **冷中性灰**：暖灰 `#F4F4F1` / `#FAFAF8` 改成冷灰：侧栏 `#F3F4F6`，主区纯白，侧栏和主区对比拉开。
7. **少描边**：卡片、chip、标签、kbd、头像都去掉描边，靠背景差和柔和阴影分层（阴影第一层是 0.5px 的半透明轮廓，在白底上也有边）。描边只留在两个输入框上。审批卡用 1.5px 墨色外框，是全页唯一的强调。
8. **字少而大**：去掉了大部分 11–12px 灰字（卡片箭头、头像串旁的名字、底栏分隔线、步骤里的重复积分等）。正文用更深的 `--ink-2 #3D3F44`；问候语 30px、积分数字 34px / 600，标题和数字更有力度。
9. **字体**：中文用 HarmonyOS Sans SC，西文和数字用 Inter（等宽数字），见下节。

## v3 修订（用户过目后）

1. **侧面产品图重做**：原侧面图被裁掉一截，重新生成完整、居中的侧面图（`vac-side-black.jpg`，背景压成纯白），对话里和执行栏「产出」里都能看到完整机身。
2. **场景图改冷色**：客厅场景图（`scene-living.jpg`）从暖木地板换成浅灰混凝土地面、冷白墙、灰沙发，和界面的冷中性灰一致。
3. **视频卡换生活场景**：「15 秒种草视频」封面改成女生在沙发上看书喝茶、扫地机在角落工作的居家画面（新增 `scene-reading.jpg`），说明改为「居家生活感，结尾露出到手价」。
4. **执行栏和侧栏节奏**：执行栏各段间距加大（积分卡、步骤、审批卡、产出之间更松），「产出」标题带数量，缩略图改成两张大图铺满整行；侧栏「最近」从 3 条加到 5 条，填满侧栏下半部分。

仍然保持：黑白为主、无毛玻璃、只有状态圆点有颜色（蓝 = 进行中、绿 = 在岗、黄 = 等你确认）、粉色腮红 `#F3C4C4` 只在「完成」（侧栏「客服 FAQ 上岗」的小头像）。照片本身是内容，不算界面彩色。

## 字体建议（产品里打包）

- **建议打包 HarmonyOS Sans SC（Regular / Medium / Bold）+ Inter（Variable）**，CSS 里写 `font-family: 'Inter Variable', 'HarmonyOS Sans SC', ...`：Inter 先接管西文和数字，中文回落到 HarmonyOS Sans。
- 为什么要打包：Windows 默认中文字体是微软雅黑，字形偏宽、字重少，一换上质感就掉档；macOS 的苹方还行，但两边会不一样。打包后两端一致。
- 授权：HarmonyOS Sans 许可允许免费把**未修改**的字体嵌入、随软件分发（不能单独分发字体）；Inter 是 SIL OFL。备选 MiSans（小米，免费商用）。上架前请再核对一遍两份许可原文。
- 体积：HarmonyOS Sans SC 每个字重约 8MB，3 个字重约 25MB。华为许可写的是「unmodified copies」，裁子集算不算修改需要确认；在确认前请整份打包，不要自己裁。Inter 是 OFL，可以裁子集。
- 示例图就是用这两套字体渲染的。字体文件不进仓库；要复现，请先把字体装进系统（Linux 用 `~/.local/share/fonts` + `fc-cache`），没装会回落到 Noto Sans SC。

## 设计变量

全部在 [`src/tokens.css`](src/tokens.css)，`feat/ui-calm` 写 `styles/themes.css` 时可直接照抄变量名。

| 类别 | 变量 | 值 |
| --- | --- | --- |
| 圆角 | `--r-window` / `--r-xl` / `--r-lg` / `--r-md` / `--r-sm` / `--r-xs` | 20 / 18 / 16 / 14 / 10 / 8 px |
| 灰阶 | `--bg-sidebar` / `--bg-app` / `--bg-card` / `--bg-sunken` / `--bg-hover` | `#F3F4F6` / `#FFFFFF` / `#FFFFFF` / `#F5F6F8` / `#ECEDF0` |
| 文字 | `--ink` / `--ink-2` / `--ink-3` / `--ink-4` | `#0B0B0C` / `#3D3F44` / `#6E7178` / `#A3A6AD` |
| 描边 | `--line-input` / `--divider` | `#E2E3E7`（只给输入框）/ `#EEEFF2`（表格行、页头分隔） |
| 阴影 item | `--shadow-item` | `0 0 0 .5px rgba(15,17,21,.06), 0 1px 3px rgba(15,17,21,.06)`：侧栏选中、搜索框、附件 |
| 阴影 card | `--shadow-card` | `0 0 0 .5px rgba(15,17,21,.07), 0 1px 2px rgba(15,17,21,.04), 0 6px 16px -6px rgba(15,17,21,.08)`：卡片、缩略图 |
| 阴影 raise | `--shadow-raise` | `0 0 0 .5px rgba(15,17,21,.08), 0 2px 4px rgba(15,17,21,.04), 0 16px 36px -12px rgba(15,17,21,.16)`：输入框、hover 卡片、审批卡 |
| 窗口阴影 | `--shadow-window` | 0.5px 轮廓 + 4 / 30 / 60px 三层，仅窗口 |
| 字体 | `--font` | `'Inter Variable', 'HarmonyOS Sans SC', 'MiSans', 'Noto Sans SC', 'PingFang SC', sans-serif` |
| 字号 | `--fs-display` / `--fs-title` / `--fs-lead` / `--fs-body` / `--fs-meta` / `--fs-micro` / `--fs-num` | 30 / 16 / 15 / 14 / 13 / 12 / 34 px |
| 字重 / 行高 | | 400 / 500 / 600；正文 1.6、标题 1.25；大字字距 -0.02em |
| 间距 | `--s1` … `--s12` | 4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 48 |
| 尺寸 | `--sidebar-w` / `--rail-w` / `--content-max` / `--titlebar-h` | 240 / 312 / 880 / 36 px |

和既有规范的出入：用了柔和阴影（UI-CALM §2 原为无阴影）；主区由 `#FAFAF8` 改为纯白、侧栏改冷灰（UI-CALM §2 色值要同步改）；圆角、字号、侧栏宽度都比 UI-CALM / REVAMP §6 大。用户拍板后再写回两份方案。

## 源文件

- `src/tokens.css`：设计变量；`src/shell.css`：窗口、侧栏、通用控件
- `src/sidebar.html`：两页共用的侧栏；`src/home.html`、`src/chat.html`：页面
- `src/assets/`：AI 生成的产品图和场景图（示例用，非真实商品）
- `src/build.mjs`：拼雪碧图（仓仓 SVG、风车、线性图标），把图片内联，再用 Playwright 截 1x 和 2x

```bash
node docs/ui-revamp/mockups-v3/src/build.mjs   # 需要 playwright；CHROMIUM_PATH 可指定浏览器
```
