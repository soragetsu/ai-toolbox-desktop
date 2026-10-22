# 卡密注册方案

目标：云端服务注册不做验证码、短信、邮件等任何验证，但必须带一张有效的未使用卡密，避免任意注册。生产环境默认开启，本地开发、测试与离线体验不受影响。

## 现状

- `server/src/routes/account.ts` 的 `/v1/auth/register` 只校验账号格式（手机号或邮箱）与密码，不读取卡密，任何人都能注册。
- 兑换接口 `/v1/license/redeem` 已经原子占用卡密（`UPDATE ... WHERE redeemed_by IS NULL`），但需要登录后才能调用。
- 桌面端登录页（`apps/desktop/src/renderer/src/pages/Login.tsx`）已有「卡密（选填，注册后自动兑换）」输入框。`apps/desktop/src/main/auth.ts` 的 `auth:register` 先调用 `/v1/auth/register`（不带卡密），成功后再调用 `/v1/license/redeem`。两步分开，所以会出现「账号已建好、卡密兑换失败」，用户看到报错但其实已经注册成功。
- `server/src/db.ts` 的 `tx()` 直接执行 `BEGIN IMMEDIATE`，不支持嵌套。`billing.credit()`（内部走 `tx`）和 `bindDevice()`（也走 `tx`）都不能直接放进外层事务，否则会报 `cannot start a transaction within a transaction`（已在 Node 22 的 `node:sqlite` 上验证）。
- 卡密表 `licenses` 字段：`code`、`kind`（credits / vip）、`amount`、`batch`、`note`、`expires_at`、`redeemed_by`、`redeemed_at`。卡密由 `genLicenseCode()` 生成，16 位、格式 `XXXX-XXXX-XXXX-XXXX`，随机性足够，无法靠穷举猜中。
- `docs/DEPLOY.md`「4. 管理员操作」已经有生成积分卡、会员卡和按批次查询的示例。

## 方案

### 1. 开关

- 环境变量 `REQUIRE_LICENSE_TO_REGISTER`，写入 `server/src/config.ts` 的 `requireLicenseToRegister: boolean`。
- 默认值跟随 `NODE_ENV`：**生产环境（`NODE_ENV=production`）默认开启**，其他环境默认关闭。显式设置 `0` / `1` 时以设置为准。这样公网部署忘记配置也是安全的，本地开发和现有测试不需要改。
- `server/.env.example` 加一行并注释说明；生产环境若显式设为 `0`，启动日志打一条警告「注册无需卡密，任何人都可注册」。

### 2. 服务端：事务支持嵌套

- `tx()` 改为可重入：若 `db.isTransaction` 为真，直接执行 `fn()` 并返回，由最外层事务负责提交或回滚；否则照旧 `BEGIN IMMEDIATE`。
- 这样 `billing.credit()`、`bindDevice()` 原样即可在注册事务内使用，现有调用方行为不变。

### 3. 服务端：抽出共享的卡密入账函数

- 从 `/v1/license/redeem` 中抽出 `redeemLicense(ctx, uid, rawCode)`（放在 `server/src/license.ts`），包含：规范化（大写、去空白）、查询、404 / 409 / 410 校验、原子占用、按类型入账（积分走 `billing.credit`，会员延长 `vip_until`）。函数内部用 `tx` 包裹，返回 `{ kind, amount }`。
- `/v1/license/redeem` 改为调用它，行为不变。

### 4. 服务端：注册接收卡密

`/v1/auth/register` 接收可选字段 `code`，整个注册放进**一个** `tx`：

1. 校验账号、密码、机器码格式（与现在一致，在事务外）。
2. 开关开启且 `code` 为空 → 400「注册需要卡密」，不进入事务。
3. 账号已存在 → 409「该账号已注册，请直接登录」。先查账号再查卡密，避免老用户拿着卡密注册时被提示成卡密问题。
4. 创建用户。
5. 有 `code` 时调用 `redeemLicense`：不存在 404、已使用 409、已过期 410；并发下 `changes === 0` 也是 409。
6. `signupBonus > 0` 时照常赠送（与卡密叠加）。
7. 绑定设备，返回登录态。

任何一步抛错整体回滚：不会出现「用户已建、卡密未占」，也不会出现「卡密已占、用户未建」。

开关关闭时，如果请求带了 `code`，同样在事务内兑换，卡密无效则注册失败。这与登录页文案「注册后自动兑换」一致，也避免「账号建好了但卡密报错」的半成功状态。

### 5. 服务端：注册失败限流

- 注册不做验证，限流是唯一的防刷手段。复用 `checkFailures`，按 `reg:${req.ip}` 计数：卡密不存在、已使用、已过期都记一次失败，15 分钟内 10 次后返回 429。
- 卡密本身无法被穷举猜中，限流主要用于挡住脚本反复撞库，并让日志里能看出异常。

### 6. 服务端：公开开关状态

- `/health` 返回 `{ ok: true, requireLicenseToRegister }`。不含其他配置，不泄露信息。

### 7. 桌面端

- `apps/desktop/src/main/auth.ts`：
  - `auth:register` 把 `code` 放进 `/v1/auth/register` 的请求体，**删除**注册成功后再调用 `/v1/license/redeem` 的那一步，否则同一张卡密会被兑换两次，第二次报 409。
  - 新增 `auth:serverInfo`，请求当前云端地址的 `/health`，返回 `{ requireLicenseToRegister }`；请求失败时返回 `{ requireLicenseToRegister: false }`，由服务端兜底报错。
- `preload/auth.ts` 暴露 `serverInfo()`。
- 登录页切到「注册」时调用一次 `serverInfo()`：
  - 为 `true`：占位文字改为「卡密（注册必填）」，提交前拦截空值，提示「请输入卡密」。
  - 为 `false`：保持「卡密（选填，注册后自动兑换）」。
- 服务端返回的 400 / 404 / 409 / 410 / 429 直接展示服务端中文错误，不额外翻译。
- `lib/mock.ts`：补 `serverInfo`，返回 `{ requireLicenseToRegister: false }`，保证浏览器预览可用。

### 8. 管理员流程

- 沿用现有 `/admin/licenses` 生成与按 `batch` 查询，不新增接口。
- 本次不做卡密作废接口。需要作废时，直接在数据库删除未兑换的卡密：`DELETE FROM licenses WHERE batch = ? AND redeemed_by IS NULL`。

### 9. 文档

- `docs/DEPLOY.md`：「1. 准备」说明生产环境默认要求卡密注册、如何关闭；「4. 管理员操作」补一句「开启后需先生成卡密再发给用户注册」，并加上作废未兑换卡密的 SQL。生成示例已存在，不重复。
- `README.md`：在登录 / 首次启动相关小节说明「连接的云端开启卡密注册时，注册必须填写卡密」。只改自己功能对应的小节（按 CLAUDE.md 约定）。

## 分工

两条线并行，各自一个分支和 worktree，都从 `feat/register-license`（含本文档）切出，按下面的接口约定开发，互不等待。

| 分支 | 负责 | 范围（只改这些） |
| --- | --- | --- |
| `feat/register-license-server` | 子代理 | 方案 1–6、8 的 SQL 说明：`server/src/config.ts`、`server/src/db.ts`（仅 `tx`）、新增 `server/src/license.ts`、`server/src/routes/account.ts`、`server/src/app.ts`（仅 `/health`）、`server/.env.example`、新增 `server/test/register-license.test.ts`、`docs/DEPLOY.md` |
| `feat/register-license-desktop` | 人工 | 方案 7：`apps/desktop/src/main/auth.ts`、`apps/desktop/src/preload/auth.ts`、`apps/desktop/src/renderer/src/pages/Login.tsx`、`apps/desktop/src/renderer/src/lib/mock.ts`、`README.md` 对应小节 |

### 接口约定（两边以此为准，改动需同步本文档）

- `GET /health` → `{ ok: true, requireLicenseToRegister: boolean }`
- `POST /v1/auth/register`，请求体 `{ account, password, machineId, deviceName?, code? }`；成功返回与现在相同的 `{ token, expiresIn, user }`，`user` 已包含卡密到账后的积分 / 会员状态。
- 错误统一为现有格式（`httpError` 的中文 `message`）：
  - 400「注册需要卡密」（开关开启且 `code` 为空）
  - 409「该账号已注册，请直接登录」
  - 404「卡密不存在」 / 409「卡密已被使用」 / 410「卡密已过期」
  - 429「尝试次数过多，请 15 分钟后再试」
- `/v1/license/redeem` 请求与返回不变，登录后的「兑换卡密」入口照常使用。

### 合并顺序

1. 服务端先合：开关在非生产环境默认关闭，旧桌面端（注册后再兑换）仍可用；生产环境开启后旧桌面端无法注册，需等桌面端合并发版后再部署开启。
2. 桌面端后合：新桌面端连接旧服务端时，`/health` 没有该字段，按选填处理；注册带的 `code` 会被旧服务端忽略，卡密不会到账。因此**部署顺序必须是先服务端、后桌面端发版**。
3. 两个 PR 都合并后，在 CLAUDE.md 分工表里把两行标为已合并。

## 测试

服务端集成测试（`pnpm --filter @toolbox/server test`），新增 `server/test/register-license.test.ts`，`makeApp` 通过 overrides 传 `requireLicenseToRegister`：

- 配置：`NODE_ENV=production` 且未设置时为开启；显式 `0` / `1` 生效；非生产默认关闭。
- `tx` 嵌套：外层事务内调用 `billing.credit`，外层抛错后积分与流水一并回滚。
- 开关关闭：不带卡密注册成功（回归，现有 `auth.test.ts` / `billing.test.ts` 不改即覆盖）。
- 开关关闭：带有效卡密注册，积分到账；带无效卡密注册失败且不建用户。
- 开关开启：无卡密 → 400，不建用户。
- 开关开启：卡密不存在 / 已用 / 已过期 → 404 / 409 / 410，且不建用户、不绑设备。
- 开关开启：账号已存在且带有效卡密 → 409「该账号已注册」，卡密仍未被占用。
- 开关开启：积分卡注册 → 积分到账、流水为 `redeem`；会员卡注册 → `vip_until` 正确；卡密 `redeemed_by` 为新用户 id。
- 开关开启：设备超限等后续步骤失败时，用户与卡密都回滚（可把 `maxDevices` 设为 0 触发）。
- 同一张卡密连续两次注册不同账号：第一次成功，第二次 409 且第二个账号不存在。
- 限流：同一 IP 连续 10 次无效卡密后返回 429。
- `/health` 返回 `requireLicenseToRegister`。
- `/v1/license/redeem` 抽函数后的原有用例保持通过。

桌面端目前没有测试脚本，不为此新建测试框架。验证方式：`pnpm -r --no-bail typecheck && pnpm build` 通过；浏览器预览（`lib/mock.ts`）注册页可正常打开；本地起服务端，分别在 `REQUIRE_LICENSE_TO_REGISTER=0` / `1` 下手动走一遍注册，确认只发一次注册请求、必填拦截生效、服务端错误原样展示。

## 不做的事

- 不做验证码、短信、邮件发送（这正是要避免的依赖）。
- 不做卡密批量作废接口、卡密后台页面。
- 不改已注册用户的登录流程。
- 不改卡密格式，也不做输入时自动补连字符。

## 验收

- 本地默认配置（非生产）下，注册、登录、离线体验与现在一致；带卡密注册改为一次请求完成。
- 生产环境不做任何配置时，没有有效卡密无法注册；一张卡密注册成功后，再用它注册失败。
- 任何注册失败都不会留下半成品账号，也不会白白消耗卡密。
- `pnpm -r --no-bail typecheck && pnpm build` 通过，服务端测试通过。
