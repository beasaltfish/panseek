# panseek Agent Guide

## Commands
- `pnpm build` — build `dist/` with `tsup`
- `pnpm test` — run `vitest` (fixture-based, no live network in CI)
- `pnpm typecheck` — run `tsc --noEmit`
- `pnpm lint` — run `biome check .` (run `pnpm format` first if needed)
- `pnpm format` — run `biome format --write .`

## Invariants
- Runtime: Node >= 20, ESM, TypeScript strict (`noUncheckedIndexedAccess: true`). Use `.js` suffix on relative imports.
- Package manager: **pnpm only**. Do not reference or use Bun.
- Exports: `.` (Node default) and `./core` (zero-`node:*` pure/Edge usage).
- No LLM, no telemetry, read-only against platforms.
- `src/core/*` and `src/adapters/*` must not import `node:*`. Import HTML parsing from `cheerio/slim` (never the full `cheerio` entry). Adapters needing Node must declare `runtime: "node"`.
- Node-only code lives in `src/platform/*`, `src/index.ts`, and `src/bin.ts`.
- Time window: default last 30 days UTC (`since = today - 30d`, `until = today`, inclusive). `--days N` or `--from/--to` (given together, mutually exclusive with `--days`). Structured feeds drop undated items; web search adapters keep undated items with `metadata.dateUnknown = true` when `since <= today && today <= until`.
- Defaults: `limit = 20`, `depth = "default"`, per-adapter timeout (`--timeout` > `config.json` `timeouts` > `adapter.defaultTimeoutMs` > `30_000ms`), overall budget `120_000ms`, `concurrency = 6`.
- Status vocabulary (exact): `ok`, `no-results`, `partial`, `rate-limited`, `auth-failed`, `unreachable`, `timeout`, `schema-drift`, `skipped-unconfigured`, `error`.
- Exit codes: `0` at least one requested source ended in `ok`, `no-results`, or `partial` (also `--help` / `--version`); `2` usage/config error; `3` every requested source was unavailable or failed.
- Config has two distinct layers: flat `env` (`process.env` > `~/.config/panseek/.env`) and structured `AppConfig` (`~/.config/panseek/config.json`: `defaultSources`, `timeouts`, `webBackend`, `plugins`; no secrets).
- Secrets matching `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$` (and `Bearer ...` / `Cookie: ...` patterns) must be redacted via `redact()`.
- Avoid `!` non-null assertions (`style/noNonNullAssertion` in Biome).
- Single agent guide: keep instructions here in `AGENTS.md`; do not create `CLAUDE.md`.

## Adding an adapter
- Add an adapter by adding `src/adapters/<name>/index.ts` and registering it in `src/adapters/index.ts`; never edit core dispatch.
- Include fixture-based tests in `tests/` (no live network in CI).
