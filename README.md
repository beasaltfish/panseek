<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg" />
  <img alt="panseek — Search 20 platforms in one call" src="./assets/banner-light.svg" width="100%" />
</picture>

<br />

**One command to search HN, Reddit, GitHub, arXiv, YouTube, Podcasts, News, Polymarket, Dev.to, Bluesky, X, TikTok & Xiaohongshu.**  
*14 sources with zero API keys · Zero LLM · Honest per-source statuses · Node & Edge TypeScript SDK*

<p>
  <a href="https://www.npmjs.com/package/panseek"><img alt="npm" src="https://img.shields.io/npm/v/panseek?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-339933?style=flat-square" />
  <img alt="14 Keyless Sources" src="https://img.shields.io/badge/keyless%20sources-14%20%2F%2020-0284C7?style=flat-square" />
  <img alt="Zero LLM & Telemetry" src="https://img.shields.io/badge/LLM%20%2F%20telemetry-zero-0F172A?style=flat-square" />
  <img alt="Edge-Safe Core" src="https://img.shields.io/badge/panseek%2Fcore-edge--safe-6366F1?style=flat-square" />
</p>

<p>
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.es.md">Español</a>
</p>

<p>
  <a href="#quick-start">Quick Start</a> ·
  <a href="#why-panseek">Why panseek?</a> ·
  <a href="#use-cases">For AI Agents &amp; SDK</a> ·
  <a href="#cli-options--output-formats">CLI Options</a> ·
  <a href="#20-built-in-sources">20 Sources</a> ·
  <a href="#write-a-plugin-in-10-lines">Plugins</a> ·
  <a href="#reference">Reference</a>
</p>

</div>

---

<div align="center">
  <img alt="panseek CLI terminal demo" src="./assets/demo.svg" width="100%" />
</div>

## Quick Start

Zero install, zero API keys required for 14 sources:

```bash
npx panseek "local llm"
```

See what is ready on your machine right now:

```bash
panseek sources   # list all 20 sources, tiers, and missing requirements
panseek doctor    # verify binaries, local services, plugins, and config (never prints secrets)
panseek setup     # opt-in interactive wizard for Tier 1/2 credentials (TTY only)
```

---

## Why panseek?

Most multi-source search tools either lock you behind 5 paid API keys, bake an opinionated LLM summarizer into the loop, or silently swallow errors into an empty `[]`. **`panseek` is the clean, honest retrieval layer underneath.**

| Capability | **panseek** | Paid Search Wrappers | LLM Research Agents |
|---|---|---|---|
| **Out-of-the-box keyless sources** | **14 / 20 free, zero keys** | 0 (keys required upfront) | Usually 1–2 paid APIs |
| **LLM in the core** | **None** — pure structured data, zero token burn | None | Coupled to specific models |
| **Failure honesty** | **10 explicit states** (`rate-limited`, `skipped-unconfigured`, `partial`…) — never fakes `no-results` | Often returns `[]` or throws | Hallucinates or hides gaps |
| **Edge & Serverless support** | **`panseek/core` has zero `node:*` imports** (Workers / Vercel Edge) | Node-only | Server/Python heavy |
| **Extensibility** | **1-file ESM plugins** + `panseek adapter new` | Closed / fork required | Prompt/tool boilerplate |

---

## Use Cases

### 1. Give Your AI Agent Fresh Cross-Platform Context

Pipe clean Markdown straight into Claude Code, Codex, Cursor, Gemini, Antigravity, OpenClaw, Hermes, RAG pipelines, or shell tools (`jq`):

```bash
# Clean Markdown with dates, snippets, and cross-source dedup ("also in ...")
panseek "react compiler" --sources github,hn,reddit,arxiv --days 14 --format md

# Streamable NDJSON (one ResultItem per line + final _meta line)
panseek "sqlite vector search" --format ndjson | jq -r 'select(.url) | "\(.source)\t\(.title)"'

# Write report exclusively to file (status summary stays on stderr)
panseek "mcp protocol" --format json --output report.json
```

### 2. Use in TypeScript — Node or Edge

`panseek` ships dual ESM entrypoints (Node `>= 20`) with full TypeScript types:

```ts
// Node default — auto-loads ~/.config/panseek/.env, config.json, plugins, PATH binaries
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
// Edge / Workers / Isolated Tests — guaranteed zero `node:*` imports
import { search } from "panseek/core";

const report = await search(
  { query: "local llm", sources: ["hackernews", "arxiv"], days: 7 },
  { fetch: globalThis.fetch, env: {} },
);
```

---

## CLI Options & Output Formats

### Search Flags

| Flag | Default | Description |
|---|---|---|
| `--sources <list>` | `defaultSources` or **all ready sources** | Comma-separated source names or aliases (e.g. `github,hn,arxiv`). When omitted and `defaultSources` is unset, runs every ready source on your machine — including `youtube` and `podcasts` if `yt-dlp` is installed. |
| `--format <format>` | `table` | Output format: `table`, `md`, `json`, or `ndjson`. |
| `--limit <n>` | `20` | Maximum results **per source** (not total across all sources). |
| `--depth <level>` | `default` | `quick` skips comment, reply, and VTT-caption enrichment and fetches fewer pages; `default` balances pagination with top-3 enrichment; `deep` fetches more pages (up to 5 on Juejin/Bilibili and larger StockTwits stream targets). |
| `--days <n>` | `30` (`arxiv`: `365`) | Look back `N` days in UTC inclusive. When no date flags are given, `arxiv` defaults to `365` days. Mutually exclusive with `--from`/`--to`. |
| `--from <YYYY-MM-DD> --to <YYYY-MM-DD>` | — | Explicit inclusive UTC date window (must be passed together; overrides `arxiv`'s 365-day default). |
| `--output <file>` | `stdout` | Write the formatted report to a file instead of `stdout` (`table`/`md` status summary still prints to `stderr`). |
| `--timeout <seconds>` | `30` (`yt`/`pod`: `120`) | Per-adapter timeout in seconds. Priority: `--timeout` > `config.json` `timeouts` > adapter default (`120s` for `youtube`/`podcasts`, `30s` for all others). Overall run budget is `120s`. |
| `--concurrency <n>` | `6` | Maximum adapters running concurrently. |
| `--verbose` | `false` | Print redacted diagnostic logs to `stderr`. |

### Output Formats

| Format | `stdout` | `stderr` | Best for |
|---|---|---|---|
| `table` | Aligned columns with CJK-aware display width & truncation | `sources: ...` status summary | Interactive terminal browsing |
| `md` | Markdown report with dates, snippets, and cross-source `also in ...` notes | `sources: ...` status summary | AI agents, prompts, and notes |
| `json` | Complete `SearchReport` object (`query`, `window`, `results`, `sources`, `meta`) | Errors / `--verbose` only | Programmatic scripts & APIs |
| `ndjson` | One `ResultItem` JSON object per line + trailing `_meta` summary line | Errors / `--verbose` only | Streaming `jq` pipelines |

> [!TIP]
> **Slow sources & performance tips**
>
> **`youtube` (`yt`)** and **`podcasts` (`pod`)** invoke `yt-dlp` to inspect up to 25 video pages (plus VTT captions in `default`/`deep`). They carry a `120s` default timeout and typically take **30–100s**, compared to **1–5s** for direct API/RSS sources (`github`, `hackernews`, `arxiv`, `news_rss`, `v2ex`, `juejin`, `bilibili`). Keyless `tiktok` (`tt`) and `instagram` (`ig`) fallbacks (web discovery + `yt-dlp` without `SCRAPECREATORS_API_KEY`) can also be slower or hit bot walls.
>
> ```bash
> # Fast tech & news search (skipping yt-dlp sources)
> panseek "local llm" --sources github,hn,arxiv,news_rss --format md
>
> # Quick scan across sources
> panseek "local llm" --depth quick --limit 5
>
> # Explicitly include YouTube & Podcasts with a tighter cap
> panseek "local llm" --sources yt,pod --limit 5 --depth quick
> ```
>
> Persist fast defaults in `~/.config/panseek/config.json`:
>
> ```json
> {
>   "defaultSources": ["github", "hn", "arxiv", "news_rss"],
>   "timeouts": { "youtube": 45, "podcasts": 45 }
> }
> ```

---

## 20 Built-in Sources

Aliases work everywhere (`hn`, `gh`, `yt`, `pod`, `pm`, `news`, `dev`, `bsky`, `twitter`, `tt`, `xhs`, `st`, `v2`, `jj`, `bili`, `th`, `ig`). Unconfigured Tier 1/2 sources always report `skipped-unconfigured` — never a fake `no-results`.

### Tier 0 — Keyless (14 sources, ready out of the box)

| Source | Alias | How it searches | Optional upgrade / dependency |
|---|---|---|---|
| `web` | — | Keyless ladder (Brave HTML for Reddit, DDG, Startpage, optional SearXNG) | `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY`, `PANSEEK_SEARXNG_URL` |
| `hackernews` | `hn` | Algolia (`search` + `search_by_date`) + Firebase top comments | None |
| `reddit` | — | Keyless web discovery (`site:reddit.com`) + Arctic Shift archive enrichment | None |
| `github` | `gh` | GitHub Search API (best-match relevance for repos, issues, PRs) | Optional `GITHUB_TOKEN` (or `gh auth token`) |
| `arxiv` | — | arXiv Atom API (`export.arxiv.org`, quoted phrase + relevance sort, per-term AND fallback, 365-day default lookback) | None |
| `polymarket` | `pm` | Gamma API prediction markets & live odds (query-token relevance filtering) | None |
| `news_rss` | `news`, `rss` | Google News RSS + Bing News RSS (concurrent merge, query-script locale for Bing, Bing redirect unwrap, honest `partial`) | None |
| `devto` | `dev` | Forem public API articles & top comments | None |
| `youtube` | `yt` | ⏱ Slow (`~30–100s`, `120s` timeout) — `yt-dlp` compact `--print` metadata projection + top-3 VTT captions | `yt-dlp` binary |
| `podcasts` | `pod` | ⏱ Slow (`~30–100s`, `120s` timeout) — `yt-dlp` compact `--print` metadata projection + top-3 timestamped VTT highlights | `yt-dlp` binary |
| `stocktwits` | `st` | Public symbol stream + symbol search (financial-topic gate, Bullish/Bearish sentiment aggregate) | None |
| `v2ex` | `v2` | SOV2EX full-text search + V2EX replies enrichment (relevance + engagement blended ranking) | None |
| `juejin` | `jj` | Juejin public search + comment APIs (relevance + engagement blended ranking) | None |
| `bilibili` | `bili` | Bilibili public video search + reply API (`pubdate` window bounds, relevance + engagement blended ranking) | None |

### Tier 1 & Tier 2 — Free Account / Optional Credentials (6 sources)

| Source | Tier | Alias | Requirements (any one path) |
|---|---|---|---|
| `bluesky` | 1 | `bsky` | `BSKY_HANDLE` + `BSKY_APP_PASSWORD` (optional `BSKY_SERVICE`) |
| `x` | 2 | `twitter` | `X_BEARER_TOKEN` → `XAI_API_KEY` → `AUTH_TOKEN`+`CT0` → explicit browser consent (`PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`, macOS/Linux) |
| `tiktok` | 2 | `tt` | `SCRAPECREATORS_API_KEY`, or keyless fallback (`site:tiktok.com` + `yt-dlp`) |
| `xiaohongshu` | 2 | `xhs` | Local `xiaohongshu-mcp` service (`http://localhost:18060`, optional `XIAOHONGSHU_API_BASE`) |
| `threads` | 2 | `th` | `SCRAPECREATORS_API_KEY` or `THREADS_ACCESS_TOKEN` (official Graph `keyword_search`) |
| `instagram` | 2 | `ig`, `reels` | `SCRAPECREATORS_API_KEY`, or keyless fallback (`site:instagram.com` + `yt-dlp`) |

---

## Write a Plugin in 10 Lines

Drop any standard ESM module in `~/.config/panseek/my-plugin.mjs`:

```js
export default {
  name: "my_plugin",
  displayName: "My Plugin",
  description: "Custom search source",
  tier: 0,
  requirements: {},
  async search(ctx) {
    const items = [{
      source: "my_plugin", id: "1",
      url: `https://example.com/?q=${encodeURIComponent(ctx.query)}`,
      title: `Hit for ${ctx.query}`, snippet: "Returned from custom plugin.", publishedAt: ctx.today,
    }];
    return { items, status: { source: "my_plugin", state: "ok", attempted: true, itemCount: 1 } };
  },
};
```

Register it in `~/.config/panseek/config.json` and query immediately:

```json
{ "plugins": ["./my-plugin.mjs"] }
```

```bash
panseek "typescript" --sources my_plugin
```

Want to contribute a built-in adapter instead? Scaffold the adapter, fixture test, and sample JSON in one command:

```bash
panseek adapter new my_source
```

---

## Reference

<details>
<summary><strong>CLI Subcommands & Exit Codes</strong></summary>

For search flags and output formats (`table`, `md`, `json`, `ndjson`), see **[CLI Options & Output Formats](#cli-options--output-formats)** above.

```bash
panseek "query" [flags...]
panseek search "query" [flags...]   # explicit form (safe for reserved words like "mcp", "doctor")
panseek mcp                         # start local stdio MCP server (2026-07-28 + 2025-11-25 legacy)
panseek sources [--json]
panseek doctor [--json]
panseek setup [--sources list]
panseek auth <source>
panseek adapter new <name>
```

- **Local MCP Server (`panseek mcp`)**:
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
  Exposes `panseek_search` (read-only multi-source search with `md`/`json` output, default `limit: 10`) and `panseek_sources` (registered sources, descriptions, aliases, and readiness). Hot-reloads `~/.config/panseek/.env` and `config.json` per call.

- **Exit codes**:
  - `0` — at least one requested source ended in `ok`, `no-results`, or `partial` (also `--help`, `--version`, `sources`, `doctor`, `setup`, `auth`, `adapter new`).
  - `2` — usage error, unknown source, invalid flag, or malformed `config.json` / plugin.
  - `3` — every requested source was unavailable or failed (or zero ready sources).

</details>

<details>
<summary><strong>Honest Per-Source Status Vocabulary (10 States)</strong></summary>

Only `no-results` means a clean zero-match response. Everything else tells you and your agent *why* results may be missing:

| Status | Meaning |
|---|---|
| `ok` | Request succeeded and returned ≥ 1 in-window item |
| `no-results` | Request succeeded cleanly with 0 matching items |
| `partial` | Some items returned, but enrichment or a fallback rung degraded |
| `rate-limited` | Upstream HTTP 429 or bot/CAPTCHA wall (never bypassed) |
| `auth-failed` | Missing/invalid token, session, or HTTP 401/403 |
| `unreachable` | Network error, DNS/TLS failure, or HTTP 5xx |
| `timeout` | Per-source timeout or overall run budget expired |
| `schema-drift` | Upstream JSON/HTML/XML shape changed unexpectedly |
| `skipped-unconfigured` | Required env var, binary, or local service not configured |
| `error` | Other unexpected upstream or configuration error |

</details>

<details>
<summary><strong>Configuration Layers (<code>.env</code> vs <code>config.json</code>) & Paid Web Backends</strong></summary>

`panseek` keeps secrets and structured settings strictly separate under `~/.config/panseek` (override via `PANSEEK_CONFIG_DIR`):

1. **Flat env & credentials (`.env`, mode `0600`)** — `process.env` overrides `.env`:
   - `PANSEEK_CONFIG_DIR` — override config directory.
   - Paid web backends (auto priority: Brave → Exa → Serper → Parallel): `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY`.
   - Self-hosted web search: `PANSEEK_SEARXNG_URL`, `PANSEEK_SEARXNG_FIRST` (`1` / `true` / `yes` / `on`).
   - Optional Tier 0/1/2 credentials: `GITHUB_TOKEN`, `BSKY_HANDLE`, `BSKY_APP_PASSWORD`, `BSKY_SERVICE`, `X_BEARER_TOKEN`, `XAI_API_KEY`, `AUTH_TOKEN`, `CT0`, `PANSEEK_BROWSER_CONSENT`, `PANSEEK_FROM_BROWSER`, `SCRAPECREATORS_API_KEY`, `XIAOHONGSHU_API_BASE`.
2. **Structured app settings (`config.json`, non-secret JSON only)**:
   - `defaultSources`: `string[]` — default sources (aliases supported).
   - `timeouts`: `Record<string, number>` — per-source timeout overrides in seconds.
   - `webBackend`: `"auto" | "brave" | "exa" | "serper" | "parallel" | "keyless" | "searxng"`.
   - `plugins`: `string[]` — ESM module specifiers or paths relative to `~/.config/panseek`.

</details>

<details>
<summary><strong>Security, Privacy & Anti-Bot Commitments</strong></summary>

- **Read-only & zero telemetry**: `panseek` never posts, likes, follows, or phones home.
- **Automatic secret redaction**: Values matching `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$` (plus `Bearer ...` and `Cookie: ...` headers) are automatically redacted from error details, status summaries, `doctor`, and verbose logs.
- **Atomic `0600` credential writes**: `panseek setup` and `panseek auth` are strictly opt-in (TTY only; non-TTY prints env var hints and exits `0`) and write `.env` atomically with `0600` permissions.
- **Explicit browser-cookie consent**: X browser cookies are never read by default. They require explicit `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`, are read in memory only, and are never written to disk or logs.
- **No CAPTCHA / PoW bypassing**: Bot walls are detected and reported honestly as `rate-limited`.

</details>

---

## Development & Contributing

Requires **Node `>= 20`** and **`pnpm`**:

```bash
pnpm install
pnpm test        # 400+ offline fixture & contract tests (zero live network)
pnpm test:live   # optional manual smoke tests against live keyless endpoints
pnpm typecheck   # strict tsc --noEmit
pnpm lint        # biome check .
pnpm build       # tsup -> dist/
pnpm check:edge  # verify dist/core has zero node:* or full cheerio imports
```

Contributions are welcome! See **[CONTRIBUTING.md](./CONTRIBUTING.md)** for the 30-minute adapter walkthrough and PR checklist, and **[CHANGELOG.md](./CHANGELOG.md)** for release history.

## License

[MIT](./LICENSE)
