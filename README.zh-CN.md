<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg" />
  <img alt="panseek — 一条命令搜遍 20 个平台" src="./assets/banner-light.svg" width="100%" />
</picture>

<br />

**一条命令并发搜遍 HN、Reddit、GitHub、arXiv、YouTube、播客、新闻、Polymarket、Dev.to、Bluesky、X、TikTok 与小红书。**  
*14 个数据源零 API Key 开箱即用 · 零 LLM · 诚实分源状态 · Node 与 Edge 双入口 TypeScript SDK*

<p>
  <a href="https://www.npmjs.com/package/panseek"><img alt="npm" src="https://img.shields.io/npm/v/panseek?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-339933?style=flat-square" />
  <img alt="14 个免 Key 源" src="https://img.shields.io/badge/免%20Key%20数据源-14%20%2F%2020-0284C7?style=flat-square" />
  <img alt="零 LLM 与零遥测" src="https://img.shields.io/badge/LLM%20%2F%20遥测-零-0F172A?style=flat-square" />
  <img alt="Edge-Safe Core" src="https://img.shields.io/badge/panseek%2Fcore-Edge%20可用-6366F1?style=flat-square" />
</p>

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.es.md">Español</a>
</p>

<p>
  <a href="#快速开始">快速开始</a> ·
  <a href="#为什么选择-panseek">为什么选 panseek</a> ·
  <a href="#高频使用场景">AI Agent 与 SDK</a> ·
  <a href="#cli-选项与输出格式">CLI 选项</a> ·
  <a href="#20-个内置数据源">20 个数据源</a> ·
  <a href="#10-行代码写一个插件">插件扩展</a> ·
  <a href="#完整参考手册">完整参考</a>
</p>

</div>

---

<div align="center">
  <img alt="panseek CLI 终端演示" src="./assets/demo.svg" width="100%" />
</div>

## 快速开始

无需安装、无需配置任何 API Key，直接体验 14 个免密钥数据源：

```bash
npx panseek "local llm"
```

查看当前机器上哪些源已就绪、一键体检环境或配置可选凭据：

```bash
panseek sources   # 列出全部 20 个源的分级与缺失依赖
panseek doctor    # 检查二进制工具、本地服务、插件与配置状态（绝不打印密钥值）
panseek setup     # 可选交互式配置向导（仅 TTY 生效，写入 0600 权限 .env）
```

---

## 为什么选择 panseek？

市面上的多源搜索工具，要么一上来就要你注册四五个付费 API Key，要么强行在里面塞进大模型替你总结，要么上游挂了只悄悄返回一个空的 `[]`。**`panseek` 只做好一件事：做最干净、最诚实的多平台检索底座。**

| 能力维度 | **panseek** | 传统付费搜索 API 封装 | 内置 LLM 的研究 Agent |
|---|---|---|---|
| **免 Key 开箱可用** | **14 / 20 个源零 Key 直接跑** | 0（必须先填一堆 Key） | 通常依赖 1–2 个付费 API |
| **是否内置 LLM** | **零 LLM** — 纯结构化管道，不抢控制权、不烧 Token | 无 | 与特定模型强绑定 |
| **失败透明度** | **10 种诚实状态**（`rate-limited`、`skipped-unconfigured`、`partial`…），绝不拿假 `no-results` 骗人 | 经常静默返回空数组或直接报错中断 | 容易掩盖信息缺口甚至产生幻觉 |
| **Edge / Serverless 兼容** | **`panseek/core` 零 `node:*` 导入**（支持 Workers / Vercel Edge） | 仅限 Node | 服务端 / Python 较重 |
| **扩展成本** | **单文件 ESM 插件** + `panseek adapter new` 脚手架 | 封闭或需要 Fork 改核心 | 样板代码繁琐 |

---

## 高频使用场景

### 1. 给你的 AI Agent 或 Shell 管道当“眼睛”

直接输出干净的 Markdown 或流式 NDJSON，无缝接入 Claude Code、Codex、Cursor、Gemini、Antigravity、OpenClaw、Hermes、RAG 管道或 `jq`：

```bash
# 输出带发布时间、摘要和跨源去重标记（also in ...）的 Markdown
panseek "react compiler" --sources github,hn,reddit,arxiv --days 14 --format md

# 流式 NDJSON（每行一条 ResultItem，末尾附带 _meta 汇总行）
panseek "sqlite vector search" --format ndjson | jq -r 'select(.url) | "\(.source)\t\(.title)"'

# 仅将结构化报告写入文件（状态汇总照常输出到 stderr）
panseek "mcp protocol" --format json --output report.json
```

### 2. 作为 TypeScript 库集成（Node / Edge 双入口）

发布双 ESM 入口（要求 Node `>= 20`），附带完整 TypeScript 类型定义：

```ts
// Node 默认入口 — 自动加载 ~/.config/panseek/.env、config.json、外部插件与 PATH 工具探测
import { search } from "panseek";

const report = await search({
  query: "local llm",
  sources: ["github", "hn", "reddit", "arxiv"],
  days: 7,
  limit: 10,
});

console.log(report.results, report.sources);
```

```ts
// 纯净 / Edge 入口 — 自动化测试强守卫零 `node:*` 导入，可用于 Cloudflare Workers / Vercel Edge
import { search } from "panseek/core";

const report = await search(
  { query: "local llm", sources: ["hackernews", "arxiv"], days: 7 },
  { fetch: globalThis.fetch, env: {} },
);
```

---

## CLI 选项与输出格式

### 搜索参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--sources <list>` | `defaultSources` 或 **所有就绪源** | 逗号分隔的源名或别名（如 `github,hn,arxiv`）。未指定且未配置 `defaultSources` 时，会自动运行本机所有就绪源——若安装了 `yt-dlp`，也会包含 `youtube` 和 `podcasts`。 |
| `--format <format>` | `table` | 输出格式：`table`、`md`、`json` 或 `ndjson`。 |
| `--limit <n>` | `20` | **每个源**的最大返回条数（非总条数）。 |
| `--depth <level>` | `default` | `quick` 跳过评论、回复与 VTT 字幕补全并减少翻页；`default` 平衡翻页与 Top-3 补全；`deep` 抓取更多页（掘金/B 站最多 5 页，StockTwits 更大流目标）。 |
| `--days <n>` | `30`（`arxiv`: `365`） | UTC 闭区间回溯天数。未指定日期参数时，`arxiv` 默认回溯 `365` 天。与 `--from`/`--to` 互斥。 |
| `--from <YYYY-MM-DD> --to <YYYY-MM-DD>` | — | 显式 UTC 日期窗口（必须成对传入；覆盖 `arxiv` 的 365 天默认值）。 |
| `--output <file>` | `stdout` | 将格式化报告写入文件而非 `stdout`（`table`/`md` 的状态汇总仍打印到 `stderr`）。 |
| `--timeout <seconds>` | `30`（`yt`/`pod`: `120`） | 单适配器超时秒数。优先级：`--timeout` > `config.json` `timeouts` > 适配器默认（`youtube`/`podcasts` 为 `120s`，其余为 `30s`）。全局总预算为 `120s`。 |
| `--concurrency <n>` | `6` | 最大并发运行的适配器数量。 |
| `--verbose` | `false` | 向 `stderr` 输出脱敏诊断日志。 |

### 输出格式对比

| 格式 | `stdout` 内容 | `stderr` 行为 | 适用场景 |
|---|---|---|---|
| `table` | 支持 CJK 显示宽度对齐与截断的表格 | 输出 `sources: ...` 状态汇总 | 终端交互浏览 |
| `md` | 含日期、摘要与跨源 `also in ...` 提示的 Markdown 报告 | 输出 `sources: ...` 状态汇总 | AI Agent、Prompt 与笔记 |
| `json` | 完整的 `SearchReport` 对象（`query`、`window`、`results`、`sources`、`meta`） | 仅报错 / `--verbose` | 程序脚本与 API 集成 |
| `ndjson` | 每行一条 `ResultItem` JSON，末尾附带 `_meta` 汇总行 | 仅报错 / `--verbose` | 流式 `jq` 管道处理 |

> [!TIP]
> **慢源与性能建议**
>
> **`youtube` (`yt`)** 和 **`podcasts` (`pod`)** 会调用 `yt-dlp` 检查最多 25 个视频页面（`default`/`deep` 模式下还会拉取 VTT 字幕），默认超时为 `120s`，典型耗时约 **30–100s**；而直接走 API/RSS 的源（`github`、`hackernews`、`arxiv`、`news_rss`、`v2ex`、`juejin`、`bilibili`）通常只需 **1–5s**。此外，无 `SCRAPECREATORS_API_KEY` 时的 `tiktok` (`tt`) 与 `instagram` (`ig`) 免 Key 回退（网页发现 + `yt-dlp`）也可能较慢或触发反爬。
>
> ```bash
> # 快速技术与新闻检索（跳过 yt-dlp 源）
> panseek "local llm" --sources github,hn,arxiv,news_rss --format md
>
> # 快速扫描多个源
> panseek "local llm" --depth quick --limit 5
>
> # 显式查询 YouTube 与播客并限制数量
> panseek "local llm" --sources yt,pod --limit 5 --depth quick
> ```
>
> 在 `~/.config/panseek/config.json` 中持久化快速默认配置：
>
> ```json
> {
>   "defaultSources": ["github", "hn", "arxiv", "news_rss"],
>   "timeouts": { "youtube": 45, "podcasts": 45 }
> }
> ```

---

## 20 个内置数据源

CLI 和库均支持短别名（`hn`、`gh`、`yt`、`pod`、`pm`、`news`、`dev`、`bsky`、`twitter`、`tt`、`xhs`、`st`、`v2`、`jj`、`bili`、`th`、`ig`）。未配置的 Tier 1 / Tier 2 源永远诚实返回 `skipped-unconfigured`，绝不伪装成 `no-results`。

### Tier 0 — 免密钥（14 个源，开箱即用）

| 数据源 | 别名 | 检索机制 | 可选增强 / 依赖 |
|---|---|---|---|
| `web` | — | 免 Key 阶梯（Reddit 走 Brave HTML，其余走 DDG → Startpage → 可选 SearXNG） | `BRAVE_API_KEY`、`EXA_API_KEY`、`SERPER_API_KEY`、`PARALLEL_API_KEY`、`PANSEEK_SEARXNG_URL` |
| `hackernews` | `hn` | Algolia（`search` + `search_by_date`）+ Firebase 热门评论 | 无 |
| `reddit` | — | 免 Key 网页发现（`site:reddit.com`）+ Arctic Shift 存档补全 | 无 |
| `github` | `gh` | GitHub Search API（仓库、Issues、PRs，默认最佳匹配相关性排序） | 可选 `GITHUB_TOKEN`（或 `gh auth token`）提额 |
| `arxiv` | — | arXiv Atom API（`export.arxiv.org`，短语精确检索 + 相关性排序、分词 AND 回退，默认回溯 365 天） | 无 |
| `polymarket` | `pm` | Gamma API 预测市场与实时赔率（含查询词相关性过滤） | 无 |
| `news_rss` | `news`, `rss` | Google News RSS + Bing News RSS（并发合并、Bing 按查询语种设区域、跳转链接还原、单源失败如实报 `partial`） | 无 |
| `devto` | `dev` | Forem 公开文章与热门评论 API | 无 |
| `youtube` | `yt` | ⏱ 较慢（约 `30–100s`，默认超时 `120s`）— `yt-dlp` 精简 `--print` 元数据投影 + Top-3 VTT 字幕提取 | 本机 `yt-dlp` |
| `podcasts` | `pod` | ⏱ 较慢（约 `30–100s`，默认超时 `120s`）— `yt-dlp` 精简 `--print` 元数据投影 + Top-3 带时间戳 VTT 摘要 | 本机 `yt-dlp` |
| `stocktwits` | `st` | 公开 symbol 流与 symbol 搜索（金融主题门控、Bullish/Bearish 情绪汇总） | 无 |
| `v2ex` | `v2` | SOV2EX 全文搜索 + V2EX 回复补全（相关性与互动混合排序） | 无 |
| `juejin` | `jj` | 掘金公开搜索与评论 API（相关性与互动混合排序） | 无 |
| `bilibili` | `bili` | B 站公开视频搜索与评论 API（`pubdate` 窗口限制，相关性与互动混合排序） | 无 |

### Tier 1 & Tier 2 — 免费账号 / 可选凭据 / 本地服务（6 个源）

| 数据源 | 分级 | 别名 | 所需条件（满足任一即可） |
|---|---|---|---|
| `bluesky` | Tier 1 | `bsky` | `BSKY_HANDLE` + `BSKY_APP_PASSWORD`（可选 `BSKY_SERVICE`） |
| `x` | Tier 2 | `twitter` | 按优先级：`X_BEARER_TOKEN` → `XAI_API_KEY` → `AUTH_TOKEN`+`CT0` → 显式授权读取浏览器 Cookie（`PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`，macOS/Linux） |
| `tiktok` | Tier 2 | `tt` | `SCRAPECREATORS_API_KEY`，或免 Key 回退（`site:tiktok.com` + `yt-dlp`） |
| `xiaohongshu` | Tier 2 | `xhs` | 本地运行的 `xiaohongshu-mcp` 服务（默认 `http://localhost:18060`，可选 `XIAOHONGSHU_API_BASE`） |
| `threads` | Tier 2 | `th` | `SCRAPECREATORS_API_KEY` 或 `THREADS_ACCESS_TOKEN`（官方 Graph `keyword_search`） |
| `instagram` | Tier 2 | `ig`, `reels` | `SCRAPECREATORS_API_KEY`，或无 Key 回退（`site:instagram.com` + `yt-dlp`） |

---

## 10 行代码写一个插件

在 `~/.config/panseek/my-plugin.mjs` 中放一个标准 ESM 模块：

```js
export default {
  name: "my_plugin",
  displayName: "My Plugin",
  description: "自定义数据源",
  tier: 0,
  requirements: {},
  async search(ctx) {
    const items = [{
      source: "my_plugin", id: "1",
      url: `https://example.com/?q=${encodeURIComponent(ctx.query)}`,
      title: `关于 ${ctx.query} 的结果`, snippet: "来自自定义插件。", publishedAt: ctx.today,
    }];
    return { items, status: { source: "my_plugin", state: "ok", attempted: true, itemCount: 1 } };
  },
};
```

在 `~/.config/panseek/config.json` 中注册即可立即使用：

```json
{ "plugins": ["./my-plugin.mjs"] }
```

```bash
panseek "typescript" --sources my_plugin
```

如果想给仓库贡献新的内置数据源，一条命令即可生成适配器、测试与离线 fixture 模板：

```bash
panseek adapter new my_source
```

---

## 完整参考手册

<details>
<summary><strong>CLI 子命令与退出码</strong></summary>

搜索参数与输出格式（`table`、`md`、`json`、`ndjson`）请见上方的 **[CLI 选项与输出格式](#cli-选项与输出格式)**。

```bash
panseek "query" [flags...]
panseek search "query" [flags...]   # 显式子命令（可无歧义搜索 mcp、doctor 等保留词）
panseek mcp                         # 启动本地 stdio MCP Server（兼容 2026-07-28 与 2025-11-25 旧代握手）
panseek sources [--json]
panseek doctor [--json]
panseek setup [--sources list]
panseek auth <source>
panseek adapter new <name>
```

- **本地 MCP Server（`panseek mcp`）**：
  ```json
  {
    "mcpServers": {
      "panseek": {
        "command": "npx",
        "args": ["-y", "panseek", "mcp"]
      }
    }
  }
  ```
  暴露 `panseek_search`（只读多源搜索，支持 `md`/`json`，默认 `limit: 10`）与 `panseek_sources`（列出数据源、用途说明、别名与就绪状态）。每次调用轻量重读 `~/.config/panseek/.env` 与 `config.json`。

- **退出码**：
  - `0` — 至少有一个请求的源以 `ok`、`no-results` 或 `partial` 结束（`--help`、`--version`、`sources`、`doctor`、`setup`、`auth`、`adapter new` 成功时也为 `0`）。
  - `2` — 用法错误、未知源名、非法参数或损坏的 `config.json` / 插件。
  - `3` — 所有请求的源均不可用或失败（或无任何就绪源）。

</details>

<details>
<summary><strong>诚实状态词表（10 种精确状态）</strong></summary>

只有 `no-results` 代表“干净零命中”；其他非 `ok` 状态都会明确告诉用户和 Agent 为什么缺失数据：

| 状态 | 含义 |
|---|---|
| `ok` | 查询成功且返回 ≥ 1 条窗口内结果 |
| `no-results` | 查询正常完成，确实 0 命中 |
| `partial` | 返回了部分结果，但补全步骤或部分搜索阶梯降级 |
| `rate-limited` | 上游 HTTP 429 或反爬/验证码拦截（绝不绕过） |
| `auth-failed` | 令牌/会话无效或 HTTP 401/403 |
| `unreachable` | 网络错误、DNS/TLS 异常或 HTTP 5xx |
| `timeout` | 触发单源超时或全局预算超时 |
| `schema-drift` | 上游 JSON/HTML/XML 结构发生变化 |
| `skipped-unconfigured` | 缺少必需的环境变量、二进制或本地服务 |
| `error` | 其他上游或配置异常 |

</details>

<details>
<summary><strong>双层配置（<code>.env</code> 与 <code>config.json</code>）与付费 Web 后端</strong></summary>

`panseek` 将密钥与结构化配置严格分离，默认存放于 `~/.config/panseek`（可通过 `PANSEEK_CONFIG_DIR` 覆盖）：

1. **环境变量与密钥层（`.env`，权限 `0600`）** — `process.env` 优先级高于 `.env`：
   - `PANSEEK_CONFIG_DIR` — 自定义配置目录。
   - 付费 Web 后端（`auto` 模式下按 Brave → Exa → Serper → Parallel 优先级自动选用）：`BRAVE_API_KEY`、`EXA_API_KEY`、`SERPER_API_KEY`、`PARALLEL_API_KEY`。
   - 自建搜索：`PANSEEK_SEARXNG_URL`、`PANSEEK_SEARXNG_FIRST`（`1` / `true` / `yes` / `on`）。
   - 可选凭据：`GITHUB_TOKEN`、`BSKY_HANDLE`、`BSKY_APP_PASSWORD`、`BSKY_SERVICE`、`X_BEARER_TOKEN`、`XAI_API_KEY`、`AUTH_TOKEN`、`CT0`、`PANSEEK_BROWSER_CONSENT`、`PANSEEK_FROM_BROWSER`、`SCRAPECREATORS_API_KEY`、`XIAOHONGSHU_API_BASE`。
2. **结构化应用配置（`config.json`，严禁放密钥）**：
   - `defaultSources`: `string[]` — 默认查询源（支持别名）。
   - `timeouts`: `Record<string, number>` — 分源超时秒数覆盖。
   - `webBackend`: `"auto" | "brave" | "exa" | "serper" | "parallel" | "keyless" | "searxng"`。
   - `plugins`: `string[]` — ESM 包名或相对于 `~/.config/panseek` 的本地路径。

</details>

<details>
<summary><strong>安全、隐私与反爬原则</strong></summary>

- **严格只读、零遥测**：不发帖、不点赞、不回传任何统计数据。
- **自动密钥脱敏**：匹配 `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$` 以及 `Bearer ...` / `Cookie: ...` 的内容会自动经 `redact()` 脱敏，不出现在报错、状态详情、`doctor` 或 `--verbose` 日志中。
- **原子 `0600` 写入**：`panseek setup` / `auth` 绝不自动弹出（非 TTY 仅打印环境变量指引并退出 `0`），写入 `.env` 时使用临时文件原子替换并强制 `0600` 权限。
- **浏览器 Cookie 显式授权**：X 的浏览器 Cookie 默认绝不读取；必须同时设置 `PANSEEK_BROWSER_CONSENT=true` 与 `PANSEEK_FROM_BROWSER=<browser>`，且仅在内存中读取，绝不落盘或打印。
- **绝不绕过验证码**：遇到 CAPTCHA / PoW 验证墙时停止并诚实报告 `rate-limited`。

</details>

---

## 本地开发与参与贡献

环境要求：**Node `>= 20`**、**`pnpm`**（不使用 Bun）：

```bash
pnpm install
pnpm test        # 400+ 离线 fixture 与契约测试（零外网请求）
pnpm test:live   # 可选手动线上烟雾测试
pnpm typecheck   # 严格模式 tsc --noEmit
pnpm lint        # biome check .
pnpm build       # tsup 构建至 dist/
pnpm check:edge  # 校验 dist/core 零 node:* 与零全量 cheerio 导入
```

欢迎提交 PR！新增适配器 30 分钟上手指南与审查清单请见 **[CONTRIBUTING.md](./CONTRIBUTING.md)**，版本变更记录见 **[CHANGELOG.md](./CHANGELOG.md)**。

## 开源协议

[MIT](./LICENSE)
