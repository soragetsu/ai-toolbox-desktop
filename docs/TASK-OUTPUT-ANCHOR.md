# 任务书 · 右侧「产出」第 9 条以后点了毫无反应（浮层锚点只有 8 个画框）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：DeepSeek（另一窗口） ｜ 模型：**deepseek-flash** ｜ 接手人：DeepSeek（deepseek-flash，本会话） ｜ 开始：2026-10-28 16:26 ｜ 完成：2026-10-28 16:47

## 0. 一句话

产出卡点开时，浮层被定位到「成果墙第 N 个画框」，而墙上**只有 8 个画框**；第 9 条以后拿不到锚点，浮层就静默不渲染 —— 表现就是「点了毫无反应」。

## 1. 证据链（已逐行确认，不用再猜）

1. `OfficeRail.tsx` 卡片：`onClick={() => act.openOutput(o.id)}`
2. `OfficePage.tsx` 的 `openOutput`：
   ```ts
   const n = s.outputs.findIndex((o) => o.id === id)
   if (n >= 0) { setOpen({ kind: 'output', id, slot: n + 1 }); return }
   ```
   `slot` 是**全局产出数组的下标 + 1**（跨任务累加，这条任务就有 17 条，slot 会到 9–17）。
3. `OfficePage.tsx` 的 `anchorOf`：`case 'output': return \`gallery:${o.slot}\``
4. `studio/render.ts:124`：
   ```ts
   if (target.startsWith('gallery:')) { const fr = FRAMES[Number(target.slice(8)) - 1]; return fr ? this.project(...) : null }
   ```
   `studio/layout.ts:85`：`FRAMES = Array.from({ length: 8 }, ...)` —— **只有 8 个**。
5. `Anchored` 的 `getPos()` 返回 `null` 时不渲染内容 → 用户看到「没反应」。

**与实测吻合**：列表前 8 条（正好是 json / md 那些）点了能弹，第 9 条以后（视频 `composite.mp4`、`layer.mov`…）全部没反应。

另一个语义混用：点 3D 场景里墙上的画框走 `hit` 路径 `slot = n`（1–8，正确的墙位），但取数据用 `s.outputs[n - 1]`（全局索引），选出来的并不是「墙上这张画对应的那条产出」。

## 2. 目标

1. **从右侧列表点开**：不再依赖墙上画框。用固定存在的锚点（`bossDesk`）或屏幕居中的浮层；**slot 超出 8 也必须能打开**。
2. **点墙上画框**：打开的是**当前任务**在这个墙位对应的那条产出（不是全局第 n 条）。
3. 锚点解析失败时**不能静默**：退到 `bossDesk`，并留一条 `console.warn`（不要在 UI 上弹错）。
4. 产出浮层的「播放 / 查看」链路保持现状（图片/视频窗内播放、失败有提示）。

## 3. 不要做

- 不要改 `FRAMES` 数量或成果墙视觉
- 不要动产出持久化（`outputRecords`）与 `toolbox-media` / `toolbox-asset` 白名单
- 不要动 `packages/office`
- 不要为了「能打开」把锚点写死到某个不存在的坐标

## 4. 验收（必须真机 + 断言）

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

真实 Electron（可参考 BACKTOCCHAT 那次的 Playwright 做法：隔离 APPDATA、真窗口点 `[data-testid=rail-outputs]` 里的卡片）：

1. 点第 **9 / 13 / 17** 条产出（视频）→ 浮层出现，再点「播放 / 查看」能播
2. 点墙上画框 1–8 → 打开的是当前任务对应的产出
3. 旧存档里找不到记录的卡 → 仍然 toast，不崩
4. 新增单测：`slot = 9`/`17` 时锚点解析有兜底（纯函数化后测）

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（**如果你在本机共享 checkout，先按 CLAUDE.md 建 worktree**；如果你在自己机器上 clone，直接在该 clone 开分支）
- 提交信息：`fix(office-ui): 产出浮层不再依赖墙上 8 个画框，超范围兜底到 bossDesk`
- commit message 里写清 4 条真机结果；更新 `docs/TASKS.md`

## 6. 结果（2026-10-28 16:47）

改了什么：

- `components/office/shared/output-anchor.ts`（新，纯函数 + 同目录单测 `output-anchor.test.ts`）：
  `wallOutput` / `wallOutputs`（当前任务第 n 条）、`resolveAnchor`（目标锚点 → 老板桌兜底）
- `OfficePage.tsx`：`Open` 的产出项由 `slot: number` 改成 `anchor: string`；右侧列表点开一律挂 `bossDesk`；
  墙上画框用「当前任务第 n 条」取数；`getPos` 走 `resolveAnchor`，兜底时同一个锚点只 `console.warn` 一次
- `studio/render.ts`：`drawFrames` 的取数改成 `wallOutputs(...)`（**超出本单字面范围的唯一一处，理由见下**），
  `anchor('gallery:n')` 保持超范围返回 `null` 并加注释说明由 OfficePage 兜底
- `apps/desktop/package.json`：`test` 脚本把 `src/renderer/src/**/*.test.ts` 一起收进来（单测与代码同目录）

**为什么动 render.ts 的取数**：画框画的是 `state.outputs`（全局、跨任务累加），点击按「当前任务第 n 条」取数，
两套取数一旦任务多于一个就会「点开的是另一条」。要让验收第 2 条（画框 1–8 = 当前任务对应产出）成立，
画与点必须同源；改动只是数据来源一行，8 个画框、灰阶缩略图、木牌标题等视觉完全没动。

验收：

- `pnpm -r --no-bail typecheck` ✅　`pnpm --filter @toolbox/desktop test` ✅（46 tests / 45 pass / 1 skip，新增 7 条）　`pnpm build` ✅
- 真机（Electron + Playwright，隔离 APPDATA，种一条 17 条产出的任务 + 一条上一任务 + 一条旧存档）：
  1. 列表第 9 / 13 / 17 条（视频）→ 浮层 `opacity=1`、320×429；再点「播放 / 查看」窗内视频在播（readyState=4，320×180，t≈1.5s）
  2. 墙上画框 1–8 → 分别打开 `a1..a8`（当前任务前 8 条），上一任务的 `old*` 一条都没出现
  3. 旧存档（只有 `outputs` id、没有 `outputRecords`）→ 不崩，产出栏给「产出记录已过期」；`openOutput` 找不到记录时仍 toast
  4. 锚点兜底：把 `scene.anchor` 对 `gallery:*` 打回 `null` 后点画框 → 浮层仍出现（改挂老板桌），并留下
     `[office] 浮层锚点「gallery:1」解析失败…已兜底到 bossDesk`
- 修复前同一脚本对照：第 9 条浮层元素在、`opacity` 恒为 `0`（即「点了毫无反应」）

脚本留在 `D:\dh\ai整合运行\.tmp-anchor-e2e\`（`check-anchor.mjs` / `wall-anchor.mjs` / `check-fallback.mjs`），不入库。
