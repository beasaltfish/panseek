# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.2] - 2026-12-31

### Fixed

- Gracefully fall back to `process.env` and empty `AppConfig` when sandboxed hosts (such as desktop MCP clients) deny reading `~/.config/panseek/.env` or `config.json` with `EPERM` or `EACCES`.

## [0.2.1] - 2026-12-30

### Fixed

- Clamped the Serper web search backend `num` request parameter to `1..10` to match Serper API limits.

## [0.2.0] - 2026-12-29

### Added

- **Local stdio MCP Server (`panseek mcp`)**:
  - Built on official `@modelcontextprotocol/server` v2 with dual-era support (`2026-07-28` stateless + `2025-11-25` legacy handshake via `serveStdio(..., { legacy: "serve" })`).
  - Exposes read-only tools `panseek_search` (`md`/`json` output, default `limit: 10`, `timeout` override, 45s default overall MCP budget, `isError: true` when all requested sources fail, full secret redaction, and `AbortSignal` cancellation propagation) and `panseek_sources` (names, descriptions, aliases, tiers, and readiness).
  - Hot-reloads `~/.config/panseek/.env` and `config.json` per tool call with plugin specifier caching, redirects `console.*` to redacted `stderr` to protect `stdout`, and prints a helpful TTY hint if invoked interactively.
- **Explicit `panseek search <query>` subcommand**: allows unambiguous searching for words that match CLI subcommands (e.g. `panseek search mcp`, `panseek search doctor`) while keeping the `panseek <query>` shortcut.
- **Shared application layer (`src/app.ts`)** consumed as peers by `src/cli.ts` and `src/mcp.ts`, plus optional caller `signal?: AbortSignal` cancellation support in `runSearch` (`src/core/runner.ts`).

### Changed

- Upgraded `zod` to v4 (`^4.6.7`) and added `@modelcontextprotocol/server` (`^2.6.0`), while keeping `panseek/core` Edge-safe with boundary enforcement against `@modelcontextprotocol/*` imports.
- Documented CLI flags, output formats, slow-source performance tips, `panseek search`, and `panseek mcp` across all 5 READMEs (`en`, `zh-CN`, `ja`, `ko`, `es`).

### Fixed

- Improved search relevance, Juejin article ID handling, CJK display-width alignment in `table` output, and `yt-dlp` output parsing.

## [0.1.1] - 2026-12-27

### Changed

- Validate GitHub Actions npm Trusted Publishing workflow.

## [0.1.0] - 2026-12-27

### Added

- **Dual ESM library entrypoints (Node >= 20):**
  - `panseek` — Node default entrypoint loading `~/.config/panseek/.env`, `~/.config/panseek/config.json`, external plugins, `PATH` binary probes, local service probes, and opt-in browser-cookie reading.
  - `panseek/core` — pure, Edge-safe entrypoint with zero `node:*` imports (enforced by boundary tests) and explicit dependency injection (`env`, `fetch`, `adapters`, `configLayers`, `appConfig`, `hasBinary`, `hasService`, `webSearch`).
- **20 built-in v1 adapters across Tiers 0–2:**
  - **Tier 0 (keyless):** `web`, `hackernews`, `reddit`, `github`, `arxiv`, `polymarket`, `news_rss`, `devto`, `youtube`, `podcasts`, `stocktwits`, `v2ex`, `juejin`, `bilibili`.
  - **Tier 1 (free account):** `bluesky` (AT Protocol `createSession` + `searchPosts`).
  - **Tier 2 (optional credential / local service):** `x` (bearer token, xAI API, or cookie jar), `tiktok` (ScrapeCreators with keyless web + `yt-dlp` fallback), `xiaohongshu` (local `xiaohongshu-mcp` REST service), `threads` (ScrapeCreators and/or official Graph `keyword_search`), `instagram` (ScrapeCreators Reels with web discovery + `yt-dlp` fallback).
- **Web search backends:** keyless ladder (Brave HTML for `site:reddit.com`, DuckDuckGo HTML, Startpage HTML, optional SearXNG JSON) plus paid backends (`Brave`, `Exa`, `Serper`, `Parallel`) selectable via `config.json` `webBackend`.
- **CLI commands and output formats:**
  - Commands: `search` (default), `sources`, `doctor`, `setup`, `auth <source>`, and `adapter new <name>`.
  - Output formats: `table`, `md`, `json`, and `ndjson`, with `--output FILE` support.
  - Honest status vocabulary (`ok`, `no-results`, `partial`, `rate-limited`, `auth-failed`, `unreachable`, `timeout`, `schema-drift`, `skipped-unconfigured`, `error`).
  - Strict exit codes: `0` (success / at least one source `ok`, `no-results`, or `partial`), `2` (usage or config error), `3` (every requested source unavailable or failed).
- **Plugin system & security:**
  - External ESM plugin loading via `config.json` `plugins`.
  - Atomic `0600` `.env` credential persistence for `setup` and `auth`.
  - Automatic secret redaction via `redact()` for `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$`, `Bearer ...`, and `Cookie: ...` patterns.
  - Explicit opt-in browser-cookie consent guard for X (`PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`), read in-memory only and never written to disk or logs.
- **Core runtime & testing:**
  - Shared UTC time window filtering, `fetchWithRetry` HTTP helper, concurrency/budget runner, normalization, ranking, and pacing helpers.
  - Capped response readers (`readTextCapped` / `readJsonCapped`, default 5 MiB limit); `news_rss` and `arxiv` report oversized responses as `error` instead of reading unbounded bodies.
  - Platform-aware grouping keys (`canonicalizeForGroup`) unify YouTube video URL variants and GitHub owner/repo case/UI query params without rewriting `item.url`.
  - Fixture-based Vitest test suite including adapter contract tests and runtime boundary enforcement, plus opt-in live smoke tests (`tests/live/`).
