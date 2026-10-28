# 任务书 · 新加的静态预检把两个「故意不确定」的测试夹具拦死了（render-kit 套件变红）

> 状态：**已完成** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 B） ｜ 模型：**Opus 5.5** ｜ 接手人：Claude（账号 B） ｜ 开始：2026-10-28 17:41 ｜ 完成：2026-10-28 17:53（commit 2417d1b）

## 0. 一句话

`06a62ca` 的静态预检生效后，`plugins/render-kit` 套件里两个**故意**用模块级计数器来验证「运行时不确定性检测」的夹具被预检先拦下，
测试从绿变红。预检是对的，需要让那两个夹具**按设计**绕过预检，并把「预检能抓到这个」单独测一条。

## 1. 现象（`pnpm --filter @toolbox/plugin-render-kit test`）

```
✖ Chromium 真截图：纯函数层两窗口顺序/倒序逐像素一致；模块级计数器判不确定并落盘两张截图
  Error: 自定义层 motion/counter 静态检查失败：… main.js:2 模块级变量「n」在 __frame 里被改写（n++…）

✖ 自定义层端到端：示例预览 + 守卫 / 拦截 / 超时报告 + 叠进成片两次一致
  Error: Electron 任务失败（退出码 1）：Error: 自定义层 g-state 静态检查失败：… main.js:3 模块级变量「n」在 __frame 里被改写
```

这两个用例的目的是验证 **运行时逐帧比对**（`stage: nondeterministic` + 落盘两张截图）；预检抢在它前面报错，等于把被测对象换掉了。

## 2. 要做什么

1. 让这两个夹具**明确关闭预检**（`layer.json` 加 `"prelint": false`，`06a62ca` 已支持；`main.js` 里加一行注释说明「本夹具故意非确定，用于验证运行时检测」）。
   - `examples/custom/counter/`（`motion/counter`）
   - `g-state` 夹具（在测试内联或 `test/` 下，自己找）
2. **新增一条单测**：同样的模块级计数器脚本，在 `prelint` 开启（默认）时应当**在出片前**报「静态检查失败」，并断言错误里有 `main.js` 行号与变量名。
3. 预检的默认值、放行规则（`__setup` 里写的引用、帧内先重置的临时变量、局部同名、带参 `new Date(...)`）**保持不变**。

## 3. 不要做

- 不要放宽 `custom-prelint.ts` 的判定来让夹具过
- 不要删那两个运行时不确定性用例
- 不要动 `custom.ts` 的逐帧比对与抽样帧数
- 不要动 `plugins/clone` / `apps/desktop`

## 4. 验收

```bash
pnpm --filter @toolbox/plugin-render-kit test     # 必须全绿
pnpm -r --no-bail typecheck
pnpm build
```

## 5. 交付

- 分支：`fix/dsh-upstream-free-billing`（若在本机共享 checkout，先按 CLAUDE.md 建 worktree）
- 提交信息：`fix(render-kit): 两个非确定夹具显式关掉预检，并补一条预检命中的单测`
- 更新 `docs/TASKS.md`
