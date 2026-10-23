# v3 任务看板（子代理按此执行，做一步推一步）

用户 2026-10-23 夜间指示：不用再给用户看中间结果，父会话一路推进到整条成片。
总方案见 `../PLAN-v3.md`；时间点以 `lib/timing.js` 和参考片实际切点为准。

## 通用规则（每个子代理必读）
- 每完成一个小步骤就 `git pull --rebase` → 只 `git add` 自己的文件 → commit → push。电脑随时可能重置，未 push 的等于没做。
- 开工时把自己任务的状态改成「进行中（session 链接）」，完成改「完成（commit）」，并在下方「交接记录」追加 3–5 行：做了什么、文件在哪、已知问题。
- **新开的子代理（T4 起）一律用独立 worktree，不要在 /data/ai-toolbox-desktop 里改文件**（那里有别的代理未提交的改动）：
  `git -C /data/ai-toolbox-desktop fetch -q && git -C /data/ai-toolbox-desktop worktree add -B wt/<任务号> /data/wt/<任务号> origin/promo/v3 && ln -s /data/ai-toolbox-desktop/promo/v3/node_modules /data/wt/<任务号>/promo/v3/node_modules`
  推送：`git fetch -q && git rebase origin/promo/v3 && git push origin HEAD:promo/v3`。
- 只改自己负责的文件；需要改公共文件（`lib/film.js`、`lib/timing.js`、`index.html`）时只做最小追加，例如在 film.js 的 scenes 列表里加一行。
- 场景模块放 `scenes/`，接口照现有 `scenes/particle.js` / `u1.js`；界面一律用 `ui/` 的组件（亮/墨主题），不用 v2 截图。
- 质感目标：尽量贴参考片的高级克制；禁止 Gemini 星芒、Google Sans；只用真实素材；角落小字「画面经缩短与模拟」。
- 自查：每个场景渲关键静帧，和参考同时间点拼左右对比图放 `out/<任务号>/`（jpg q90）并 push。样片 mp4 也放 `out/<任务号>/`，单个文件 < 90MB。
- 机器 2 核 4GB 无 GPU。渲染前估时。

- GitHub 凭据存在 `/data/.git-credentials`（全局 `credential.helper store --file=/data/.git-credentials`）。电脑重置后 home 会清空：开工先运行 `git config --global credential.helper "store --file=/data/.git-credentials"`；若 push 报认证失败，停下来在最终回复里说明，不要自己申请授权。

- **最终交付是用户在自己电脑上渲染的渲染包，必须能出 2K60（2560×1440 @ 60fps）**。所以每个场景都必须与分辨率无关：画面只按逻辑 1920×1080 布局、按 `scale` 缩放；文字/界面按 devicePixelRatio 矢量渲染，不许先截成 1080p 位图再放大；贴图素材用足够高的原图（≥2K 显示尺寸）；粒子大小、模糊半径、描边宽度都要随 scale 换算。自查时至少抽 1 帧用 2K（scale=4/3）渲一次确认清晰。

- **界面 DOM 层（T4 已接好，T5/T6 直接用）**：`index.html` 里有 `<div id="ui">`（1920×1080，叠在 WebGL 画布上，已引 `ui/theme.css`）；`render.js` 改成 viewport 1920×1080 + `deviceScaleFactor = scale`，画布像素仍是 1920·scale，所以 `--scale 0.5` 自查、`--scale 1.3333333` 出 2K 时 DOM 文字/SVG 都按 DPR 矢量重绘。场景若往 `#ui` 里放 DOM，要导出 `hide()`（film.js 在别的场景渲染时调用）并在 `render(t)` 里自己显示出来。
- 电脑重置后 `promo/v3/node_modules` 只剩 three；渲染脚本要先 `export NODE_PATH=/vercel/sandbox/node_modules`（playwright 在那里）。

## 任务
| 号 | 内容 | 时间段 | 状态 |
| --- | --- | --- | --- |
| T1 | 粒子段 v3：保留 v2 的「一行字」开场；漩涡恢复第一版的流畅和饱满（用户更喜欢第一版粒子），保留第二版的冷暖配色思路但不要五彩纸屑感；修复翻页「一半跳切」 | 10–18s | 完成（54c96a8 翻页 / 059b813 漩涡 / 99c0adf 样片） |
| T2 | 界面：按父会话方案修 3 张静帧（见下）+ 做参考片那种卡片动效组件 | — | 完成（e19c43f 静帧 / 0276b28 动效 / a7abe25 样片） |
| T3 | 开场亮场文字：「做营销，你每天要」→「写文案」字母散开重组「做海报」「剪视频」「找客户」→ 词云 →「如果，只用一个」接 T1 翻页 | 0–10s | 完成（74e0f40 打磨 / 675ae07 2K / 6c96d84 样片）
| T4 | 界面段：粒子字标匹配切进工作台 →「一切，都在这里」重复铺满屏 → 8 张海报环绕 → 输入框特写打 A0 提示词 → 海报生成 →「一句话，」「就能动起来」 | 16.9–30s | 完成（0ef31f2 + 断点 3d375fa 已合入） |
| T5 | 竖版悬浮屏：V1 动起来 → V2 24 条成片 →「一份素材，一百条成片」 | 30.333–46.10s | 完成（ce2d64d / 35c8c2d） |
| T6 | 「还不止这些」→「认识一下」→ 下拉选「专家团」→ 墨主题专家团（T1.json）→ 获客（L1.json）→「还有更多」 | 47–64s | 完成（7df4bd1） |
| T7 | 「一支 AI 团队」→ 发光圆环「专家团」→「营销，一个就够。」+ 两块屏 → 粒子收成风车 → Helabogen → 黑场 | 64–73.84s | 完成（fced109 场景 / e89e0fc 调整 / 1feb272 样片 / d7bc07e 2K） |
| T8 | 总装：全片 1080p60 + music.m4a，逐段对照参考查错修补，出成片；再打**本地渲染包**（Windows/有显卡，参考 v2 render.js 的 msedge+GPU、nvenc/amf/qsv，无显卡回退 CPU），一条命令出 2K60（可选 1080p60 / 4K），附 README：环境要求、安装、命令、预计耗时，包内含全部素材和字体，离线可用 | 0–73.84s | 完成（渲染包，见交接记录 T8） |

### T2 静帧修改要点
1. 工作台：「晚上好，」加深；渐变加冷色、更透亮；卡片描边微光加强；后两张卡片往焦点拉近。
2. 生图拆两镜：输入框大特写逐字打出 A0 提示词（字号大）；结果镜海报由虚到实「长」出来（不只是一道扫描光）。
3. 暗场专家团：每次只看清一张近处大卡（如小雅带两张月饼图），其余焦外；每条消息只留一句；加淡雾。
4. 卡片动效（对照参考 17–27s、52–64s）：卡片错落浮入、3D 倾斜视差、描边光扫、近处卡片放大成焦点、卡片翻转/展开为结果等，做成可复用、按 t 确定的函数。

## 交接记录

### T1 粒子段 v3（完成）
- 翻页：`lib/page.js` + `scenes/particle.js` 第 1 段。纸面和画面一样大，起点无缝；在 12.36 前完整翻出画面，12.36–12.40 是纯黑，再进「全部」。180° 快门、24 子帧运动模糊。T3 接翻页时，11.85 那一帧的画面就是 `prevText` 那一页（「如果，只用一个」），要换内容就改 prevText / page.rt 的绘制。
- 漩涡：`lib/particles.js` 的 posAt 恢复第一版倾斜圆盘（差速旋转、湍流、甩动），改成从关键词处螺旋展开（uVortex 13.95–14.25）；保留 v2 的一行字开场和 13.80 碎裂。配色只用朱砂/珊瑚和灰蓝两色融合（vertex shader 里的 cool 系数），12000 粒子。
- 拼字：无目标粒子在 14.3–14.65 散掉（0.32s 淡出），收拢带缩到 1300×300。
- 产物：`out/T1/compare-*.jpg`（与参考同时间点左右对比），`out/T1/particle-T1-11.85-18s-1080p60.mp4`（带音乐，6.15s，渲染 417s，约 1.1 s/帧）。
- 已知问题：15.0s 风车带路时会压在「He」上一小段；14.1–14.2 漩涡刚展开时形状偏扇形，参考更像从左侧涌入的长带；冷色占比比参考少（参考约六成蓝紫）。

### T3 开场亮场文字（完成）
- 代码：`scenes/intro.js`（时间全部取 `lib/timing.js` 的 `INTRO`，本次把 slam 改成 [8.5, 8.7]、line2 起点 8.7，对齐参考 8.53 推镜 / 8.73 And）。自查脚本 `tools/t3-cmp.sh 输出.jpg 时间,时间 [scale]`。
- 本次打磨：近白纱底（VEIL 0.5，只作用于开场）；字号 74/92/96/80；渐变换成开场专用 introGrad（朱砂→珊瑚→淡紫→灰蓝，与 T1 冷暖同源）；「每天」波浪带彩色重影；散开重组改成参考片那种字块正立、按拍横/竖分跳、少数放大微虚、换词瞬间整批替换再跳回；词云 20 个、抖动网格不重叠、六成是 T1 的六个关键词，落「找客户」前淡出；找客户两段推（铺满宽→冲进字里）。
- 分辨率无关：字贴图超采样 = k × max(1, scale)，mip 模糊偏移加 log2(scale)；2K（scale 4/3）抽帧 `out/T3/T3-2K-*.jpg` 清晰，模糊帧缩回 1080 与 1080 原生 RMSE 0.8%。
- 接缝：11.85 起 T1 纸面直接画 intro.render，11.833→11.85 只差文字抗锯齿（RMSE 1.1%），无跳变。
- 产物：`out/T3/cmp1-text.jpg` / `cmp2-scatter.jpg` / `cmp3-cloud-end.jpg`（左参考右本片），`out/T3/T3-0-12.4s-1080p60.mp4`（带配乐，含 T1 翻页到 12.4）。旧的 cmp*a/b 是上一代理的两页一组对比图，已被替换。
- 已知问题：2.3s 参考是切到大号渐变单词「Bard」，这里按方案只是整行景别跳一档；中文字只拆 2–4 块，散开时块数比参考的字母少、画面略空；7.78–7.82 冲镜头那两三帧焦外词的运动模糊份数被限到 10（防止 SwiftShader 卡死），细看有轻微分层。

### T7 片尾（完成）
- 场景 `scenes/end.js`（film.js 已接 `END.t0`–`END.end+1`），时间表 `lib/timing.js` 的 `END`（切点对齐参考：光弧 64.80、合环 65.17、硬切大字 66.567、屏入 67.25、左滑 69.33、黑场光点 69.90、音乐最后一记 70.0 炸开、71.05 清晰风车、71.45 出字标、73.0–73.72 收光）。
- 圆环 / 光场是全屏 shader（逻辑坐标）；粒子复用 `lib/particles.js`，新增 `uDiskR`（盘半径）和 `uKick`（甩动/风/盘厚/湍流倍率，默认 1，T1 不受影响）。悬浮屏贴图 `scenes/end/screen-*.jpg` 由 `node tools/end-screens.js --res 1440` 生成（3840×2400，平面尺寸在场景里固定为 2880×1800 逻辑单位，换 `--res 2160` 出 4K 贴图不改布局）。
- 分辨率无关：文字栅格 k = 2·max(1,scale)、风车遮罩 512·max(1,scale)、屏幕景深 mip 偏置按 log2(scale) 补偿；2K 抽帧 `out/T7/2k-still-*.jpg`，与 1080p 同帧缩放后平均差 0.4/255。
- 产物：`out/T7/T7-64-73.84s-1080p60.mp4`（带音乐，渲染 1139s ≈ 1.9 s/帧，用的是旧 2880 贴图，画面一致）、`out/T7/compare-*.jpg`（左参考右我们）。
- 已知问题：风车 / 字标用的 brandGradW 只有暖色+米白，灰蓝只在漩涡粒子和背景光晕里；光点→漩涡比参考的「光笔描出 G」更散一些；对比图标注里的中文没渲出字体（只剩 | ）。

### T2 界面静帧 + 卡片动效（完成）
- 静帧（要点 1–3）：e19c43f，`ui/stills.js`，产物 `out/stills/`。动效（要点 4）：`ui/motion.js` 全部是 t 的纯函数，API 和可照抄的用法见 `ui/README.md`「动效 API」「卡片排 + 焦点递进」。新增 `focusTrack/trackPose`（焦点沿一排卡递过去）、`glowable/setGlow/glowEnv`（焦点卡底边彩色亮线 + 辉光）、`FlipCard/flip/applyFlip`（翻转成结果）、`typeInto/stepIn`（卡内逐字/逐行）、`depthOfField` 支持小数焦点；原有 floatIn/drift/sweep/focusPull/expand/grow/cam 不变。
- 小样：`out/T2/T2_motion_{home,expand,team}_1080p30.mp4`（各 3s）：home＝浮入+倾斜视差+光扫+焦点拉近（参考 18–20s），expand＝卡片展开为结果、海报长出来（22–26s），team＝墨主题专家卡排、焦点递进、底边光、阿剪卡翻成成片（56–64s）。对比图 `out/T2/compare_*`。渲染：`NODE_PATH=/vercel/sandbox/node_modules node ui/render-motion.js --demos team --fps 30 [--dpr 1.3333333]`，本机 1080p 约 3.5–6 s/帧。
- 2K：组件按逻辑 1920×1080 排版，`--dpr 4/3` 直接出 2560×1440 矢量重绘，已抽帧 `out/T2/*_1440p.jpg` 确认文字清晰；A0/A4 素材已升到 3200/1800 宽。V1_f、V2 封面仍是 900/420 宽，T5 若要 2K 大特写需从 `v2/assets` 重新导出。
- 修了一个坑：光扫层 300% 渐变未设 no-repeat，`--sw=-1` 时会平铺漏一道亮带（墨主题明显），theme.css 已修。已知问题：team 里阿剪翻面用的是中秋竖版主视觉 + 播放条模拟成片（没有中秋视频素材）；1080p 小样渲染时 A0/A4 还是旧的 900 宽版本。


### T5 接缝约定（T5 先写，T4 / T6 请按此对齐；有异议在这里改并通知父会话）
- **T4 → T5：30.333**（参考片硬切，竖屏甩入，tools/cuts.py 实测 30.300→30.333）。T4 的「就能动起来」画到 30.333 为止（参考 30.0–30.33 文字扭曲离场那段归 T4）。T5 第一帧是竖屏带着 V1 首帧（= A0 海报）甩进来，T4 结尾的海报若是 A0，正好接上。
- **T5 → T6：46.10**。T5 在 45.80–46.10 让悬浮屏甩出画面（参考 45.8–46.1 手机转走），46.10 时画面只剩亮场背景 `bg.set(t, 1)`（lib/bg.js）。T6 从 46.10 起在同一背景上出「还不止这些」（参考 But 46.05 出现、整句 46.3 定住）。
- film.js 里 T5 一行：`{ t0: T5.t0, t1: T5.end, s: vscreen }`；时间常量在 `lib/timing.js` 的 `T5`。

### T8 总装 + 本地渲染包（完成，2026-10-23 断点续做）
- 合入 T4 断点 3d375fa（A 段放倒镜头参数）；T5 断点 99e8455 早已在 promo/v3。T7.old 补丁按说明只存档未应用。
- 全片 0–73.84s 连续渲染无报错：540p30 预览（带配乐）用于逐段对照参考查错。
- `render.js` 重写为成片渲染器：`--res 1080p|2k|4k`（默认 2k）、`--fps 60`、显卡优先（Windows ANGLE d3d11 / 高性能显卡），WebGL 起不来自动回退 SwiftShader；编码器实测 nvenc → amf → qsv → videotoolbox → libx264；按 10 秒分段渲染、`--workers` 并行、断点续渲（`<输出>.parts/`），最后 concat + 配乐淡入淡出。旧参数 `--scale/--stills/--from/--to/--out` 仍可用。
- 打包：`bash tools/pack.sh [/data/dist]` → `Helabogen-promo-v3-render.zip`（含 fonts、v2/assets 静态素材、预生成的 T5 帧序列、music.m4a、node_modules（three + playwright-core）、Windows 版 ffmpeg.exe / node.exe、bat 启动脚本和 README，见 `pack/`）。包内不含参考片、out/、原始 mp4。
- 已知问题：沿用各段交接里的已知问题；T6 52s 附近暗场工作台首帧偏空。
