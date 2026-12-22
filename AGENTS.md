# panseek Agent Guide

## Commands
- `pnpm build` — build `dist/` with `tsup` (`index.js`, `core/index.js`, `bin.js`, and `.d.ts` for library entries only)
- `pnpm test` — run `vitest run` (fixture-based, excludes `tests/live/**`, no live network in CI)
- `pnpm test:live` — run manual opt-in live smoke tests (`vitest run --config vitest.live.config.ts`)
- `pnpm typecheck` — run `tsc --noEmit`
- `pnpm lint` — run `biome check .` (run `pnpm format` first if needed)
- `pnpm format` — run `biome format --write .`

## Repository Layout
- `src/index.ts` — Node default library entry (`panseek`), loads `~/.config/panseek` config and PATH binary probe when omitted
- `src/bin.ts` — CLI executable entry (`#!/usr/bin/env node`), wires real Node `CliPlatform` into `runCli`
- `src/cli.ts` — testable CLI command, flag parsing, exit-code, and output logic
- `src/core/` — runtime-agnostic core (`index.ts`, `types.ts`, `window.ts`, `config.ts`, `http.ts`, `registry.ts`, `runner.ts`, `pacing.ts`, `websearch.ts`, `normalize.ts`, `rank.ts`, `output.ts`)
- `src/platform/` — Node-only helpers (`node-config.ts`, `binaries.ts`, `exec.ts`)
- `src/adapters/` — 10 built-in Tier-0 adapters (`web/`, `hackernews/`, `reddit/`, `github/`, `arxiv/`, `polymarket/`, `news_rss/`, `devto/`, `youtube/`, `podcasts/`, registered in `index.ts`)
- `tests/` — Vitest unit, fixture, contract, CLI, and runtime-boundary tests (`tests/core/boundary.test.ts`); opt-in live checks live under `tests/live/`

## Invariants
- Runtime: Node >= 20, ESM, TypeScript strict (`noUncheckedIndexedAccess: true`). Use `.js` suffix on relative imports.
- Package manager: **pnpm only**. Do not reference or use Bun.
- Exports: `.` (`panseek`, Node default) and `./core` (`panseek/core`, zero-`node:*` pure/Edge usage).
- No LLM, no telemetry, read-only against platforms.
- `src/core/*` and `src/adapters/*` must not import `node:*`. Import HTML parsing from `cheerio/slim` (never full `cheerio`). Enforced by `tests/core/boundary.test.ts`. Adapters needing Node must declare `runtime: "node"`.
- Node-only code lives in `src/platform/*`, `src/index.ts`, and `src/bin.ts`.
- Time window: default last 30 days UTC (`since = today - 30d`, `until = today`, inclusive). `--days N` or `--from/--to` (given together, mutually exclusive with `--days`). Structured feeds drop undated items; web search adapters keep undated items with `metadata.dateUnknown = true` when `since <= today && today <= until`.
- Defaults: `limit = 20`, `depth = "default"`, per-adapter timeout (`--timeout` > `config.json` `timeouts` > `adapter.defaultTimeoutMs` > `30_000ms`), overall budget `120_000ms`, `concurrency = 6`.
- Status vocabulary (exact): `ok`, `no-results`, `partial`, `rate-limited`, `auth-failed`, `unreachable`, `timeout`, `schema-drift`, `skipped-unconfigured`, `error`.
- Exit codes: `0` at least one requested source ended in `ok`, `no-results`, or `partial` (also `--help` / `--version` / `sources`); `2` usage/config error; `3` every requested source was unavailable or failed (or zero ready sources).
- Config has two distinct layers: flat `env` (`process.env` > `~/.config/panseek/.env`) and structured `AppConfig` (`~/.config/panseek/config.json`: `defaultSources`, `timeouts`, `webBackend`, `plugins`; no secrets).
- Secrets matching `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$` (and `Bearer ...` / `Cookie: ...` patterns) must be redacted via `redact()`.
- Avoid `!` non-null assertions (`style/noNonNullAssertion` in Biome).
- Single agent guide: keep instructions here in `AGENTS.md`; do not create `CLAUDE.md`.

## Adding an adapter
- Add `src/adapters/<name>/index.ts` and register it in `src/adapters/index.ts`; never edit core dispatch.
- Include fixture-based tests in `tests/` (no live network in CI).
