# 任务书 · 组件安装失败：命令是交互式的，而且只装了 skill 没装 CLI

> 状态：**已完成（未真机验证）** ｜ 派发：**子代理执行** ｜ 执行者：Claude（账号 A） ｜ 模型：**Sonnet 5.5** ｜ 接手人：Claude（账号 A） ｜ 开始：2026-10-28 ｜ 完成：2026-10-28

## 0. 一句话

老板点「让 Hela 安装」失败。原因两个，都不是权限问题：
① `npx skills add …` 是**交互式**的（问「装给哪些 agent」），非 TTY 直接取消；
② 那条命令**只装 Skill（给 agent 看的文档）**，不装 `hypit` CLI 本体，而我们的检测是 `hypit version`。

## 1. 证据（`%APPDATA%\Hela\components\install-hypit.log`）

```
◇ 79 agents
■ Which agents do you want to install to?
│ Cancelled
└  Installation cancelled

stderr: Interactive prompt required but stdin is not a TTY. Nothing was installed.
        Use --agent <name> (or --agent '*') and -y to run non-interactively.
exitCode: 1
```

## 2. 已实测的正确做法（本机验证过）

```bash
# ① CLI 本体（必需，检测靠它）
npm i -g @hypit/hypit
hypit version --json        # → {"package":"@hypit/hypit","version":"0.3.1",…}  ✅ 可用

# ② Skill（给 agent 看的文档，可选但推荐）
npx --yes skills add hypit-ai/hypit -g --agent '*' -y
#   → 装到 C:\Users\ASUS\.agents\skills\hypit
#   → 注意：部分 agent（Eve / PromptScript）不支持全局安装，会报 ✗，但整体仍算成功
```

实测结果：`hypit 0.3.1` 已可用；skill 已落在 `%USERPROFILE%\.agents\skills\hypit`，且**已被我们的 agent 目录发现**（技能列表里出现 `hypit`）。

## 3. 要做什么

### 3.1 清单改多步（`apps/desktop/resources/components/components.json`）

```jsonc
{
  "hypit": {
    "recommended": "0.3.1",
    "sizeHint": "约 40MB",
    "source": "official",
    "officialUrl": "https://github.com/hypit-ai/hypit",
    "installSteps": [
      { "id": "cli",   "label": "安装命令行（必需）", "command": "npm i -g @hypit/hypit",                        "required": true },
      { "id": "skill", "label": "安装 Agent 技能（可选）", "command": "npx --yes skills add hypit-ai/hypit -g --agent '*' -y", "required": false }
    ],
    "detect": { "command": "hypit", "args": ["version", "--json"] }
  }
}
```

- `installSteps` 取代单一 `installCommand`；`components.ts` 的类型与执行逻辑跟着改。
- **所有命令必须非交互**（`-y` / `--yes` / 显式参数）；代码里加一条断言：命令含 `skills add` 却没有 `-y` 或 `--agent` 时直接报错。
- `required: false` 的步骤失败**不算安装失败**（记日志、状态标 `partial`），只要 `required` 全成功就 `installed: true`。

### 3.2 状态与界面

- `ComponentStatus` 增加 `steps: { id, label, ok, exitCode }[]`；
- 引导卡按步骤显示进度（CLI ✅ / Skill ⚠️ 部分 agent 不支持）；
- `installed` 判定 = 所有 `required` 步骤 ok **且** 检测命令能返回版本。

### 3.3 错误信息

失败时把**最后 20 行 stdout/stderr** 显示在卡片里（现在只写日志，用户看不到），并给「复制日志路径」按钮。

## 4. 不要做

- 不要代下载二进制（红线不变）
- 不要跳过用户确认（`confirmToken` 机制保留）
- 不要动 `packages/office` / `plugins/*`
- 不要把「部分 agent 不支持全局安装」当失败

## 5. 验收

```bash
pnpm -r --no-bail typecheck
pnpm --filter @toolbox/desktop test
pnpm build
```

新增用例：

| 用例 | 期望 |
| --- | --- |
| 两步都成功 | `installed: true`，`steps` 两条 ok |
| `required` 步骤失败 | `installed: false`，错误信息含 stderr 末 20 行 |
| 非 `required` 步骤失败 | `installed: true`（若检测通过）+ `partial: true` |
| 清单里命令缺 `-y` | 加载清单时报错（防回归） |
| 检测命令返回非 JSON | 退回正则找版本号（已有逻辑保留） |

**真机**：点「让 Hela 安装」→ 两步都跑 → 卡片变「已安装 0.3.1」，且 `%APPDATA%\Hela\components\install-hypit.log` 有两条 `result: ok`（或 skill 那条标 partial）。

## 6. 交付

- 分支：`fix/dsh-upstream-free-billing`（本机共享 checkout 请先建 worktree）
- 提交信息：`fix(desktop): 组件安装改多步非交互命令，skill 装不上不算失败`
- 更新 `docs/TASKS.md`、`docs/adr/ADR-003-hypit-integration.md` §4（补多步安装）
