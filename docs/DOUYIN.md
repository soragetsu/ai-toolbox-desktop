# 抖音开放平台接入说明（获客模块）

> 原则：**只使用抖音开放平台（open.douyin.com）官方授权与官方 OpenAPI**。处理“用户本人授权的企业号 / 经营号”下收到的评论与私信，以及经官方「关键词视频搜索」能力获得的公开视频评论。
> 不使用任何爬虫、逆向签名、模拟登录、浏览器自动化抓取他人数据的方式，不向陌生用户主动发私信。
> 自己账号的评论 / 私信由人工确认后发送；关键词获客可由用户开启自动回复（仅公开评论回复，限频、同一用户只回一次，见第 6 节）。

文档入口：<https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/list>（移动/网站应用）。
以下字段以 2024–2026 年官方文档为准，上线前请在控制台「在线调试」核对一次（平台偶有调整）。

## 1. 需要准备 / 申请的东西

| 项目 | 说明 |
| --- | --- |
| 开发者账号 + **网站应用** | 控制台 → 创建应用 → 网站应用，审核通过后获得 `client_key` / `client_secret` |
| 授权回调域 | 应用信息 → 授权回调域，填服务端域名；`DOUYIN_REDIRECT_URI=https://<域名>/oauth/douyin/callback` |
| 能力 / Scope 申请 | 见下表，均需在控制台「能力管理」申请并审核通过 |
| Webhook 地址 | 开发配置 → Webhooks，填 `https://<域名>/webhook/douyin`，保存时平台会发 `verify_webhook` 校验 |
| 事件订阅 | 勾选 `item_comment_reply`、`im_receive_msg`、`im_send_msg`、`unauthorize`（可选 `im_enter_direct_msg`、`contract_unauthorize`） |
| 授权账号身份 | 私信能力要求授权方是**认证企业号**（或其员工号 / 品牌号）；评论回复只能回复授权用户**自己发布的视频** |

| Scope | 用途 | 对应接口 / 事件 |
| --- | --- | --- |
| `user_info` | 获取授权账号昵称头像 | `/oauth/userinfo/` |
| `item.comment` | 评论事件、回复视频评论 | 事件 `item_comment_reply`；`POST /item/comment/reply/`、`GET /item/comment/list/`、`GET /item/comment/reply/list/` |
| `im.direct_message` | 私信事件、发送私信 | 事件 `im_receive_msg` / `im_send_msg` / `im_enter_direct_msg`；`POST /im/send/msg/` |
| `video.search` | 关键词获客：按关键词搜索视频 | `GET /video/search/` |
| `video.search.comment` | 关键词获客：关键词视频的评论列表、回复评论 | `GET /video/search/comment/list/`、`POST /video/search/comment/reply/` |

`DOUYIN_SCOPES` 默认 `user_info,item.comment,im.direct_message`，可按已获批的能力删减。
使用关键词获客需在控制台申请「关键词视频管理」（企业号能力），获批后在 `DOUYIN_SCOPES` 追加 `,video.search,video.search.comment`，已绑定的账号需**重新授权**一次。

## 2. OAuth 授权（网站应用扫码授权）

| 步骤 | 接口 | 参数 | 本项目实现 |
| --- | --- | --- | --- |
| 1. 获取授权码 | `GET https://open.douyin.com/platform/oauth/connect/` | `client_key`、`response_type=code`、`scope`（逗号分隔）、`redirect_uri`、`state` | `GET /v1/douyin/oauth/url` 生成链接，`state` 为 10 分钟有效的签名令牌（绑定工具箱用户，防 CSRF）；桌面端用系统浏览器打开 |
| 2. 换 access_token | `POST /oauth/access_token/`（form） | `client_key`、`client_secret`、`code`、`grant_type=authorization_code` | `GET /oauth/douyin/callback` 校验 state → 换 token → 入库 `douyin_accounts` |
| 3. 刷新 access_token | `POST /oauth/refresh_token/`（form） | `client_key`、`grant_type=refresh_token`、`refresh_token` | 调用前 5 分钟内过期自动刷新；后台每 30 分钟刷新 1 天内过期的 token |
| 4. 续期 refresh_token | `POST /oauth/renew_refresh_token/`（form） | `client_key`、`refresh_token` | refresh_token 剩余 < 3 天时自动续期（旧 token 立即失效，最多续 5 次，之后需用户重新授权） |
| 5. 用户信息 | `POST /oauth/userinfo/`（form） | `access_token`、`open_id` | 授权成功后获取昵称 / 头像 |

有效期：`access_token` 15 天（`expires_in=1296000`），`refresh_token` 30 天。
token 只保存在服务端数据库，**不下发给桌面端**。

## 3. Webhook 事件

- 请求：`POST`，`Content-Type: application/json`，请求头 `Msg-Id`（去重用）、`X-Douyin-Signature`。
- **验签**：`X-Douyin-Signature = hex(sha1(client_secret + 原始请求体))`。服务端保留原始 body 校验，失败返回 401。
- **地址校验**：`{"event":"verify_webhook","content":{"challenge":12345}}` → 原样返回 `{"challenge":12345}`。
- **重试**：5 秒超时，最多重试 3 次，且“不保证必达、有序、不重复” → 以 `Msg-Id`（缺省用 `log_id+event` 或 body 哈希）做唯一键去重。
- `content` 可能是对象或 JSON 字符串，两种都兼容。

| 事件 | 关键字段（content） | 入库映射 |
| --- | --- | --- |
| `im_receive_msg`（授权账号收到私信） | `conversation_short_id`、`server_message_id`、`message_type`、`text`、`create_time`(ms)、`user_infos[]` | `kind=message, direction=in`；`from_user_id` 为客户、`to_user_id` 为授权账号 |
| `im_send_msg`（授权账号发出私信） | 同上 | `direction=out`，不进入线索 |
| `item_comment_reply`（授权账号视频收到评论） | `comment_id`、`comment_user_id`、`content`、`create_time`(s)、`reply_to_item_id`、`nick_name`、`avatar` | `kind=comment`；评论者为授权账号自己时记为 `out` |
| `im_enter_direct_msg` | `conversation_short_id` | `kind=enter`（仅记录） |
| `unauthorize` / `contract_unauthorize` | `scopes` | 对应账号 `status=revoked`，停止发送 |

事件按 `douyin_accounts.open_id` 归属到工具箱用户；桌面端通过 `POST /v1/douyin/events {cursor}` 增量拉取**仅属于自己账号**的客户互动。

## 4. 回复接口

| 场景 | 官方接口 | 请求 | 限制 |
| --- | --- | --- | --- |
| 回复视频评论 | `POST https://open.douyin.com/item/comment/reply/?open_id=<授权账号>`，头 `access-token` | `{ "item_id", "comment_id", "content" }` | 仅能回复授权用户自己发布的视频 |
| 回复私信 | `POST https://open.douyin.com/im/send/msg/?open_id=<授权账号>`，头 `access-token` | `{ "scene":"im_reply_msg", "to_user_id", "msg_id":server_message_id, "conversation_id":conversation_short_id, "content":{"msg_type":1,"text":{"text":"..."}} }` | 用户最后一条消息后 **24 小时内**，用户未再发消息前最多 6 条 |

本项目统一入口 `POST /v1/douyin/reply { eventId, text }`：服务端从**本人的**事件记录取出 `item_id / comment_id / conversation_id / msg_id`，客户端无法伪造参数代他人发送。

- **频率控制**：每个抖音账号每分钟最多 `DOUYIN_SEND_PER_MINUTE` 条（默认 20），超出返回 429。
- **失败重试**：网络错误、5xx、`28001005`（系统内部错误）、`28003018`（请求频率过高）按 0.5s / 1.5s / 4s 退避重试 3 次。
- **token 过期**：`2190008` 等过期错误 → 强制刷新 token 后重试一次；refresh_token 失效 → 账号标记 `expired`，提示重新授权。

常见错误码：`2190008` access_token 过期；`2190015` token 与 open_id 不匹配；`28003059` 非经营者身份；`28003081` 超过 24 小时无法回复；`28003082` 消息对象不匹配；`28003018` 频率过高；`28029004` / `28003101` 能力或用户被封禁。

## 5. 合规要点

1. 只读取、回复授权账号自己的评论与私信；不采集他人主页、粉丝列表等数据。
2. 自己账号的评论 / 私信：AI 只负责**起草**，人工确认后发送。不做批量群发、不做未经授权的主动私信。
   关键词获客的自动回复只在公开评论区回复、引导对方主动私信，受第 6 节的频控约束。
3. 用户可随时在桌面端“解绑”账号；收到 `unauthorize` 事件立即停止调用。
4. 遵守《抖音开放平台运营规范》及私信能力的频次限制；接口返回封禁类错误时停止重试。

## 6. 关键词获客（他人视频评论区）

流程：用户输入自己产品的关键词（如“扫地机器人”）→ 官方关键词视频搜索 → 拉取这些视频的评论 → 规则 + AI 意向打分 → 线索看板；
开启自动回复时，对意向分达标的评论以企业号身份**公开回复**（AI 起草，不留联系方式，引导对方私信）→ 对方私信后进入第 4 节的私信回复流程。
官方接口不支持向未主动私信过的用户发私信，本项目也不做。

| 场景 | 官方接口 | 请求 |
| --- | --- | --- |
| 搜索视频 | `GET /video/search/?open_id=&keyword=&cursor=&count=`，头 `access-token` | 返回 `data.list[]`：`sec_item_id`、`title`、`share_url`、`statistics` 等 |
| 评论列表 | `GET /video/search/comment/list/?open_id=&sec_item_id=&cursor=&count=` | 返回 `data.list[]`：`comment_id`、`comment_user_id`、`content`、`create_time`(s) |
| 回复评论 | `POST /video/search/comment/reply/?open_id=` | `{ "sec_item_id", "comment_id", "content" }` |

本项目入口（均需登录、按用户隔离）：

- `POST /v1/douyin/search/videos { keyword, openId?, cursor?, count? }`
- `POST /v1/douyin/search/comments { secItemId, openId?, keyword?, itemTitle?, itemUrl?, cursor?, count? }`：评论入库 `douyin_search_comments`（同账号按 `comment_id` 去重），返回服务端评论 ID；自己账号的评论不返回。
- `POST /v1/douyin/search/reply { id, text }`：只能按 ID 回复本人拉到的评论，视频 / 评论参数由服务端取出。

频控（服务端兜底，桌面端触发即停止本轮自动回复，剩余线索留到下一轮）：

- 同一评论只回复一次；同一抖音用户（`comment_user_id`）只回复一次，避免重复打扰。
- 与第 4 节共用每分钟 `DOUYIN_SEND_PER_MINUTE` 限额；另有每账号 24 小时 `DOUYIN_SEARCH_REPLY_PER_DAY`（默认 100）上限。
- 桌面端两次自动回复间隔 3 秒；定时巡检默认每 60 分钟（设置项 `leads.patrolMinutes`，最小 10），只在应用打开期间运行。

上线前请在控制台「在线调试」核对这三个接口的字段与是否仍对你的应用开放（该能力需单独申请，平台偶有调整）。
