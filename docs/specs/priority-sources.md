# 优先新增来源适配器 Spec：Instagram Reels / Threads / StockTwits / V2EX / Juejin / Bilibili

日期：2026-12-24

参考实现：`last30days-skill/skills/last30days/scripts/lib/` 下的 `instagram.py`、`shortform_oss.py`、`threads.py`、`stocktwits.py`、`v2ex.py`、`juejin.py`。

## 总则

这 6 个源是 last30days 有、panseek 目前没有，且接入成本和 panseek 定位相对匹配的候选。按接入难度和用户价值建议顺序：

1. **StockTwits**：零 key、公开 API、模板最小，先做。
2. **V2EX / Juejin / Bilibili**：零 key 公开 HTTP API，补中文开发者与视频内容，可并行做。
3. **Threads**：复用 ScrapeCreators key 或官方 Graph token；浏览器无 key 路径（Playwright）先不做进 core。
4. **Instagram Reels**：ScrapeCreators 主路径 + 复用 yt-dlp 的无 key 回退，工作量稍大。

共同约定：
- 状态词表沿用 panseek 现有 10 个状态；错误详情统一脱敏。
- 纯 HTTP 源使用 `fetchWithRetry` / `readJsonCapped`；`ResponseTooLargeError` 统一映射为 `error`（`detail` 保留错误消息），`SyntaxError` 或结构不符统一映射为 `schema-drift`。
- `src/adapters/*` 禁止 `node:*` 与完整 `cheerio`；需要 HTML 实体解码或去除高亮标签（如 B 站 `<em>`）时，统一使用 `cheerio/slim` 或纯函数。
- 所有条目必须按 `ctx.since..ctx.until`（UTC 闭区间）本地过滤；结构化来源缺失日期时丢弃（不照抄 last30days 的“无日期也保留”或“过滤为空保留全部”，以保持 panseek 的时间窗口不变量）。
- 互动数据字段（`likes`、`comments`、`views`、`reposts` 等）仅在上游明确返回数值（含 `0`）时写入；字段缺失时直接省略，不伪造为 `0`。
- 本地 `token overlap` 相关性过滤在 v1 默认暂缓（避免按空格切词误杀中文结果）；若后续实测噪音偏多，再抽到 `src/core/` 做支持 CJK bigram 的轻量纯函数。
- 每个源都有 fixture 测试，不访问真实网络；外部 CLI（`yt-dlp`）通过 `ctx.exec` mock 测试。
- 社交/内容源的评论或回复抓取只作为**可选增强**：做前 N 条（如 3 条）的 best-effort 抓取，失败不改变主要搜索结果状态，只记 log 并在 metadata 留空。

---

## 1. StockTwits（`stocktwits`）— P0

### 为什么添加

- **零 key，公开 HTTP API**，符合 panseek 零配置优先的 Tier 0 定位。
- 提供其他来源缺失的**股票/加密货币散户情绪信号**：每条消息可带 Bullish/Bearish 标签，能统计多空比例和讨论量（watchlist_count / message volume）。
- 只在金融类主题（cashtag、ticker、crypto 关键词）启用；对非金融主题直接门控跳过，不会污染普通搜索。

### Adapter 元数据

| 字段 | 值 |
|---|---|
| `name` | `stocktwits` |
| `displayName` | `StockTwits` |
| `aliases` | `["st"]` |
| `tier` | `0` |
| `runtime` | `"any"` |
| `requirements` | `{}` |

### 主题门控与 symbol 解析

- `isFinancialTopic(query)`：匹配 cashtag（`$NOW`、`$BTC.X`）或金融词（stock/ticker/earnings/crypto/bullish/bearish/bitcoin/btc 等）。未命中时不发任何网络请求，返回 `no-results`，`attempted: false`，`detail: "skipped: non-financial topic"`（沿用现有 10 状态词表，但用 `attempted: false` 区分未实际发起检索）。
  - **与现有契约测试及默认来源的关系**：`tests/adapters/contract.test.ts` 目前对所有内置适配器固定传 `query: "typescript"`，并断言失败传输/畸形响应时 `attempted: true` 且失败传输的 `state !== "no-results"`。接入 `stocktwits` 时需同步决定并落地以下之一：
    1. **推荐**：保持 `attempted: false`，同时给 `contract.test.ts` 增加按适配器覆盖查询词的映射（如 `stocktwits: "$AAPL"`）；并明确接受 Tier 0 默认查询下非金融主题会多出一条 `stocktwits: no-results (skipped: non-financial topic)` 状态（或将其排除出默认来源列表）；
    2. 若希望不改契约测试，则需把门控改为 `attempted: true`。
- `detectSymbols(query)` 按优先级返回候选 symbol（最多 2 个）：
  1. 显式 cashtag：`$AAPL` → `AAPL`，`$BTC.X` 保持；
  2. 金融门控通过后的 crypto 别名：`bitcoin → BTC.X`、`ethereum → ETH.X`、`solana → SOL.X`、`dogecoin → DOGE.X`、`cardano → ADA.X`、`ripple → XRP.X`；
  3. 通过金融门控后，调用 symbol search `GET https://api.stocktwits.com/api/2/search/symbols.json?q=<company name>` 解析普通公司名（去掉 stock/price/earnings 等噪音词，过滤 generic finance words）。
- 无 symbol 解析结果 → `no-results`，detail 说明 `no symbol resolved`。

### 请求与解析

- 主请求：`GET https://api.stocktwits.com/api/2/streams/symbol/{symbol}.json`
  - 分页用 `?max=<cursor>`，`cursor.more` 为 true 时继续；最多 5 页，重复 cursor 停止。
  - 目标条数按 depth：quick 30 / default 60 / deep 120（可用 `ctx.limit * 2` 约束，避免过度分页）。
  - 未认证限额约 200 次/小时/IP；分页间隔建议至少 0.8s 或交给 `ctx.signal` 控制，避免无脑并发。
  - Header：`Accept: application/json`、`User-Agent` 可沿用项目 UA（参考实现是浏览器风格 UA）。
  - 响应必须含 `messages` 数组；`symbol.watchlist_count` 作为 metadata。
- 字段映射：
  - `id`：`message.id`，缺失时用 `ST<n>`。
  - `url`：`https://stocktwits.com/{username}/message/{id}`。
  - `title`：`body` 首行/截断 120 字符；空则 `"$SYMBOL post"`。
  - `snippet`：`body` 截断 500 字符。
  - `author`：`{ handle: user.username }`。
  - `publishedAt`：`created_at`（ISO 8601）→ UTC ISO；缺失/无效则丢弃。
  - `engagement`：`{ likes: likes.total, raw: { reshares: reshares.reshared_count, followers: user.followers } }`。
  - `metadata`：`{ symbol, sentiment: "Bullish" | "Bearish" | null, sentimentAggregate: { bullish, bearish, untagged, pctBullish, sample }, watchlist }`。
  - 多候选 symbol 时，v1 按顺序先查第一个；仅在第一个无结果时 fallback 到第二个，不合并多个 symbol 的流或统计。

### 状态映射

- 200 且有窗口内消息 → `ok`；200 且无消息 → `no-results`；非金融主题 → `no-results`（detail 说明门控）。
- 429 → `rate-limited`；401/403 → `auth-failed`；其他非 2xx → `error`；响应缺少 `messages` 或 cursor 结构异常 → `schema-drift`；分页中途失败但已有消息 → `partial`（保留已有条目）；网络错误 → `unreachable`；abort → `timeout`。

### 测试与验收

- fixture：cashtag / crypto 别名 / 公司名搜索解析；非金融主题零请求；stream 分页与重复 cursor；body/作者/时间/engagement 映射；同一消息去重；窗口过滤；429/超时/schema-drift。
- 契约测试：同步更新 `tests/adapters/contract.test.ts`（`EXPECTED_ADAPTERS`、`EXPECTED_TIERS` 及按适配器的测试 query）。
- `sentimentAggregate` 计算与参考实现一致（只统计有标签的消息，bullish/bearish 百分比按 tagged 计算，无 tagged 时为 null）。

### 不在本期范围

- 公司名模糊纠正、多个 symbol 合并流、实时价格/K 线数据。

---

## 2. V2EX（`v2ex`）— P1

### 为什么添加

- **零 key、中文开发者社区**的代表性文本来源；补足 panseek 目前主要偏英文/西方平台的不足。
- SOV2EX 公共全文索引支持时间范围和 AND 语义，适合做中文技术主题搜索。
- 话题和回复结构化，容易映射到 `ResultItem` 和评论 metadata。

### Adapter 元数据

| 字段 | 值 |
|---|---|
| `name` | `v2ex` |
| `displayName` | `V2EX` |
| `aliases` | `["v2"]` |
| `tier` | `0` |
| `runtime` | `"any"` |
| `requirements` | `{}` |

### 请求与解析

- 搜索：`GET https://www.sov2ex.com/api/search`
  - Query：`q = clean(query)`（去掉引号并折叠空白）、`size = min(50, max(10, limit*2))`、`sort = sumup`、`operator = and`、`gte` / `lte` 为 UTC 日期起止的 epoch 秒（`lte` 为 `to_date` 当天 23:59:59 UTC）。
  - 响应：`hits[]._source`（必需 `id`）；不是对象或 `hits` 不是数组 → `schema-drift`（SOV2EX 会返回 `{message}` 表示查询被拒，视为 `error` 或 `schema-drift`，detail 带上 message）。
  - 按 `id` 去重，保留窗口内 topic。v1 不强制做本地 `token overlap` 过滤（依赖 SOV2EX `operator=and`；若实测噪音偏多再接入 core 的 CJK 友好过滤）。
- 回复增强（best-effort）：
  - 对排序后的前 `min(3, limit)` 个 topic 调用 `GET https://www.v2ex.com/api/replies/show.json?topic_id=<id>`；
  - 无投票数，按线程顺序取前 5 条；去掉以 `@handle` 开头的回复（归到末尾），排除 topic 作者的回复；
  - 写入 `metadata.topComments`，并更新 `engagement.comments`（`ResultItem.engagement` 已有该字段）；回复接口失败只 log，不影响主状态。
  - V2EX API 约 120 请求/小时/IP，限制只 enrich 前 3 条。
- 字段映射：
  - `id`：`String(topic.id)`；`url`：`https://www.v2ex.com/t/{id}`。
  - `title`：HTML decode + 折叠空白后的 `title`。
  - `snippet`：`content` 清洗后前 500 字符；空则用 title。
  - `author`：`{ handle: member }`（V2EX 字段名为 `member`）。
  - `publishedAt`：`created`（epoch 秒或 ISO）→ UTC ISO；缺失/无效丢弃。
  - `engagement`：`{ comments: replies }`，metadata 放 `node`。
  - 排序：默认按 replies 降序，或按核心 relevance；保持确定性。

### 状态映射

- 200 且有窗口内 topic → `ok`；无 topic → `no-results`。
- 429 → `rate-limited`；5xx/其他非 2xx → `error`；响应超限（`ResponseTooLargeError`）→ `error`；SOV2EX 返回 `{message}` 无 hits → 视情况 `error`（带 message）；非法 JSON/schema 不符 → `schema-drift`；网络错误 → `unreachable`；abort → `timeout`。
- 回复增强失败不改变 `ok`（最多在 metadata 留空）。

### 测试与验收

- fixture：SOV2EX hits 映射、AND 查询参数与 gte/lte 计算、HTML entity 清洗、窗口过滤、按 replies 排序、`limit` 截断、回复增强（直回复优先、`@` 回复降序、过滤作者本人）、搜索失败/429/响应超限/schema-drift。

### 不在本期范围

- V2EX 登录态、发帖/通知、节点全量抓取、自定义排序 UI。

---

## 3. Juejin 掘金（`juejin`）— P1

### 为什么添加

- **零 key、中文开发者文章平台**；与 V2EX（论坛）、Bilibili（视频）组成中文开发者内容矩阵。
- 数据含点赞、评论、收藏、浏览，可做基本 engagement 排序；文章有可读摘要，适合直接作为搜索结果。
- last30days 已验证的两个公开接口都是简单 POST JSON，无登录依赖。

### Adapter 元数据

| 字段 | 值 |
|---|---|
| `name` | `juejin` |
| `displayName` | `Juejin` |
| `aliases` | `["jj"]` |
| `tier` | `0` |
| `runtime` | `"any"` |
| `requirements` | `{}` |

### 请求与解析

- 搜索：`POST https://api.juejin.cn/search_api/v1/search?aid=2608&spider=0`
  - Header：`Content-Type: application/json`。
  - Body：`{ "key_word": clean(query), "id_type": 2, "cursor": "<cursor>", "limit": 20, "search_type": 0, "sort_type": 1, "version": 1 }`。
  - `aid=2608` 必须保留（web 客户端 app id，缺少会被拒）。
  - `sort_type=1` 偏向最近，但**页面不是严格按日期排序**：按 depth 翻页（quick 1 / default 3 / deep 5 页），每页只取窗口内行，最后本地按 engagement 混合分排序（参考权重：likes 0.40 + comments 0.30 + views 0.20 + saves 0.10，均用 `log1p`，`likes` 权重最高但 `views` 不能忽略；新文章常见 0 赞但很多浏览）。去掉 query 中的引号（Juejin 会把引号当字面量）。
  - 响应必须 `err_no === 0` 且 `data` 为数组；否则 `schema-drift`/`error`（带 `err_msg`）。
  - 第一页失败 → 返回失败状态；后续页失败但已有数据 → `partial`（保留已有数据）。
  - 按 `article_info.article_id` 去重，最后截取 `ctx.limit`。v1 不强制做本地 `token overlap` 过滤（避免按空格切词误杀中文结果）。
- 评论增强（best-effort）：
  - 对前 `min(3, limit)` 篇有评论数的文章调用 `POST https://api.juejin.cn/interact_api/v1/comment/list?aid=2608`，请求体为 `{ "client_type": 2608, "cursor": "0", "item_id": articleId, "item_type": 2, "limit": 20 }`；解析 `data[].comment_info` / `user_info`，排除 `bot_id` 非 0 的评论和文章作者本人的评论，再按 `digg_count` 降序取前 5 条，写入 `metadata.topComments`。失败只 log。
- 字段映射：
  - `id`：`String(article_info.article_id)`；`url`：`https://juejin.cn/post/{id}`。
  - `title`：`article_info.title`（HTML decode / 折叠空白）。
  - `snippet`：`article_info.brief_content` 或 content，截断 500 字符。
  - `author`：`author_user_info.user_name` → `{ displayName }`（和 handle 有值时都填）。
  - `publishedAt`：`article_info.ctime` / `publish_time`（epoch 秒或毫秒，按数值大小判断）→ UTC ISO；缺失/无效丢弃。
  - `engagement`：`{ likes: digg_count, comments: comment_count, views: view_count, raw: { saves: collect_count } }`。
  - `metadata`：`tags`（`tag_name` 数组）、`articleId`、`briefContent` 等。
- 排序：先窗口过滤 + 去重，再按 engagement mix 排序，最后 `ctx.limit`。

### 状态映射

- 200 且有窗口内文章 → `ok`；无文章 → `no-results`；`err_no != 0` → `error`（带 `err_msg`，脱敏）；429 → `rate-limited`；401/403 → `auth-failed`；响应超限（`ResponseTooLargeError`）→ `error`；非法 JSON/schema 不符 → `schema-drift`；第一页网络错误 → `unreachable`；abort → `timeout`；后续页失败但已有结果 → `partial`。

### 测试与验收

- fixture：翻页 cursor、`err_no` 错误、窗口过滤、`sort_type=1` 非日期序下本地排序、engagement 混合分、去重、limit、评论增强、第一页/后续页失败状态、429/schema-drift。
- 移除 query 引号与 `aid=2608` 必须存在有断言。

### 不在本期范围

- 登录态、收藏/关注流、专栏/用户时间线、全文内容抓取。

---

## 4. Bilibili（`bilibili`）— P1

### 为什么添加

- **零 key 公开搜索 API**，补中文视频内容和弹幕/评论信号；与 YouTube 适配器形成中英文视频互补。
- 搜索接口支持 `pubdate_begin` / `pubdate_end`，可以服务端按窗口限制，减少本地过滤压力。
- 视频有标题、简介、作者、播放/点赞/评论/收藏，映射完整。

### Adapter 元数据

| 字段 | 值 |
|---|---|
| `name` | `bilibili` |
| `displayName` | `Bilibili` |
| `aliases` | `["bili"]` |
| `tier` | `0` |
| `runtime` | `"any"` |
| `requirements` | `{}` |

### 请求与解析

- 搜索：`GET https://api.bilibili.com/x/web-interface/search/type`
  - Query：`keyword = clean(query)`、`page`（1..depth 页）、`page_size = 20`、`search_type = video`、`order = totalrank`、`pubdate_begin = <since UTC epoch 秒>`、`pubdate_end = <until 23:59:59 UTC epoch 秒>`。
  - Header：建议带 `Referer: https://www.bilibili.com/` 和浏览器风格 UA/`Accept: application/json`（无 Cookie / 云端 IP / 无 WBI 签名环境下容易触发 `-412` 风控，需结合手工 smoke 验证）。
  - depth 页数：quick 1 / default 3 / deep 5。
  - 响应：`code` 必须为 0；`data.result` 必须是数组；`data.has_more` / `data.numPages` 控制停止。`code === -412` 映射为 `rate-limited`，其他 `code != 0` → `error`/`schema-drift`（detail 带 code）。
  - 按 `bvid` 去重（必须匹配 `/^BV[a-zA-Z0-9]+$/`）；本地窗口过滤（`pubdate` 秒）。v1 不强制做本地 `token overlap` 过滤（避免按空格切词误杀中文结果）。
- 评论增强（best-effort）：
  - 前 `min(3, limit)` 个视频通过 `GET https://api.bilibili.com/x/v2/reply/main?type=1&oid=<aid>&mode=3&plat=1` 取评论，按点赞降序取前 5 条，排除 UP 主本人，写入 `metadata.topComments`；失败只 log，不影响主状态。
- 字段映射：
  - `id`：`bvid`；`url`：`https://www.bilibili.com/video/{bvid}`。
  - `title`：`title`（用 `cheerio/slim` 或纯函数去掉 `<em class="keyword">` 等高亮标签、HTML decode、折叠空白）。
  - `snippet`：`description` 清洗截断 500 字符；空则用 title。
  - `author`：`{ handle: String(mid), displayName: author }`。
  - `publishedAt`：`pubdate`（epoch 秒）→ UTC ISO；缺失/无效丢弃。
  - `engagement`：`{ likes: like, comments: reply ?? comment, views: play, raw: { favorites: favorite, danmaku: video_review } }`（字段缺失则省略，不伪造 `0`）。
  - `metadata`：`{ aid, bvid, duration, tid, authorId }`。
- 排序：默认按 engagement 混合分（参考实现：likes 0.40 + comments 0.30 + views 0.20 + favorites 0.10，log1p），再截取 `ctx.limit`。

### 状态映射

- 200 且 `code=0` 有窗口内视频 → `ok`；无视频 → `no-results`；`code === -412` 或 HTTP 429 → `rate-limited`；其他 `code != 0` → `error`（带 code，脱敏）；401/403 → `auth-failed`；响应超限（`ResponseTooLargeError`）→ `error`；schema 不符 → `schema-drift`；网络错误 → `unreachable`；abort → `timeout`；后续页失败但有结果 → `partial`。

### 测试与验收

- fixture：搜索响应 `code=0`、`code!=0`、`result` 非数组 schema-drift、`pubdate_begin/end` epoch 计算、`<em>` 高亮清理、bvid 校验、窗口过滤、engagement 排序、评论增强、去重、limit、429/partial。
- 验证 query 为空时 `no-results`，不发请求。

### 不在本期范围

- 弹幕抓取、字幕/音频转写、登录态、用户投稿列表、B 站直播。

---

## 5. Threads（`threads`）— P2

### 为什么添加

- 补足**后 Twitter 文本社交层**：Threads 有大量与 X 重合但不完全相同的创作者/品牌讨论；对产品发布、创作者圈层话题有价值。
- 可复用 `SCRAPECREATORS_API_KEY`（与 TikTok、可选 Instagram 共用），也可用官方 Graph API token，不必新增账号体系。
- 参考实现的浏览器无 key 路径依赖 Python + Playwright + Chrome，不适合放进 panseek core；因此 core 只做 HTTP 路径，浏览器路径留作插件或后续。

### Adapter 元数据

| 字段 | 值 |
|---|---|
| `name` | `threads` |
| `displayName` | `Threads` |
| `aliases` | `["th"]` |
| `tier` | `2` |
| `runtime` | `"any"` |
| `requirements` | `{ anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { env: ["THREADS_ACCESS_TOKEN"] }] }` |

### 请求与解析

- 路径 A：有 `SCRAPECREATORS_API_KEY` 时：
  - `GET https://api.scrapecreators.com/v1/threads/search?query=<core query>`，Header `x-api-key`。
  - Threads 对长查询很敏感：query 需要剥离布尔操作符/噪音，并最多取 3 个核心词（参考 `extract_core_subject(max_words=3)`）；可先缩写再重试较短的 2 词前缀（参考 query ladder），避免 "No results"。
  - 响应列表接受 `items` / `data` / `threads` / `posts` / `search_results`。
  - `date` 过滤：本地 `isInWindow`，缺日期丢弃（遵循 panseek 不变量）。
  - 排序：按 likes 降序，其次 relevance。
- 路径 B：无 SC key、有 `THREADS_ACCESS_TOKEN` 时：
  - 官方 Graph API `GET https://graph.threads.net/v1.0/keyword_search`
  - Header `Authorization: Bearer <THREADS_ACCESS_TOKEN>`（token 不进 URL/日志）。
  - Query：`q`、`search_type=RECENT` 和/或 `TOP`、`fields=id,shortcode,text,media_type,permalink,timestamp,username,is_quote_post,is_reply`、`limit=min(100, ...)`；日期可传 `since` / `until`（Unix 秒，`since` 不低于 2023-07-05，`until` 使用 `Math.min(untilNextDayEpoch, Math.floor(Date.now() / 1000))`，避免 `until=today` 时 +1 天超出当前时间）。
  - `THREADS_APP_TOKEN` 的 Trending Topics 暂不做进 v1（可后续作为 metadata/额外来源）。
- 字段映射：
  - `id`：`id` / `pk` / `code` / `shortcode`，fallback `TH<n>`。
  - `url`：`permalink` / `canonical_url`；仅接受 `https://www.threads.com/` 或 `https://www.threads.net/`；否则用 `https://www.threads.com/@{handle}/post/{code}`（SC 路径可用 `url` / `share_url`）。
  - `title`：正文首行或 `@handle`，截断 120 字符。
  - `snippet`：`text` / `caption.text` / `content`，折叠空白截断 500 字符。
  - `author`：`user.username` / `handle` 作为 handle，`full_name` / `displayName` 作为 displayName。
  - `publishedAt`：`timestamp` / `taken_at` / `create_time` / `created_at` 等 → UTC ISO；缺失/无效丢弃。
  - `engagement`：likes、replies、reposts、quotes（仅上游明确返回数值时写入；官方 API 缺失字段直接省略）。
  - `metadata`：`{ shortcode, mediaType, isQuotePost, isReply }`。
  - 合并 SC 与官方 API 两条路径时按 `code`/`pk`/`id` 去重；有计数的 SC 副本优先。

### 状态映射

- 200 且有窗口内帖子 → `ok`；无结果（含 Threads 返回 "No results"）→ `no-results`；SC/API 401/403 → `auth-failed`；429 → `rate-limited`；响应超限（`ResponseTooLargeError`）或其他非 2xx → `error`；非法 JSON/schema 不符 → `schema-drift`；两条路径中一条失败另一条有结果 → `partial`；网络错误 → `unreachable`；abort → `timeout`。

### 测试与验收

- fixture：SC 响应 `items` / `posts` 形态、query ladder 缩短、官方 API `/keyword_search` 参数与 Bearer header、URL 规范化、time/engagement 映射、日期过滤、双路径合并去重、401/429/schema-drift/partial。
- 不引入 Python/Playwright/Chrome 依赖；未配置两个 token 时 readiness 为 `skipped-unconfigured`。

### 不在本期范围

- Playwright/Chrome 无 key 浏览器路径、Trending Topics 完整实现、回复线程抓取、自动登录。

---

## 6. Instagram Reels（`instagram`）— P2

### 为什么添加

- 补足**短视频 / 创作者消费趋势**：Reels 的浏览、点赞、评论和口播字幕能提供 TikTok/YouTube 之外的另一批创作者内容；对产品、美妆、时尚、生活方式、教程类查询价值高。
- 复用现有 `SCRAPECREATORS_API_KEY`（与 TikTok 共用），并在没有 key 或额度耗尽时回退到 `ctx.webSearch` + `yt-dlp` 无 key 路径（复用 panseek 已有 `web` 和 `yt-dlp` 能力）。
- 依赖外部 key/yt-dlp 和第三方搜索回退，只作为 Tier 2 opt-in。

### Adapter 元数据

| 字段 | 值 |
|---|---|
| `name` | `instagram` |
| `displayName` | `Instagram` |
| `aliases` | `["ig", "reels"]` |
| `tier` | `2` |
| `runtime` | `"any"` |
| `requirements` | `{ anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }] }` |

### 请求与解析

- 路径 A：ScrapeCreators（有 key 且未 402）：
  - `GET https://api.scrapecreators.com/v2/instagram/reels/search?query=<clean query>`，Header `x-api-key: SCRAPECREATORS_API_KEY`。
  - query 先清洗（去引号、布尔词、取核心词）；参考实现会在多词 query 返回 HTTP 500 时改写成无空格小写 hashtag 形式重试一次；`404` 只有在 body 为 `{ "error": "not_found", "message": "No reels found for that query..." }` 时才是干净的 `no-results`，其他 404 仍算失败。
  - 响应列表接受 `reels` / `items` / `data`。
  - 参考实现会对多个扩展 query 合并去重；panseek v1 可先单 query + 一次 hashtag 重试，避免额度消耗过大。
  - `402`（额度耗尽）时降级到路径 B（若 `yt-dlp` 可用），并保留日志。
- 路径 B：无 key / 402 的关键词回退：
  - 用 `ctx.webSearch` 发现候选：query 加 `site:instagram.com/reel` / `site:instagram.com/p`，去重 URL；
  - 对候选 URL 调 `ctx.exec("yt-dlp", ["-J", "--skip-download", "--no-warnings", url], ...)`，解析 `id`, `shortcode`, `extractor`, `title`, `description`, `uploader`, `timestamp`, `view_count`, `like_count`, `comment_count`, `duration`；
  - 只保留能解析出日期且落在 `ctx.since..ctx.until` 的条目；yt-dlp 失败/超时按候选跳过，不能因为单条失败拖垮整个源；若全部候选失败且无结果，按搜索不可用返回 `error`/`unreachable`（有候选但全部超窗/过滤则 `no-results`）。
  - 不依赖 Python；不引入 last30days 的 shortcode 解码为唯一日期来源（若 yt-dlp 拿不到时间，按 panseek 不变量丢弃该条）。
- 字段映射（两条路径统一）：
  - `id`：`id` / `pk` / shortcode；`url`：`url`，否则 `https://www.instagram.com/reel/{shortcode}`。
  - `title`：caption 首行或作者名，截断 120 字符。
  - `snippet`：caption / description 文本（含 hashtag），折叠空白截断 500 字符。
  - `author`：`owner.username` / `user.username` / `uploader`。
  - `publishedAt`：`taken_at`（ISO 或 Unix 秒）/ yt-dlp `timestamp` → UTC ISO；缺失/无效丢弃。
  - `engagement`：`{ views: play_count, likes: like_count, comments: comment_count }`（字段缺失则省略，不伪造 `0`；raw 可保留）。
  - `metadata`：`{ shortcode, shortcodeUrl, hashtags, duration, source: "scrapecreators" | "yt-dlp" }`。
  - 排序：按 views 降序，其次 likes；合并后按 id/shortcode 去重，截取 `ctx.limit`。
- 字幕/口播：last30days 会对 top reels 调 ScrapeCreators transcript 接口；panseek v1 **不强制做**，可放到 v2 或作为 metadata 增强（需要额外请求预算且失败应 best-effort）。

### 状态映射

- 200 且有窗口内 Reel → `ok`；200 空/仅收到文档化的 no-reels 404 → `no-results`；SC 401/403 → `auth-failed`；SC 429 → `rate-limited`；响应超限（`ResponseTooLargeError`）或非 2xx → `error`；非法 JSON/schema → `schema-drift`；网络错误 → `unreachable`；abort → `timeout`；SC 402 且无可用 yt-dlp/回退 → `error`（detail 说明额度耗尽并保留 `HTTP 402`）。单条 yt-dlp 失败不影响整体结果。

### 测试与验收

- fixture：SC `reels`/`items` 形态、多词 500 → hashtag 重试、文档化 no-reels 404 vs 其他 404、402 降级到 keyless、kind/engagement/author/日期映射、窗口过滤、views 排序、去重、limit。
- 用 mock `ctx.exec` 测试 yt-dlp JSON 解析与 per-URL 失败隔离；未安装 yt-dlp 且无 SC key 时 readiness 按 requirements 判定。
- 不访问真实 Instagram；不引入 Python。

### 不在本期范围

- 自动登录 / Cookie / 抓取私有账号、Reels 音频转写字幕（v2 再评估）、用户主页全量抓取、按创作者列表批量抓取。
