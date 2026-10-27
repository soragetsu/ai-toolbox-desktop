# 第三方声明

## adu-motion-video

- 项目：adu-motion-video
- 来源：https://github.com/adunext/adu-motion-video （改编所依据的提交 4a52ae2cff542cfb0bfcf6e93e5120c55d0110cf）
- 版权持有人：阿杜Next（Copyright (c) 2026 阿杜Next）
- 许可：MIT

改编范围（仅代码思路与动效数学，未复制任何视频、GIF、封面、肖像、声音等媒体素材，也未复制其字体）：

- `src/easing.ts`：缓动（五次平滑、五次缓出、指数缓出、回弹、弹簧、衰减落定）、可见度包络、三次贝塞尔、描边生长，改写自各模板包 `motion.js` / `lib.js` 的动效函数，用 TypeScript 重写，改为帧号驱动的纯函数；描边生长改用 `pathLength` 归一化。
- `src/components/steps.ts`：改写自 vibrant-color-performance「四步骤 → 完成确认」的演出思路。
- `src/components/breakdown.ts`：改写自 stage-performance「概念 → 分解 → 收拢」的演出思路。
- `src/components/balance.ts`：改写自 paper-balance「天平先倾斜再回稳」的演出思路（横梁倾斜过冲回摆落定、托盘随端点悬挂）；未使用其插图、人物与字体。
- `src/components/points.ts`：改写自 kinetic-performance「整词落字 / 实体推动」的演出思路（整块从上落下、压扁回弹脉冲、文字自下而上揭开）；未使用其人物窗口、素材与字体。
- `src/components/chat.ts`：改写自 doubao-console-performance「三步对话」的演出思路（用户气泡弹出、AI 先出输入中再整泡出现并逐字打出、头部状态随之变化）；未使用其人物窗口、素材与字体，折行与版式为自写。
- `src/components/stat.ts`：改写自 anim3「编辑卡片连续叙事」里 counter 数字滚动 + 卡片逐张进场的演出思路（数字从 0 滚到目标、停稳后收尾）；未使用其人物、素材与字体，数字位宽恒定与版式为自写。
- `src/components/quote.ts`：改写自 editorial-performance「杂志分栏交接与遮罩」的演出思路（行框遮罩内自下揭开、settle 落定）；未使用其人物窗口、素材与字体，折行与版式为自写。
- `src/components/deck.ts`：改写自 dark-3d-showcase「深色 3D 多屏展陈」的演出思路（透视翻入、层叠退后、落位高光）；未使用其人物窗口、素材与字体，卡堆版式与折行为自写。
- `src/synth/`：音效合成配方改编自 `scripts/sound_catalog.py` / `audiolib.py` 的思路（噪声 + 滤波 + 包络的代码合成、带种子的确定性），用 TypeScript 重写（Float32Array、mulberry32、手写双二阶滤波）；`src/ffmpeg.ts` 的混音滤镜取舍参照 `scripts/pipeline.py`（人声侧链压低 BGM / 音效、alimiter + loudnorm）。未复制任何音频素材或预生成文件，音效在运行时生成。
- `src/page.ts` 的图片解码等待与重试一次：参考其 `scripts/render_project.mjs` 的图片解码防护。

以下为该项目的许可全文：

```
MIT License

Copyright (c) 2026 阿杜Next

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
