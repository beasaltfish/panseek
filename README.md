# panseek

Search many platforms in one call. Zero LLM, no telemetry, read-only against platforms, with honest per-source statuses and dual Node + Edge-safe TypeScript library entrypoints.

## Quick start

```bash
npx panseek "topic"
```

List available sources and their readiness:

```bash
panseek sources
panseek sources --json
```

## CLI commands

Available in M0:

```bash
panseek "query" [--sources web,hackernews] [--days 30] [--from YYYY-MM-DD --to YYYY-MM-DD]
                [--limit 20] [--depth quick|default|deep]
                [--format table|json] [--output FILE]
                [--timeout 30] [--concurrency 6] [--verbose]
panseek sources [--json]
```

Notes:
- `--sources` accepts adapter aliases (for example, `hn` -> `hackernews`).
- Default window is the last 30 days in UTC. `--days` and `--from/--to` are mutually exclusive; `--from` and `--to` must be given together.
- `--output FILE` writes the formatted report exclusively to `FILE`; in `table` mode, the status summary still prints to stderr.
- Exit codes: `0` if at least one requested source ended in `ok`, `no-results`, or `partial` (also `--help`, `--version`, and `sources`); `2` for usage/config errors; `3` if every requested source was unavailable or failed.

Planned for upcoming milestones (v1):
- `panseek doctor` — binary, service, endpoint, and active config checks (no secret values printed)
- `panseek setup [--sources ...]` — opt-in interactive credential wizard (TTY only; writes `~/.config/panseek/.env` mode `0600`)
- `panseek auth <source>` — configure or update credentials for a single source
- `panseek adapter new <name>` — scaffold a new adapter with tests and fixture
- `--format md|ndjson` output formats

## Sources

### Available now (M0)

| Source | Alias | Tier | Search mechanism | Auth / dependency |
|---|---|---|---|---|
| `web` | — | 0 | Keyless ladder: Brave HTML (only for `site:reddit.com`) -> DuckDuckGo HTML -> Startpage HTML -> optional SearXNG JSON | None required (optional `PANSEEK_SEARXNG_URL`, `PANSEEK_SEARXNG_FIRST`) |
| `hackernews` | `hn` | 0 | Algolia API (`search` + `search_by_date`) + Firebase item API for top comments | None |

### Planned v1 sources

Tier 0 = no credential; Tier 1 = free account credential; Tier 2 = paid key / cookie / local service.

| Source | Tier | Search mechanism | Auth / dependency |
|---|---|---|---|
| `web` | 0 | Keyless ladder (above). Paid backends used first when configured: Brave -> Exa -> Serper -> Parallel | Optional keys: `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY` |
| `reddit` | 0 | Keyless: reddit.com site-search fragment + shreddit listing partials + Arctic Shift archive | Optional `SCRAPECREATORS_API_KEY` for backfill |
| `hackernews` | 0 | Algolia API (`search` + `search_by_date`) + Firebase item API for comments | None |
| `github` | 0 | `api.github.com` search repos/issues/users; item comment/release reads | Optional `GITHUB_TOKEN` (or `gh auth token`) for higher limits |
| `arxiv` | 0 | arXiv Atom API (`export.arxiv.org/api/query`) with relevance/recency filter | None |
| `polymarket` | 0 | Gamma API search + odds | None |
| `news_rss` | 0 | Google News RSS (primary) + Bing News RSS failover | None |
| `devto` | 0 | Forem public API articles/search + comments | None |
| `youtube` | 0 | `yt-dlp` search + VTT captions; optional ScrapeCreators backfill below floor | `yt-dlp` binary; optional `SCRAPECREATORS_API_KEY` |
| `podcasts` | 0 | `yt-dlp` YouTube long-duration search filters + VTT timestamped highlights | `yt-dlp` binary |
| `bluesky` | 1 | AT Protocol login (`createSession`) + `searchPosts` | `BSKY_HANDLE`, `BSKY_APP_PASSWORD` |
| `x` | 2 | Ordered backends: `X_BEARER_TOKEN` -> `XAI_API_KEY` -> cookie jar (`AUTH_TOKEN`+`CT0`, or explicit browser-cookie consent with `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`; macOS/Linux in v1) | Any one of the above |
| `tiktok` | 2 | ScrapeCreators keyword search + captions/comments; keyless fallback: web discovery (`site:tiktok.com`) + `yt-dlp` | `SCRAPECREATORS_API_KEY`; fallback needs `yt-dlp` |
| `xiaohongshu` | 2 | Local xiaohongshu-mcp REST service (default `http://localhost:18060`) | `XIAOHONGSHU_API_BASE` (optional), running service |

## Library API

panseek publishes dual ESM entrypoints (Node >= 20):

### `panseek` (Node default)

Automatically loads `~/.config/panseek/.env` and `~/.config/panseek/config.json` (when not overridden) and probes `PATH` for binaries:

```ts
import { search } from "panseek";

const report = await search({
  query: "typescript",
  sources: ["web", "hn"],
  days: 7,
  limit: 10,
});

console.log(report.results, report.sources);
```

### `panseek/core` (pure / Edge-safe, zero `node:*` imports)

Suitable for Cloudflare Workers, Vercel Edge, and isolated tests. Pass `env`, `fetch`, `adapters`, `configLayers`, `appConfig`, `hasBinary`, or `webSearch` explicitly:

```ts
import { search } from "panseek/core";

const report = await search(
  { query: "typescript", sources: ["hackernews"], days: 7 },
  { fetch: globalThis.fetch, env: {} },
);
```

Both entrypoints also re-export public types (`Adapter`, `AppConfig`, `ConfigLayer`, `Depth`, `ResultItem`, `SearchContext`, `SearchOptions`, `SearchReport`, `SearchRuntime`, `SourceState`, `SourceStatus`, `Window`, etc.), `UnknownSourceError`, `WindowError`, and `VERSION`.

## Configuration

panseek keeps two distinct configuration layers under `~/.config/panseek` (override with `PANSEEK_CONFIG_DIR`):

1. **Flat env / credentials (`.env`)**: `process.env` overrides values loaded from `.env`.
   - `PANSEEK_CONFIG_DIR` — override the config directory (default `~/.config/panseek`).
   - `PANSEEK_SEARXNG_URL` — optional SearXNG instance base URL for JSON web search.
   - `PANSEEK_SEARXNG_FIRST` — set to `1` / `true` / `yes` / `on` to query SearXNG before DuckDuckGo/Startpage.
2. **Structured app settings (`config.json`)**: validated non-secret JSON only.
   - `defaultSources`: `string[]` — default sources (aliases supported).
   - `timeouts`: `Record<string, number>` — per-source timeout overrides in seconds (canonical names beat aliases).
   - `webBackend`: `string` — reserved for selecting a web backend.
   - `plugins`: `string[]` — reserved for external adapter plugins.

Secrets matching `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$` (plus `Bearer ...` and `Cookie: ...` patterns) are automatically redacted from error messages, status details, and verbose logs.

## Development

Uses `pnpm` and Node >= 20:

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

All CI tests are fixture-based and make no live network calls.

## License

MIT
