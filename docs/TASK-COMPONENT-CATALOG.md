# 任务书 · 组件与能力发现（**暂缓，等复刻闭环后再做**）

> 状态：**暂缓** ｜ 触发条件：复刻闭环（见 §5）完成 ｜ 记录日期：2026-10-28 ｜ 派发：— ｜ 执行者：— ｜ 模型：—

## 0. 为什么暂缓

老板 2026-10-28 决定：**先把复刻做完，再做组件库入口**。
理由是当前四张复刻相关的单还在飞（`read.ts` 证据分组 / `render-kit` 运动语义 / `prompts` 模板 / 审阅最小版），
v1 要碰 `Settings.tsx`、`main/index.ts`、`preload`，与审阅那张边界重叠，现在做会再次撞车。

**但设计先记下来**，等复刻闭环后直接开工，不用重新讨论。

## 1. 一句话

把现有的 `ComponentGate`（第三方组件引导）升级成一页「组件」：**检测 + 引导安装 + 调用 + 能力发现**。
叫「组件」不叫「插件库」—— 二进制约永远来自官方源，我们只托管元数据。

## 2. 清单 schema（关键：把法律边界编码进去）

```jsonc
{
  "ego": {
    "name": "ego lite",
    "category": "browser",                    // render | browser | model | tool
    "capabilities": ["browser.automation", "browser.session"],
    "license": "MIT",
    "redistribution": "bundled",              // bundled | guided | forbidden
    "detect": { "process": "ego", "port": 9222 },
    "install": { "command": "npx …", "docsUrl": "https://github.com/citrolabs/ego-lite" },
    "healthCheck": { "kind": "http", "url": "http://127.0.0.1:9222/json/version" },
    "notice": "ego lite © 2026 CitroLabs, MIT"
  },
  "hypit": {
    "category": "render",
    "license": "Apache-2.0 with conditions",
    "redistribution": "forbidden",            // 禁商业再分发/多租户 → 只能 guided
    "detect": { "command": "hypit version --json" },
    "install": { "command": "npx skills add hypit-ai/hypit -g", "docsUrl": "https://github.com/hypit-ai/hypit" },
    "notice": "Hypit © 2026 Hypit.AI, Apache-2.0 + additional conditions"
  }
}
```

三个必须字段：`license`、`redistribution`、`notice`（CI 校验，缺则红）。

## 3. 三档路线

| 版本 | 内容 | 依赖 |
| --- | --- | --- |
| v1 | 组件页（复用 ComponentGate）+ 清单 schema + hypit/ego 两条 + CI 校验 | 无 |
| v2 | `components:invoke` 泛化（替掉 `runHypit`），员工按 `capabilities` 发现工具 | v1 |
| v3（可选） | 远程清单：只拉**元数据**（名称/许可/文档链接），**绝不托管二进制** | v2 |

v3 的红线：远程清单不能变成我们的分发目录，安装永远走官方源。

## 4. 明确不做

- 不托管/镜像第三方二进制
- 不做静默安装、不做自动更新
- 不把第三方组件显示成「我们的引擎」
- 不引入需要账号的托管服务做必需依赖（HypiHub 只能作为可选 provider）

## 5. 「复刻闭环」的判定条件（本单的触发闸门）

同时满足才算闭环：

1. 四张在飞的单（`TASK-VERIFY-EVIDENCE-POOL` / `TASK-MOTION-SEMANTICS` / `TASK-PROMPT-TEMPLATES` / `TASK-REVIEW-MIN`）全部合并且验证通过；
2. 再跑一条真机复刻，`checks.passed` **高于 39**、`no-evidence` 明显下降；
3. 成片里能肉眼看到**至少一种过程动效**（`stagger` / `reveal` / `count` 之一），不再是纯「字在变」；
4. 该轮 `builds/` 数量比上一轮（9 个）下降。

## 6. 前置调查结论（已完成，供 v1 直接用）

- **ego lite**：MIT（`citrolabs/ego-lite`）→ `redistribution: bundled` 可行；已有 dsh 插件 `Fisfzy/dsh-ego-browser`（MIT, v0.9.6，要求 DSH ≥ 0.1.2-rc.1，我们是 0.2.1-rc.3）
- **hypit**：改良版 Apache-2.0，禁多租户/禁商业再分发/不得移除标识 → `redistribution: forbidden`，只能 guided
- 两者都是「skill/CLI 或独立应用 + agent 调用」的形态，正好落在 ComponentGate 的模型里
