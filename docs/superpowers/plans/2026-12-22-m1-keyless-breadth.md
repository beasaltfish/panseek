# panseek M1 (Keyless Breadth) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expand panseek from 2 to all 10 Tier-0 (keyless) sources (`web`, `hackernews`, `github`, `polymarket`, `devto`, `arxiv`, `news_rss`, `reddit`, `youtube`, `podcasts`), add shared 429/5xx HTTP retry, `md` and `ndjson` output formats, Node `exec` wiring for `yt-dlp`, a cross-adapter contract test suite, and an opt-in `pnpm test:live` harness.

**Architecture:** All new adapters live in `src/adapters/<name>/index.ts` and stay 100% free of `node:*` imports (even `runtime: "node"` adapters like `youtube` and `podcasts` call `ctx.exec` and `ctx.fetch` only; HTML/XML parsing uses `cheerio/slim` exclusively). Shared 429/5xx retry lives in `src/core/http.ts`, `md`/`ndjson` formatting extends `src/core/output.ts` + `src/cli.ts`, and Node child-process execution lives in `src/platform/exec.ts` (injected via `src/index.ts` and `src/bin.ts`).

**Tech Stack:** TypeScript (strict, ESM, Node >= 20), pnpm, tsup, vitest, biome, zod, `cheerio/slim` (HTML + `{ xmlMode: true }` for Atom/RSS), commander, dotenv. Zero new runtime dependencies needed.

**Spec:** [docs/design.md](../../design.md) — this plan covers **M1 only** (`reddit`, `github`, `arxiv`, `polymarket`, `news_rss`, `devto`, `youtube`, `podcasts`; fixtures; shared 429/5xx retry helper; `md` + `ndjson` output formats; `pnpm test:live` harness). M2 (Tier 1/2 adapters `bluesky`/`x`/`tiktok`/`xiaohongshu`, paid web backends, `setup`/`auth`/`doctor`/`adapter new`, plugins) and M3 (public release) get their own plans.

## Global Constraints

- Runtime: Node >= 20, ESM, TypeScript strict (`noUncheckedIndexedAccess: true`). Relative imports use `.js` suffix. Package manager: **pnpm only** (no Bun).
- `src/core/*` and `src/adapters/*` must not import `node:*` and must import HTML/XML parsing only from `"cheerio/slim"` (never `"cheerio"`). Enforced by `tests/core/boundary.test.ts`.
- Node-only code lives strictly in `src/platform/*`, `src/index.ts`, and `src/bin.ts`.
- Adapters needing `ctx.exec` / external binaries declare `runtime: "node"`, `defaultTimeoutMs: 120_000`, and `requirements: { anyOf: [{ binaries: ["yt-dlp"] }] }`.
- Every adapter enforces the UTC window `[ctx.since, ctx.until]` client-side via `isInWindow()`. Structured feeds drop undated items; `web` (and `reddit` web-only fallback rows with no recoverable date) keep undated items with `metadata.dateUnknown = true` only when `ctx.since <= ctx.today && ctx.today <= ctx.until`.
- Shared 429/5xx retry: 1 retry with jittered backoff where the API allows (excluding keyless HTML web-search rungs, which fail over immediately).
- Status vocabulary (exact): `ok`, `no-results`, `partial`, `rate-limited`, `auth-failed`, `unreachable`, `timeout`, `schema-drift`, `skipped-unconfigured`, `error`. Never misreport failures, bot blocks, or schema drift as `no-results`.
- Output formats: `table`, `md`, `json`, `ndjson`. Status summary prints to stderr for text modes (`table`, `md`); JSON/NDJSON stdout contains only valid JSON/NDJSON. `--output FILE` writes only to `FILE` (never stdout).
- Secrets are never printed, logged, or written to outputs (including tokens obtained from `gh auth token`).
- Avoid `!` non-null assertions (`style/noNonNullAssertion` in Biome).
- CI tests (`pnpm test`) must make **zero live network calls**; live endpoint checks run only via `pnpm test:live` (explicitly excluded from default vitest config).
- Sandbox tool execution tip: invoke `./node_modules/.bin/{vitest,tsc,biome,tsup}` directly when `pnpm <script>` hits `spawn EPERM` inside macOS sandbox.

## Review Focus

1. **Shell injection in `makeExec()` (`src/platform/exec.ts`)**: untrusted user queries (e.g. `"; rm -rf /"`, `$(whoami)`, backticks) passed to `yt-dlp` MUST use `execFile` (never `exec` with a shell), and `exec` must enforce `timeoutMs` and `AbortSignal` cleanly — test in Task 1.
2. **XML/RSS & malformed feed payloads**: malformed XML, missing `<entry>`/`<item>`, non-ISO RFC 2822 dates (`pubDate`), or empty fields in `arxiv`/`news_rss` must yield `schema-drift` or clean skip, never throw — tests in Task 4.
3. **GitHub rate limits & token secrecy**: HTTP 403 with `X-RateLimit-Remaining: 0` (or secondary rate limit 403/429) must return `rate-limited` (not `error` or `auth-failed`), 401 returns `auth-failed`, and a token from `gh auth token` must never leak into `status.detail` or `ctx.log` — test in Task 2.
4. **Partial enrichment & missing `ctx.exec`**: when `reddit` discovers threads via `ctx.webSearch` but Arctic Shift fails, it keeps discovered items and reports `partial` (not `error` or `no-results`); when `youtube`/`podcasts` are called without `ctx.exec`, they return `error` cleanly instead of throwing `TypeError` — tests in Tasks 5 and 6.
5. **NDJSON & Markdown output integrity**: `md` must escape/sanitize ANSI & control characters and link titles cleanly; `ndjson` must emit one valid JSON object per line ending with `{"_meta": ...}` even when `results` is empty — test in Task 1.

---

### Task 1: Core M1 foundations — `fetchWithRetry`, `md`/`ndjson` output, Node `exec` wiring

**Files:**
- Create: `src/core/http.ts`, `src/platform/exec.ts`
- Modify: `src/core/types.ts`, `src/core/runner.ts`, `src/core/output.ts`, `src/cli.ts`, `src/core/index.ts`, `src/index.ts`, `src/bin.ts`
- Test: `tests/core/http.test.ts`, `tests/platform/exec.test.ts`, `tests/core/output.test.ts`, `tests/cli.test.ts`

**Interfaces:**
- Produces:
  - `src/core/http.ts` (zero `node:*`):
    ```ts
    export interface RetryOptions {
      retries?: number;          // default 1
      baseDelayMs?: number;      // default 300
      maxDelayMs?: number;       // default 5_000
      jitter?: () => number;     // default Math.random (0..1)
      sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    }
    export async function fetchWithRetry(
      fetchImpl: typeof fetch,
      input: string | URL,
      init?: RequestInit,
      opts?: RetryOptions,
    ): Promise<Response>;
    ```
  - `src/core/output.ts`: widen `OutputFormat = "table" | "md" | "json" | "ndjson"`; `formatReport(report: SearchReport, format: OutputFormat): string`.
  - `src/platform/exec.ts` (`node:child_process`): `export function makeExec(defaultTimeoutMs?: number): NonNullable<SearchContext["exec"]>` (widen `SearchContext["exec"]` `opts` in `src/core/types.ts` to `{ timeoutMs?: number; signal?: AbortSignal }` and have `src/core/runner.ts` forward `controller.signal` when calling `deps.exec`, so `yt-dlp` child processes are actually killed on adapter/overall timeout).
  - `CliPlatform.exec?: SearchContext["exec"]` in `src/cli.ts`, `SearchRuntime.exec?: SearchContext["exec"]` in `src/core/index.ts`, wired through `runSearch` and defaulted to `makeExec()` in `src/index.ts` and `src/bin.ts`.

- [ ] **Step 1: Write failing tests**

`tests/core/http.test.ts`:
- retries once on HTTP 429 and returns the second 200 response (verifying `sleep` was called once with capped backoff honoring `Retry-After` seconds header when present).
- retries once on HTTP 503 and returns the second response even if it also fails (does not exceed `retries: 1`).
- does NOT retry on HTTP 400 / 401 / 403 / 404.
- aborts immediately without retrying when `init.signal` is aborted before or during backoff sleep.

`tests/platform/exec.test.ts`:
- runs `process.execPath` (`node -e "console.log(process.argv[1])"`) with metacharacters `"; echo INJECTED $(id)"` as a single argv argument and verifies stdout prints the literal string unchanged (no shell evaluation).
- returns non-zero `code` and captures `stderr` without throwing when the child exits non-zero.
- terminates a slow child on `timeoutMs` and rejects or returns timeout error cleanly.

Extend `tests/core/output.test.ts`:
- `formatReport(report, "md")`: contains `# Search: q`, window bounds, markdown links `[Title A Line2](https://a.test)` with ANSI stripped, and `"No results."` when empty.
- `formatReport(report, "ndjson")`: splits by `\n`; each line parses as JSON; first N lines equal `report.results[i]`; final line equals `{ _meta: { query: report.query, window: report.window, sources: report.sources, meta: report.meta } }` (also tested with empty `results: []` -> 1 line).

Extend `tests/cli.test.ts`:
- `--format md` writes Markdown to stdout and prints `sources: ...` summary to stderr.
- `--format ndjson` writes NDJSON to stdout and writes nothing to stderr.

- [ ] **Step 2: Run tests to verify RED**

Run: `./node_modules/.bin/vitest run tests/core/http.test.ts tests/platform/exec.test.ts tests/core/output.test.ts tests/cli.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
- `src/core/http.ts`: loop up to `1 + retries` attempts; abort immediately if `signal?.aborted`; call `fetchImpl(input, init)`; retry ONLY when `res.status === 429 || (res.status >= 500 && res.status <= 599)` and attempts remain; compute delay = if `Retry-After` parses as positive integer seconds use `Math.min(sec * 1000, maxDelayMs)`, else `Math.min(maxDelayMs, Math.round(baseDelayMs * (0.5 + jitter())))`; abort-safe `setTimeout` default sleep (zero `node:*`).
- `src/core/output.ts`:
  - `md`: header `# panseek: <sanitized query>` + window line (`_Window: since .. until_`), then numbered list `1. **[<sanitized title>](<url>)** (<source>[, also in ...])` + optional date/snippet line; `"No results."` when empty.
  - `ndjson`: `[...report.results.map((r) => JSON.stringify(r)), JSON.stringify({ _meta: { query: report.query, window: report.window, sources: report.sources, meta: report.meta } })].join("\n")`.
- `src/platform/exec.ts`: wrap `node:child_process` `execFile` (`shell: false`, `maxBuffer: 10 * 1024 * 1024`, `timeout: opts?.timeoutMs ?? defaultTimeoutMs`, `signal: opts?.signal`); on non-zero exit with numeric `code` resolve `{ stdout, stderr, code }` instead of throwing; on timeout/abort/spawn error reject with clear error. Update `SearchContext["exec"]` opts in `src/core/types.ts` to include optional `signal?: AbortSignal`, and forward `controller.signal` in `src/core/runner.ts`.
- Wire `exec` into `src/cli.ts` (`CliPlatform.exec` -> `runSearch` `deps.exec`, plus widen `VALID_FORMATS` to `table | md | json | ndjson`, stderr status summary for `format === "table" || format === "md"`), `src/core/index.ts` (`SearchRuntime.exec` -> `runSearch` `deps.exec`), `src/index.ts` (`exec: runtime?.exec ?? makeExec()`), and `src/bin.ts` (`exec: makeExec()`).

- [ ] **Step 4: Verify GREEN**

Run: `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check .`
Expected: PASS, 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/core/http.ts src/platform/exec.ts src/core/types.ts src/core/runner.ts src/core/output.ts src/cli.ts src/core/index.ts src/index.ts src/bin.ts tests/core/http.test.ts tests/platform/exec.test.ts tests/core/output.test.ts tests/cli.test.ts
git commit -m "feat(core): add fetchWithRetry, md/ndjson formats, and Node exec platform wiring"
```

---

### Task 2: GitHub adapter (`github`)

**Files:**
- Create: `src/adapters/github/index.ts`
- Test: `tests/adapters/github.test.ts`

**Interfaces:**
- Consumes: `Adapter`, `ResultItem`, `SearchContext`, `SourceState` from `../../core/types.js`; `fetchWithRetry` from `../../core/http.js`; `isInWindow` from `../../core/window.js`.
- Produces: `export const githubAdapter: Adapter` (`name: "github"`, `aliases: ["gh"]`, `tier: 0`, `runtime: "any"`, `requirements: { optionalEnv: ["GITHUB_TOKEN"] }`).

- [ ] **Step 1: Write failing tests**

`tests/adapters/github.test.ts`:
- searches both `/search/repositories` and `/search/issues` concurrently, merges results, maps repo (`stargazers_count` -> `engagement.score`, `forks_count`/`open_issues_count` in `engagement.raw`, `language`/`full_name` in `metadata`) and issue/PR (`comments` -> `engagement.comments`, `state`/`isPullRequest` in `metadata`), filters with `isInWindow`, URL-encodes odd queries once.
- sends `Authorization: Bearer <GITHUB_TOKEN>` when `ctx.config.GITHUB_TOKEN` is set; falls back to `ctx.exec("gh", ["auth", "token"])` when `GITHUB_TOKEN` is absent and `ctx.exec` is present — and NEVER leaks the `gh` token into `status.detail` or `ctx.log` if an error occurs.
- returns `rate-limited` on HTTP 403 with `X-RateLimit-Remaining: 0` or HTTP 429; returns `auth-failed` on HTTP 401; returns `schema-drift` when `items` is missing/non-array; returns `partial` when one of the two search endpoints fails; returns `unreachable` on network errors; returns `no-results` when all items are outside the window.

- [ ] **Step 2: Run test to verify RED**

Run: `./node_modules/.bin/vitest run tests/adapters/github.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/adapters/github/index.ts`**
- Token resolution: `ctx.config.GITHUB_TOKEN?.trim()`, else if `ctx.exec` is provided try `ctx.exec("gh", ["auth", "token"], { timeoutMs: 2_000 })` (take trimmed stdout if `code === 0`, ignore errors, never log/emit token).
- Headers: `Accept: application/vnd.github+json`, `User-Agent: panseek`, `X-GitHub-Api-Version: 2022-11-28`, optional `Authorization: Bearer <token>`.
- Endpoints via `fetchWithRetry`:
  1. `https://api.github.com/search/repositories?q=<query> pushed:>=<since>&sort=stars&order=desc&per_page=<limit>`
  2. `https://api.github.com/search/issues?q=<query> created:>=<since>&sort=comments&order=desc&per_page=<limit>`
- Date check: for repos use `pushed_at ?? updated_at ?? created_at` with `isInWindow`; for issues use `created_at ?? updated_at` with `isInWindow`.
- Stable IDs: `repo:<id>` and `issue:<id>`. Interleave or append repos then issues, slice to `ctx.limit`.
- Error classification: `ctx.signal.aborted` -> `timeout`; HTTP 401 -> `auth-failed`; HTTP 429 or (HTTP 403 with `x-ratelimit-remaining === "0"` or body matching `/rate limit/i`) -> `rate-limited`; invalid JSON or `!Array.isArray(data.items)` -> `schema-drift`; thrown non-abort error -> `unreachable`.

- [ ] **Step 4: Verify GREEN**

Run: `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run tests/adapters/github.test.ts && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/github/index.ts tests/adapters/github.test.ts
git commit -m "feat(adapters): add GitHub adapter with repo/issue search and optional auth"
```

---

### Task 3: Polymarket (`polymarket`) and Dev.to (`devto`) adapters

**Files:**
- Create: `src/adapters/polymarket/index.ts`, `src/adapters/devto/index.ts`
- Test: `tests/adapters/polymarket.test.ts`, `tests/adapters/devto.test.ts`

**Interfaces:**
- Consumes: `Adapter`, `ResultItem`, `SearchContext` from `../../core/types.js`; `fetchWithRetry` from `../../core/http.js`; `isInWindow` from `../../core/window.js`; `load` from `"cheerio/slim"` (for Dev.to comment HTML stripping).
- Produces:
  - `export const polymarketAdapter: Adapter` (`name: "polymarket"`, `aliases: ["pm"]`, `tier: 0`, `runtime: "any"`, `requirements: {}`).
  - `export const devtoAdapter: Adapter` (`name: "devto"`, `aliases: ["dev"]`, `tier: 0`, `runtime: "any"`, `requirements: {}`).

- [ ] **Step 1: Write failing tests**

`tests/adapters/polymarket.test.ts`:
- queries `https://gamma-api.polymarket.com/public-search?q=<query>&limit_per_type=<limit>`, parses `events` array (slug -> `https://polymarket.com/event/<slug>`, `title`, `description`, `updatedAt ?? createdAt`, nested `markets` outcome prices formatted into snippet & `metadata.outcomes`, `volume`/`liquidity` in `engagement.raw`), filters with `isInWindow`.
- handles invalid payload (missing/non-array `events`) -> `schema-drift`, HTTP 429 -> `rate-limited`, network error -> `unreachable`, out-of-window events -> `no-results`.

`tests/adapters/devto.test.ts`:
- queries Forem public API `https://dev.to/api/articles?per_page=<overfetch>&top=<days>` (and/or tag-normalized search when query is a single tag token), filters client-side by case-insensitive query tokens matching title/description/tags AND `isInWindow(published_at)`, maps `public_reactions_count` -> `engagement.likes`, `comments_count` -> `engagement.comments`, `tag_list` -> `metadata.tags`, `user.username`/`user.name` -> `author`.
- fetches top comments (`https://dev.to/api/comments?a_id=<id>`) for top 3 articles when `ctx.depth !== "quick"`, strips HTML via `cheerio/slim`, ignores comment fetch errors cleanly.
- returns `schema-drift` on non-array response, `rate-limited` on 429, `unreachable` on network error, `no-results` when nothing matches query/window.

- [ ] **Step 2: Run tests to verify RED**

Run: `./node_modules/.bin/vitest run tests/adapters/polymarket.test.ts tests/adapters/devto.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
- `src/adapters/polymarket/index.ts`: call `fetchWithRetry` on Gamma `public-search`; parse stringified JSON `outcomes` / `outcomePrices` safely (Gamma API returns them as JSON-encoded strings or arrays); format readable odds summary in `snippet` (e.g. `"Yes: 62%, No: 38% · Vol $120k"`).
- `src/adapters/devto/index.ts`: over-fetch (`Math.min(100, Math.max(30, ctx.limit * 3))`) with `top=<windowDays>`, filter by `isInWindow` and query match (all non-trivial query terms match title/description/tags; preserve original order), enrich top 3 with `comments?a_id=<id>` using `cheerio/slim` when `ctx.depth !== "quick"`.

- [ ] **Step 4: Verify GREEN**

Run: `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run tests/adapters/polymarket.test.ts tests/adapters/devto.test.ts && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/polymarket/index.ts src/adapters/devto/index.ts tests/adapters/polymarket.test.ts tests/adapters/devto.test.ts
git commit -m "feat(adapters): add Polymarket and Dev.to adapters"
```

---

### Task 4: arXiv (`arxiv`) and News RSS (`news_rss`) XML adapters

**Files:**
- Create: `src/adapters/arxiv/index.ts`, `src/adapters/news_rss/index.ts`
- Test: `tests/adapters/arxiv.test.ts`, `tests/adapters/news_rss.test.ts`

**Interfaces:**
- Consumes: `Adapter`, `ResultItem`, `SearchContext` from `../../core/types.js`; `fetchWithRetry` from `../../core/http.js`; `isInWindow` from `../../core/window.js`; `load` from `"cheerio/slim"` (`{ xmlMode: true }`).
- Produces:
  - `export const arxivAdapter: Adapter` (`name: "arxiv"`, `tier: 0`, `runtime: "any"`, `requirements: {}`).
  - `export const newsRssAdapter: Adapter` (`name: "news_rss"`, `aliases: ["news", "rss"]`, `tier: 0`, `runtime: "any"`, `requirements: {}`).

- [ ] **Step 1: Write failing tests**

`tests/adapters/arxiv.test.ts`:
- queries `https://export.arxiv.org/api/query` with `search_query=all:<query>`, `sortBy=submittedDate`, `sortOrder=descending`, `max_results=<overfetch>`; parses Atom `<entry>` nodes via `cheerio/slim` `{ xmlMode: true }`; extracts arXiv ID (from `<id>`), `<title>`, `<summary>` (whitespace collapsed), authors (`<author><name>`), `<published>`, categories (`<category term="...">`), and `metadata.pdfUrl` (`<link title="pdf" href="...">`).
- filters out-of-window papers with `isInWindow`; returns `schema-drift` when response is not an Atom `<feed>` (e.g. HTML error page on 200); returns `rate-limited` on 429; returns `unreachable` on network failure.

`tests/adapters/news_rss.test.ts`:
- queries Google News RSS (`https://news.google.com/rss/search`) primary; parses RSS `<item>` (`title`, `link`, `description` HTML-stripped via `cheerio/slim`, RFC 2822 `pubDate` converted to ISO 8601 UTC, `<source>` publisher into `author.displayName` & `metadata.publisher`), filters with `isInWindow`.
- fails over to Bing News RSS (`https://www.bing.com/news/search?q=...&format=rss`) when Google News RSS returns HTTP 429/5xx, network error, or invalid RSS; reports `ok` when Bing succeeds with items, `partial` when Google failed and Bing returned clean empty, `no-results` only when primary succeeded with 0 in-window items and Bing also returned 0, `schema-drift` when both return non-RSS HTML, `unreachable` when both fail with network errors.

- [ ] **Step 2: Run tests to verify RED**

Run: `./node_modules/.bin/vitest run tests/adapters/arxiv.test.ts tests/adapters/news_rss.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
- `src/adapters/arxiv/index.ts`: validate root `<feed>` exists (else `schema-drift`), over-fetch `Math.min(50, ctx.limit * 2)` for window filtering, clean title/summary whitespace, slice to `ctx.limit`.
- `src/adapters/news_rss/index.ts`: validate `<rss>` / `<channel>` exists (else `schema-drift`), normalize `pubDate` via `new Date(raw)` -> `.toISOString()` (skip undated/unparseable items), apply `isInWindow`, fail over Google News RSS -> Bing News RSS with honest status semantics.

- [ ] **Step 4: Verify GREEN**

Run: `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run tests/adapters/arxiv.test.ts tests/adapters/news_rss.test.ts && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/arxiv/index.ts src/adapters/news_rss/index.ts tests/adapters/arxiv.test.ts tests/adapters/news_rss.test.ts
git commit -m "feat(adapters): add arXiv Atom and Google/Bing News RSS adapters"
```

---

### Task 5: Reddit adapter (`reddit`)

**Files:**
- Create: `src/adapters/reddit/index.ts`
- Test: `tests/adapters/reddit.test.ts`

**Interfaces:**
- Consumes: `Adapter`, `ResultItem`, `SearchContext` from `../../core/types.js`; `fetchWithRetry` from `../../core/http.js`; `isInWindow` from `../../core/window.js`.
- Produces: `export const redditAdapter: Adapter` (`name: "reddit"`, `tier: 0`, `runtime: "any"`, `requirements: { optionalEnv: ["SCRAPECREATORS_API_KEY"] }`).

- [ ] **Step 1: Write failing tests**

`tests/adapters/reddit.test.ts`:
- discovers Reddit thread URLs via `ctx.webSearch(ctx.query, { count: ctx.limit * 2, site: "reddit.com" })`, extracts post IDs + subreddits from `/r/<subreddit>/comments/<id>/...`, enriches via Arctic Shift (`https://arctic-shift.photon-reddit.com/api/posts/ids?ids=<csv>`) for exact `created_utc`, `score`, `num_comments`, `author`, `selftext`, and fetches top comments (`https://arctic-shift.photon-reddit.com/api/comments/search?link_id=t3_<id>&limit=3&sort=desc`) for top 3 posts when `ctx.depth !== "quick"`.
- enforces `isInWindow` on enriched timestamps (dropping out-of-window posts).
- when Arctic Shift is unreachable/5xx: preserves discovered Reddit thread rows (applying the undated rule `since <= today && today <= until` with `metadata.dateUnknown = true`) and returns `status.state === "partial"` with detail noting enrichment failed.
- when `ctx.webSearch` returns non-ok (`rate-limited`, `unreachable`, `timeout`): passes that status through honestly without pretending `no-results`.
- ignores non-thread Reddit URLs (e.g. bare subreddit homepages `/r/typescript/`) when extracting post IDs.

- [ ] **Step 2: Run test to verify RED**

Run: `./node_modules/.bin/vitest run tests/adapters/reddit.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/adapters/reddit/index.ts`**
- Thread regex: `/^https?:\/\/(?:www\.|old\.)?reddit\.com\/r\/([^/]+)\/comments\/([a-z0-9]+)/i`.
- Batch enrich discovered post IDs in one Arctic Shift request via `fetchWithRetry`; map `created_utc` (epoch seconds) to ISO 8601 UTC; store `subreddit`, `permalink`, and `topComments` in `metadata`; fallback cleanly to `partial` when Arctic Shift fails while discovered threads exist.

- [ ] **Step 4: Verify GREEN**

Run: `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run tests/adapters/reddit.test.ts && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/reddit/index.ts tests/adapters/reddit.test.ts
git commit -m "feat(adapters): add keyless Reddit adapter with web discovery and Arctic Shift enrichment"
```

---

### Task 6: Shared `yt-dlp`/VTT helper + YouTube (`youtube`) & Podcasts (`podcasts`) adapters

**Files:**
- Create: `src/adapters/youtube/ytdlp.ts`, `src/adapters/youtube/index.ts`, `src/adapters/podcasts/index.ts`
- Test: `tests/adapters/youtube.test.ts`, `tests/adapters/podcasts.test.ts`

**Interfaces:**
- Consumes: `Adapter`, `ResultItem`, `SearchContext` from `../../core/types.js`; `isInWindow` from `../../core/window.js`. Zero `node:*` imports (uses only `ctx.exec` and `ctx.fetch`).
- Produces:
  - `src/adapters/youtube/ytdlp.ts`: `parseYtdlpJsonLines(stdout: string): YtdlpVideo[]`, `parseVtt(vtt: string): VttCue[]`, `vttToTranscript(cues: VttCue[]): string`, `extractHighlights(cues: VttCue[], max?: number): Array<{ timestamp: string; text: string }>`, `parseUploadDate(yyyymmdd: string | undefined): string | undefined`, `fetchCaptionVtt(video: YtdlpVideo, ctx: SearchContext): Promise<VttCue[]>`.
  - `export const youtubeAdapter: Adapter` (`name: "youtube"`, `aliases: ["yt"]`, `tier: 0`, `runtime: "node"`, `defaultTimeoutMs: 120_000`, `requirements: { anyOf: [{ binaries: ["yt-dlp"] }], optionalEnv: ["SCRAPECREATORS_API_KEY"] }`).
  - `export const podcastsAdapter: Adapter` (`name: "podcasts"`, `aliases: ["pod"]`, `tier: 0`, `runtime: "node"`, `defaultTimeoutMs: 120_000`, `requirements: { anyOf: [{ binaries: ["yt-dlp"] }] }`).

- [ ] **Step 1: Write failing tests**

`tests/adapters/youtube.test.ts`:
- invokes `ctx.exec("yt-dlp", ["ytsearch<N>:<query>", "--dump-json", "--skip-download", "--no-warnings", "--ignore-errors"])`, parses NDJSON lines, converts `upload_date` (`"20261210"` -> `"2026-12-10"`), filters with `isInWindow`, maps `view_count`/`like_count`/`comment_count` into `engagement`, `channel`/`uploader` into `author`, `duration` into `metadata.durationSeconds`.
- fetches English VTT subtitle URL from `subtitles`/`automatic_captions` via `ctx.fetch` when `ctx.depth !== "quick"`, parses and deduplicates rolling VTT cues, and attaches cleaned transcript excerpt in `metadata.transcript` (ignoring caption fetch errors cleanly).
- returns `error` cleanly when `ctx.exec` is absent; returns `error` on non-zero `yt-dlp` exit with 0 valid videos; returns `partial` on non-zero exit when some valid videos were emitted on stdout; returns `schema-drift` when stdout has non-empty unparseable garbage; returns `no-results` when all videos are outside the window.

`tests/adapters/podcasts.test.ts`:
- invokes `ctx.exec("yt-dlp", ...)` searching for podcast episodes (`${ctx.query} podcast`), keeps long-duration episodes (`duration >= 1200` seconds or title/channel matching `/podcast/i`), filters with `isInWindow`, fetches VTT captions when `ctx.depth !== "quick"`, and attaches timestamped `metadata.highlights` (`[{ timestamp: "00:01:23", text: "..." }]`).
- returns `error` cleanly when `ctx.exec` is absent; returns `no-results` when only short non-podcast clips match.

- [ ] **Step 2: Run tests to verify RED**

Run: `./node_modules/.bin/vitest run tests/adapters/youtube.test.ts tests/adapters/podcasts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
- `src/adapters/youtube/ytdlp.ts`: pure TS helpers (zero `node:*`); `parseVtt` strips `WEBVTT` header, cue indices, `<c>`/`<00:00:00.000>` inline tags, HTML entities via `cheerio/slim`, and adjacent duplicate rolling lines; `fetchCaptionVtt` picks the first `en` / `en-US` / `en-orig` `ext === "vtt"` entry from `subtitles` then `automatic_captions` and fetches via `ctx.fetch(url, { signal: ctx.signal })` (only for top 3 items to stay fast).
- `src/adapters/youtube/index.ts` and `src/adapters/podcasts/index.ts`: clean adapter implementations sharing `ytdlp.ts`.

- [ ] **Step 4: Verify GREEN**

Run: `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run tests/adapters/youtube.test.ts tests/adapters/podcasts.test.ts && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/youtube/ src/adapters/podcasts/ tests/adapters/youtube.test.ts tests/adapters/podcasts.test.ts
git commit -m "feat(adapters): add yt-dlp YouTube and Podcasts adapters with VTT caption parsing"
```

---

### Task 7: Register all 10 M1 adapters, contract test suite, `pnpm test:live` harness, docs & full verification

**Files:**
- Modify: `src/adapters/index.ts`, `package.json`, `README.md`, `AGENTS.md`
- Create: `tests/adapters/contract.test.ts`, `vitest.live.config.ts`, `tests/live/live.test.ts`

**Interfaces:**
- Produces:
  - `builtInAdapters` in `src/adapters/index.ts`: `[webAdapter, hackernewsAdapter, redditAdapter, githubAdapter, arxivAdapter, polymarketAdapter, newsRssAdapter, devtoAdapter, youtubeAdapter, podcastsAdapter]`.
  - `"test:live": "vitest run --config vitest.live.config.ts"` in `package.json` (while `vitest.config.ts` excludes `tests/live/**` so `pnpm test` NEVER hits live network!).

- [ ] **Step 1: Write contract test suite and live harness**

`tests/adapters/contract.test.ts`:
- Iterates over every adapter in `builtInAdapters` (and asserts `builtInAdapters.length === 10` and `createRegistry(builtInAdapters)` succeeds with zero name/alias collisions):
  - asserts `name`, `displayName`, `description` non-empty, `tier === 0`, `runtime` is `"any"` or `"node"`.
  - calls `adapter.search(mockCtx)` with a rejecting `fetch` (network error) + failing `webSearch` + failing `exec` -> asserts it NEVER throws unhandled, returns `{ items: [], status }` with `status.source === adapter.name`, `status.attempted === true`, and `status.state !== "no-results"` and `status.state !== "ok"`.

`vitest.live.config.ts` & `tests/live/live.test.ts`:
- `vitest.config.ts`: add `exclude: ["tests/live/**"]`.
- `vitest.live.config.ts`: `include: ["tests/live/**/*.test.ts"]`, `testTimeout: 60_000`.
- `tests/live/live.test.ts`: manual live endpoint smoke checks (runs `search()` against keyless HTTP sources with `limit: 3`, asserts valid `SearchReport` shape and valid `SourceState` — never runs in `pnpm test` / CI).

- [ ] **Step 2: Register adapters & update docs**
- Register all 10 built-in adapters in `src/adapters/index.ts`.
- Add `"test:live": "vitest run --config vitest.live.config.ts"` to `package.json`.
- Update `README.md` (all 10 Tier-0 sources now available in M1; `--format table|md|json|ndjson`; `pnpm test:live`; planned M2 Tier 1/2 sources).
- Update `AGENTS.md` (repository layout with `http.ts`, `exec.ts`, 10 built-in adapters, `pnpm test:live` note).

- [ ] **Step 3: Full M1 verification**

Run:
1. `./node_modules/.bin/biome format --write . && ./node_modules/.bin/vitest run && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/biome check . && ./node_modules/.bin/tsup`
2. Verify `tests/core/boundary.test.ts` passes across all 10 adapters and `dist/core` bundle closure still contains zero `node:*` and zero full `"cheerio"` imports.
3. Run offline CLI smoke checks: `node dist/bin.js sources`, `node dist/bin.js sources --json`, `node dist/bin.js --help`.

- [ ] **Step 4: Commit**

```bash
git add src/adapters/index.ts package.json vitest.config.ts vitest.live.config.ts README.md AGENTS.md tests/adapters/contract.test.ts tests/live/live.test.ts
git commit -m "feat(m1): register all 10 keyless adapters, contract tests, live harness, and docs"
```
