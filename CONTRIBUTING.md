# Contributing to panseek

Thanks for contributing to panseek! This guide covers local setup, adding a new adapter, architecture invariants, and the PR review checklist.

## Development Setup

Requirements:
- **Node.js >= 20**
- **pnpm** (repository uses `pnpm` exclusively; do not use Bun or commit `package-lock.json` / `yarn.lock`)

```bash
pnpm install
pnpm test        # Fixture-based Vitest suite (excludes tests/live/**; no network)
pnpm test:live   # Optional manual smoke checks against live keyless endpoints
pnpm typecheck   # tsc --noEmit
pnpm lint        # biome check .
pnpm format      # biome format --write .
pnpm build       # tsup build into dist/
```

All TypeScript files use strict mode (`noUncheckedIndexedAccess: true`), ESM, and `.js` extensions on relative imports.

## Add an Adapter in 30 Minutes

Built-in adapters live under `src/adapters/<name>/index.ts` and are registered in `src/adapters/index.ts`. You never need to edit core dispatch.

### 1. Scaffold the adapter

Run the built-in generator (after `pnpm build`, or via `npx`):

```bash
node dist/bin.js adapter new <name>
# or:
npx panseek adapter new <name>
```

Adapter names must match `/^[a-z][a-z0-9_]*$/` (lowercase letters, digits, and underscores, starting with a letter). The command creates:

- `src/adapters/<name>/index.ts` — starter adapter module
- `tests/adapters/<name>.test.ts` — fixture-based Vitest test
- `tests/fixtures/<name>.json` — sample offline fixture

### 2. Implement `search(ctx)`

Replace the placeholder endpoint and mapping logic in `src/adapters/<name>/index.ts`:

- Use `fetchWithRetry(ctx.fetch, url, init)` from `../../core/http.js` for HTTP requests. Always pass `signal: ctx.signal`.
- Use `isInWindow(publishedAt, { since: ctx.since, until: ctx.until })` from `../../core/window.js` to filter items into the requested UTC window.
- Use `redact()` from `../../core/config.js` whenever surfacing error text, response snippets, or logs that could contain secrets (`KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$`, `Bearer ...`, `Cookie: ...`).
- Return honest status states using the exact vocabulary:

  | State | When to return |
  |---|---|
  | `ok` | Returned one or more matching items |
  | `no-results` | Request succeeded cleanly with zero matching items |
  | `partial` | Some results returned, but part of the pipeline failed or truncated |
  | `rate-limited` | Upstream returned HTTP `429` or rate-limit error |
  | `auth-failed` | Missing/rejected credentials on an attempted request (HTTP `401`/`403`) |
  | `unreachable` | Network failure, DNS error, or local service offline |
  | `timeout` | Request aborted (`AbortError`) or timed out |
  | `schema-drift` | Invalid JSON/HTML/XML or unexpected upstream response shape |
  | `skipped-unconfigured` | Tier 1/2 source missing required credentials or local prerequisite |
  | `error` | Any other unexpected error |

- Respect `ctx.limit` and `ctx.depth` (`quick` | `default` | `deep`).

### 3. Register the adapter

Import and add your adapter to the built-in list in `src/adapters/index.ts`. Do not edit `src/core/runner.ts` or core dispatch logic.

### 4. Add redacted offline fixtures

Save realistic JSON, XML, or HTML responses under `tests/fixtures/<name>.json` (or `.html` / `.xml`) and test against mocked `ctx.fetch` (or mocked `ctx.exec`).

- **Never commit real API keys, bearer tokens, session cookies, email addresses, or personal data.**
- **CI tests (`pnpm test`) must make zero live network calls.**
- Include both an in-window item and an out-of-window item in your fixture so window filtering is tested.
- Test key error states (such as `429` -> `rate-limited`, `401`/`403` -> `auth-failed`, malformed body -> `schema-drift`, or missing credentials -> `skipped-unconfigured` for Tier 1/2).

### 5. Verify

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

Pay close attention to two automated suite checks:
- `tests/core/boundary.test.ts` — enforces zero `node:*` imports and `cheerio/slim`-only HTML/XML parsing across `src/core/*` and `src/adapters/*`.
- `tests/adapters/contract.test.ts` — validates every registered adapter against panseek's contract (metadata, status vocabulary, window rules, error handling, and unconfigured behavior).

## Architecture Invariants

- **Runtime boundary:** `src/core/*` and `src/adapters/*` must not import `node:*`. Import HTML/XML parsing from `cheerio/slim` (never full `cheerio`). Node-only code belongs in `src/platform/*`, `src/index.ts`, and `src/bin.ts`.
- **Node-dependent adapters:** Adapters that need local binaries or Node-only capabilities must declare `runtime: "node"` and use `ctx.exec` or `ctx.readBrowserCookies` rather than importing Node APIs directly.
- **Time window rules:**
  - Structured feeds drop undated items.
  - Web and fallback feeds keep undated items with `metadata.dateUnknown = true` **only** when `since <= today && today <= until`.
- **Credential gating:** Tier 1/2 sources missing credentials must report `skipped-unconfigured`, never `no-results`.
- **Safety & ethics:** All adapters are read-only against platforms. No LLM calls in core, no telemetry, and no CAPTCHA/PoW/anti-bot bypassing.
- **Code style:** Avoid `!` non-null assertions (`style/noNonNullAssertion` in Biome).

## PR Review Checklist

- [ ] Uses `pnpm` only (no unrelated lockfile or toolchain changes).
- [ ] `src/core/*` and `src/adapters/*` contain zero `node:*` imports and only `cheerio/slim` (no full `cheerio`).
- [ ] New adapters are registered in `src/adapters/index.ts` (core dispatch untouched) and declare `runtime: "node"` if they require Node binaries/APIs.
- [ ] Missing Tier 1/2 credentials return `skipped-unconfigured`, never `no-results`.
- [ ] Time window filtering follows structured vs. web/fallback undated rules.
- [ ] Secrets and auth headers are redacted via `redact()`; fixtures contain zero real tokens, cookies, or personal data.
- [ ] Fixture-based unit tests cover happy path, window filtering, and key failure statuses with zero live network calls.
- [ ] No `!` non-null assertions; `pnpm format` / `pnpm lint` clean.
- [ ] `pnpm test`, `pnpm typecheck`, `pnpm lint`, and `pnpm build` all pass.
