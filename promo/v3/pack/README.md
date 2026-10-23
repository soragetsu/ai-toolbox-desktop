# Helabogen 宣传片 v3 · 本地渲染包

一条命令出 **2K60（2560×1440 @ 60fps，73.84 秒，含配乐）**。包里已带齐全部素材、字体、配乐、ffmpeg（Windows）和 Node（Windows），离线可用。

## 环境要求

| 项 | 要求 |
| --- | --- |
| 系统 | Windows 10/11 64 位（推荐）；macOS / Linux 也可（需自装 Node 18+ 和 ffmpeg） |
| 浏览器 | Microsoft Edge 或 Google Chrome（Windows 自带 Edge 即可） |
| 显卡 | 推荐独显（NVIDIA / AMD / Intel Arc 均可）；没有显卡也能渲，但很慢 |
| 内存 | ≥ 8 GB（4K 建议 16 GB） |
| 硬盘 | 解压约 0.7 GB，成片约 0.3–0.8 GB |

## 用法（Windows）

1. 把 zip 解压到一个**路径不太长**的文件夹，例如 `D:\Helabogen-promo-v3-render`。
2. 先双击 **`render-test.bat`**：试渲 8 秒 540p 视频和 3 张 2K 抽帧，确认窗口里打印的是你的显卡和硬件编码器（如 `h264_nvenc`），顺便看「秒/帧」估算整片耗时。
3. 双击 **`render-2K60.bat`** 出成片 → `成片\Helabogen宣传片-2k60.mp4`。
   - 其他规格：`render-1080p60.bat`、`render-4K60.bat`。
   - **断点续渲**：成片按 10 秒一段渲染，中途关窗口 / 断电后再双击同一个 bat，已完成的段会跳过。

## 命令行（全部平台）

```
node promo/v3/render.js --res 2k --fps 60                 # 成片 2K60（默认）
node promo/v3/render.js --res 1080p                       # 1080p60
node promo/v3/render.js --res 4k                          # 4K60
node promo/v3/render.js --from 30 --to 46 --res 1080p     # 只渲一段
node promo/v3/render.js --stills 17.5,40 --res 2k         # 抽帧 PNG
```

常用参数：

- `--workers N`：并行页面数（默认：有显卡时按 CPU 核数自动 1–3，软件渲染时 1）。显存 ≥ 8 GB 可试 `--workers 3`。
- `--encoder auto|cpu|h264_nvenc|h264_amf|h264_qsv|hevc_nvenc`：默认自动实测，顺序 NVIDIA → AMD → Intel → CPU（libx264 slow crf16）。想要最高画质可用 `--encoder cpu`（慢一些）。
- `--browser msedge|chrome|chromium` 或 `--chrome 浏览器路径`：默认 Edge → Chrome。
- `--no-gpu`：强制软件渲染（显卡驱动出问题时排查用）。
- `--outdir 目录` / `--out 文件.mp4`、`--keep`（保留分段文件）。

macOS / Linux：安装 Node 18+ 和 ffmpeg 后运行 `bash render.sh`（参数同上）。

## 预计耗时（73.84 秒 = 4431 帧）

| 机器 | 2K60 | 1080p60 |
| --- | --- | --- |
| 独显（RTX 3060 级别） | 约 20–40 分钟 | 约 15–25 分钟 |
| 核显 | 约 1–2 小时 | 约 40–80 分钟 |
| 无显卡（软件渲染，8 核） | 约 3–6 小时 | 约 2–3 小时 |

以 `render-test.bat` 打出的「秒/帧」为准：2K 秒/帧 ≈ 540p 秒/帧 × 2–3，整片耗时 ≈ 2K 秒/帧 × 4431。

## 常见问题

- **窗口提示「没用上显卡（SwiftShader / Basic Render）」**：Windows「设置 → 系统 → 屏幕 → 显示卡」把 Microsoft Edge（或 Chrome）设为「高性能」，再重跑；或更新显卡驱动。
- **编码器选成 libx264**：说明显卡编码器不可用（驱动太旧或核显未开）。画质不受影响，只是编码慢一些。
- **找不到浏览器**：装 Edge / Chrome，或 `--chrome "C:\Program Files\Google\Chrome\Application\chrome.exe"`。
- **磁盘空间 / 中途失败**：直接重跑同一条命令即可续渲；改了分辨率、帧率或编码器会自动清掉旧分段重来。

## 包内结构

```
render-2K60.bat / render-1080p60.bat / render-4K60.bat / render-test.bat / render.sh
bin/            ffmpeg.exe（含 nvenc/amf/qsv/libx264）、node.exe（v20）
promo/v3/       渲染程序（index.html 场景 + render.js），ref/music.m4a 配乐
promo/v3/scenes/t5/frames/   竖屏视频帧序列（已预生成）
promo/v2/assets/  海报、界面素材；promo/fonts/  Noto Sans SC、Inter
成片/            输出目录
```

画面逐帧确定（只由时间 t 决定），任何机器、任何分辨率渲出来的构图一致；界面文字与 SVG 按分辨率矢量重绘，不是放大位图。
