# panseek

Search many platforms in one call. Zero LLM, no telemetry, read-only against platforms, with honest per-source statuses and dual Node + Edge-safe TypeScript library entrypoints.

## Quick start

```bash
npx panseek "NVIDIA/garak" --sources github,news_rss,arxiv,hackernews --format md --limit 5
```

Example output (truncated — per-source statuses print to stderr):

```text
# panseek: NVIDIA/garak
_Window: 2026-11-22 .. 2026-12-22_

1. **[NVIDIA/garak](https://github.com/NVIDIA/garak)** (github)
   2026-12-20 — LLM vulnerability scanner
2. **[Release v0.10.0 · NVIDIA/garak](https://github.com/NVIDIA/garak/releases/tag/v0.10.0)** (github)
   2026-12-18 — ...
...
sources: github ok (5) · news_rss ok (5) · arxiv no-results (0) · hackernews no-results (0)
```

List available sources and their readiness:

```bash
panseek sources
panseek sources --json
```

Check environment health (binaries, local services, plugins, and per-source readiness without printing secret values):

```bash
panseek doctor
```

## CLI commands

```bash
panseek "query" [--sources web,hackernews] [--days 30] [--from YYYY-MM-DD --to YYYY-MM-DD]
                [--limit 20] [--depth quick|default|deep]
                [--format table|md|json|ndjson] [--output FILE]
                [--timeout 30] [--concurrency 6] [--verbose]
panseek sources [--json]
panseek doctor [--json]
panseek setup [--sources list]
panseek auth <source>
panseek adapter new <name>
```

Notes:
- `--sources` accepts adapter aliases (for example, `hn` -> `hackernews`, `gh` -> `github`, `yt` -> `youtube`, `bsky` -> `bluesky`, `twitter` -> `x`, `tt` -> `tiktok`, `xhs` -> `xiaohongshu`).
- Default window is the last 30 days in UTC. `--days` and `--from/--to` are mutually exclusive; `--from` and `--to` must be given together.
- `--output FILE` writes the formatted report exclusively to `FILE`; in `table` and `md` modes, the status summary still prints to stderr.
- `panseek setup` and `panseek auth <source>` are opt-in interactive wizards (TTY only). In non-TTY environments they exit `0` and print env var / `.env` setup hints without prompting. Validated credentials are saved to `~/.config/panseek/.env` (mode `0600`).
- `panseek adapter new <name>` scaffolds `src/adapters/<name>/index.ts`, `tests/adapters/<name>.test.ts`, and `tests/fixtures/<name>.json`.
- Exit codes: `0` if at least one requested source ended in `ok`, `no-results`, or `partial` (also `--help`, `--version`, `sources`, `doctor`, `setup`, `auth`, and `adapter new` on success); `2` for usage/config errors; `3` if every requested source was unavailable or failed.

### Output formats

- `table` (default) — compact aligned columns (`#`, `source`, `title`, `url`) on stdout, plus `sources: ...` status summary on stderr.
- `md` — Markdown report (`# panseek: <query>`, UTC window, numbered links with dates/snippets, and cross-source `also in ...` notes) on stdout, plus `sources: ...` status summary on stderr.
- `json` — full `SearchReport` object (`query`, `window`, `results`, `sources`, `meta`).
- `ndjson` — one JSON `ResultItem` per line followed by a final `_meta` summary line (`query`, `window`, `sources`, `meta`), convenient for streaming/piping to `jq`.

## Sources

All 14 built-in v1 sources are registered: 10 Tier 0 (keyless), 1 Tier 1 (free account), and 3 Tier 2 (optional credential / cookie / local service). Unconfigured Tier 1/2 sources report `skipped-unconfigured` (never `no-results`).

### Tier 0 — Keyless

| Source | Alias | Search mechanism | Auth / dependency |
|---|---|---|---|
| `web` | — | Keyless ladder: Brave HTML (only for `site:reddit.com`) -> DuckDuckGo HTML -> Startpage HTML -> optional SearXNG JSON (or paid backend when configured) | None required (optional `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY`, `PANSEEK_SEARXNG_URL`, `PANSEEK_SEARXNG_FIRST`) |
| `hackernews` | `hn` | Algolia API (`search` + `search_by_date`) + Firebase item API for top comments | None |
| `reddit` | — | Keyless web discovery (`site:reddit.com`) + Arctic Shift archive enrichment | None |
| `github` | `gh` | `api.github.com` search repos, issues, and pull requests | Optional `GITHUB_TOKEN` for higher rate limits |
| `arxiv` | — | arXiv Atom API (`export.arxiv.org/api/query`) | None |
| `polymarket` | `pm` | Gamma API prediction markets and odds | None |
| `news_rss` | `news`, `rss` | Google News RSS (primary) + Bing News RSS failover | None |
| `devto` | `dev` | Forem public API articles and comments | None |
| `youtube` | `yt` | `yt-dlp` video search and VTT captions | `yt-dlp` binary |
| `podcasts` | `pod` | `yt-dlp` long-form podcast search and timestamped VTT highlights | `yt-dlp` binary |

### Tier 1 — Free account

| Source | Alias | Search mechanism | Auth / dependency |
|---|---|---|---|
| `bluesky` | `bsky` | AT Protocol login (`createSession`) + `searchPosts` | `BSKY_HANDLE`, `BSKY_APP_PASSWORD` (optional `BSKY_SERVICE`) |

### Tier 2 — Optional credential / local service

| Source | Alias | Search mechanism | Auth / dependency |
|---|---|---|---|
| `x` | `twitter` | Ordered backends: `X_BEARER_TOKEN` -> `XAI_API_KEY` -> cookie jar (`AUTH_TOKEN` + `CT0`, or explicit consent with `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`; macOS/Linux in v1) | Any one of the above |
| `tiktok` | `tt` | ScrapeCreators keyword search; keyless fallback via web discovery (`site:tiktok.com`) + `yt-dlp` | `SCRAPECREATORS_API_KEY`; fallback needs `yt-dlp` |
| `xiaohongshu` | `xhs` | Local xiaohongshu-mcp REST service (default `http://localhost:18060`) | Running service (optional `XIAOHONGSHU_API_BASE`) |

## Library API

panseek publishes dual ESM entrypoints (Node >= 20):

### `panseek` (Node default)

Automatically loads `~/.config/panseek/.env`, `~/.config/panseek/config.json` (including external `plugins`), and probes `PATH` / local services / browser cookies when not overridden:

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

Suitable for Cloudflare Workers, Vercel Edge, and isolated tests. Pass `env`, `fetch`, `adapters`, `configLayers`, `appConfig`, `hasBinary`, `hasService`, or `webSearch` explicitly:

```ts
import { search } from "panseek/core";

const report = await search(
  { query: "typescript", sources: ["hackernews"], days: 7 },
  { fetch: globalThis.fetch, env: {} },
);
```

Both entrypoints also re-export public types (`Adapter`, `AppConfig`, `ConfigLayer`, `Depth`, `ResultItem`, `SearchContext`, `SearchOptions`, `SearchReport`, `SearchRuntime`, `SourceState`, `SourceStatus`, `Window`, etc.), `UnknownSourceError`, `WindowError`, and `VERSION`.

## Writing a plugin

External plugins are standard ESM modules exporting a valid `Adapter` as `default` or named `adapter`. Save a plugin at `~/.config/panseek/my-plugin.mjs`:

```js
export default {
  name: "my_plugin",
  displayName: "My Plugin",
  description: "Minimal custom search source",
  tier: 0,
  requirements: {},
  async search(ctx) {
    const items = [
      {
        source: "my_plugin",
        id: "1",
        url: `https://example.com/search?q=${encodeURIComponent(ctx.query)}`,
        title: `Result for ${ctx.query}`,
        snippet: "Fetched from my custom source.",
        publishedAt: ctx.today,
      },
    ];
    return {
      items,
      status: {
        source: "my_plugin",
        state: "ok",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
```

Register it in `~/.config/panseek/config.json`:

```json
{
  "plugins": ["./my-plugin.mjs"]
}
```

Then run a search against it:

```bash
panseek "typescript" --sources my_plugin
```

Relative plugin paths (`./`, `../`) are resolved relative to `~/.config/panseek` (or `PANSEEK_CONFIG_DIR`). Plugin `name` values must match `/^[a-z][a-z0-9_]*$/`.

## Configuration

panseek keeps two distinct configuration layers under `~/.config/panseek` (override with `PANSEEK_CONFIG_DIR`):

1. **Flat env / credentials (`.env`)**: `process.env` overrides values loaded from `.env`.
   - `PANSEEK_CONFIG_DIR` — override the config directory (default `~/.config/panseek`).
   - Paid web backends (priority order when `webBackend` is omitted or `"auto"`): `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY`.
   - Keyless web search: `PANSEEK_SEARXNG_URL`, `PANSEEK_SEARXNG_FIRST` (`1` / `true` / `yes` / `on`).
   - Tier 1/2 source credentials: `BSKY_HANDLE`, `BSKY_APP_PASSWORD`, `BSKY_SERVICE`, `X_BEARER_TOKEN`, `XAI_API_KEY`, `AUTH_TOKEN`, `CT0`, `PANSEEK_BROWSER_CONSENT`, `PANSEEK_FROM_BROWSER`, `SCRAPECREATORS_API_KEY`, `XIAOHONGSHU_API_BASE`.
2. **Structured app settings (`config.json`)**: validated non-secret JSON only.
   - `defaultSources`: `string[]` — default sources (aliases supported).
   - `timeouts`: `Record<string, number>` — per-source timeout overrides in seconds (canonical names beat aliases).
   - `webBackend`: `string` — select web backend explicitly: `"auto"` (default), `"brave"`, `"exa"`, `"serper"`, `"parallel"`, `"keyless"`, or `"searxng"`.
   - `plugins`: `string[]` — ESM module specifiers or relative paths exporting a valid `Adapter` (`export default` or `export const adapter`).

Secrets matching `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$` (plus `Bearer ...` and `Cookie: ...` patterns) are automatically redacted from error messages, status details, and verbose logs.

## Development

Uses `pnpm` and Node >= 20:

```bash
pnpm install
pnpm test
pnpm test:live   # optional manual smoke check against live keyless HTTP endpoints
pnpm typecheck
pnpm lint
pnpm build
pnpm check:edge  # verify dist/core/index.js has zero node:* or full cheerio imports
```

All CI tests (`pnpm test`) are fixture-based, exclude `tests/live/**`, and make no live network calls.

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, the "add an adapter in 30 minutes" guide, architecture invariants, and the PR review checklist. Release history lives in [CHANGELOG.md](./CHANGELOG.md).

## License

MIT
