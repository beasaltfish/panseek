# panseek — design

Date: 2026-12-21
Status: approved

## Summary

panseek is an open-source TypeScript library and CLI that searches many platforms in one call and returns normalized, machine-readable results. It is inspired by last30days (MIT) but has **no LLM in the core**: it is a search aggregator, not a report synthesizer. v1 targets individuals and developers (open source first); a hosted API or product can come later as a thin layer on top.

## Why / intent

- One command / one library call answers "what are people saying about X across the internet?" without integrating ten APIs by hand.
- Free sources work out of the box; credential-gated sources are explicit opt-in adapters (BYOK / cookie / local service), never silently faked.
- Adding a source is cheap for contributors: one adapter directory, discovered by a registry.

## Goals (v1)

- `npx panseek "topic"` returns merged results from every configured and ready source, with honest per-source status.
- Pluggable adapter interface + registry (no central if-chain to edit when adding a source).
- Unified `ResultItem` schema; per-source raw metadata preserved.
- CLI + library API; JSON / NDJSON / table / Markdown output.
- All agreed v1 sources implemented: web, reddit, x, youtube, tiktok, xiaohongshu, github, arxiv, hackernews, bluesky, polymarket, news_rss, devto, podcasts, stocktwits, v2ex, juejin, bilibili, threads, instagram.
- English docs, contribution guide, `panseek adapter new <name>` scaffolding.

## Non-goals (v1)

- LLM synthesis / research reports.
- Hosted API, SaaS, web UI.
- Posting, liking, or any write to platforms (read-only).
- Browser extension or desktop app.

## Anti-goals

- A source that is unconfigured or errored must never look like "nothing found": statuses are part of the output.
- Basic use must not require any API key; needing credentials for the free tier is a failure.
- Secrets, tokens and cookies are never printed, logged, or written to outputs.
- No hard-coded dispatch chain: adding a source must not mean editing core.

## Constraints & decisions

- **Language/stack:** TypeScript, Node.js >= 20 (native `fetch`, `AbortSignal`), ESM, strict tsconfig. Chosen by owner. TypeScript was picked over Python for `npx` distribution, type-safe adapter contracts, and later web/API reuse. Cost accepted: the last30days Python logic is ported, not copied.
- **Name:** panseek. `panseek` is free on npm, GitHub is clear of notable projects, `panseek.dev` and `panseek.io` are unregistered, trademark check pending. (OpenSearch was rejected: AWS / OpenSearch Software Foundation trademark.)
- **License:** MIT (same as last30days).
- **Package:** `panseek` on npm; binary `panseek`.
- **Package manager:** pnpm on the Node >= 20 runtime (not Bun). Chosen for contributor/CI compatibility with the Node target, strict dependency isolation and workspace support. Bun is not a supported runtime; it may install/run locally, but docs and CI use pnpm + Node.
- No LLM, no telemetry, no network calls other than the selected sources.
- **Time window:** default is the last 30 days in UTC (`since = today - 30d`, `until = today`); `--days N` and `--from/--to` override it. When the caller passes no date flags (`--days`/`--from`/`--to`), an adapter may declare `defaultLookbackDays` to widen its own effective lookback (e.g., `arxiv`: 365 days); explicit date flags always win, and `SearchReport.window` continues to report the requested window. Every adapter enforces its effective window client-side via a shared `isInWindow()` helper: sources without a server-side date filter over-fetch and filter. Structured time-series sources (e.g. HN, GitHub, ArXiv, Reddit) drop items with no recoverable date; web search sources (where engines frequently omit per-row dates) may keep undated items with `metadata.dateUnknown = true` when the window includes today (`since <= today && today <= until`), and drop them when it does not (historical or future windows).
- **Runtime boundary:** the core (`src/core/*`, `src/adapters/*`) is runtime-agnostic TypeScript with no direct `node:*` imports (HTML parsing uses `cheerio/slim` rather than the full `cheerio` entry, avoiding `undici` / Node internals), keeping core logic easy to test in isolation and compatible with Edge runtimes (Cloudflare Workers / Vercel Edge). Node-only capabilities (`.env`/`config.json` loading, binary probing, child-process execution, browser-cookie extraction) live in `src/platform/*` and `src/bin.ts` and are injected through `SearchContext` / `RunDeps`. The library publishes dual entrypoints: `panseek` (Node default with automatic config/binary loading) and `panseek/core` (zero `node:*`, pure/Edge entrypoint). Adapters that need a binary or local OS access declare `runtime: "node"`. (Direct in-browser execution is a non-goal due to CORS and credential constraints.)
- **OS support:** Node >= 20 on macOS, Linux and Windows for all Tier 0/1 adapters. Browser-cookie extraction for X is macOS/Linux in v1; Windows uses `X_BEARER_TOKEN`, `XAI_API_KEY`, or explicit `AUTH_TOKEN`+`CT0`.
- **Setup is opt-in, never forced:** `npx panseek "topic"` works with zero config (Tier 0). For Tier 1/2 sources, v1 ships an explicit `panseek setup` wizard and `panseek auth <source>` (same flow for one source): prompts per source with masked input, skips allowed, validates each credential with one cheap probe request, writes `~/.config/panseek/.env` (mode 0600) without ever echoing secret values, and prints the ready count plus the next command. The wizard runs only when explicitly invoked and only on a TTY (non-interactive hosts get a printed hint listing the env vars / `.env` lines instead). `panseek sources` / `doctor` stay non-interactive and only print missing variable names. Browser-cookie consent is explicit config: `PANSEEK_BROWSER_CONSENT=true` plus `PANSEEK_FROM_BROWSER=<browser[,browser]>` (the wizard may set both after asking).
- **Shared web search:** core exposes one `webSearch()` service (keyless ladder + paid backends + per-host pacing) used by the `web` adapter and by adapters whose fallback needs web discovery (reddit site-search, tiktok keyless); plugins receive it through `SearchContext`. See "Shared web search service".

## Approaches considered

1. **TypeScript library + CLI with plugin adapter registry (chosen).** npm/npx distribution, strong public type contracts, synchronous fit with a future web UI or serverless API. Adapters are ported from last30days patterns; `yt-dlp` runs as a child process. Trade-off: slower to reach 14 sources than Python because existing Python adapters cannot be imported.
2. **Python library + CLI.** Fastest port from last30days and best scraping ecosystem, but weaker npx-style distribution and no shared types with a future web product.
3. **Go/Rust single binary.** Best distribution/performance, but slowest to write 14 scrapers and higher contributor barrier; cannot reuse last30days logic.

## Architecture

### Repository layout

```
panseek/
  package.json  tsconfig.json  tsup.config.ts  biome.json  vitest.config.ts
  README.md  AGENTS.md  CONTRIBUTING.md (M3)  LICENSE
  src/
    globals.d.ts              # build-time injected constant declarations (__PANSEEK_VERSION__)
    index.ts                  # library entry (Node default: panseek)
    bin.ts                    # CLI bin entry (#!/usr/bin/env node)
    cli.ts                    # testable CLI command/arg/output logic
    core/
      index.ts                # runtime-agnostic library entry (panseek/core)
      types.ts                # ResultItem, Adapter, SearchContext, SourceStatus, AppConfig
      window.ts               # UTC window resolution + isInWindow()
      config.ts               # env merging, AppConfig validation, secret redaction
      registry.ts             # adapter registration, alias index, async readiness
      runner.ts               # fan-out, timeouts, error isolation
      pacing.ts               # per-host token bucket queue
      websearch.ts            # shared web search service + HTML/JSON parsers
      normalize.ts            # raw -> ResultItem validation & snippet truncation
      rank.ts                 # URL canonicalization, dedupe, weighted RRF ranking
      output.ts               # table / markdown / json / ndjson formatting
    platform/
      node-config.ts          # ~/.config/panseek/.env & config.json loader
      binaries.ts             # PATH executable probe
    adapters/
      web/ reddit/ x/ youtube/ tiktok/ xiaohongshu/ github/ arxiv/
      hackernews/ bluesky/ polymarket/ news_rss/ devto/ podcasts/
      index.ts                # built-in adapter list
  tests/
  docs/
```

### Adapter contract

```ts
export type Depth = "quick" | "default" | "deep";

export type SourceState =
  | "ok" | "no-results" | "partial" | "rate-limited" | "auth-failed"
  | "unreachable" | "timeout" | "schema-drift" | "skipped-unconfigured" | "error";

export interface SourceStatus {
  source: string;
  state: SourceState;
  detail?: string;
  attempted: boolean;
  itemCount?: number;         // valid items returned by this source before cross-source dedupe
}

export interface ResultItem {
  source: string;
  id: string;                 // stable id from the source
  url: string;                // canonical URL, verbatim from evidence
  title: string;
  snippet: string;            // plain text, <= ~500 chars
  author?: { handle?: string; displayName?: string };
  publishedAt?: string;       // ISO 8601 (date or datetime)
  engagement?: {
    score?: number; likes?: number; comments?: number; views?: number;
    reposts?: number;
    raw?: Record<string, number>;  // source's own counters, untouched
  };
  alsoSeenIn?: string[];      // other sources that produced the same URL
  metadata?: Record<string, unknown>;  // subreddit, hashtags, repo, etc.
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
  domain?: string;
}

export interface WebSearchOutcome {
  items: WebResult[];
  state: SourceState;
  detail?: string;
}

export interface SearchContext {
  query: string;
  since: string;              // YYYY-MM-DD UTC
  until: string;              // YYYY-MM-DD UTC
  today: string;              // YYYY-MM-DD UTC (for the undated-item rule)
  limit: number;              // per-source cap
  depth: Depth;
  signal: AbortSignal;
  config: Record<string, string | undefined>;
  fetch: typeof fetch;
  log: (msg: string) => void;
  webSearch: (query: string, opts?: { count?: number; site?: string }) => Promise<WebSearchOutcome>;
  exec?: (cmd: string, args: string[], opts?: { timeoutMs?: number }) =>
    Promise<{ stdout: string; stderr: string; code: number }>;
}

export interface ServiceRequirement {
  name: string;               // e.g. "xiaohongshu-mcp"
  defaultUrl: string;         // e.g. "http://localhost:18060"
  envUrlVar?: string;         // e.g. "XIAOHONGSHU_API_BASE"
}

export interface RequirementOption {
  env?: string[];             // all required on this path
  binaries?: string[];        // all required on this path (e.g. ["yt-dlp"])
  service?: ServiceRequirement;
}

export interface Adapter {
  name: string;
  displayName: string;
  description: string;
  tier: 0 | 1 | 2;            // 0 = keyless, 1 = free account, 2 = paid key / cookie / local service
  aliases?: string[];         // e.g. ["hn"] for hackernews, ["xhs"] for xiaohongshu
  defaultTimeoutMs?: number;  // overrides global default (30s); e.g. 120_000 for yt-dlp adapters
  defaultLookbackDays?: number; // per-adapter default lookback when no date flags are given (e.g. 365 for arxiv)
  runtime?: "any" | "node";   // "node" = needs exec/fs; excluded from Edge builds
  requirements: {
    anyOf?: RequirementOption[]; // ready if any path is fully satisfied; empty/omitted = zero deps
    optionalEnv?: string[];
  };
  search(ctx: SearchContext): Promise<{ items: ResultItem[]; status: SourceStatus }>;
}
```

### Registry and plugins

- `src/adapters/index.ts` lists built-in adapters; `registry.ts` indexes each adapter's `name` and `aliases` (no hard-coded alias table in core; duplicate names or aliases throw).
- Readiness is derived asynchronously from `requirements.anyOf` + current env/binary/service checks (`checkReadiness` is `async`, supporting HTTP probes for local services); `panseek sources` prints tier, readiness, and missing requirement paths (`ready` / `needs env: ... or binary: ...` / `needs service: ...`).
- External adapters (v1): `config.json` `plugins: ["panseek-adapter-foo", "./local-adapter.js"]` dynamic-imports ESM modules exporting a default `Adapter` (Node 20 requires compiled `.js`/`.mjs` unless a TS loader is used). (Auto-discovery of npm `panseek-adapter-*` packages is a possible v2.)
- `panseek adapter new <name>` generates an adapter directory with test and fixture.

### Search lifecycle

1. Resolve env config (env > `~/.config/panseek/.env`) and structured app settings (`~/.config/panseek/config.json`: `defaultSources`, `timeouts`, `webBackend`, `plugins`), overridden by CLI flags, plus the UTC time window (default: last 30 days; when implicit, adapters declaring `defaultLookbackDays` receive their wider lookback window while `SearchReport.window` keeps reporting the requested window).
2. Build the adapter list from `--sources` (or `config.json` `defaultSources`, or all ready adapters by default); both `--sources` and `defaultSources` resolve adapter aliases. Unknown source names throw `UnknownSourceError` in the library API (which the CLI maps to exit code `2`).
3. Fan out with a concurrency cap (default 6) and per-adapter timeout (`--timeout` > `config.json` `timeouts` > `adapter.defaultTimeoutMs` > 30s) via `AbortSignal` + `Promise.race` safeguard, plus overall run budget (120s default).
4. Each adapter returns `{ items, status }`. Thrown errors are caught, redacted via `redact()`, and become `{ items: [], status: { state: "error", detail } }`; abort/timeout becomes `timeout`; one bad source never fails the run.
5. Normalize and validate every item against `ResultItem` (zod) and truncate long snippets (~500 chars); drop nothing silently — invalid rows are counted in status `detail`. If an adapter returned rows and **all** failed validation, status becomes `schema-drift` (never `no-results`); if some failed, status becomes `partial`. Record pre-dedupe valid count in `status.itemCount`.
6. Deduplicate within each source first, then across sources by canonical URL (`scheme+host` lowercased, path case preserved; strip hash and tracking params), else `source:id`. Cross-source merges keep the primary item, shallow-merge missing `metadata` keys and optional fields (`engagement`, `author`, `publishedAt`), and record other source names in `alsoSeenIn`.
7. Rank deterministically: weighted reciprocal rank fusion (per-source weights) with ties broken by recency; raw engagement stays untouched.
8. Output table/markdown/JSON/NDJSON (sanitizing ANSI/control characters in text modes). When `--output FILE` is given, write the formatted report only to `FILE` (do not dump it to stdout); status summary is always included on stderr (text modes) and in JSON.

### CLI

```
panseek "query" [--sources reddit,x,youtube] [--days 30] [--from YYYY-MM-DD --to YYYY-MM-DD]
                [--limit 20] [--depth quick|default|deep]
                [--format table|md|json|ndjson] [--output FILE]
                [--timeout 30] [--concurrency 6] [--verbose]
panseek sources [--json]     # adapters, readiness, what is missing (env names only)
panseek doctor               # binary/service/endpoint checks, config source; no secrets
panseek setup [--sources ...]  # opt-in interactive wizard (TTY only); masked input; writes .env 0600
panseek auth <source>        # same flow for one source (e.g. x, bluesky)
panseek adapter new <name>   # scaffold
```

- JSON envelope: `{ query, window: {since,until}, results: ResultItem[], sources: Record<string, SourceStatus>, meta: { durationMs, version } }`.
- NDJSON: one `ResultItem` per line; final `{"_meta": ...}` line. Output is buffered (written after the run completes; streaming can come later).
- Exit codes: `0` at least one requested source ended in `ok`, `no-results`, or `partial`; `2` usage/config error; `3` every requested source was unavailable or failed (or zero ready sources in a default run). `skipped-unconfigured` counts as unavailable, so `panseek --sources x` with no X credential exits `3`. `--help` and `--version` exit `0`.
- `--output FILE` writes the formatted report exclusively to `FILE` (stdout stays empty; stderr still prints the status summary in text modes).
- Window: no date flag = last 30 days UTC (an adapter's `defaultLookbackDays` may widen its effective lookback, e.g. `arxiv` 365 days); `--days N` = last N days; `--from/--to` = explicit inclusive bounds.
- `--sources` accepts adapter aliases declared on each adapter (`hn` -> `hackernews`, `xhs` -> `xiaohongshu`).
- `panseek setup` / `auth` never auto-run. On a non-TTY they exit without prompting and print the non-interactive equivalent (which env vars / `.env` lines to set).

### Setup and auth wizard

- `panseek setup` lists sources with tier and readiness, then walks the optional (Tier 1/2) sources one at a time; every prompt can be skipped. `panseek auth <source>` runs the same flow for a single source to add or change it later.
- Key sources: masked input, then one cheap probe request validates the credential. On success the key is written to `~/.config/panseek/.env` (create `~/.config/panseek` and the file with mode 0600, preserve existing lines, atomic write); on failure, show the reason and offer retry or skip.
- X cookie option: asks explicitly whether panseek may read the browser's x.com cookies; yes records `PANSEEK_BROWSER_CONSENT=true` and `PANSEEK_FROM_BROWSER=<chosen browser>`; no writes nothing. Never reads cookies without that yes.
- Bluesky: asks for handle + app password, probes login, saves both.
- xiaohongshu: checks the local service (default `http://localhost:18060`) is reachable and logged in; writes `XIAOHONGSHU_API_BASE` only when the user gives a custom URL.
- Entered secrets are never echoed, logged, or written anywhere except `.env`. The wizard ends with the ready-source count and one example command: `panseek "your topic"`.

### Shared web search service

- Module `src/core/websearch.ts`; exposed to adapters and plugins as `ctx.webSearch(query, { count?, site? })` and usable by the `web`, `reddit` (site-search discovery) and `tiktok` (keyless fallback) adapters.
- Backend order: configured paid keys first (Brave -> Exa -> Serper -> Parallel, first configured); otherwise the keyless ladder: Brave HTML only when `opts.site === "reddit.com"` or the query contains `site:reddit.com`, then DuckDuckGo HTML, Startpage HTML, then optional SearXNG JSON (`PANSEEK_SEARXNG_URL`; `PANSEEK_SEARXNG_FIRST=1` puts it first). When `opts.site` is provided, `webSearch` scopes the query to that site automatically.
- Per-run rung health: HTTP 403, 429, DuckDuckGo HTTP 202 anomaly responses, or known CAPTCHA/bot-wall HTML pages mark that rung blocked/throttled (`rate-limited`) and skipped for the rest of the run, so every caller immediately falls to the next rung and never misreports a block as `no-results`. On a clean `empty` (200, 0 rows), the ladder continues to the next rung for recall. The outcome is `no-results` only when every rung finished clean `empty`; `partial` when clean `empty` coexists with any `rate-limited`, `error`, or `unreachable` rung (including a rung skipped because it was blocked earlier in the run), and `ok` when items are found. DuckDuckGo ad entries are filtered out.
- One per-host token bucket and one run-level concurrency cap are shared by all callers, so the web adapter and adapter fallbacks never hammer the same engine concurrently. Requests follow the calling adapter's `AbortSignal` and the overall run budget.
- Returns normalized web rows (title, url, snippet, date?, domain); adapters map them into their own `ResultItem`s. Tests inject fixture results through `ctx.webSearch`.

### Per-source requirements (v1)

Tier 0 = no credential; Tier 1 = free account credential; Tier 2 = paid key / cookie / local service.

| Source | Tier | Search mechanism | Auth / dependency |
|---|---|---|---|
| web | 0 | Keyless ladder: Brave HTML (only for `site:reddit.com`) -> DuckDuckGo HTML -> Startpage HTML -> optional SearXNG JSON (`PANSEEK_SEARXNG_URL`, `PANSEEK_SEARXNG_FIRST=1`). Paid backends used first when configured: Brave -> Exa -> Serper -> Parallel | Optional keys: `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY` |
| reddit | 0 | Keyless: reddit.com site-search fragment + shreddit listing partials + Arctic Shift archive for scores/comments | Optional `SCRAPECREATORS_API_KEY` for backfill when free results are thin |
| hackernews | 0 | Algolia API (search + search_by_date) + Firebase item API for comments | none |
| github | 0 | `api.github.com` search repos/issues/users; item comment/release reads | Optional `GITHUB_TOKEN` (or `gh auth token`) for higher limits |
| arxiv | 0 | arXiv Atom API (`export.arxiv.org/api/query`): quoted phrase + relevance sort, per-term AND fallback, `submittedDate` range; 365-day default lookback unless date flags are given | none |
| polymarket | 0 | Gamma API search + odds | none |
| news_rss | 0 | Google News RSS + Bing News RSS fetched concurrently and merged; Bing redirects unwrapped; Google redirects kept (`metadata.aggregatorRedirect`); dedupe by canonical URL or exact normalized title; honest `partial` when one feed fails | none |
| devto | 0 | Forem public API articles/search + comments | none |
| youtube | 0 | `yt-dlp` search + VTT captions; optional ScrapeCreators backfill below floor | `yt-dlp` binary; optional `SCRAPECREATORS_API_KEY` |
| podcasts | 0 | `yt-dlp` YouTube long-duration search filters + VTT timestamped highlights | `yt-dlp` binary |
| stocktwits | 0 | Public symbol stream + symbol search; financial-topic gate, Bullish/Bearish sentiment aggregate | none |
| v2ex | 0 | SOV2EX public full-text search + V2EX replies enrichment | none |
| juejin | 0 | Juejin public search + comment APIs (POST JSON), engagement-mix ranking | none |
| bilibili | 0 | Bilibili public video search + reply API (`pubdate` window bounds) | none |
| bluesky | 1 | AT Protocol login (`createSession`) + `searchPosts` | `BSKY_HANDLE`, `BSKY_APP_PASSWORD` |
| x | 2 | Ordered backends: `X_BEARER_TOKEN` (X API v2) -> `XAI_API_KEY` -> cookie jar (`AUTH_TOKEN`+`CT0`, or browser-cookie consent with `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`; macOS/Linux in v1) | any one of the above |
| tiktok | 2 | ScrapeCreators keyword search + captions/comments; keyless best-effort fallback: web discovery (`site:tiktok.com`) + `yt-dlp` | `SCRAPECREATORS_API_KEY`; fallback needs `yt-dlp` |
| xiaohongshu | 2 | Local xiaohongshu-mcp REST service (default `http://localhost:18060`) with the user's logged-in browser session | `XIAOHONGSHU_API_BASE` (optional), running service |
| threads | 2 | ScrapeCreators keyword search and/or official Threads Graph `keyword_search`; merges duplicates preferring engagement counts | `SCRAPECREATORS_API_KEY` or `THREADS_ACCESS_TOKEN` |
| instagram | 2 | ScrapeCreators Reels search; keyless fallback: web discovery (`site:instagram.com`) + `yt-dlp` metadata | `SCRAPECREATORS_API_KEY`; fallback needs `yt-dlp` |

Notes:
- Tier 1/2 sources (and Tier 0 sources missing a required binary like `yt-dlp`) report `skipped-unconfigured` with a detail naming the missing requirement paths (env var names / binary / service only), never a fake `no-results`.
- Cookie access for X requires explicit consent (`PANSEEK_BROWSER_CONSENT=true` plus `PANSEEK_FROM_BROWSER`); never read by default.
- Browser cookies are read only from the browser the user names; values stay in memory; nothing is written to disk or logs.
- Reference implementations for every Tier 0 mechanism exist in last30days and may be ported under its MIT license.
- `news_rss` strips Google's ` - Publisher` title suffix, exposes `metadata.publisher` / `publisherDomain` / `feed` (`google`, `bing`, or `google+bing`), does not apply editorial blocklists or fuzzy title merging, and reports `partial` when one feed fails while the other succeeds.

### Config and credentials

- **Two distinct config layers** (never flattened together):
  1. **Env / credentials (`Record<string, string | undefined>`)**: process environment variables override `~/.config/panseek/.env` (mode 0600). Project-specific settings use the `PANSEEK_` prefix (`PANSEEK_CONFIG_DIR`, `PANSEEK_SEARXNG_URL`, `PANSEEK_SEARXNG_FIRST`, `PANSEEK_BROWSER_CONSENT`, `PANSEEK_FROM_BROWSER`); provider credentials keep their familiar names (`X_BEARER_TOKEN`, `AUTH_TOKEN`, `CT0`, `SCRAPECREATORS_API_KEY`, `BSKY_HANDLE`, `BSKY_APP_PASSWORD`, `GITHUB_TOKEN`, `BRAVE_API_KEY`, ...).
  2. **Structured app settings (`~/.config/panseek/config.json`)**: validated non-secret JSON (`AppConfig`) for `plugins` (`string[]`), `webBackend` (`string`), `defaultSources` (`string[]`), and `timeouts` (`Record<string, number>`). Secrets do not belong in `config.json`.
- `panseek doctor` reports which config sources are active and lists missing variable names — never values.
- No secret is ever written to output files, cache, or logs; `runner` and `cli` pass all error messages, status details, and verbose logs through `redact()` (matching secret env keys including `CT0`, plus `Bearer` / `Cookie` header patterns).

### Error handling and rate limits

- Status vocabulary (shared with last30days semantics): only `no-results` means clean zero matches; `partial`, `rate-limited`, `auth-failed`, `unreachable`, `timeout`, `schema-drift`, `skipped-unconfigured`, `error` all mean "do not claim the source was quiet".
- Per-adapter retry: one retry with jittered backoff on 429/5xx where the API allows (excluding keyless HTML web-search rungs, which fail over immediately to the next engine); per-host token bucket queue shared across callers.
- Global deadline (`--timeout` per source or `adapter.defaultTimeoutMs`, plus overall run budget of 120s default); completed adapters' results are kept when the overall budget expires, while unfinished adapters report `timeout` (or `partial` if an adapter returns already-fetched items before aborting).

### Testing

- `vitest`; strict typecheck; `biome` lint/format.
- Every adapter has fixture-based tests (recorded HTTP JSON/HTML, no live network in CI) and a contract test that the adapter satisfies the interface and returns the status shape.
- Optional `pnpm test:live` for manual endpoint checks.
- CLI smoke tests for output formats, exit codes, and status handling.

### Docs and contribution

- README: quick start (`npx panseek "topic"`), source table (Tier 0/1/2), setup per source, output formats, plugin API.
- `AGENTS.md`: operating guide for coding agents (commands, invariants, where/how to add an adapter, test rules, forbidden actions). Written in M0 with the scaffold, once real scripts exist. It is the single agent guide — no duplicate `CLAUDE.md`.
- `CONTRIBUTING.md`: add an adapter in 30 minutes using `panseek adapter new`; fixture recording; review checklist.
- License MIT.

### Release

- `pnpm build` -> `dist/`; `npm publish` as `panseek`; npm trusted publishing / CI on tags.
- Semantic versioning; changelog.

## Milestones

- **M0 — walking skeleton**: repo scaffold (`tsup.config.ts`, dual `panseek` + `panseek/core` entrypoints), core types + async `anyOf` readiness + registry + runner + flat env & structured `config.json` + secret redaction, CLI (`--format table|json`, `--output`), `sources` command, adapters `web` (keyless ladder + `site?` + anti-bot detection) + `hackernews`. Done when `npx panseek "topic"` returns real results with honest statuses.
- **M1 — keyless breadth**: `reddit`, `github`, `arxiv`, `polymarket`, `news_rss`, `devto`, `youtube`, `podcasts`; fixtures; shared 429/5xx retry helper; `md` + `ndjson` output formats; `pnpm test:live` harness.
- **M2 — credential tier + extensibility**: `bluesky`, `x`, `tiktok`, `xiaohongshu`; paid web backends (Brave / Exa / Serper / Parallel) + `config.json` `webBackend`; `setup` / `auth` wizard; `doctor`; `adapter new`; plugin loading (`config.json` `plugins`); docs/README.
- **M3 — public release**: README/demo, contributor guide, CI, npm publish, announcement post.

## What is left to the builder

- Exact dependency choices (CLI parser, HTML/XML parser, zod or similar) and build tool.
- Query expansion heuristics per source and default per-source limits/depths.
- Ranking weights for RRF and tie-break details.
- Rate-limit/retry/backoff specifics per API.
- Fixture recording/replay mechanics.
- CLI table layout and README examples.
