# 交接说明（2026-10-23）

v2 按 PLAN-v2.md 做过一轮，用户评价不满意，转交重做。这里保留全部可复用资源。

- `PLAN-v2.md`：原方案。
- `v2/assets/`：真实素材（grsai 生成），每项的提示词 / 模型 / 任务 id 见 `v2/assets/README.md`。
  - A0–A8 海报（竖 `_p` / 横 `_l`，4K），`V1.mp4` 首帧视频，`clips/C1–C5.mp4` 竖屏视频
  - `V2/NN/V2_NN.mp4` 24 条批量混剪成片 + `cover.jpg`，构成见 `V2/index.json`
  - `U*.png` 界面截图 4080×2580；`T1.json` / `L1.json` 为**示例文本，非真实运行**
  - 未入库（可重建）：`frames/v1/`（`ffmpeg -i V1.mp4 -vf fps=60 -q:v 2 frames/v1/%04d.jpg`）、`V2/NN/001..060.jpg`（每条前 2 秒，30fps，宽 540）、`_candidates/` 备选原图
- `v2/`：上一轮的 Three.js 工程（`npm i` 后 `node server.js` 预览、`node render.js --res 2k --fps 60` 渲染）。仅供参考。
- `audio/promo60.m4a` 配乐（107.75 BPM），`fonts/` 字体。
- `tools/grsai/`：生图 / 生视频脚本，Key 从运行时文件读取，仓库里不含 Key。
- `tools/v2mix/`：调用桌面端 `editor.batchMix` 的混剪脚本。
- `tools/shots/`：界面截图脚本，`promo-ui-mock.patch` 是截图用的 mock 数据改动（不含图片）。
- 旧版（v1）文件：`promo.html` / `render.js` / `analyze.js`。
