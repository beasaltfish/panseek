# panseek 后续优化建议（参考 last30days / Printing Press）

日期：2026-12-24（同日已对照当前代码审查修订）

参考仓库：
- `last30days-skill`：`skills/last30days/scripts/lib/`
- `printing-press-library`：`library/media-and-entertainment/news-rss/`、`library/other/arxiv/`

原则：只借通用的正确性/基础设施实现，不把某一产品的编辑策略（来源黑名单、展示上限、模糊合并阈值）写进 panseek core；这类规则以后作为可选配置或插件。

## 总览

| ID | 建议 | 优先级 | 状态 |
|---|---|---|---|
| A | 响应体大小上限 | P1 | 已实现（核心 helper + `news_rss` / `arxiv` 接入；其余适配器待逐步替换） |
| B | 平台级 URL 规范化 | P2 | 已实现（仅用于分组 key，覆盖 YouTube / GitHub） |
| C | Run 级 fetch 去重 | P3 | 暂缓：先统计重复率，并解决凭据隔离 |
| D | CJK 分词与查询拆解 | P3 | 暂缓：arXiv 不是合适目标 |
| E | Printing Press 编辑规则做成可选扩展 | P3 | 仅保留扩展口，不默认启用 |

每条实施时都需要：
- fixture 测试（CI 不访问真实网络）；
- 新增的 core 代码不能引入 `node:*` 或完整 `cheerio`，并通过 `tests/core/boundary.test.ts` 和 `pnpm check:edge`；
- 用户可见行为变化写进 `CHANGELOG.md`。

---

## A. 响应体大小上限与读取保护（P1）

**参考**：last30days `bounded_get.py`（`_read_body_inline`、`_check_incomplete_read`、`_declared_content_length`）。

**现状**：`src/core/http.ts` 的 `fetchWithRetry` 只负责重试与 `Retry-After`。适配器直接调 `await res.text()` / `await res.json()`，对响应大小没有任何限制。

**例子**：Google News RSS 正常只有几十 KB。如果对方出错返回 500MB，panseek 会把它整个读进内存，整轮搜索都可能被拖垮。

**建议**：
- 在 `src/core/http.ts` 增加共享的 `readTextCapped(res, maxBytes)` 和 `readJsonCapped(res, maxBytes)`。
  - 原因：大多数适配器（hackernews、reddit、github、x、bluesky、devto、polymarket 等）调的是 `res.json()`，只提供 text 版本覆盖不到它们。
- 上限以流式读取时累计的字节数为准。`Content-Length` 只用来提前拒绝明显超限的响应。
  - 原因：fetch 会自动解压，`Content-Length` 是压缩后的大小，解压后的实际内容可能大好几倍，不能把它当作真实大小。
- 默认上限放在 core 常量里（如 5MB），需要更大响应的适配器可以显式覆盖。
- 超限时用 `reader.cancel()` 停止读取，状态映射为 `error`，detail 写 `response too large (> N bytes)`。
  - 原因：超限既不是超时也不是网络不可达；如果借用 `ctx.signal` 来中断，会被现有逻辑误判为 `timeout`。
- 读取中途的其他错误沿用现有映射：abort → `timeout`，其余 → `unreachable`（与 `news_rss`、`arxiv` 一致）。
- 先接入 `news_rss`、`arxiv`，再逐步替换其余适配器。

**不作为主要目标**：last30days 的"不完整读取检测"。
- 原因：Python 需要手动比对长度，但 Node/undici 在 body 中途断开时会自己抛错（如 `terminated`），现有 try/catch 已经能接住。这里主要解决的是内存上限，而不是半截内容被误解析。

**价值**：防止异常源拖垮整轮搜索，压低内存峰值。

---

## B. 平台级 URL 规范化（P2）

**参考**：last30days `fusion.py`（`candidate_key`、`youtube_video_id_from_url`、`collapse_duplicate_urls`）。

**现状**：`src/core/rank.ts` 的 `canonicalizeUrl` 只做通用处理（去 hash、排序 query、去 tracking 参数、去尾斜杠），同一内容的不同 URL 写法会被当成不同结果。

**例子**：下面三个是同一个视频，现在会在结果里出现三次：

```
https://youtu.be/abc123
https://www.youtube.com/watch?v=abc123
https://www.youtube.com/shorts/abc123
```

GitHub 同理：`github.com/Facebook/React` 和 `github.com/facebook/react?tab=readme-ov-file` 是同一个仓库。

**建议**：
- 在 core 里加一张固定的 host 规则表（纯函数），先覆盖：
  - YouTube：`youtu.be`、`shorts`、`live`、`embed` 统一为 `https://www.youtube.com/watch?v=<id>`；
  - GitHub：仓库/issue/PR 的 owner/repo 转小写（仅限 `github.com`），去掉 `?tab=` 等界面参数。
- 第一版不做"可注册钩子"。
  - 原因：注册机制会引入全局可变状态，测试和行为都更难预测；目前没有插件需要它，以后有需求再开放。
- 规范化结果只用于去重的分组 key（`groupKeyFor`），返回给用户的 `item.url` 保持原样。
  - 原因：用户点到的应该是来源给的原始链接，内部用来判断"是不是同一个"的 key 不必暴露出去。
- 注意 `web` 适配器直接用 `canonicalizeUrl(row.url)` 当 `id`。如果改的是 `canonicalizeUrl` 本身，`web` 结果的 id 会变化，需要写进 CHANGELOG；也可以另起一个只给分组用的函数来避免这个变化。

**已删除的原建议**："合并跨源重复项时补齐缺失字段、`publishedAt` 不因合并覆盖成空"。
- 原因：`mergeAndRank` 已经实现：已有条目缺 author、publishedAt、engagement 时会从后来的重复项补上，metadata 会合并，且不会用空值覆盖。这是现状，不需要再做。
- 继续保持不做模糊标题合并。

**价值**：减少同一内容跨源重复出现。

---

## C. Run 级 fetch 去重与在途请求共享（P3，暂缓）

**参考**：last30days `fetch_memo.py`（`run_scope`、`fetch_once`）。

**原设想**：同一轮搜索里，多个适配器请求同一个 URL 时只发一次，结果共享。

**暂缓原因**：
1. **还没有证据表明真有重复请求。** 原文举的"`web` 与 `reddit` 都做站点搜索"并不成立：`web` 搜的是 `AI`，`reddit` 搜的是 `site:reddit.com AI`，URL 本来就不同，去不了重。目前各适配器请求的都是自己平台的接口，彼此很少重叠。
2. **有凭据串用风险。** x、bluesky、github 等请求会带 Authorization 或 Cookie。如果缓存 key 不包含这些凭据，可能把用 A 的身份拿到的结果交给 B，等于串号。
3. **`Response` 的 body 只能读一次。** 要共享就得 `res.clone()`（内存翻倍），或者改成缓存已读出的文本/JSON，这会改变"适配器无需感知"的前提。
4. **取消逻辑复杂。** 单个适配器取消时不能中断其他适配器还在等的共享请求，需要引用计数加 `AbortSignal.any`，容易出错。

**重新启用的条件**：
- 先在 runner 的 `ctx.fetch` 包装里只统计（不缓存）同一轮内"method + 规范化 URL"的重复次数，用实际数据证明重复率值得优化；
- 带 `Authorization` / `Cookie` 等凭据的请求一律不缓存，或把凭据指纹纳入 key；
- 缓存读出的内容（文本/JSON），不共享 `Response` 对象；网络错误和 429 不缓存。

---

## D. CJK 分词与查询词拆解（P3，暂缓）

**参考**：last30days `cjk.py`（`has_cjk`、`segment`、`caption_word_spans`）。

**现状**：`arxiv` 搜不到结果时，会退一步把查询按空格拆开逐词 AND 再搜（`andFallbackClause`）。中文没有空格，`稀疏注意力` 只算一个词，不会触发这个回退。

**例子**：
- `large language model` 没结果 → 退一步搜 `all:"large" AND all:"language" AND all:"model"`；
- `稀疏注意力` 没结果 → 只有一个词，无法回退。

**暂缓原因**：
1. **arXiv 收的基本是英文论文。** 就算拆成 `稀疏 AND 注意力`，仍然搜不到东西，拆词提升不了召回。
2. **拆太碎会乱匹配。** 按单字或二元切分后再做 AND，会混进大量不相关结果。
3. **字符判断本身没问题。** `ALPHANUM_RE` 是 `/[\p{L}\p{N}]/u`，已经认得中日韩文字，问题只出在"按空格切分"这一步。

**重新启用的条件**：在中文内容源（如 `xiaohongshu`）或本地相关性过滤中遇到具体的召回失败案例时，再把查询工具抽到 core，加上轻量的 CJK 切分。
- 边界：不改写传给 Google/Bing 等本身支持自然语言的搜索引擎的原始 query。

---

## E. Printing Press 编辑规则做成可选扩展（P3）

**参考**：`news-rss/internal/source/rss/guardrails.go`（evergreen 域名过滤、syndication 去重、Jaccard ≥ 0.72 合并、单域名上限 3）、`parser.go`（`ArticleID` 稳定性）。

**结论**：这些属于新闻产品的编辑策略，不适合放进 panseek core。
- `news_rss` 已采用其通用的解析、清洗、去重逻辑，并明确不引入模糊合并和硬编码黑名单。
- 以后如果有需要，可以在 `news_rss` 外层或插件里提供 opt-in 配置（如 `newsRssRules`）：
  - 用户自定义要屏蔽的 publisher 域名；
  - 同一域名最多显示几条；
  - 高阈值的近似标题合并。

**原因**：这些规则因内容领域而异（新闻里合理的屏蔽列表放到技术搜索里可能误伤），默认启用会让结果难以解释和测试。

---

## 不建议引入

- **`news-rss-pp-cli` 等外部二进制，或 SQLite/OPML 持久化。**
  - 原因：panseek 的定位是无外部二进制依赖、无本地持久化、core 可在 Edge 运行，引入这些会破坏这个定位。（panseek 本身依赖 cheerio 等 npm 包，所以不是"零依赖"，这里指的是不依赖外部程序和本地存储。）
- **解码 Google News 跳转链接的 `batchexecute` 接口。**
  - 原因：依赖 Google 内部接口，随时可能失效，还要多发请求。当前保留跳转 URL 加 `metadata.aggregatorRedirect` 更稳。
- **把编辑黑名单或相似度阈值写死进 core。**
  - 原因：会让搜索结果随内容领域变化，难以解释和测试。
