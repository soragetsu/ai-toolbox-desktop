> **2026-10-29 更新（TASK-SVML-PRIMITIVE-MOTION）**：复刻 = 把读片结果翻译成**原语关键帧**（`typo:Motion` + `typo:ItemKeyframe`：rise / wipe / pop / settle），**不是组件映射**；hypit 只有原语、没有 steps/points 等场景组件，下方 ADR-004「不生成 motion」一句已被本条取代（`typo:Stroke` 仍禁用）。
>
> **2026-10-28 决策（ADR-004）**：渲染归 hypit，我们自己的 `render-kit` 冻结；`.svml` 生成器**不生成 motion**（静态但清晰），
> 动效由 hypit 组件自带。本文 §4 的六态运动语义保留为「我们引擎的既有能力」，不再是复刻链路的一环。
# 复刻能力差距与改造方案（对照 hypit，2026-10-28）

> 状态：设计稿 ｜ 依据：`docs/adr/ADR-003-hypit-integration.md` §7 实测、`docs/clone/SPEC-HYPIT-BEHAVIOR.md`、
> 本机 `hypit@0.3.1` 实跑（三条纯动画片，零外部费用）

## 1. 一句话结论

我们的**读片（结构 + 证据）比它强**，它的**动效表达 + 生成一致性 + 审阅**比我们强。
差距集中在三处：① 事件模型没有「怎么动」；② 提示词是散文不是模板；③ 没有逐帧审阅。

## 2. 差距表

| 维度 | 我们 | hypit | 差距性质 |
| --- | --- | --- | --- |
| 时间锚点 | 词级 + 目标配音实测 | 同思路（帧为单位） | 持平 |
| 可审计 | `checks{passed,dropped,downgraded,unverified}` + 证据页 | 无自检表 | **我们强** |
| 事件词汇 | 9 种 `system` + `enter/change/hold` 三态 | 14 个语义组件 + 内部过程动画 | **它强** |
| 运动表达 | 无（只有出现/切换/保持） | `stagger`/`reveal`/`count`/`handoff` 等封装在组件里 | **它强** |
| 提示词 | 每次自由写一段 | `.svs` 分块模板 + 轴参数 | **它强** |
| 渲染 | 透明层 + FFmpeg overlay | 整帧 HTML 截图 | 各有取舍 |
| 审阅 | 只能看成品 | Studio 逐帧 + 时间线 + 评论 | **它强** |
| 变体 | 无 | `swap-*` 系列（换人/换题/换效果） | **它强** |

## 3. 映射表：我们的读片事件 → 组件

读片输出（`template.json`）里 `system` 的实际分布（真机 `task_mvs2v6kg_1`）与建议落点。

> **组件选择 = 员工 + hypit skill**（ADR-004「Skill 结合方式」、TASK-HYPIT-SKILL-EMPLOYEE）：下表只作参考，**不写进代码**。
> `svml.ts` 只出骨架（`scaffoldSvml`：时间窗 / Frame / Style + 占位注释）与「脚手架静态版」兜底（`buildSvml`：静态 caption / headline / sticker）；
> 具体用哪个组件、怎么编排，由剪辑师照 hypit skill 写进 `<工作区>/hypit/film.svml`。生成器不输出 `typo:Stroke`（会吞掉字形填充），描边改用 `look.svs` 的 `stroke-width` / `stroke-color`。

| 我们的 system | 实际条数 | 建议 hypit 组件（**组件选择 = 员工 + skill**） | 备注 |
| --- | --- | --- | --- |
| `sys-caption` | 21 | `captions` / `caption-fine`（按角色） | 逐词高亮走 caption 的 word 属性 |
| `sys-graphic` | 12 | `breakdown` / `stat` / `visual-track` clip | 有数字→`stat`；结构拆解→`breakdown`；纯图卡→`visual-track` |
| `sys-person` | 7 | `visual-track`（素材）+ 可选 `caption-fine` 标名 | 人像本身是素材，不是组件 |
| `sys-broll` | 4 | `visual-track` | 实拍/B-roll |
| `text-headline` / `sys-headline` | 4 | `headline` | 大字金句 |
| `sys-sticker` | 3 | `sticker` | 贴纸/花字 |
| `sys-circle-layout` | 3 | **无对应** → `spatial` + `text-fine` 的 `Path`/`Point` 组合 | 需要我们自己写一个 kit |
| `sys-motion` | 2 | `transition` | 转场类 |
| 自定义层 `custom` | 2 | 保留为 `custom`（HTML 层） | 白底自绘仍可用，但限制时长占比 |

**结论**：9 类里 7 类能直接对上，`circle-layout`（环形布局）和 `motion` 由员工按 skill 组合现有组件或改判（ADR-004：我们不新写 kit）。

## 4. 缺的那块：运动语义（本方案核心）

我们现在的事件只有三态，表达不了「逐个点亮 / 逐字变红 / 数字滚动 / 镜头推移」。
建议在 `template.json` 的事件上加一个可选 `motion` 字段（向后兼容，缺省 = 现状）：

```jsonc
{
  "at": { "cue": "s2", "word": "m14", "edge": "start", "offsetMs": 0 },
  "kind": "enter",
  "system": "sys-graphic",
  "motion": {
    "kind": "stagger",        // stagger | reveal | emphasis | transition | count | follow
    "staggerMs": 60,          // 逐元素间隔
    "from": "bottom",         // 方向 / 起点
    "easing": "out-quint",    // 复用 render-kit 的 easing 名
    "durationMs": 420,
    "target": "items"         // 作用对象：整块 / 子元素 / 关键词
  }
}
```

六种 `kind` 的语义（都要有单测 + 一条 3 秒样片）：

| kind | 含义 | 典型来源 |
| --- | --- | --- |
| `stagger` | 子元素按序出现（逐个点亮、逐个落下） | 色卡、榜单、步骤 |
| `reveal` | 遮罩内逐字/逐行揭开 | 字幕、金句 |
| `emphasis` | 关键词变色/加粗/脉冲 | caption 的 kw |
| `transition` | 两屏之间的转场（推/擦/叠） | 段落切换 |
| `count` | 数字滚动到目标 | stat、数据 |
| `follow` | 跟随主体（人脸/物体）移动 | 人像标注 |

读取侧：`clone.read` 的 R2/R5 输出里增加「这条动效属于哪种 kind」的判断（提示词里给这六个词 + 例子），
解析不出就留空（不猜）。

已实现：render-kit 事件可选 `motion` 后处理与 `clone.build` 透传；缺省时逐帧输出不变。三秒样片：

- `docs/samples/motion/stagger.mp4`
- `docs/samples/motion/reveal.mp4`
- `docs/samples/motion/emphasis.mp4`
- `docs/samples/motion/transition.mp4`
- `docs/samples/motion/count.mp4`
- `docs/samples/motion/follow.mp4`

## 5. 提示词分块 + 轴（照它的做法，自己写）

现状：`clone.assets` / `clone.script` 每次自由写一段提示词 → 一致性靠模型自觉。

改成模板 + 轴（放在 `plugins/clone/prompts/`，TS 常量，不用 `.svs` 语法）：

```ts
export const PRODUCT_SHOT = {
  defaults: { composition: 'soft-locked', camera: 'none', performance: 'natural-explainer' },
  blocks: [
    { id: 'base',      order: 10, fixed: 'Create a realistic vertical phone-shot…' },
    { id: 'contract',  order: 20, fixed: 'Deliver the supplied script exactly…' },
    { id: 'composition', order: 30, axis: 'composition' },
  ],
  choices: {
    composition: {
      'soft-locked': 'COMPOSITION: preserve the reference person and setup…',
      'flexible-ugc': 'COMPOSITION: allow normal lively creator-video framing variation…',
    },
  },
}
```

调用：`renderPrompt(PRODUCT_SHOT, { composition: 'flexible-ugc', dialogue: '…' })` → 按 `order` 拼段落。
好处：换一个轴值 = 新变体，提示词其余部分一字不动。

**已实现**（2026-10-28，`TASK-PROMPT-TEMPLATES`）：`plugins/clone/src/prompts/`（`types.ts` / `render.ts` / `talk-head.ts` / `product-shot.ts`）；`clone.assets` 的 main / broll / aroll 支持 `template` + `axes` + `slots`，`clone.script` 支持 `axes` 追加镜头描述；单测 `test/prompts.test.ts`。

## 6. 审阅（最小可做）

不做 Studio 全套，只做两件：
1. 产出预览支持**逐帧步进**（`←/→` 一帧，`Shift` 10 帧），带时间码；
2. **时间点评论**：在某一帧留一条「这里字幕太快」，存进任务（`Task.comments[]`），交付时能看到。

**已实现（2026-10-28，[TASK-REVIEW-MIN](./TASK-REVIEW-MIN.md)）**：

- `packages/office`：`Task.comments` + `TaskComment`，`TaskService.addComment` / `removeComment`（按 `atMs` 升序，随任务存档；超出视频时长拒绝）
- `components/OutputViewer.tsx`：`←/→` 一帧（`Shift` 十帧）、时间码 `00:12.400 / 00:39.000`、点击时间轴跳转、评论点标在时间轴上、按 `C` 在当前帧留评论、右侧按时间列出并可点击跳回
- `TaskCard` / 成果墙显示评论条数（悬停看最新一条）
- IPC：`office:addComment` / `office:removeComment`（主进程 + preload + 浏览器 mock）
- 真机截图：[留评论](./screenshots/review-min/review-comment.png)、[重开后仍能跳回](./screenshots/review-min/review-relaunch.png)


## 7. 拆单建议

| 单 | 范围 | 执行者 | 依赖 |
| --- | --- | --- | --- |
| **T1 运动语义** | `template.json` 的 `motion` 字段 + `render-kit` 六种 kind 的最小实现 + `clone.read` 输出 kind + 单测 | Opus（设计敏感） | 无 |
| **T2 提示词模板** | `prompts/` 模板 + `renderPrompt` + `clone.assets`/`script` 接入 + 快照测试 | Sonnet | 无 |
| **T3 审阅最小版** | 逐帧步进 + 时间点评论（`Task.comments`）+ 交付可见 | Sonnet | 无 |

三张互不重叠（`plugins/clone` / `plugins/render-kit` / `packages/office`+`renderer`），可并行。

## 8. SVML 速查（2026-10-28 实跑踩坑，给写 .svml 的 agent 用）

本机用 hypit 0.3.1 手写了一条 15 秒中文片（1080×1920，450 帧，零 provider），
以下是**实测有效**的写法与五个坑：

```svml
<import as="time"  from="@hypit/timeline-author@1"/>
<import as="space" from="@hypit/spatial@1"/>
<import as="typo"  from="@hypit/text-fine@1"/>
<import as="copy"  from="@hypit/text@1"/>
<import as="film"  from="@hypit/film@1"/>
<import as="html"  from="@hypit/html-video@1"/>
<import as="look"  source="./look.svs"/>

<!-- ① 时间窗：during 必须吃 Window（from/until），Instant 不行 -->
<time:Window id="beat-hook" timeline={t.timeline} from="0.2s" until="4.8s"/>

<!-- ② 版式：Flow 的 within 必须是 space:Frame（canvas.bounds 只能给父级） -->
<space:Canvas id="canvas" width="1080" height="1920"/>
<space:Frame id="safe" within={canvas.bounds} left="8%" top="8%" right="92%" bottom="92%"/>
<space:Frame id="hook" within={safe} left="0%" top="24%" right="100%" bottom="54%"/>

<!-- ③ 样式：font 只能挂在 typo:Style 上，Flow/Point 不接受 font 属性 -->
<typo:Style id="hook-style" recipe={look.caption.hook} font={face-cn}/>

<!-- ④ 动效：ItemKeyframe 用「帧」，Sequence 内的 Keyframe 用 0..1 进度 -->
<typo:Motion id="rise-in">
  <typo:ItemKeyframe at="0"  y="40" opacity="0"/>
  <typo:ItemKeyframe at="14" y="0"  opacity="1" easing="ease-out"/>
</typo:Motion>

<typo:Flow id="hook-text" timeline={t.timeline} content={hook-copy} within={hook}
  style={hook-style} motion={rise-in} z="40" align="center" block-align="center" during={beat-hook}/>
```

**五个坑（都踩过）**：

1. **id 全局唯一** —— `space:Frame id="hook"` 与 `typo:Flow id="hook"` 冲突报 `MARKUP_COMPONENT_DUPLICATE`；命名用 `hook` / `hook-text`。
2. **easing 白名单只有四个** —— `linear` / `ease-in` / `ease-out` / `ease-in-out`。写 `out-quint`、`settle`、`out-cubic` 会报 `animation keyframe N has an invalid easing`。
3. **recipe 选择器必须是允许的根前缀** —— `text.*` 与 `typography.*` 都报 `SVS_RULE: Expected a dotted recipe path`；用 `caption.*` / `film.main` 可以。安全做法：照抄示例里的 `caption.*`。
4. **`typo:Style` 的 recipe 必须真的存在** —— 少了对应规则会报 `typo:Style.recipe cannot resolve the required type`（不是「找不到」，容易误判）。
5. **Sequence 要精确的单元数** —— `unit` + `start-index` + `end-index`（不含）+ `duration-frames` + `stagger-frames`；中文字数不确定时先别用 Sequence，用整段 `ItemKeyframe` 更稳。

**这条样片的产物**：`zh-motion.mp4`（15s / 1080×1920 / 450 帧），三段动效分别是
整段上浮淡入（`y` + `opacity`）、左侧擦除揭开（`clip-left`）、缩放落定（`scale` + `blur`）。

**第六个坑（2026-10-29 实测）**：`<typo:Stroke width="4" placement="outside"/>` 会吞掉字形填充 —— 白字会变成深灰「看不清」。
同一条片只删 Stroke 就恢复正常。需要描边时用 `look.svs` 的 `stroke-width`/`stroke-color`，别用 Style 子元素。
## 9. 编排归属（2026-10-29，TASK-EDITOR-OWNERSHIP）

**画面怎么画归剪辑师，不归生成器。** `svml.ts` 的事件映射规则不变（`scaffoldSvml` 出骨架、`buildSvml` 只在员工没写 `film.svml` 时兜底，`SKIP_V1` 照旧跳过 graphic / broll / person），
被跳过的视觉事件由剪辑师自己在 `film.svml`（或 clone.build 的动画层）里画出来。

| 层 | 归谁 | 落点 |
| --- | --- | --- |
| 读片证据（events + at） | 爆款导演 | `clone.read` / `clone.template` → `template.json` |
| 每段画面取什么 | **剪辑师**，按 **P0 用户指令 > P1 读片证据 > P2 默认** | `packages/office/src/employees.ts` 的 `EDITOR_PRIORITY_RULES` / `EDITOR_BANS` |
| 骨架 / 兜底静态版 | 生成器 | `plugins/clone/src/hypit/svml.ts`（不改映射） |
| 组装 | 封装工具 | `clone.buildViaHypit`（推荐，text-fine + visual-track）/ `clone.build` / `editor.batchMix`；不让 agent 用命令行拼 ffmpeg |
| 出片自检 + 留痕 | `clone.selfCheck` | `plugins/clone/src/selfcheck.ts`，成片旁写 `selfcheck.json` |

规则要点：

- **不写死形态**：白底是老板某次的 P0 指令，不是产品常量；代码与提示词里都没有「必须白底 / 必须原片」。指令变了，同一任务后续步骤跟着变。
- **禁止只出一层文字**（除非 P0 就要只用文字，`directive.textOnly: true`）：读片有 graphic / broll / person 事件时，每条要有对应元素（`elements[].event`）或缺失原因（`missing[]`）。
- **自检三项**：时长偏差 ≤ 10%、无 > 1.5s 黑帧（blackdetect，参数数组直传 spawn）、字幕条数 ≥ caption 事件 60%；外加元素对账。不达标在 note 里逐条写原因，不静默。
- **步骤汇报第一行**：「生效指令（P0/P1/P2）：……；为什么这样取：……」，后接 `clone.selfCheck` 返回的 note（自检 + 元素清单 + 缺失说明）。
- 原片画面（`analyze.frames` / `analyze.cut`）默认只用来**看**节奏与构图；只有 P0 指令要求实拍 / 用原片时才导入成片。
