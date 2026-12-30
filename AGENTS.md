# panseek Agent Guide

## Commands
- `pnpm build` — build `dist/` with `tsup` (`index.js`, `core/index.js`, `bin.js`, and `.d.ts` for library entries only)
- `pnpm check:edge` — run `node scripts/check-edge.mjs` to verify `dist/core` has zero `node:*` or full `cheerio` imports
- `pnpm test` — run `vitest run` (fixture-based, excludes `tests/live/**`, no live network in CI)
- `pnpm test:live` — run manual opt-in live smoke tests (`vitest run --config vitest.live.config.ts`)
- `pnpm typecheck` — run `tsc --noEmit`
- `pnpm lint` — run `biome check .` (run `pnpm format` first if needed)
- `pnpm format` — run `biome format --write .`

## Repository Layout
- `src/index.ts` — Node default library entry (`panseek`), loads `~/.config/panseek` config, plugins, PATH binary probe, service probe, and browser-cookie reader when omitted
- `src/bin.ts` — CLI executable entry (`#!/usr/bin/env node`), constructs shared `AppRuntime`, fast-paths `panseek mcp` to `runMcpServer`, otherwise wires `CliPlatform` into `runCli`
- `src/app.ts` — shared Commander-free application layer (`AppRuntime`, config loading, plugin cache, registry builder, source resolution, `listSourceStatuses`, `executeSearch`) consumed as peers by `src/cli.ts` and `src/mcp.ts`
- `src/mcp.ts` — local stdio MCP server (`@modelcontextprotocol/server` v2, dual-era `2026-07-28` + `2025-11-25` legacy compatible), exposes `panseek_search` and `panseek_sources`, redirects `console` to redacted `stderr`
- `src/cli.ts` — testable CLI commands (`search`, `sources`, `doctor`, `setup`, `auth`, `adapter new`, `mcp` help), flag parsing, exit-code, and output logic
- `src/core/` — runtime-agnostic core (`index.ts`, `types.ts`, `window.ts`, `config.ts`, `http.ts`, `registry.ts`, `runner.ts`, `pacing.ts`, `websearch.ts`, `normalize.ts`, `rank.ts`, `output.ts`, `wizard.ts`)
- `src/platform/` — Node-only helpers (`node-config.ts`, `binaries.ts`, `exec.ts`, `services.ts`, `env-file.ts`, `browser-cookies.ts`, `plugins.ts`, `scaffold.ts`, `tty.ts`)
- `src/adapters/` — 20 built-in v1 adapters registered in `index.ts`:
  - Tier 0 (14): `web/`, `hackernews/`, `reddit/`, `github/`, `arxiv/`, `polymarket/`, `news_rss/`, `devto/`, `youtube/`, `podcasts/`, `stocktwits/`, `v2ex/`, `juejin/`, `bilibili/`
  - Tier 1 (1): `bluesky/`
  - Tier 2 (5): `x/`, `tiktok/`, `xiaohongshu/`, `threads/`, `instagram/`
- `tests/` — Vitest unit, fixture, contract, CLI, and runtime-boundary tests (`tests/core/boundary.test.ts`); opt-in live checks live under `tests/live/`
- `scripts/check-edge.mjs` — verifies `dist/core/index.js` and its relative import closure contain no `node:*` or full `cheerio` imports
- `.github/workflows/` — GitHub Actions CI (`ci.yml`) and npm Trusted Publishing release (`release.yml`) workflows
- `CONTRIBUTING.md` — contributor guide, adapter walkthrough, and PR checklist
- `CHANGELOG.md` — Keep a Changelog release notes

## Invariants
- Runtime: Node >= 20, ESM, TypeScript strict (`noUncheckedIndexedAccess: true`). Use `.js` suffix on relative imports.
- Package manager: **pnpm only**. Do not reference or use Bun.
- Exports: `.` (`panseek`, Node default) and `./core` (`panseek/core`, zero-`node:*` pure/Edge usage).
- No LLM, no telemetry, read-only against platforms.
- `src/core/*` and `src/adapters/*` must not import `node:*` or `@modelcontextprotocol/*`. Import HTML parsing from `cheerio/slim` (never full `cheerio`). Enforced by `tests/core/boundary.test.ts`. Adapters needing Node must declare `runtime: "node"`.
- Node-only code lives in `src/platform/*`, `src/index.ts`, and `src/bin.ts`.
- Time window: default last 30 days UTC (`since = today - 30d`, `until = today`, inclusive). `--days N` or `--from/--to` (given together, mutually exclusive with `--days`). When no date flags are passed, an adapter may declare `defaultLookbackDays` to widen its own effective lookback (`arxiv`: `365` days); explicit `--days` / `--from --to` always wins and `SearchReport.window` reports the requested window. Structured feeds drop undated items; web search adapters keep undated items with `metadata.dateUnknown = true` when `since <= today && today <= until`.
- Defaults: `limit = 20`, `depth = "default"`, per-adapter timeout (`--timeout` > `config.json` `timeouts` > `adapter.defaultTimeoutMs` > `30_000ms`), overall budget `120_000ms`, `concurrency = 6`.
- Status vocabulary (exact): `ok`, `no-results`, `partial`, `rate-limited`, `auth-failed`, `unreachable`, `timeout`, `schema-drift`, `skipped-unconfigured`, `error`. Tier 1/2 sources missing credentials MUST report `skipped-unconfigured` (never `no-results`).
- Exit codes: `0` at least one requested source ended in `ok`, `no-results`, or `partial` (also `--help`, `--version`, `sources`, `doctor`, `setup`, `auth`, `adapter new`); `2` usage/config error; `3` every requested source was unavailable or failed (or zero ready sources).
- Config has two distinct layers: flat `env` (`process.env` > `~/.config/panseek/.env`) and structured `AppConfig` (`~/.config/panseek/config.json`: `defaultSources`, `timeouts`, `webBackend`, `plugins`; no secrets).
- Browser cookies for X require explicit `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`, are read in-memory only, and are never written to disk or logs.
- Secrets matching `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$` (and `Bearer ...` / `Cookie: ...` patterns) must be redacted via `redact()`.
- Avoid `!` non-null assertions (`style/noNonNullAssertion` in Biome).
- Single agent guide: keep instructions here in `AGENTS.md`; do not create `CLAUDE.md`.

## Adding an adapter
- Add `src/adapters/<name>/index.ts` and register it in `src/adapters/index.ts`; never edit core dispatch.
- Include fixture-based tests in `tests/` (no live network in CI).

## Releasing
- Do not auto-release on every push. npm publishing runs in `.github/workflows/release.yml` only when pushing a `v*.*.*` tag whose version matches `package.json`.
- Whenever a commit/push includes changes under `src/` or runtime dependencies in `package.json`, proactively ask the user whether to bump and publish a new npm version.
- Release checklist: bump `version` in `package.json`, add a dated section in `CHANGELOG.md`, verify `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm check:edge`, commit as `chore(release): vX.Y.Z`, tag `vX.Y.Z`, and run `git push origin main vX.Y.Z`.
