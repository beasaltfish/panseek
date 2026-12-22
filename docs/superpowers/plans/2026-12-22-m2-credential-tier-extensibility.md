# panseek M2 (Credential Tier + Extensibility) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver all remaining v1 sources (`bluesky`, `x`, `tiktok`, `xiaohongshu` — bringing panseek to all 14 v1 sources), paid web search backends (`Brave` / `Exa` / `Serper` / `Parallel` + `config.json` `webBackend`), external plugin loading (`config.json` `plugins`), `panseek doctor`, `panseek setup` / `panseek auth <source>`, and `panseek adapter new <name>`.

**Architecture:** All 14 adapters in `src/adapters/*` and all core modules in `src/core/*` remain 100% free of `node:*` imports (enforced by `tests/core/boundary.test.ts`). Node-only capabilities — HTTP service probing (`src/platform/services.ts`), atomic `0600` `.env` writing (`src/platform/env-file.ts`), macOS/Linux in-memory browser-cookie reading (`src/platform/browser-cookies.ts`), dynamic ESM plugin loading (`src/platform/plugins.ts`), adapter scaffolding (`src/platform/scaffold.ts`), and TTY prompt I/O — live strictly in `src/platform/*`, `src/index.ts`, and `src/bin.ts` and are injected into core/CLI for full offline testability.

**Tech Stack:** TypeScript (strict, ESM, Node >= 20), pnpm, tsup, vitest, biome, zod, `cheerio/slim`, commander, dotenv. Zero new runtime dependencies required.

**Spec:** [docs/design.md](../../design.md) — this plan covers **M2 only**. M3 (public release, `CONTRIBUTING.md`, GitHub Actions CI, npm trusted publishing, demo/announcement) gets its own plan.

## Global Constraints

- Runtime: Node >= 20, ESM, TypeScript strict (`noUncheckedIndexedAccess: true`). Relative imports use `.js` suffix. Package manager: **pnpm only** (no Bun).
- `src/core/*` and `src/adapters/*` must not import `node:*` and must import HTML/XML parsing only from `"cheerio/slim"` (never `"cheerio"`). Enforced by `tests/core/boundary.test.ts`.
- Node-only code lives strictly in `src/platform/*`, `src/index.ts`, and `src/bin.ts`.
- Status vocabulary (exact): `ok`, `no-results`, `partial`, `rate-limited`, `auth-failed`, `unreachable`, `timeout`, `schema-drift`, `skipped-unconfigured`, `error`. Tier 1/2 sources missing credentials MUST report `skipped-unconfigured` naming missing requirement paths (variable names only, never values), never `no-results`.
- Secrets are NEVER printed, logged, echoed, or written anywhere except `~/.config/panseek/.env` (mode `0600`). Browser cookies for X require explicit `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`, are read in-memory only, and are never written to disk or logs.
- `panseek setup` / `auth` NEVER auto-run; on non-TTY they exit cleanly without prompting and print the non-interactive env var / `.env` equivalent. `panseek sources` and `panseek doctor` are always non-interactive and print variable names only.
- Avoid `!` non-null assertions (`style/noNonNullAssertion` in Biome).
- CI tests (`pnpm test`) must make **zero live network calls**.
- Sandbox tool execution tip: invoke `./node_modules/.bin/{vitest,tsc,biome,tsup}` directly when `pnpm <script>` hits `spawn EPERM` inside macOS sandbox.

## Review Focus

1. **Consent guard (`PANSEEK_BROWSER_CONSENT=false`)**: setting `PANSEEK_BROWSER_CONSENT=false` + `PANSEEK_FROM_BROWSER=chrome` must NOT satisfy X readiness and must NEVER read browser cookies — pinned via `RequirementOption.envEquals` in Task 1 and tested in Tasks 1 & 3.
2. **Secret non-leakage in setup/auth/doctor/adapters**: `BSKY_APP_PASSWORD`, `X_BEARER_TOKEN`, `XAI_API_KEY`, `AUTH_TOKEN`, `CT0`, `SCRAPECREATORS_API_KEY`, `BRAVE_API_KEY`, etc. must never appear in `doctor` output, `status.detail`, `ctx.log`, or wizard echoes — tests in Tasks 1, 2, 3, 6, and 7.
3. **Paid web backend failures must not look quiet**: an invalid `BRAVE_API_KEY` (HTTP 401/403) must return `auth-failed` honestly rather than falling through silently to `no-results`; explicit `webBackend: "exa"` without `EXA_API_KEY` must report clearly — test in Task 1.
4. **Atomic `.env` writes & preservation**: `upsertEnvFile` must preserve existing comments/unrelated keys, update existing keys in place, create directory mode `0700` and file mode `0600`, and write atomically via temp file + rename — test in Task 1.
5. **Plugin validation & scaffold safety**: invalid plugin exports (missing `search` or `name`), duplicate plugin names/aliases, or invalid `adapter new` names (`../escape`, uppercase, already-existing dir) must fail cleanly with exit `2` — tests in Tasks 5 and 6.

---

### Task 1: Core M2 foundations — `envEquals`, paid web backends + `webBackend`, service probe, atomic `.env` writer

**Files:**
- Modify: `src/core/types.ts`, `src/core/registry.ts`, `src/core/websearch.ts`, `src/core/runner.ts`, `src/core/index.ts`, `src/cli.ts`
- Create: `src/platform/services.ts`, `src/platform/env-file.ts`
- Test: `tests/core/registry.test.ts`, `tests/core/websearch.test.ts`, `tests/platform/services.test.ts`, `tests/platform/env-file.test.ts`

**Interfaces:**
- `src/core/types.ts`:
  - Add `envEquals?: Record<string, string>` to `RequirementOption` (every key must exist and match value case-insensitively after trim, e.g. `{ PANSEEK_BROWSER_CONSENT: "true" }`).
  - Add `readBrowserCookies?: (domain: string, browsers: string[]) => Promise<Record<string, string> | undefined>` to `SearchContext`.
- `src/core/registry.ts`:
  - Evaluate `opt.envEquals` in `checkReadiness` (missing/mismatch recorded as `env: KEY=VALUE` in `MissingOption.env` so `describeMissing` prints `needs env: PANSEEK_BROWSER_CONSENT=true + PANSEEK_FROM_BROWSER`).
- `src/core/websearch.ts`:
  - Extend `WebSearchDeps` with `webBackend?: string` (from `appConfig.webBackend`).
  - Paid backend order when `webBackend` is omitted or `"auto"`: `brave` (`BRAVE_API_KEY`) -> `exa` (`EXA_API_KEY`) -> `serper` (`SERPER_API_KEY`) -> `parallel` (`PARALLEL_API_KEY`), first configured; otherwise keyless ladder.
  - Explicit `webBackend`: `"brave" | "exa" | "serper" | "parallel"` uses that paid backend (returning `skipped-unconfigured` / `auth-failed` if its key is missing/invalid); `"keyless"` forces the keyless ladder even if paid keys are set; `"searxng"` forces SearXNG.
  - Paid backends use `fetchWithRetry`, respect `opts.site` (`includeDomains: [site]` for Exa; `site:<site>` prefix for Brave/Serper/Parallel), pass `opts.signal`, and classify 401/403 -> `auth-failed`, 429 -> `rate-limited`, invalid payload -> `schema-drift`, network error -> `unreachable`.
- `src/core/runner.ts`, `src/core/index.ts`, `src/cli.ts`:
  - Thread `readBrowserCookies?: SearchContext["readBrowserCookies"]` through `RunDeps`, `SearchRuntime`, `CliPlatform`.
  - Pass `webBackend: appConfig.webBackend` into `createWebSearch(...)` in both `src/core/index.ts` and `src/cli.ts`.
- `src/platform/services.ts` (`node:*` / `fetch`):
  - `export function makeHasService(fetchImpl?: typeof fetch, timeoutMs?: number): (service: ServiceRequirement, config: Record<string, string | undefined>) => Promise<boolean>` — resolves base URL from `service.envUrlVar ? config[service.envUrlVar] : undefined` else `service.defaultUrl`, sends a fast `GET` probe (default timeout `1500ms`) against `<base>/health` (falling back to `<base>/`), returns `true` on any HTTP 2xx–4xx response from a live service (e.g. `res.status < 500`), `false` on network error/timeout/5xx/invalid URL.
- `src/platform/env-file.ts` (`node:fs`, `node:path`):
  - `export function upsertEnvFile(filePath: string, updates: Record<string, string>): void` — creates parent dir (`mode: 0o700`), preserves existing comments and untouched lines, updates matching `KEY=...` / `export KEY=...` lines in place, appends new keys, quotes values containing spaces/`#`/newlines safely, writes via temp file (`mode: 0o600`) + `renameSync` (atomic) + `chmodSync(filePath, 0o600)`.

- [ ] **Step 1: Write failing tests**
  - `tests/core/registry.test.ts`: add `envEquals` cases (`PANSEEK_BROWSER_CONSENT=false` fails readiness; `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=chrome` passes).
  - `tests/core/websearch.test.ts`: add tests for each paid backend (Brave API JSON, Exa API JSON with `includeDomains` when `opts.site` set, Serper API JSON, Parallel API JSON), priority order (`BRAVE_API_KEY` beats `EXA_API_KEY`), explicit `webBackend: "exa"` / `"keyless"`, and `auth-failed` on HTTP 401 without masking as `no-results`.
  - `tests/platform/services.test.ts`: tests `makeHasService` returning `true` on 200, honoring `envUrlVar`, returning `false` on network error/timeout/500.
  - `tests/platform/env-file.test.ts`: tests creating new `.env` with mode `0600`, preserving comments and unrelated keys, updating existing key in place, and handling values with `=` / spaces.
- [ ] **Step 2: Run tests to verify RED**
  - Run: `./node_modules/.bin/vitest run tests/core/registry.test.ts tests/core/websearch.test.ts tests/platform/services.test.ts tests/platform/env-file.test.ts`
- [ ] **Step 3: Implement**
- [ ] **Step 4: Verify GREEN**
  - Run: `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check .`
- [ ] **Step 5: Commit**
  - `git commit -m "feat(m2): add envEquals readiness, paid web backends, service probe, and atomic env file writer"`

---

### Task 2: Bluesky adapter (`bluesky`)

**Files:**
- Create: `src/adapters/bluesky/index.ts`
- Test: `tests/adapters/bluesky.test.ts`

**Interfaces:**
- Produces: `export const blueskyAdapter: Adapter` (`name: "bluesky"`, `displayName: "Bluesky"`, `description: "Bluesky posts via AT Protocol search"`, `aliases: ["bsky"]`, `tier: 1`, `runtime: "any"`, `requirements: { anyOf: [{ env: ["BSKY_HANDLE", "BSKY_APP_PASSWORD"] }] }`).

- [ ] **Step 1: Write failing tests**
  - `tests/adapters/bluesky.test.ts`:
    - Calls `POST https://bsky.social/xrpc/com.atproto.server.createSession` with `{ identifier, password }`, then `GET https://bsky.social/xrpc/app.bsky.feed.searchPosts` with `Authorization: Bearer <accessJwt>`, `q`, `limit`, `since`, `until`.
    - Maps `uri` (`at://did:plc:abc/app.bsky.feed.post/xyz`) -> `https://bsky.app/profile/<handle>/post/xyz`, `record.text` -> `title` (first line/truncated <= 120 chars) & `snippet`, `author: { handle, displayName }`, `record.createdAt` -> `publishedAt` filtered with `isInWindow`, `engagement: { likes: likeCount, reposts: repostCount, comments: replyCount }`, `metadata: { uri, cid }`.
    - Returns `auth-failed` on 400/401 from `createSession` or 401 from `searchPosts` (verifying neither `BSKY_APP_PASSWORD` nor `accessJwt` leaks into `status.detail`).
    - Returns `rate-limited` on 429, `schema-drift` on missing/non-array `posts` or missing `accessJwt`, `unreachable` on network error, `timeout` on abort, `no-results` when all posts are out of window.
- [ ] **Step 2: Run RED**, **Step 3: Implement** (`fetchWithRetry` for `searchPosts`, single call for `createSession`, zero `node:*`, optional custom `BSKY_SERVICE` base defaulting to `https://bsky.social`), **Step 4: Verify GREEN**, **Step 5: Commit**:
  - `git commit -m "feat(adapters): add Bluesky AT Protocol adapter"`

---

### Task 3: X adapter (`x`) + Node in-memory browser-cookie reader

**Files:**
- Create: `src/adapters/x/index.ts`, `src/platform/browser-cookies.ts`
- Modify: `src/index.ts`, `src/bin.ts` (wire `makeHasService()` and `makeReadBrowserCookies()`)
- Test: `tests/adapters/x.test.ts`, `tests/platform/browser-cookies.test.ts`

**Interfaces:**
- `src/adapters/x/index.ts` (zero `node:*` imports!):
  - `export const xAdapter: Adapter` (`name: "x"`, `displayName: "X"`, `description: "X (Twitter) posts via X API v2, xAI search, or explicit cookie jar"`, `aliases: ["twitter"]`, `tier: 2`, `runtime: "any"`, `requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }, { env: ["XAI_API_KEY"] }, { env: ["AUTH_TOKEN", "CT0"] }, { env: ["PANSEEK_FROM_BROWSER"], envEquals: { PANSEEK_BROWSER_CONSENT: "true" } }] }`).
  - Ordered backend dispatch:
    1. `X_BEARER_TOKEN` -> `GET https://api.x.com/2/tweets/search/recent` (`query`, `max_results`, `start_time`, `end_time`, `tweet.fields=created_at,public_metrics,author_id`, `expansions=author_id`, `user.fields=username,name`).
    2. `XAI_API_KEY` -> `POST https://api.x.ai/v1/responses` (`model: "grok-3-mini"`, `tools: [{ type: "x_search", from_date: ctx.since, to_date: ctx.until }]`, requesting structured JSON posts — strictly as a search backend, parsing returned citations/posts into `ResultItem[]`).
    3. Cookie jar (`AUTH_TOKEN` + `CT0` from `ctx.config`, OR `await ctx.readBrowserCookies?.("x.com", browsers)` **strictly guarded** by `ctx.config.PANSEEK_BROWSER_CONSENT?.trim().toLowerCase() === "true"` and `PANSEEK_FROM_BROWSER`) -> `GET https://x.com/i/api/2/search/adaptive.json` with `Cookie: auth_token=...; ct0=...`, `x-csrf-token: ...`, `x-twitter-auth-type: OAuth2Session`, parsing `globalObjects.tweets` + `globalObjects.users`.
- `src/platform/browser-cookies.ts` (`node:os`, `node:fs`, `node:path`):
  - `export function makeReadBrowserCookies(opts?: { platform?: NodeJS.Platform; exec?: SearchContext["exec"] }): NonNullable<SearchContext["readBrowserCookies"]>`
  - On `win32`: returns `undefined` cleanly (per `design.md` line 49: macOS/Linux only in v1).
  - On `darwin`/`linux`: validates browser names against allowlist (`chrome`, `chromium`, `brave`, `edge`, `firefox`), reads Firefox `cookies.sqlite` via `sqlite3` CLI (`execFile` read-only copy or immutable URI) when available or Chromium cookie DB cleanly in memory, returning `{ auth_token, ct0 }` or `undefined` without ever writing secrets to disk or logs.

- [ ] **Step 1: Write failing tests**
  - `tests/adapters/x.test.ts`:
    - Tests `X_BEARER_TOKEN` backend (maps tweets + expanded users + `public_metrics` + `isInWindow`, 401 -> `auth-failed`, 429 -> `rate-limited`, never leaks bearer token).
    - Tests `XAI_API_KEY` backend (maps structured posts + `isInWindow`, 401 -> `auth-failed`, malformed response -> `schema-drift`).
    - Tests explicit `AUTH_TOKEN` + `CT0` cookie backend (maps `globalObjects.tweets` + `users`, sends `x-csrf-token` and `Cookie`, never leaks `AUTH_TOKEN`/`CT0` on failure).
    - Tests browser-cookie backend: calls `ctx.readBrowserCookies` ONLY when `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=firefox`; when `PANSEEK_BROWSER_CONSENT=false` does NOT call `readBrowserCookies` and returns `auth-failed`/`skipped-unconfigured`.
    - Tests priority order (`X_BEARER_TOKEN` wins over `XAI_API_KEY` and cookies).
  - `tests/platform/browser-cookies.test.ts`:
    - Returns `undefined` on `win32` without calling `exec`.
    - Rejects unknown browser names safely (no arbitrary path/command injection).
    - Parses mocked `sqlite3` output into `{ auth_token, ct0 }` in memory.
- [ ] **Step 2: Run RED**, **Step 3: Implement & wire `makeHasService()` + `makeReadBrowserCookies()` into `src/index.ts` and `src/bin.ts`**, **Step 4: Verify GREEN**, **Step 5: Commit**:
  - `git commit -m "feat(adapters): add X multi-backend adapter and Node browser-cookie reader"`

---

### Task 4: TikTok (`tiktok`) and Xiaohongshu (`xiaohongshu`) adapters

**Files:**
- Create: `src/adapters/tiktok/index.ts`, `src/adapters/xiaohongshu/index.ts`
- Test: `tests/adapters/tiktok.test.ts`, `tests/adapters/xiaohongshu.test.ts`

**Interfaces:**
- `src/adapters/tiktok/index.ts` (zero `node:*`):
  - `export const tiktokAdapter: Adapter` (`name: "tiktok"`, `displayName: "TikTok"`, `description: "TikTok videos via ScrapeCreators API or keyless web discovery + yt-dlp"`, `aliases: ["tt"]`, `tier: 2`, `runtime: "any"`, `defaultTimeoutMs: 120_000`, `requirements: { anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }] }`).
  - When `SCRAPECREATORS_API_KEY` is set: `GET https://api.scrapecreators.com/v1/tiktok/search/keyword?query=<q>` with header `x-api-key`, maps video URL, desc, author, `create_time` (epoch -> ISO -> `isInWindow`), `statistics` (`play_count`, `digg_count`, `comment_count`, `share_count`), 401/403 -> `auth-failed`, 429 -> `rate-limited`, invalid payload -> `schema-drift`.
  - When `SCRAPECREATORS_API_KEY` is absent: keyless fallback via `ctx.webSearch(ctx.query, { count: ctx.limit * 2, site: "tiktok.com" })` filtering `/@[^/]+/video/\d+` URLs, then enriching up to `ctx.limit` discovered URLs via `ctx.exec("yt-dlp", [url, "--dump-json", "--skip-download", "--no-warnings"])` (preserving discovered rows with `partial` if `yt-dlp` fails and window includes today).
- `src/adapters/xiaohongshu/index.ts` (zero `node:*`):
  - `export const xiaohongshuAdapter: Adapter` (`name: "xiaohongshu"`, `displayName: "Xiaohongshu"`, `description: "Xiaohongshu notes via local xiaohongshu-mcp service"`, `aliases: ["xhs"]`, `tier: 2`, `runtime: "any"`, `requirements: { anyOf: [{ service: { name: "xiaohongshu-mcp", defaultUrl: "http://localhost:18060", envUrlVar: "XIAOHONGSHU_API_BASE" } }], optionalEnv: ["XIAOHONGSHU_API_BASE"] }`).
  - Base URL: `ctx.config.XIAOHONGSHU_API_BASE?.trim() || "http://localhost:18060"` (strip trailing slash, validate `http:`/`https:`).
  - Calls `POST <base>/api/v1/feeds/search` with `{ keyword: ctx.query }` via `fetchWithRetry`; maps note `id`, URL `https://www.xiaohongshu.com/explore/<id>`, title, desc/snippet, author (`user.nickname`), `engagement` (`likes`, `comments`, `raw: { collects }`), date (`time` epoch ms/sec or ISO string filtered via `isInWindow`, keeping undated items with `dateUnknown: true` when service omits timestamps and `since <= today && today <= until`).
  - 401/403 or response indicating logged out -> `auth-failed`; connection refused / fetch throw -> `unreachable`; invalid JSON/missing feeds array -> `schema-drift`.

- [ ] **Step 1: Write failing tests** (`tests/adapters/tiktok.test.ts`, `tests/adapters/xiaohongshu.test.ts`)
- [ ] **Step 2: Run RED**, **Step 3: Implement**, **Step 4: Verify GREEN**, **Step 5: Commit**:
  - `git commit -m "feat(adapters): add TikTok and Xiaohongshu adapters"`

---

### Task 5: Plugin loader (`src/platform/plugins.ts`) and adapter scaffolder (`src/platform/scaffold.ts`)

**Files:**
- Create: `src/platform/plugins.ts`, `src/platform/scaffold.ts`
- Test: `tests/platform/plugins.test.ts`, `tests/platform/scaffold.test.ts`

**Interfaces:**
- `src/platform/plugins.ts`:
  - `export function validatePluginAdapter(value: unknown, specifier: string): Adapter` (checks non-empty `name`, `displayName`, `description`, `tier` in `0|1|2`, `requirements` object, `typeof search === "function"`, throws descriptive error naming `specifier` if invalid).
  - `export async function loadPlugins(specifiers: string[], opts?: { baseDir?: string; importModule?: (specifier: string) => Promise<unknown> }): Promise<Adapter[]>` — resolves `./` and `../` paths against `baseDir ?? process.cwd()` via `pathToFileURL`, dynamic-imports each ESM module, extracts `mod.default` (or `mod.adapter`), validates via `validatePluginAdapter`.
- `src/platform/scaffold.ts`:
  - `export function scaffoldAdapter(name: string, rootDir: string): { createdFiles: string[] }`
  - Validates `name` against `/^[a-z][a-z0-9_]*$/` (rejecting path traversal, uppercase, dashes, empty strings); rejects if `src/adapters/<name>` already exists.
  - Creates:
    1. `src/adapters/<name>/index.ts` (typed `Adapter` skeleton using `fetchWithRetry`, `isInWindow`, zero `node:*`)
    2. `tests/adapters/<name>.test.ts` (fixture-based Vitest test skeleton)
    3. `tests/fixtures/<name>.json` (sample fixture file)

- [ ] **Step 1: Write failing tests** (`tests/platform/plugins.test.ts` with real temp `.mjs` plugin + invalid export + relative path resolution; `tests/platform/scaffold.test.ts` with temp rootDir + invalid name rejection + existing directory rejection)
- [ ] **Step 2: Run RED**, **Step 3: Implement**, **Step 4: Verify GREEN**, **Step 5: Commit**:
  - `git commit -m "feat(platform): add ESM plugin loader and adapter scaffolding generator"`

---

### Task 6: CLI `doctor`, `adapter new <name>`, and plugin loading wiring

**Files:**
- Modify: `src/cli.ts`, `src/index.ts`, `src/bin.ts`
- Test: `tests/cli.test.ts`, `tests/index.test.ts`

**Interfaces:**
- Extend `CliPlatform`:
  - `configDir?: () => string`
  - `loadPlugins?: (specifiers: string[]) => Promise<Adapter[]>`
  - `scaffoldAdapter?: (name: string) => { createdFiles: string[] }`
  - `fileExists?: (path: string) => boolean`
  - `nodeVersion?: string`
- Wire `loadPlugins` into BOTH `src/cli.ts` (merging `builtInAdapters` + loaded `appConfig.plugins` into `createRegistry`, catching plugin/duplicate errors as exit `2`) and `src/index.ts` (loading `appConfig.plugins` when `runtime?.adapters` is omitted).
- Add CLI subcommands in `src/cli.ts`:
  - `panseek doctor [--json]`: non-interactive; inspects config dir, `.env` / `config.json` presence, Node version, required binaries (`yt-dlp`, `gh`), local services (`xiaohongshu-mcp`), active plugins, and per-source readiness (variable names ONLY — never secret values!). Exits `0`.
  - `panseek adapter new <name>`: calls `platform.scaffoldAdapter(name)`, prints created file paths + reminder to register in `src/adapters/index.ts`, exits `0` (invalid name / existing dir / missing platform helper -> stderr + exit `2`).

- [ ] **Step 1: Write failing tests** (in `tests/cli.test.ts`: `doctor` text & `--json` never leaks secret values, `adapter new foo` success + `adapter new ../bad` exit `2`, plugin loading success + invalid plugin exit `2`; in `tests/index.test.ts`: Node `search` loads `appConfig.plugins`)
- [ ] **Step 2: Run RED**, **Step 3: Implement & wire in `src/cli.ts`, `src/index.ts`, `src/bin.ts`**, **Step 4: Verify GREEN**, **Step 5: Commit**:
  - `git commit -m "feat(cli): add doctor, adapter new, and config.json plugin loading"`

---

### Task 7: Interactive `panseek setup` and `panseek auth <source>` wizard

**Files:**
- Create: `src/core/wizard.ts` (pure testable wizard + credential probe logic, zero `node:*`)
- Create: `src/platform/tty.ts` (Node TTY masked input & confirmation prompts)
- Modify: `src/cli.ts`, `src/bin.ts`
- Test: `tests/core/wizard.test.ts`, `tests/cli.test.ts`

**Interfaces:**
- `src/core/wizard.ts` (zero `node:*`):
  - `export interface WizardIO { isTTY: boolean; prompt(question: string): Promise<string>; promptSecret(question: string): Promise<string>; confirm(question: string, defaultYes?: boolean): Promise<boolean>; writeOut(msg: string): void; writeErr(msg: string): void; }`
  - `export interface WizardDeps { io: WizardIO; config: Record<string, string | undefined>; fetch: typeof fetch; envFilePath: string; saveEnv: (updates: Record<string, string>) => void; registry: AdapterRegistry; probe: ReadinessProbe; }`
  - `export async function probeCredential(source: string, updates: Record<string, string>, fetchImpl: typeof fetch): Promise<{ ok: boolean; detail?: string }>` (cheap read-only probe per source: Bluesky `createSession`, X bearer `/2/users/me` or xAI `/v1/models`, TikTok ScrapeCreators probe, Xiaohongshu `<base>/health` or login check, paid web keys Brave/Exa/Serper/Parallel probe).
  - `export async function runSetupWizard(opts: { sources?: string[]; singleSource?: string }, deps: WizardDeps): Promise<number>`
    - Validates explicit `singleSource` / `sources` (unknown -> stderr + exit `2`).
    - Non-TTY (`!io.isTTY`): prints non-interactive env var / `.env` setup instructions (variable names only, never prompts!) and returns `0`.
    - Interactive TTY: lists sources with tier & readiness, walks optional Tier 1/2 sources (or single source), allows skipping every source; for keys asks masked input -> probes credential -> on success calls `saveEnv` (atomic `0600` `.env`) without ever echoing secret values, on failure shows reason and offers retry or skip; for X browser cookies asks explicit consent before saving `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`; ends with ready-source count and `panseek "your topic"`.
- `src/platform/tty.ts` (`node:readline`): implements masked `promptSecret` (raw mode on TTY, prints `*` or nothing, handles Ctrl-C/Enter/Backspace cleanly), plain `prompt`, and `confirm`.
- Wire `panseek setup [--sources <list>]` and `panseek auth <source>` in `src/cli.ts` and `src/bin.ts`.

- [ ] **Step 1: Write failing tests** (`tests/core/wizard.test.ts`: non-TTY prints env var hints without prompting; interactive Bluesky happy path saves both vars and never echoes password; invalid credential triggers retry/skip; X browser consent `no` writes nothing, `yes` writes `PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER`; `tests/cli.test.ts`: `setup` non-TTY, `auth bluesky`, `auth unknown` -> exit `2`)
- [ ] **Step 2: Run RED**, **Step 3: Implement**, **Step 4: Verify GREEN**, **Step 5: Commit**:
  - `git commit -m "feat(cli): add opt-in interactive setup and auth credential wizard"`

---

### Task 8: Register all 14 v1 adapters, expand contract suite, finalize docs & full M2 verification

**Files:**
- Modify: `src/adapters/index.ts`, `tests/adapters/contract.test.ts`, `README.md`, `AGENTS.md`

- [ ] **Step 1: Register all 14 built-in adapters** in `src/adapters/index.ts`:
  `web`, `hackernews`, `reddit`, `github`, `arxiv`, `polymarket`, `news_rss`, `devto`, `youtube`, `podcasts`, `bluesky`, `x`, `tiktok`, `xiaohongshu`.
- [ ] **Step 2: Update `tests/adapters/contract.test.ts`** to assert all 14 built-in adapters (10 Tier 0, 1 Tier 1, 3 Tier 2), zero name/alias collisions, valid metadata, honest non-throwing failure/malformed handling (supplying dummy env/cookie config when invoking Tier 1/2 adapters' `search()` directly so transport failure paths are exercised!), and verifying every Tier 1/2 adapter reports `skipped-unconfigured` via `runSearch` when unconfigured!
- [ ] **Step 3: Finalize `README.md` and `AGENTS.md`** covering all 14 sources (Tiers 0/1/2), paid web backends + `webBackend`, `setup` / `auth` / `doctor` / `adapter new`, plugin API, and updated repository layout.
- [ ] **Step 4: Full M2 Verification**
  - Run: `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check . && ./node_modules/.bin/tsup`
  - Confirm `tests/core/boundary.test.ts` passes across all 14 adapters and `dist/core` bundle closure STILL contains zero `node:*` and zero full `"cheerio"` imports!
  - Run offline CLI smoke checks: `node dist/bin.js --help`, `node dist/bin.js sources`, `node dist/bin.js doctor`, `node dist/bin.js setup` (non-TTY hint, exit `0`).
- [ ] **Step 5: Commit**
  - `git add src/adapters/index.ts tests/adapters/contract.test.ts README.md AGENTS.md docs/superpowers/plans/2026-12-22-m2-credential-tier-extensibility.md`
  - `git commit -m "feat(m2): register all 14 v1 adapters, expand contract tests, and finalize M2 docs"`
