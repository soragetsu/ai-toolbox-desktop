# 云端服务部署

服务端是一个无原生依赖的 Fastify 进程，数据存在单个 SQLite 文件（Node 内置 `node:sqlite`，要求 Node ≥ 22.13，镜像用 Node 24）。

## 1. 准备

- 一台有公网 IP 的 Linux 服务器（1C1G 足够起步），已安装 Docker / Docker Compose v2
- 域名解析到服务器（抖音 OAuth 回调和 Webhook **必须 HTTPS**）

```bash
git clone https://github.com/soragetsu/ai-toolbox-desktop.git && cd ai-toolbox-desktop
cp server/.env.example server/.env
# 编辑 server/.env：至少填 JWT_SECRET（openssl rand -hex 32）、ADMIN_TOKEN、DEEPSEEK_API_KEY、GRSAI_API_KEY（AI 生图 / 生视频）、DOMAIN
```

生产环境（`NODE_ENV=production`，镜像默认）**默认要求卡密注册**：注册时必须填写一张有效且未使用的卡密，否则返回 400「注册需要卡密」。卡密由管理员生成（见「4. 管理员操作」）。如需开放注册，在 `server/.env` 设置 `REQUIRE_LICENSE_TO_REGISTER=0`，启动日志会打一条警告；非生产环境默认关闭，设为 `1` 可开启。

## 2. 启动

```bash
# 附带 Caddy，自动申请 Let's Encrypt 证书，监听 80/443
docker compose -f server/docker-compose.yml --profile https up -d --build

# 已有 Nginx 等反向代理：只起服务（仅监听 127.0.0.1:8787），自行把 https://域名 反代过去
docker compose -f server/docker-compose.yml up -d --build

curl https://<域名>/health   # {"ok":true,"requireLicenseToRegister":true}
```

数据在 volume `toolbox-data`（容器内 `/data/toolbox.db`）。备份：

```bash
docker run --rm -v server_toolbox-data:/data -v $PWD:/backup alpine cp /data/toolbox.db /backup/toolbox-$(date +%F).db
```

> SQLite 为 WAL 模式，单实例部署。需要多实例时请先迁移到 PostgreSQL，并把限流器换成 Redis。

## 3. 桌面端指向

打包或运行桌面端时设置 `TOOLBOX_SERVER_URL=https://<域名>`，也可以在登录页「修改地址」或「设置 → 云端服务」中直接填写并测试连接。
未部署服务时可用离线体验模式（登录页按钮，或 `TOOLBOX_OFFLINE=1` / `--offline`），见 README「离线体验模式」。

## 4. 管理员操作（ADMIN_TOKEN）

开启卡密注册时，需先生成卡密再发给用户注册；注册时卡密直接兑换到新账号。

```bash
H='x-admin-token: <ADMIN_TOKEN>'
# 生成 100 张 500 积分卡（可选 expiresInDays）
curl -X POST https://<域名>/admin/licenses -H "$H" -H 'content-type: application/json' \
  -d '{"kind":"credits","amount":500,"count":100,"batch":"2026-10"}'
# 生成 30 天会员卡
curl -X POST https://<域名>/admin/licenses -H "$H" -H 'content-type: application/json' -d '{"kind":"vip","amount":30}'
# 查卡密批次 / 查用户 / 用户详情（含设备、流水）
curl "https://<域名>/admin/licenses?batch=2026-10" -H "$H"
curl "https://<域名>/admin/users?q=138" -H "$H"
curl https://<域名>/admin/users/1 -H "$H"
# 调积分（负数为扣减）
curl -X POST https://<域名>/admin/users/1/credits -H "$H" -H 'content-type: application/json' -d '{"delta":200,"note":"补偿"}'
# 改设备上限 / 停用 / 重置设备
curl -X POST https://<域名>/admin/users/1 -H "$H" -H 'content-type: application/json' -d '{"maxDevices":3,"resetDevices":true}'
```

作废卡密暂无接口，直接删除数据库中未兑换的卡密（已兑换的不受影响）：

```bash
docker compose -f server/docker-compose.yml exec server node -e "const{DatabaseSync}=require('node:sqlite');console.log(new DatabaseSync('/data/toolbox.db').prepare('DELETE FROM licenses WHERE batch = ? AND redeemed_by IS NULL').run(process.argv[1]))" 2026-10
# 或用 sqlite3：DELETE FROM licenses WHERE batch = '2026-10' AND redeemed_by IS NULL;
```

## 5. 接口一览

| 接口 | 鉴权 | 说明 |
| --- | --- | --- |
| `POST /v1/auth/register` `POST /v1/auth/login` | 无 | `{account(手机号/邮箱), password, machineId, deviceName}` → `{token, user}`；注册可带 `code`（卡密，开启卡密注册时必填），与注册在同一事务内兑换，无效卡密按 IP 限流 |
| `GET /health` | 无 | `{ok, requireLicenseToRegister}` |
| `GET /v1/me` | JWT | 用户信息与积分；所有登录接口响应头带 `x-credits-balance` |
| `POST /v1/license/redeem` | JWT | `{code}` 兑换积分或会员时长 |
| `GET /v1/credits/ledger` | JWT | 积分流水（`limit`、`before` 分页） |
| `GET /v1/devices` `POST /v1/devices/unbind` `POST /v1/auth/logout` | JWT | 设备管理；退出登录即解绑当前设备 |
| `POST /v1/llm/chat` | JWT | DeepSeek 中转，按 token 预扣、按实际用量多退少补 |
| `POST /v1/image/generate` `POST /v1/video/generate` | JWT | 按次计费，透传到 `IMAGE_API_URL` / `VIDEO_API_URL` |
| `/v1/douyin/*`、`/oauth/douyin/callback`、`/webhook/douyin` | 见 [DOUYIN.md](./DOUYIN.md) | 抖音获客 |
| `/admin/*` | ADMIN_TOKEN | 见上 |

## 6. 计费规则

### ⚠️ 当前状态：全局免费（试用期）

**默认不计费。** 服务端环境变量 `BILLING_MODE=free` 时：单价一律按 0 算，**不写账本**（不会留下 0 元流水），上游 Key 照常消耗。

| 动作 | 怎么做 |
| --- | --- |
| **恢复收费** | 去掉 `BILLING_MODE`（或设 `BILLING_MODE=metered`），重新部署 server；再把桌面端 设置 → 高级 →「免费模式」关掉，重启应用 |
| 只关桌面端的审批 | 设置 → 高级 →「免费模式」开关（`settings.json` 的 `billingFree`），立即生效 |
| 只改单价 | `PRICING_JSON`，见下表 |

桌面端的 `billingFree` 只管「弹不弹计费审批、失败要不要一次就停步」；真正扣不扣积分在服务端。两边都要开回来才是完整收费。

免费期间的调用**没有计费记录，事后无法补算**；要核算成本请直接看上游厂商的账单。

### 计价表

计价表默认值（`PRICING_JSON` 可覆盖）：

| SKU | 规则 |
| --- | --- |
| `llm.chat` | 每 1K tokens 1 积分，最低 1；预扣按 输入估算 + `max_tokens`（默认 1024），返回后按 `usage.total_tokens` 结算 |
| `image.generate` | 每次 10 积分 |
| `video.generate` | 每次 50 积分 |
| `web.search` | 联网搜索（DeepSeek Search，`/v1/tools/search`）每次 0 积分（单价待定）；上游失败 / 空结果退还 |
| `web.fetch` | 读网页（DeepSeek Fetch，`/v1/tools/fetch`）每次 0 积分（单价待定）；上游失败 / 空正文退还 |

流程：**先扣**（余额不足返回 402，不调用上游）→ 调用上游 → 失败**自动全额退还**；所有变动写入 `credit_ledger`（`charge` / `refund` / `redeem` / `admin` / `bonus`，退款通过 `ref_id` 关联原扣费）。

## 7. 测试

```bash
pnpm --filter @toolbox/server test   # node:test 集成测试，上游全部 mock，不访问外网
```
