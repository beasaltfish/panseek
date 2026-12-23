# arXiv Lookback + News RSS Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give arXiv a 365-day default lookback with quoted-phrase/relevance search plus an AND fallback, and harden the `news_rss` adapter with real Google/Bing URL and publisher handling, concurrent feed merge, conservative dedupe, and honest statuses.

**Architecture:** Add one optional `Adapter.defaultLookbackDays` field and a `RunOptions.windowIsDefault` flag so the runner can widen an adapter's effective `ctx.since` only when the caller passed no date flags. Then improve the two adapters in place: arXiv builds its query string/date clause/retry internally; `news_rss` gets pure parsing helpers in `src/adapters/news_rss/parse.ts` and a concurrent Google+Bing merge in `src/adapters/news_rss/index.ts`.

**Tech Stack:** TypeScript (strict, ESM, Node >= 20), pnpm, tsup, vitest, biome, zod, `cheerio/slim`, commander, dotenv.

**Spec:** [docs/design.md](../../design.md) — updated by Task 4.

## Why this shape

- **arXiv window exception.** Research papers do not trend on a 30-day clock; last30days uses a 365-day recency cutoff for arXiv while keeping 30 days for social sources. An explicit `--days` / `--from --to` must still win (the user asked for a specific window), so the exception is a per-adapter default lookback, not an unconditional window. `SearchReport.window` keeps reporting the requested window; the arXiv adapter's wider effective window is documented.
- **arXiv query strategy.** `sortBy=submittedDate` with an unquoted `all:<query>` puts newest weak matches first and gives zero results for natural-language multi-word topics. Use a quoted phrase (`all:"..."`) with `sortBy=relevance` and a `submittedDate` bound first; when the API cleanly returns zero entries, retry with `all:"word1" AND all:"word2" ...`. Only a clean empty response triggers the retry; errors do not.
- **news_rss vs Printing Press.** We keep panseek's zero-binary, runtime-agnostic adapter (no `news-rss-pp-cli`, no OPML/SQLite store) and adopt only the correctness work from its source:
  - Bing `apiclick.aspx?url=...` unwrapping, `<source>` + `<News:Source>` publisher parsing, Google title ` - Publisher` suffix stripping, publisher domain normalization.
  - Google News redirect links are kept verbatim (no `batchexecute` decoding: it adds requests and depends on Google internals); they are marked `metadata.aggregatorRedirect` and excluded from URL dedupe.
  - Google `description` is not used as a snippet when it only repeats the headline and publisher; Bing's real summary is used.
  - Google and Bing are fetched concurrently and merged (one extra free RSS request buys summaries + direct URLs and removes failover latency). One feed failing while the other works reports `partial`.
  - Dedupe uses canonical URL first, then exact normalized title. We deliberately do **not** adopt pp-cli's 0.72 Jaccard fuzzy merge (can collapse distinct headlines), hardcoded evergreen/syndication blocklists, per-publisher caps, or cluster-count re-ranking (editorial/product policy, not generic search data; panseek's core already handles cross-source URL dedupe and RRF ranking).
  - `id`: Google uses the RSS `<guid>` token; Bing uses the unwrapped direct URL (or a non-Bing `<guid>` if the link cannot be unwrapped); final fallback is normalized title + date.

## Global Constraints

- Node >= 20, ESM, TypeScript strict (`noUncheckedIndexedAccess`), `pnpm` only; relative imports use `.js`.
- `src/core/*` and `src/adapters/*` must not import `node:*`; HTML/XML parsing imports `load` from `cheerio/slim` (never full `cheerio`).
- No `!` non-null assertions (Biome `style/noNonNullAssertion`); run `pnpm format` before `pnpm lint`.
- No LLM, no telemetry, fixture-based tests with no live network; status vocabulary and exit codes unchanged.
- Time window: default last 30 days UTC (`since = today - 30d`, `until = today`, inclusive). If no date flags were passed, an adapter may declare `defaultLookbackDays` to widen its own effective lookback; explicit `--days` / `--from --to` always wins. `SearchReport.window` remains the requested window.
- `news_rss` stays a direct HTTP adapter: no external CLI, no hardcoded editorial blocklists or per-domain caps, no fuzzy title merging, no Google redirect decoding.

## Review Focus

1. **Default vs explicit arXiv window**: implicit default uses 365 days; explicit `days`/`from`/`to` wins; `report.window` still shows the requested window — Task 1/2 tests.
2. **arXiv retry boundaries**: fallback only on a clean zero-entry first response; HTTP/network errors do not trigger a retry; single-token queries do not repeat the same query — Task 2 tests.
3. **Real feed shapes**: Google redirect link + title suffix + `<source url>`; Bing `apiclick` redirect + `<News:Source>`; invalid Bing targets fall back safely — Task 3 tests.
4. **Merge and status honesty**: Google/Bing duplicate merges to the direct URL + summary; one feed failing while the other succeeds reports `partial`, never `ok` — Task 3 tests.
5. **Window/date invariants**: undated and out-of-window RSS entries stay dropped; both-feed failure states (`rate-limited`, `unreachable`, `schema-drift`) stay intact — Task 3 tests.

---

### Task 1: Per-adapter default lookback (core window exception)

**Files:**
- Modify: `src/core/types.ts` (add `defaultLookbackDays` to `Adapter`)
- Modify: `src/core/runner.ts` (add `windowIsDefault` to `RunOptions`; per-adapter effective window)
- Modify: `src/core/index.ts` (pass `windowIsDefault` for the library entry)
- Modify: `src/cli.ts` (pass `windowIsDefault` for CLI runs)
- Test: `tests/core/runner.test.ts`, `tests/index.test.ts`, `tests/cli.test.ts`

**Interfaces:**
- Consumes: `resolveWindow(opts, now)` from `src/core/window.ts`.
- Produces:
  - `Adapter.defaultLookbackDays?: number` — only used when the run window was implicit; ignore non-integer or out-of-range values (`1..3650`).
  - `RunOptions.windowIsDefault?: boolean` — `true` only when the caller passed no `days`/`from`/`to`; defaults to `false` for direct `runSearch` callers.

- [ ] **Step 1: Write the failing tests**

Append to `tests/core/runner.test.ts` inside `describe("runSearch")`:

```ts
it("applies adapter.defaultLookbackDays only when the window is the implicit default", async () => {
  let seenSince = "";
  let seenUntil = "";
  const reg = createRegistry([
    make(
      "paper",
      async (ctx) => {
        seenSince = ctx.since;
        seenUntil = ctx.until;
        return { items: [], status: { source: "paper", state: "no-results", attempted: true } };
      },
      { defaultLookbackDays: 365 },
    ),
  ]);
  const report = await runSearch(
    reg,
    { ...base, windowIsDefault: true, sources: ["paper"] },
    deps(),
  );
  expect(seenSince).toBe("2025-12-21");
  expect(seenUntil).toBe("2026-12-21");
  expect(report.window).toEqual(window);
  await runSearch(reg, { ...base, windowIsDefault: false, sources: ["paper"] }, deps());
  expect(seenSince).toBe("2026-11-21");

  for (const bad of [0, -5, 1.5, 3651]) {
    let seenBad = "";
    const badReg = createRegistry([
      make(
        "bad",
        async (ctx) => {
          seenBad = ctx.since;
          return { items: [], status: { source: "bad", state: "no-results", attempted: true } };
        },
        { defaultLookbackDays: bad },
      ),
    ]);
    await runSearch(badReg, { ...base, windowIsDefault: true, sources: ["bad"] }, deps());
    expect(seenBad).toBe("2026-11-21");
  }
});
```

Append to `tests/index.test.ts` inside the top `describe`:

```ts
it("uses an adapter defaultLookbackDays for an implicit core window and lets explicit days win", async () => {
  const seen: string[] = [];
  const paper: Adapter = {
    name: "paper",
    displayName: "Paper",
    description: "paper",
    tier: 0,
    defaultLookbackDays: 365,
    requirements: {},
    search: async (ctx) => {
      seen.push(ctx.since);
      return { items: [], status: { source: "paper", state: "no-results", attempted: true } };
    },
  };
  const runtime = {
    adapters: [paper],
    env: {},
    now: () => new Date("2026-12-21T00:00:00Z"),
    webSearch: async () => ({ items: [], state: "no-results" as const }),
  };
  const r1 = await coreSearch({ query: "q", sources: ["paper"] }, runtime);
  expect(seen[0]).toBe("2025-12-21");
  expect(r1.window).toEqual({ since: "2026-11-21", until: "2026-12-21" });
  await coreSearch({ query: "q", sources: ["paper"], days: 7 }, runtime);
  expect(seen[1]).toBe("2026-12-14");
});
```

Append to `tests/cli.test.ts` inside `describe("runCli")`:

```ts
it("applies adapter defaultLookbackDays for an implicit CLI window unless --days or --from/--to is passed", async () => {
  const seen: string[] = [];
  const paper: Adapter = {
    name: "paper",
    displayName: "Paper",
    description: "paper",
    tier: 0,
    defaultLookbackDays: 365,
    requirements: {},
    search: async (ctx) => {
      seen.push(ctx.since);
      return {
        items: [{ source: "paper", id: "1", url: "https://paper.test/1", title: "T", snippet: "s" }],
        status: { source: "paper", state: "ok", attempted: true },
      };
    },
  };
  const p1 = makePlatform({ adapters: [paper] });
  expect(await runCli(["q", "--sources", "paper", "--format", "json"], p1.platform)).toBe(0);
  expect(seen[0]).toBe("2025-12-21");
  expect(JSON.parse(p1.getOut()).window).toEqual({ since: "2026-11-21", until: "2026-12-21" });
  const p2 = makePlatform({ adapters: [paper] });
  expect(await runCli(["q", "--sources", "paper", "--days", "7", "--format", "json"], p2.platform)).toBe(0);
  expect(seen[1]).toBe("2026-12-14");
  const p3 = makePlatform({ adapters: [paper] });
  expect(
    await runCli(
      ["q", "--sources", "paper", "--from", "2026-12-01", "--to", "2026-12-10", "--format", "json"],
      p3.platform,
    ),
  ).toBe(0);
  expect(seen[2]).toBe("2026-12-01");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run tests/core/runner.test.ts tests/index.test.ts tests/cli.test.ts`
Expected: FAIL — `windowIsDefault` is not a known option / `defaultLookbackDays` has no effect; the new failures are the three tests above.

- [ ] **Step 3: Implement**

- `src/core/types.ts`: add `defaultLookbackDays?: number;` to `Adapter` with a comment that it applies only when no date flags are passed.
- `src/core/runner.ts`: add `windowIsDefault?: boolean;` to `RunOptions`. Import `resolveWindow` from `./window.js`. In `runAdapter`, after readiness resolves and before building `ctx`, compute:

```ts
const lookbackDays = adapter.defaultLookbackDays;
const adapterWindow =
  options.windowIsDefault === true &&
  lookbackDays !== undefined &&
  Number.isInteger(lookbackDays) &&
  lookbackDays >= 1 &&
  lookbackDays <= 3650
    ? resolveWindow({ days: lookbackDays }, new Date(`${options.window.until}T00:00:00Z`))
    : options.window;
```

Use `adapterWindow.since` / `adapterWindow.until` in `ctx`; keep `report.window` as `options.window`.

- `src/core/index.ts`: pass `windowIsDefault: options.days === undefined && options.from === undefined && options.to === undefined` in the `runSearch` options.
- `src/cli.ts`: pass `windowIsDefault: daysParsed.value === undefined && options.from === undefined && options.to === undefined` in the `runSearch` options.

- [ ] **Step 4: Run tests and checks**

Run: `pnpm format && pnpm vitest run tests/core/runner.test.ts tests/index.test.ts tests/cli.test.ts && pnpm typecheck && pnpm lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/types.ts src/core/runner.ts src/core/index.ts src/cli.ts tests/core/runner.test.ts tests/index.test.ts tests/cli.test.ts
git commit -m "feat(core): allow per-adapter default lookback when window is implicit"
```

---

### Task 2: arXiv 365-day lookback + phrase/relevance query with AND fallback

**Files:**
- Modify: `src/adapters/arxiv/index.ts`
- Test: `tests/adapters/arxiv.test.ts`

**Interfaces:**
- Consumes: `Adapter.defaultLookbackDays` from Task 1; `isInWindow` from `src/core/window.js`; `fetchWithRetry` from `src/core/http.js`.
- Produces: `arxivAdapter: Adapter` with `defaultLookbackDays: 365`.

- [ ] **Step 1: Write/update the failing tests**

In `tests/adapters/arxiv.test.ts`:

1. In the metadata test (`exposes expected metadata`), add `expect(arxivAdapter.defaultLookbackDays).toBe(365);`.

2. In the first search test, replace the `search_query` and `sortBy` assertions with:

```ts
expect(parsedUrl.searchParams.get("search_query")).toBe(
  'all:"sparse attention & transformers 中文" AND submittedDate:[202611210000 TO 202612220000]',
);
expect(parsedUrl.searchParams.get("sortBy")).toBe("relevance");
expect(parsedUrl.searchParams.get("sortOrder")).toBe("descending");
```

3. In the "over-fetches up to 50" test keep `max_results` `50` and assert `sortBy` is `relevance`.

4. Add tests:

```ts
it("falls back to quoted AND terms only when the phrase query returns zero entries", async () => {
  const urls: string[] = [];
  let call = 0;
  const res = await arxivAdapter.search(
    ctx(
      (async (input: string | URL) => {
        urls.push(String(input));
        call += 1;
        return new Response(call === 1 ? EMPTY_ATOM : SAMPLE_ATOM, { status: 200 });
      }) as typeof fetch,
      { query: "sparse attention" },
    ),
  );
  expect(urls).toHaveLength(2);
  expect(new URL(urls[0] ?? "").searchParams.get("search_query")).toBe(
    'all:"sparse attention" AND submittedDate:[202611210000 TO 202612220000]',
  );
  expect(new URL(urls[1] ?? "").searchParams.get("search_query")).toBe(
    'all:"sparse" AND all:"attention" AND submittedDate:[202611210000 TO 202612220000]',
  );
  expect(res.status).toMatchObject({ state: "ok", itemCount: 2 });
});

it("returns no-results after the fallback also returns zero entries, and does not retry a single-token or empty query", async () => {
  let emptyCalls = 0;
  const empty = await arxivAdapter.search(
    ctx(
      (async () => {
        emptyCalls += 1;
        return new Response(EMPTY_ATOM, { status: 200 });
      }) as typeof fetch,
      { query: '""' },
    ),
  );
  expect(emptyCalls).toBe(0);
  expect(empty.status).toMatchObject({ state: "no-results", attempted: true, itemCount: 0 });

  let singleCalls = 0;
  const single = await arxivAdapter.search(
    ctx(
      (async () => {
        singleCalls += 1;
        return new Response(EMPTY_ATOM, { status: 200 });
      }) as typeof fetch,
      { query: "sparse" },
    ),
  );
  expect(singleCalls).toBe(1);
  expect(single.status.state).toBe("no-results");

  let multiCalls = 0;
  const multi = await arxivAdapter.search(
    ctx(
      (async () => {
        multiCalls += 1;
        return new Response(EMPTY_ATOM, { status: 200 });
      }) as typeof fetch,
      { query: "sparse attention" },
    ),
  );
  expect(multiCalls).toBe(2);
  expect(multi.status.state).toBe("no-results");
});

it("does not trigger the AND fallback when the first request fails (429 or network error)", async () => {
  const limitedUrls: string[] = [];
  const limited = await arxivAdapter.search(
    ctx(
      (async (input: string | URL) => {
        limitedUrls.push(String(input));
        return new Response("Too Many Requests", {
          status: 429,
          headers: { "Retry-After": "0" },
        });
      }) as typeof fetch,
      { query: "sparse attention" },
    ),
  );
  // fetchWithRetry retries 429 once on the same phrase URL; never sends the AND fallback.
  expect(limitedUrls.length).toBeGreaterThanOrEqual(1);
  for (const u of limitedUrls) {
    expect(new URL(u).searchParams.get("search_query")).toBe(
      'all:"sparse attention" AND submittedDate:[202611210000 TO 202612220000]',
    );
  }
  expect(limited.status.state).toBe("rate-limited");

  let netCalls = 0;
  const netErr = await arxivAdapter.search(
    ctx(
      (async () => {
        netCalls += 1;
        throw new TypeError("fetch failed");
      }) as typeof fetch,
      { query: "sparse attention" },
    ),
  );
  expect(netCalls).toBe(1);
  expect(netErr.status.state).toBe("unreachable");
});

it("prefixes fallback failure details when the fallback request fails", async () => {
  let call = 0;
  const failed = await arxivAdapter.search(
    ctx(
      (async () => {
        call += 1;
        return call === 1
          ? new Response(EMPTY_ATOM, { status: 200 })
          : new Response("<html>error</html>", { status: 200 });
      }) as typeof fetch,
      { query: "sparse attention" },
    ),
  );
  expect(failed.status.state).toBe("schema-drift");
  expect(failed.status.detail).toContain("fallback query failed:");
});
```

5. Leave the existing schema-drift, unreachable, timeout, no-results, metadata, and parse assertions passing.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run tests/adapters/arxiv.test.ts`
Expected: FAIL — current adapter sends unquoted `all:...`, `sortBy=submittedDate`, and no retry/date clause.

- [ ] **Step 3: Implement**

In `src/adapters/arxiv/index.ts`:

- Add `defaultLookbackDays: 365` to `arxivAdapter`.
- Add helpers:
  - `cleanPhrase(query: string): string` — strip `"`, collapse whitespace, trim.
  - `phraseClause(phrase: string): string` — `all:"${phrase}"`.
  - `andFallbackClause(phrase: string): string | undefined` — split on whitespace and keep tokens containing a Unicode letter or digit (`/[\p{L}\p{N}]/u`, dropping standalone punctuation such as `&`); if fewer than 2 tokens return `undefined`; else join `all:"${token}"` with `" AND "`.
  - `compactDay(date: string): string` — `date.replace(/-/g, "")`.
  - `dateClause(since: string, until: string): string` — add one UTC day to `until` via `Date.parse(\`${until}T00:00:00Z\`) + 86_400_000`, format `YYYYMMDD`; return `submittedDate:[${sinceCompact}0000 TO ${nextDayCompact}0000]`.
  - `buildSearchQuery(clause: string, since: string, until: string): string` — `${clause} AND ${dateClause(...)}`.
- Extract a shared `fetchArxivFeed(searchQuery, overfetch, ctx)` helper with an explicit result type (import `type CheerioAPI` from `cheerio/slim` and `type SourceStatus` from `../../core/types.js`):

```ts
type ArxivFeed =
  | { ok: true; $: CheerioAPI; rawEntries: number }
  | { ok: false; status: SourceStatus };
```

  It builds the URL (`search_query`, `sortBy=relevance`, `sortOrder=descending`, `max_results=<existing overfetch>`, same headers), performs `fetchWithRetry`, maps abort/network/429/non-ok to `{ ok: false, status }` exactly as today, parses the body with `load(body, { xmlMode: true })`, returns `{ ok: false, status: { source: "arxiv", state: "schema-drift", attempted: true, detail: "missing <feed> element" } }` when `$("feed").length === 0`, and otherwise returns `{ ok: true, $, rawEntries: $("feed > entry").length }`.
- Request flow:
  1. Compute `phrase = cleanPhrase(ctx.query)`; if empty return `no-results` with `attempted: true`, `itemCount: 0` (no request).
  2. Call `const primary = await fetchArxivFeed(buildSearchQuery(phraseClause(phrase), ctx.since, ctx.until), overfetch, ctx);`. If `!primary.ok`, return `{ items: [], status: primary.status }` immediately (never trigger the fallback).
  3. If `primary.rawEntries === 0` and `andFallbackClause(phrase)` exists: log via `ctx.log("arxiv: phrase query returned 0; retrying per-term AND")`; call `const fallback = await fetchArxivFeed(buildSearchQuery(fallbackClause, ctx.since, ctx.until), overfetch, ctx);`. If `!fallback.ok`, return `{ items: [], status: { ...fallback.status, detail: `fallback query failed: ${fallback.status.detail ?? fallback.status.state}` } }`. Otherwise continue with `fallback.$`.
  4. Parse the final XML entries with the existing per-entry logic (`id`, title, `publishedAt`, window via `isInWindow(publishedAt, { since: ctx.since, until: ctx.until })`, links/categories/authors/pdfUrl, snippet truncation) and slice to `ctx.limit`.
  5. Return `ok` with `itemCount: items.length` when items exist, otherwise `no-results` with `itemCount: 0`; keep `attempted: true`.

- [ ] **Step 4: Run tests and checks**

Run: `pnpm format && pnpm vitest run tests/adapters/arxiv.test.ts tests/core/runner.test.ts && pnpm typecheck && pnpm lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/arxiv/index.ts tests/adapters/arxiv.test.ts
git commit -m "feat(arxiv): use 365-day lookback, phrase/relevance search, and AND fallback"
```

---

### Task 3: news_rss parsing helpers + concurrent Google/Bing merge

**Files:**
- Create: `src/adapters/news_rss/parse.ts`
- Modify: `src/adapters/news_rss/index.ts`
- Test: `tests/adapters/news_rss_parse.test.ts`, `tests/adapters/news_rss.test.ts`

**Interfaces:**
- Consumes: `canonicalizeUrl` from `src/core/rank.js`; `fetchWithRetry` from `src/core/http.js`; `isInWindow` from `src/core/window.js`; `load` from `cheerio/slim`.
- `parse.ts` produces:
  - `collapseWhitespace(raw: string): string`
  - `truncateSnippet(text: string): string` — max 500 chars with trailing `…`.
  - `normalizeDomain(raw: string | undefined): string | undefined` — lowercase, strip leading `www.` / `m.`, trailing `.`, parse URL if a scheme is present; `undefined` when empty/invalid.
  - `isGoogleNewsRedirect(raw: string): boolean` — host `news.google.com` and path starts `/rss/articles/`; returns `false` (never throws) on invalid/non-URL strings.
  - `isBingHost(raw: string): boolean` — host `bing.com` or `*.bing.com`; returns `false` (never throws) on invalid/non-URL strings.
  - `unwrapBingUrl(raw: string): string` — safely parse URL (return trimmed raw on parse failure); for Bing hosts read the `url` query param, first try parsing it directly as an `http:`/`https:` URL with a non-empty hostname, and only if that fails and the value still contains `%` try one `decodeURIComponent` and re-validate; otherwise return the original trimmed string.
  - `cleanPublisherTitle(rawTitle: string, publisher: string | undefined): string` — collapse whitespace; if publisher is non-empty and the lowercased title ends with `" - " + lowercased publisher` while leaving non-empty remaining text, strip that suffix; otherwise return the cleaned title unchanged.
  - `normalizeTitleKey(title: string): string` — NFKC-lowercase, remove apostrophes (`'` and `’`), replace `/[^\p{L}\p{N}]+/gu` runs with one space, trim.
  - `googleDescriptionSnippet(html: string, rawTitle: string, cleanTitle: string, publisher: string | undefined): string` — parse HTML with `cheerio/slim`; remove `<font>` and any `<a>` whose collapsed text matches the raw/clean title or publisher; collapse remaining text; return `""` if empty or equal to the title/publisher; otherwise truncate with `truncateSnippet`.
- `index.ts` produces the same `newsRssAdapter: Adapter` (`name: "news_rss"`, aliases `["news","rss"]`, tier `0`, `runtime: "any"`, `requirements: {}`).

- [ ] **Step 1: Write the failing helper tests**

Create `tests/adapters/news_rss_parse.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  cleanPublisherTitle,
  googleDescriptionSnippet,
  isBingHost,
  isGoogleNewsRedirect,
  normalizeDomain,
  normalizeTitleKey,
  truncateSnippet,
  unwrapBingUrl,
} from "../../src/adapters/news_rss/parse.js";

describe("news_rss parse helpers", () => {
  it("unwraps Bing apiclick links, preserves valid percent-encoding, decodes double-encoded targets, and rejects unsafe/missing targets", () => {
    expect(
      unwrapBingUrl(
        "http://www.bing.com/news/apiclick.aspx?ref=FexRss&url=https%3a%2f%2fwww.voachinese.com%2fa%2fcongress-20261221%2f8238575.html&c=14",
      ),
    ).toBe("https://www.voachinese.com/a/congress-20261221/8238575.html");
    expect(
      unwrapBingUrl(
        "https://www.bing.com/news/apiclick.aspx?url=https%3A%2F%2Fexample.com%2Fsearch%3Fq%3Da%2526b",
      ),
    ).toBe("https://example.com/search?q=a%26b");
    expect(
      unwrapBingUrl(
        "https://www.bing.com/news/apiclick.aspx?url=https%253A%252F%252Fexample.com%252Fstory",
      ),
    ).toBe("https://example.com/story");
    expect(unwrapBingUrl("https://example.com/story")).toBe("https://example.com/story");
    expect(unwrapBingUrl("not a url")).toBe("not a url");
    expect(unwrapBingUrl("https://www.bing.com/news/apiclick.aspx?url=javascript%3Aalert(1)")).toContain(
      "bing.com/news/apiclick.aspx",
    );
    expect(unwrapBingUrl("https://www.bing.com/news/apiclick.aspx?ref=FexRss")).toContain(
      "bing.com/news/apiclick.aspx",
    );
  });

  it("strips Google's trailing publisher suffix only when it matches", () => {
    expect(
      cleanPublisherTitle(
        "How Trump’s Crypto Company Funneled $366M to Him and His Sons - ProPublica",
        "ProPublica",
      ),
    ).toBe("How Trump’s Crypto Company Funneled $366M to Him and His Sons");
    expect(cleanPublisherTitle("Story - propublica", "ProPublica")).toBe("Story");
    expect(cleanPublisherTitle("Story - Other Site", "ProPublica")).toBe("Story - Other Site");
    expect(cleanPublisherTitle("Story — ProPublica", "ProPublica")).toBe("Story — ProPublica");
    expect(cleanPublisherTitle(" - ProPublica", "ProPublica")).toBe("- ProPublica");
    expect(cleanPublisherTitle("ProPublica - ProPublica", "ProPublica")).toBe("ProPublica");
  });

  it("truncates snippets over 500 chars with a trailing ellipsis", () => {
    const long = "a".repeat(520);
    const out = truncateSnippet(long);
    expect(out).toHaveLength(500);
    expect(out.endsWith("…")).toBe(true);
  });

  it("normalizes domains and title keys", () => {
    expect(normalizeDomain("https://www.propublica.org/politics/")).toBe("propublica.org");
    expect(normalizeDomain("http://m.example.com/")).toBe("example.com");
    expect(normalizeDomain(undefined)).toBeUndefined();
    expect(normalizeTitleKey("Trump’s Deal: $25M!")).toBe(normalizeTitleKey("trumps deal 25m"));
    expect(normalizeTitleKey("国会 两院通过！")).toBe("国会 两院通过");
    expect(isGoogleNewsRedirect("https://news.google.com/rss/articles/CBMiabc?oc=5")).toBe(true);
    expect(isGoogleNewsRedirect("https://example.com/story")).toBe(false);
    expect(isGoogleNewsRedirect("not-a-url")).toBe(false);
    expect(isGoogleNewsRedirect("news.google.com/rss/articles/CBMiabc")).toBe(false);
    expect(isBingHost("https://www.bing.com/news/apiclick.aspx?url=x")).toBe(true);
    expect(isBingHost("https://bing.com/news")).toBe(true);
    expect(isBingHost("not-a-url")).toBe(false);
    expect(isBingHost("https://example.com/story")).toBe(false);
  });

  it("drops Google's title+publisher description duplicate and keeps real text", () => {
    const html =
      '<a href="https://news.google.com/rss/articles/CBMiabc">Trump Deal</a>&nbsp;&nbsp;<font color="#6f6f6f">ProPublica</font>';
    expect(googleDescriptionSnippet(html, "Trump Deal - ProPublica", "Trump Deal", "ProPublica")).toBe(
      "",
    );
    expect(
      googleDescriptionSnippet("<p>Extra context about the deal.</p>", "Trump Deal", "Trump Deal", "ProPublica"),
    ).toBe("Extra context about the deal.");
  });
});
```

- [ ] **Step 2: Write the failing integration tests**

Replace `tests/adapters/news_rss.test.ts` fixtures with real-shaped feeds and a URL router. Use these constants:

```ts
const GOOGLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Google News</title>
  <item>
    <title>How Trump’s Crypto Company Funneled $366M to Him and His Sons - ProPublica</title>
    <link>https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU?oc=5</link>
    <guid isPermaLink="false">CBMijAFBVV95cUxNMzd2MGJU</guid>
    <pubDate>Mon, 21 Dec 2026 21:55:00 GMT</pubDate>
    <description><![CDATA[<a href="https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU">How Trump’s Crypto Company Funneled $366M to Him and His Sons</a>&nbsp;&nbsp;<font color="#6f6f6f">ProPublica</font>]]></description>
    <source url="https://www.propublica.org">ProPublica</source>
  </item>
  <item><title>Old Story - ProPublica</title><link>https://news.google.com/rss/articles/old</link><guid>old</guid><pubDate>Wed, 15 Jan 2025 12:00:00 GMT</pubDate><description>Old</description><source url="https://www.propublica.org">ProPublica</source></item>
  <item><title>Bad Date - ProPublica</title><link>https://news.google.com/rss/articles/bad</link><guid>bad</guid><pubDate>not-a-date</pubDate><description>Bad</description><source url="https://www.propublica.org">ProPublica</source></item>
  <item><title>Missing Date - ProPublica</title><link>https://news.google.com/rss/articles/nodate</link><guid>nodate</guid><description>Missing date</description><source url="https://www.propublica.org">ProPublica</source></item>
</channel></rss>`;

const BING_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:News="https://www.bing.com/news"><channel><title>Bing News</title>
  <item>
    <title>国会两院通过加强限制向中国出售先进芯片的法案</title>
    <link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fwww.voachinese.com%2fa%2fcongress-chips-20261221%2f8238575.html&amp;c=14&amp;mkt=ja-jp</link>
    <description>美国众议院星期一傍晚通过了《出口管制现代化法案》。</description>
    <pubDate>Mon, 21 Dec 2026 14:51:00 GMT</pubDate>
    <News:Source>美国之音中文网</News:Source>
  </item>
</channel></rss>`;

const EMPTY_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Empty</title></channel></rss>`;
```

Router helper:

```ts
const route = (handlers: {
  google?: () => Promise<Response> | Response;
  bing?: () => Promise<Response> | Response;
}) =>
  (async (input: string | URL) => {
    const u = String(input);
    if (u.includes("news.google.com/rss/search")) {
      return handlers.google ? handlers.google() : new Response(EMPTY_RSS, { status: 200 });
    }
    if (u.includes("www.bing.com/news/search")) {
      return handlers.bing ? handlers.bing() : new Response(EMPTY_RSS, { status: 200 });
    }
    throw new Error(`unexpected URL ${u}`);
  }) as typeof fetch;
```

Tests in `tests/adapters/news_rss.test.ts`:

1. Metadata: unchanged (`name`, aliases, tier, runtime, requirements).
2. "fetches Google and Bing concurrently, cleans Google title/snippet, unwraps Bing redirect, and reads News:Source":
   - fetch both URLs; assert Google params q/hl/gl/ceid, Bing params q + format=rss; assert 2 items.
   - Google item: `title` without ` - ProPublica`; `url` is the Google redirect; `id` is guid; `snippet` is `""`; `author` `{ displayName: "ProPublica" }`; `publishedAt` ISO; `metadata` `{ feed: "google", publisher: "ProPublica", publisherDomain: "propublica.org", aggregatorRedirect: true }`.
   - Bing item: `title` as given; `url` `https://www.voachinese.com/a/congress-chips-20261221/8238575.html`; `id` same URL; `snippet` Chinese summary; `author` `{ displayName: "美国之音中文网" }`; `metadata` `{ feed: "bing", publisher: "美国之音中文网", publisherDomain: "voachinese.com" }`.
   - old, bad-date, and missing-date Google entries excluded.
3. "merges a duplicate Google/Bing story preferring the direct URL and Bing summary (without downgrading Google's publisher)":
   - Build test-local fixtures in this test (do not rely on `GOOGLE_RSS` / `BING_RSS` above):

```ts
const GOOGLE_MERGE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Google News</title>
  <item>
    <title>How Trump’s Crypto Company Funneled $366M to Him and His Sons - ProPublica</title>
    <link>https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU?oc=5</link>
    <guid isPermaLink="false">CBMijAFBVV95cUxNMzd2MGJU</guid>
    <pubDate>Mon, 21 Dec 2026 21:55:00 GMT</pubDate>
    <description><![CDATA[<a href="https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU">How Trump’s Crypto Company Funneled $366M to Him and His Sons</a>&nbsp;&nbsp;<font color="#6f6f6f">ProPublica</font>]]></description>
    <source url="https://www.propublica.org">ProPublica</source>
  </item>
  <item>
    <title>Google Only Story - Example News</title>
    <link>https://news.google.com/rss/articles/CBMiZ29vZ2xl</link>
    <guid>CBMiZ29vZ2xl</guid>
    <pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate>
    <description><![CDATA[<a href="https://news.google.com/rss/articles/CBMiZ29vZ2xl">Google Only Story</a>&nbsp;&nbsp;<font color="#6f6f6f">Example News</font>]]></description>
    <source url="https://www.example.com">Example News</source>
  </item>
</channel></rss>`;

const BING_MERGE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:News="https://www.bing.com/news"><channel><title>Bing News</title>
  <item>
    <title>How Trump’s Crypto Company Funneled $366M to Him and His Sons</title>
    <link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fwww.propublica.org%2farticle%2ftrump-crypto&amp;c=14</link>
    <description>Bing summary of the crypto story.</description>
    <pubDate>Mon, 21 Dec 2026 21:55:00 GMT</pubDate>
  </item>
  <item>
    <title>Bing Only Story</title>
    <link>https://example.org/news/bing-only</link>
    <description>Bing only summary.</description>
    <pubDate>Mon, 21 Dec 2026 11:00:00 GMT</pubDate>
  </item>
</channel></rss>`;
```

   - Note the duplicate Bing item omits `<News:Source>`, so it also verifies Google's `ProPublica` publisher is preserved rather than overwritten by the `propublica.org` domain fallback.
   - Expect 3 items in order: merged story, Google-only, Bing-only. Merged item: `url` `https://www.propublica.org/article/trump-crypto`, `id` same URL, `snippet` `Bing summary of the crypto story.`, `author` `{ displayName: "ProPublica" }`, `metadata` `{ feed: "google+bing", publisher: "ProPublica", publisherDomain: "propublica.org" }` and no `aggregatorRedirect`.
4. "returns partial when one feed fails and the other returns items":
   - Google 429 (`Retry-After: 0`), Bing BING_RSS → state `partial`, `detail` contains `"google"` (and no doubled `"google: google:"` prefix), 1 item.
   - Google GOOGLE_RSS, Bing throws `TypeError("fetch failed")` → state `partial`, `detail` contains `"bing"`, 1 item.
5. "returns partial when one feed fails and the other succeeds empty":
   - Google throws, Bing EMPTY_RSS → state `partial`, `detail` contains `"google"`.
   - Google EMPTY_RSS, Bing returns 429 → state `partial`, `detail` contains `"bing"`.
6. "returns no-results when both feeds succeed with zero in-window items": both EMPTY_RSS → state `no-results`.
7. "preserves both-failure states": both non-RSS HTML → `schema-drift`; both throw network → `unreachable`; both 429 → `rate-limited`.
8. "falls back to the unwrapped link's domain as publisher when Bing has no source element": Bing item without `<News:Source>`/`<source>`, valid apiclick URL → `author` `{ displayName: "voachinese.com" }`, `metadata` `{ feed: "bing", publisher: "voachinese.com", publisherDomain: "voachinese.com" }`, item still emitted.
9. "enforces ctx.limit across merged feeds and returns timeout when ctx.signal is aborted":
   - `limit: 1` with GOOGLE_RSS + BING_RSS → 1 item, `itemCount: 1`.
   - Pre-aborted `AbortController` throwing `DOMException("Aborted", "AbortError")` → `state: "timeout"`, `items: []`.

- [ ] **Step 3: Run tests to verify they fail**

Run: `pnpm vitest run tests/adapters/news_rss_parse.test.ts tests/adapters/news_rss.test.ts`
Expected: FAIL — `parse.ts` does not exist; current adapter does not fetch both feeds, unwrap links, or parse `News:Source`.

- [ ] **Step 4: Implement**

Create `src/adapters/news_rss/parse.ts` with the helper signatures from **Interfaces**:

- `normalizeDomain`: trim/lowercase; if it contains `://`, parse with `new URL` and use `hostname`; strip leading `www.` then `m.`, trailing `.`; return `undefined` when empty or URL parse fails.
- `isGoogleNewsRedirect`: wrap `new URL(raw)` in try/catch (return `false` on throw), hostname equals `news.google.com`, pathname starts `/rss/articles/`.
- `isBingHost`: wrap `new URL(raw)` in try/catch (return `false` on throw); hostname equals `bing.com` or ends `.bing.com`.
- `unwrapBingUrl`: `try { new URL(raw) } catch { return raw.trim(); }`; if not Bing host return trimmed raw; get `url` param; validate `target` directly as an `http:`/`https:` URL with non-empty hostname first — only if that fails and `target` contains `%`, try one `decodeURIComponent` (catch and keep original) and re-validate; return target or original trimmed raw.
- `cleanPublisherTitle`: call `collapseWhitespace`; if publisher non-empty and lowercased title ends with `" - " + lowercased publisher`, strip that suffix only when the remaining text is non-empty; otherwise return the cleaned title unchanged.
- `normalizeTitleKey`: as specified in Interfaces.
- `googleDescriptionSnippet`: load HTML with `cheerio/slim`; remove `font`; iterate `a` and remove when its collapsed text equals collapsed raw title, clean title, or publisher (case-insensitive); collapse remaining text; if empty or matches raw/clean title/publisher case-insensitively return `""`; else `truncateSnippet(text)`.

Rewrite `src/adapters/news_rss/index.ts`:

- Update `newsRssAdapter.description` to `"News articles via Google News RSS and Bing News RSS (concurrent merge)"`.
- Keep `FeedName`, `FeedOutcome`, status constants, query URL setup (`googleUrl` `hl=en-US&gl=US&ceid=US:en`; `bingUrl` `format=rss`), `parsePubDateToIso` (using `new Date` validation as today), and HTML-strip-for-Bing behavior.
- Internal types:

```ts
interface ParsedNewsItem {
  item: ResultItem;
  titleKey: string;
  urlKey: string; // canonical URL for dedupe; "" for Google redirects
  feed: "google" | "bing";
  isGoogleRedirect: boolean;
}
```

- `fetchRssFeed(feedName, url, ctx): Promise<FeedOutcome>` where `FeedOutcome` ok branch carries `parsed: ParsedNewsItem[]`:
  - Fetch with `fetchWithRetry`, status handling as current (429 rate-limited, non-ok error, abort timeout, network unreachable).
  - Missing `<rss>` element or `<channel>` child → `schema-drift` detail `${feedName}: missing <rss>/<channel> element`.
  - For each `rss > channel > item` (stop after `ctx.limit * 2` in-window items):
    - title/raw publisher/link/guid/pubDate/description as current.
    - publisher extraction: `<source>` text + `url` attr; if absent, find child element whose tag name lowercased is `news:source` and use its text (no url attr). Publisher/url helpers can live in `index.ts`.
    - publishedAt must parse and pass `isInWindow(publishedAt, { since: ctx.since, until: ctx.until })`; otherwise skip.
    - Google:
      - `title = cleanPublisherTitle(rawTitle, publisher)`; skip when `!title || !link`.
      - `url = link`; `isGoogleRedirect = isGoogleNewsRedirect(link)`.
      - `publisherDomain = normalizeDomain(sourceUrl) ?? (isGoogleRedirect ? undefined : normalizeDomain(link))`.
      - `id` is `guid`, falling back to normalized title plus date:

```ts
const id = guid || `${normalizeTitleKey(title)}|${publishedAt.slice(0, 10)}`;
```

      - `snippet = googleDescriptionSnippet(description, rawTitle, title, publisher)`.
      - `metadata`: `{ feed: "google", ...(publisher ? { publisher } : {}), ...(publisherDomain ? { publisherDomain } : {}), ...(isGoogleRedirect ? { aggregatorRedirect: true } : {}) }`.
    - Bing:
      - `canonicalUrl = unwrapBingUrl(link)`; `title` collapsed (no suffix strip); skip when `!title || !canonicalUrl`.
      - `directUrl = !isBingHost(canonicalUrl) ? canonicalUrl : undefined`.
      - `publisherDomain = directUrl ? normalizeDomain(directUrl) : undefined`; fallback publisher to `publisherDomain` when publisher empty.
      - `safeGuid = guid && !isBingHost(guid) ? guid : undefined`.
      - `id` prefers the direct URL, then non-Bing guid, then canonical URL, then normalized title plus date:

```ts
const id =
  directUrl ||
  safeGuid ||
  canonicalUrl ||
  `${normalizeTitleKey(title)}|${publishedAt.slice(0, 10)}`;
```

      - `snippet = truncateSnippet(collapseWhitespace(load(description).text()))`.
      - `metadata`: `{ feed: "bing", ...(publisher ? { publisher } : {}), ...(publisherDomain ? { publisherDomain } : {}) }`.
    - `author = publisher ? { displayName: publisher } : undefined`.
    - `urlKey = feed === "bing" && directUrl ? canonicalizeUrl(directUrl) : feed === "google" && !isGoogleRedirect ? canonicalizeUrl(url) : ""`.
- Dedupe/merge:

```ts
function dedupeNewsItems(rows: ParsedNewsItem[], limit: number): ParsedNewsItem[]
```

  - Iterate `rows` in order (Google feed rows first, then Bing rows).
  - Key lookup: `urlKey` (when non-empty) then `titleKey` (when non-empty); maps `byUrl` / `byTitle` → index in `out`.
  - On match merge into `out[idx]`:
    - If existing `isGoogleRedirect` and incoming is not: replace `url`, `id`, and `urlKey` with incoming's, set `isGoogleRedirect = false`, delete `metadata.aggregatorRedirect`, adopt incoming `publisherDomain` when present; keep existing `publishedAt`, `title`, and non-empty `publisher`/`author`.
    - Independently (NOT `else if`): if `incoming.item.snippet.length > existing.item.snippet.length`, take `incoming.item.snippet`.
    - Merge `metadata.feed`: if different single feeds → `"google+bing"`; otherwise keep.
    - Fill any missing `publisher`, `publisherDomain`, or `author` from incoming.
    - Register incoming keys in `byUrl`/`byTitle` when absent.
  - Return `out.slice(0, limit)`.
- Concurrent fetch + status:
  - Build both URLs; `const [google, bing] = await Promise.all([fetchRssFeed("google", googleUrl, ctx), fetchRssFeed("bing", bingUrl, ctx)]);`
  - If `ctx.signal.aborted`: return `timeout` with `detail: "aborted"`, `attempted: true`, empty items.
  - Rows = `[...(google.ok ? google.parsed : []), ...(bing.ok ? bing.parsed : [])]`; merged = `dedupeNewsItems(rows, ctx.limit)`; items = merged.map(row => row.item).
  - Both ok: `items.length > 0` → `ok`; else `no-results`; `itemCount: items.length`.
  - One ok + one failed (note `failed.detail` already includes the `<feed>: ` prefix):
    - `partial`, detail: `failed.detail` when the successful feed had items; when the successful feed had 0 items use `${ok.feed}: 0 items; ${failed.detail}`.
  - Both failed: keep existing `resolveBothFailedState(google, bing)` logic and detail `${google.detail}; ${bing.detail}`.
  - Every status has `source: "news_rss"`, `attempted: true`.

- [ ] **Step 5: Run tests and checks**

Run: `pnpm format && pnpm vitest run tests/adapters/news_rss_parse.test.ts tests/adapters/news_rss.test.ts tests/adapters/contract.test.ts && pnpm typecheck && pnpm lint`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/adapters/news_rss/parse.ts src/adapters/news_rss/index.ts tests/adapters/news_rss_parse.test.ts tests/adapters/news_rss.test.ts
git commit -m "feat(news_rss): parse real Google/Bing feeds, merge concurrently, and report partial"
```

---

### Task 4: Docs and full verification

**Files:**
- Modify: `docs/design.md`
- Modify: `AGENTS.md`
- Modify: `README.md`, `README.zh-CN.md`, `README.ja.md`, `README.ko.md`, `README.es.md`

- [ ] **Step 1: Update docs**

- `docs/design.md`:
  - **Time window** constraint: state that an adapter may declare `defaultLookbackDays` used only when the caller passes no `--days`/`--from`/`--to` (arXiv: 365 days); explicit date flags win; `SearchReport.window` reports the requested window; adapters enforce their effective window via `isInWindow()`.
  - **Adapter contract** code block: add `defaultLookbackDays?: number;` after `defaultTimeoutMs`.
  - **Search lifecycle** step 1: mention the per-adapter default lookback exception.
  - **Per-source requirements** table:
    - `arxiv` row: `arXiv Atom API (export.arxiv.org/api/query): quoted phrase + relevance sort, per-term AND fallback, submittedDate range; 365-day default lookback unless date flags are given`
    - `news_rss` row: `Google News RSS + Bing News RSS fetched concurrently and merged; Bing redirects unwrapped; Google redirects kept (metadata.aggregatorRedirect); dedupe by canonical URL or exact normalized title; honest partial when one feed fails`
  - Add a short note: `news_rss` strips Google's ` - Publisher` title suffix, exposes `metadata.publisher`/`publisherDomain`/`feed` (`google`, `bing`, or `google+bing`), does not apply editorial blocklists or fuzzy title merging, and reports `partial` when one feed fails while the other succeeds.
- `AGENTS.md` Time window invariant: add the `defaultLookbackDays` sentence and arXiv's 365-day value.
- README source tables and time-window sections (all five files: `README.md`, `README.zh-CN.md`, `README.ja.md`, `README.ko.md`, `README.es.md`): update the `arxiv` and `news_rss` rows to match the new behavior, and add the arXiv 365-day default lookback sentence (explicit `--days`/`--from --to` wins) to the time-window bullet (line 209) in every locale.

- [ ] **Step 2: Run full verification**

Run: `pnpm format && pnpm test && pnpm typecheck && pnpm lint && pnpm build && pnpm check:edge`
Expected: all tests PASS; typecheck/lint clean; build succeeds; Edge bundle check clean.

- [ ] **Step 3: Commit**

```bash
git add docs/design.md AGENTS.md README.md README.zh-CN.md README.ja.md README.ko.md README.es.md
git commit -m "docs: document arXiv lookback exception and news_rss merge behavior"
```
