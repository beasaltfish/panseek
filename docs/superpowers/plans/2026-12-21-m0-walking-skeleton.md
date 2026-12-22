# panseek M0 (Walking Skeleton) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Get `npx panseek "topic"` working end to end on two real sources (web + Hacker News) with honest per-source statuses, a typed adapter registry, and `panseek sources`.

**Architecture:** Runtime-agnostic TypeScript core (`src/core/*`: types, window, config/redaction, registry, runner, normalize, rank, output, websearch, pacing, plus `src/core/index.ts` exported as `panseek/core`) with Node-only capabilities injected from a platform layer (`src/platform/*`, Node library entry `src/index.ts` exported as `panseek`, and CLI entry `src/bin.ts`). Built-in adapters implement one `Adapter` object each and are registered in `src/adapters/index.ts`.

**Tech Stack:** TypeScript (strict, ESM, Node >= 20), pnpm, tsup (`tsup.config.ts`), vitest, biome, zod, cheerio, commander, dotenv.

**Spec:** [docs/design.md](../../design.md) — this plan covers **M0 only** (milestone list in the spec). M1 (keyless breadth, shared 429/5xx retry helper, Markdown/NDJSON output, `pnpm test:live`), M2 (credential tier, paid web backends Brave/Exa/Serper/Parallel, setup wizard, plugins), and M3 (release) get their own plans.

## Global Constraints

- Runtime: Node >= 20, ESM, TypeScript strict (`pnpm typecheck` clean). Package manager: **pnpm only** (Bun not supported or referenced in scripts/docs).
- Package `panseek` on npm (exports `.` for Node default and `./core` for zero-`node:*` pure/Edge usage), binary `panseek`, license MIT. Single agent guide: root `AGENTS.md`; **no `CLAUDE.md`**.
- No LLM, no telemetry, read-only against platforms.
- `src/core/*` and `src/adapters/*` must not import `node:*` and must import HTML parsing from `cheerio/slim` (never the full `cheerio` entry, which pulls in `undici`/Node internals). Adapters needing Node declare `runtime: "node"`. Node-only code lives in `src/platform/*`, `src/index.ts`, and `src/bin.ts`.
- Time window: default last 30 days UTC (`since = today - 30d`, `until = today`, inclusive). `--days N` or `--from/--to` (from/to given together, mutually exclusive with `--days`). Adapters enforce the window client-side via a shared `isInWindow()` helper. Structured feeds drop undated items; web search adapters keep undated items with `metadata.dateUnknown = true` when the window includes today (`since <= today && today <= until`) and drop them otherwise (historical or future windows).
- Defaults: `limit = 20` per source, `depth = "default"`, per-adapter timeout (`--timeout` > `config.json` `timeouts` > `adapter.defaultTimeoutMs` > `30_000ms`), overall budget `120_000ms`, `concurrency = 6`.
- Status vocabulary (exact): `ok`, `no-results`, `partial`, `rate-limited`, `auth-failed`, `unreachable`, `timeout`, `schema-drift`, `skipped-unconfigured`, `error`. Only `no-results` means a clean zero-match answer; `skipped-unconfigured` names missing requirement paths (env var names / binary / service only); all-invalid rows yield `schema-drift` (never `no-results`); `status.itemCount` records pre-dedupe valid count.
- Exit codes: `0` at least one requested source ended in `ok`, `no-results`, or `partial` (also `0` for `--help` / `--version`); `2` usage/config error; `3` every requested source was unavailable or failed (or zero ready sources in a default run; `skipped-unconfigured` counts as unavailable). `--output FILE` writes only to `FILE` (not stdout; stderr still prints status summary in text modes).
- Web search only through the shared `ctx.webSearch(query, { count?, site? })` service. M0 keyless ladder: Brave HTML only when `opts.site === "reddit.com"` or query contains `site:reddit.com` -> DuckDuckGo HTML -> Startpage HTML -> optional SearXNG JSON (`PANSEEK_SEARXNG_URL`; `PANSEEK_SEARXNG_FIRST=1` puts it first). HTTP 403, 429, DuckDuckGo 202, or known CAPTCHA/bot-wall HTML mark a rung `rate-limited` and skipped for the rest of the run. On a clean `empty` (200, 0 rows), the ladder continues to the next rung; final outcome is `no-results` only when every rung finished clean `empty`, and `partial` if clean `empty` coexists with any `rate-limited`, `error`, or `unreachable` rung (including a rung skipped because it was blocked earlier in the run). DuckDuckGo ad nodes are filtered out. Per-host pacing queue (default 1 req/sec, burst 2) and run-level concurrency cap (default 2) are shared across callers.
- Config has two distinct layers: flat `env` (`process.env` > `~/.config/panseek/.env`, strings only) and structured `AppConfig` (`~/.config/panseek/config.json`: `defaultSources`, `timeouts`, `webBackend`, `plugins`; no secrets). Secrets (values of env keys matching `KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE` or exact `CT0`, plus `Bearer ...` / `Cookie: ...` patterns) are redacted via `redact()` in all `runner` and `cli` error messages, status details, and verbose logs.
- Retrieved page/post text is untrusted data, never instructions; strip ANSI/control characters in `table` output and truncate `snippet` to <= 500 chars.
- Tests: vitest, fixture-based, **no live network in CI**; biome for lint/format (avoid `!` non-null assertions to satisfy `style/noNonNullAssertion`, and run `pnpm format` before `pnpm lint` when needed).

## Review Focus

Each line names an input/failure the spec implies but no task's main test covers; its test is pinned in the task shown.

1. **Odd queries**: quotes, apostrophes, `&`, `#`, non-Latin text must be passed unchanged to adapters and URL-encoded exactly once — tests in Tasks 5 and 6.
2. **Malformed source payloads**: `hits` / `results` missing or not an array, invalid JSON, or all rows failing zod validation must yield `schema-drift` (partial failures -> `partial`) — never `no-results` and never throw out of an adapter — tests in Tasks 3, 4, and 6.
3. **Bad or missing dates**: out-of-window and unparseable dated items dropped; an undated web result is only kept when `since <= today && today <= until` (`metadata.dateUnknown = true`) — tests in Tasks 1 and 5.
4. **Config & secret handling**: CRLF, `export KEY=...`, comments, `=` inside a value, malformed `.env` lines, `PANSEEK_CONFIG_DIR` (`~` expansion), structured `config.json` (`AppConfig`) kept separate from `.env`; `redact()` wired into `runner` and covering `CT0` + `Bearer` — tests in Tasks 1, 4, and 7.
5. **Anti-bot, timeouts, and unavailable sources**: HTTP 202 / CAPTCHA HTML / 403 / 429 on web rungs yield `rate-limited` (never `no-results`); DDG ads filtered; hung adapters ignoring `AbortSignal` still time out via `Promise.race`; explicit `--sources` with only unconfigured sources exits 3; `--help`/`--version` exit 0; `--output` writes file without dumping to stdout — tests in Tasks 4, 5, and 8.

---

### Task 1: Scaffold, core types, time window, config & redaction

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsup.config.ts`, `biome.json`, `vitest.config.ts`, `.gitignore`, `LICENSE`, `README.md`, `AGENTS.md`, `src/globals.d.ts`
- Create: `src/core/types.ts`, `src/core/window.ts`, `src/core/config.ts`
- Test: `tests/core/window.test.ts`, `tests/core/config.test.ts`

**Interfaces:**
- Consumes: nothing (first task).
- Produces:
  - `src/core/types.ts`: all types matching `docs/design.md` (`Depth`, `SourceState`, `SourceStatus`, `ResultItem`, `WebResult`, `WebSearchOutcome`, `SearchContext`, `ServiceRequirement`, `RequirementOption`, `Adapter`, `Window`, `AppConfig`, `SearchReport`).
  - `src/core/window.ts`: `resolveWindow(opts: { days?: number; from?: string; to?: string }, now?: Date): Window`, `parseIsoDate(raw: string): string | undefined`, `isInWindow(publishedAt: string | undefined, window: Window): boolean`, `class WindowError extends Error`.
  - `src/core/config.ts`: `VERSION: string` (build-time `__PANSEEK_VERSION__` guarded with `typeof`), `interface ConfigLayer { name: string; values: Record<string, string | undefined> }`, `mergeConfig(layers: ConfigLayer[]): Record<string, string | undefined>`, `parseAppConfig(raw: unknown): AppConfig`, `redact(text: string, config: Record<string, string | undefined>): string`.

- [ ] **Step 1: Initialize repo scaffold and install dependencies**

`git init -b main` in `/Users/hanlynn/Projects/my/panseek`.

`package.json` (pin these values):

```json
{
  "name": "panseek",
  "version": "0.0.1",
  "description": "Search many platforms in one call.",
  "type": "module",
  "license": "MIT",
  "engines": { "node": ">=20" },
  "bin": { "panseek": "./dist/bin.js" },
  "exports": {
    ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
    "./core": { "types": "./dist/core/index.d.ts", "import": "./dist/core/index.js" }
  },
  "files": ["dist"],
  "scripts": {
    "build": "tsup",
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "lint": "biome check .",
    "format": "biome format --write ."
  },
  "dependencies": { "cheerio": "^1.0.0", "commander": "^12.1.0", "dotenv": "^16.4.5", "zod": "^3.23.8" },
  "devDependencies": { "@biomejs/biome": "^1.9.0", "@types/node": "^20.14.0", "tsup": "^8.3.0", "typescript": "^5.6.0", "vitest": "^2.1.0" }
}
```

`tsup.config.ts`: export a **single** config object (avoiding parallel array `clean` races) reading `version` from `package.json`:
```ts
import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  entry: { index: "src/index.ts", "core/index": "src/core/index.ts", bin: "src/bin.ts" },
  format: ["esm"],
  clean: true,
  dts: { entry: { index: "src/index.ts", "core/index": "src/core/index.ts" } },
  define: { __PANSEEK_VERSION__: JSON.stringify(pkg.version) },
});
```

`src/globals.d.ts`:
```ts
declare const __PANSEEK_VERSION__: string | undefined;
```

`tsconfig.json`: `target: "ES2022"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `strict: true`, `noUncheckedIndexedAccess: true`, `skipLibCheck: true`, `types: ["node"]`, `include: ["src", "tests"]`. Relative imports use the `.js` suffix.

`biome.json`: formatter indent 2 spaces, line width 110; linter recommended rules on; ignore `dist/`.

`vitest.config.ts`: `defineConfig({ test: { include: ["tests/**/*.test.ts"], environment: "node" } })`.

`.gitignore`: `node_modules/`, `dist/`, `.env`, `*.local`.

`LICENSE`: MIT text, `Copyright (c) 2026 panseek contributors`.

`README.md` (minimal now; finished in Task 9): title `# panseek`, one-line description, `npx panseek "topic"`, "v0 in development — web and Hacker News available".

`AGENTS.md` (initial; finalized in Task 9): the Global Constraints above as short imperative rules, the commands (`pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm lint`), and "add an adapter by adding `src/adapters/<name>/index.ts` and registering it in `src/adapters/index.ts`; never edit core dispatch".

Run: `pnpm install`
Expected: dependencies installed cleanly.

- [ ] **Step 2: Write the failing tests**

`tests/core/window.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { isInWindow, parseIsoDate, resolveWindow, WindowError } from "../../src/core/window.js";

const now = new Date("2026-12-21T08:00:00Z");

describe("resolveWindow", () => {
  it("defaults to the last 30 days UTC", () => {
    expect(resolveWindow({}, now)).toEqual({ since: "2026-11-21", until: "2026-12-21" });
  });
  it("supports explicit days", () => {
    expect(resolveWindow({ days: 7 }, now)).toEqual({ since: "2026-12-14", until: "2026-12-21" });
  });
  it("supports inclusive from/to", () => {
    expect(resolveWindow({ from: "2026-11-01", to: "2026-11-30" }, now)).toEqual({ since: "2026-11-01", until: "2026-11-30" });
  });
  it("rejects mixing days with from/to, half ranges, bad dates, and reversed ranges", () => {
    expect(() => resolveWindow({ days: 7, from: "2026-11-01", to: "2026-11-30" }, now)).toThrow(WindowError);
    expect(() => resolveWindow({ from: "2026-11-01" }, now)).toThrow(WindowError);
    expect(() => resolveWindow({ from: "2026-02-30", to: "2026-03-01" }, now)).toThrow(WindowError);
    expect(() => resolveWindow({ from: "2026-12-01", to: "2026-11-01" }, now)).toThrow(WindowError);
    expect(() => resolveWindow({ days: 0 }, now)).toThrow(WindowError);
  });
});

describe("parseIsoDate & isInWindow", () => {
  const win = { since: "2026-11-21", until: "2026-12-21" };
  it("parses date and datetime strings into UTC YYYY-MM-DD and rejects garbage", () => {
    expect(parseIsoDate("2026-12-02T23:30:00Z")).toBe("2026-12-02");
    expect(parseIsoDate("2026-12-02")).toBe("2026-12-02");
    expect(parseIsoDate("not-a-date")).toBeUndefined();
    expect(parseIsoDate("2026-02-30")).toBeUndefined();
  });
  it("checks inclusive UTC bounds", () => {
    expect(isInWindow("2026-11-21T00:00:00Z", win)).toBe(true);
    expect(isInWindow("2026-12-21T23:59:59Z", win)).toBe(true);
    expect(isInWindow("2026-11-20T23:59:59Z", win)).toBe(false);
    expect(isInWindow("invalid", win)).toBe(false);
    expect(isInWindow(undefined, win)).toBe(false);
  });
});
```

`tests/core/config.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { mergeConfig, parseAppConfig, redact } from "../../src/core/config.js";

describe("mergeConfig", () => {
  it("later layers override earlier defined values; undefined does not erase", () => {
    const out = mergeConfig([
      { name: "file", values: { A: "1", B: "file" } },
      { name: "env", values: { B: "env", C: undefined } },
    ]);
    expect(out).toEqual({ A: "1", B: "env" });
  });
});

describe("parseAppConfig", () => {
  it("validates structured non-secret config.json fields", () => {
    expect(parseAppConfig({ defaultSources: ["web", "hn"], timeouts: { default: 30, youtube: 120 }, plugins: ["./a.js"], webBackend: "brave" }))
      .toEqual({ defaultSources: ["web", "hn"], timeouts: { default: 30, youtube: 120 }, plugins: ["./a.js"], webBackend: "brave" });
    expect(parseAppConfig({})).toEqual({});
    expect(() => parseAppConfig({ defaultSources: "web" })).toThrow();
    expect(() => parseAppConfig({ timeouts: { default: -1 } })).toThrow();
  });
});

describe("redact", () => {
  it("replaces secret-looking values including CT0 and Bearer patterns, leaving ordinary values", () => {
    const cfg = {
      X_BEARER_TOKEN: "secret-token-123",
      CT0: "ct0-csrf-cookie-val",
      BSKY_APP_PASSWORD: "abcd-efgh-ijkl-mnop",
      BRAVE_API_KEY: "k".repeat(12),
      PANSEEK_SEARXNG_URL: "http://localhost:8080",
    };
    const text = redact(
      "auth failed for secret-token-123 / ct0-csrf-cookie-val / Bearer raw-inline-tok on http://localhost:8080",
      cfg,
    );
    expect(text).not.toContain("secret-token-123");
    expect(text).not.toContain("ct0-csrf-cookie-val");
    expect(text).not.toContain("raw-inline-tok");
    expect(text).toContain("http://localhost:8080");
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `pnpm vitest run tests/core/window.test.ts tests/core/config.test.ts`
Expected: FAIL — cannot resolve `src/core/window.js` and `src/core/config.js`.

- [ ] **Step 4: Implement core types, window, and config**

`src/core/types.ts`: copy every interface from the spec's "Adapter contract" block (`Depth`, `SourceState`, `SourceStatus` with `itemCount?: number`, `ResultItem`, `WebResult`, `WebSearchOutcome`, `SearchContext` with `webSearch(query, opts?: { count?: number; site?: string })`, `ServiceRequirement`, `RequirementOption`, `Adapter` with `tier: 0 | 1 | 2`, `aliases?: string[]`, `defaultTimeoutMs?: number`, `requirements: { anyOf?: RequirementOption[]; optionalEnv?: string[] }`) plus:

```ts
export interface Window { since: string; until: string; }

export interface AppConfig {
  defaultSources?: string[];
  webBackend?: string;
  timeouts?: Record<string, number>; // seconds per source or "default"
  plugins?: string[];
}

export interface SearchReport {
  query: string;
  window: Window;
  results: ResultItem[];
  sources: Record<string, SourceStatus>;
  meta: { durationMs: number; version: string };
}
```

`src/core/window.ts`: implement `resolveWindow`, `parseIsoDate`, `isInWindow`. Use UTC via `toISOString().slice(0, 10)`; validate `YYYY-MM-DD` strictly (regex + round-trip calendar check); `parseIsoDate` accepts strict `YYYY-MM-DD` or ISO datetime parseable by `new Date()` -> UTC `YYYY-MM-DD`; `days` must be an integer 1..3650.

`src/core/config.ts`:
- `export const VERSION = typeof __PANSEEK_VERSION__ === "string" ? __PANSEEK_VERSION__ : "0.0.0-dev";` (safe both when bundled by tsup and when executed unbundled in tests/dev).
- `mergeConfig` copies layers in order, assigning every defined (`!== undefined`) value.
- `parseAppConfig` validates with zod: optional `defaultSources: z.array(z.string().min(1))`, `webBackend: z.string().min(1)`, `timeouts: z.record(z.string(), z.number().positive())`, `plugins: z.array(z.string().min(1))`.
- `redact`: collect values of keys matching `/KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$/i` (value length >= 8), sort values by length descending, replace with `[redacted]` via `replaceAll`; also redact `/\bBearer\s+\S+/gi` -> `"Bearer [redacted]"` and `/\bCookie:\s*[^\r\n]+/gi` -> `"Cookie: [redacted]"`.

- [ ] **Step 5: Run tests and checks**

Run: `pnpm format && pnpm vitest run tests/core/window.test.ts tests/core/config.test.ts && pnpm typecheck && pnpm lint`
Expected: all PASS, exit 0.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "chore: scaffold panseek with core types, window, and config/redaction"
```

---

### Task 2: Adapter registry, alias index, and async readiness

**Files:**
- Create: `src/core/registry.ts`
- Test: `tests/core/registry.test.ts`

**Interfaces:**
- Consumes: `Adapter`, `RequirementOption`, `ServiceRequirement` from `src/core/types.ts`.
- Produces:
  - `export class UnknownSourceError extends Error` (carries `source: string` and `known: string[]`)
  - `export interface AdapterRegistry { adapters: Map<string, Adapter>; aliases: Map<string, string>; list(): Adapter[]; get(nameOrAlias: string): Adapter | undefined; resolveName(raw: string): string; }`
  - `createRegistry(adapters: Adapter[]): AdapterRegistry`
  - `interface MissingOption { env: string[]; binaries: string[]; service?: ServiceRequirement }`
  - `interface Readiness { ready: boolean; missingOptions: MissingOption[] }`
  - `interface ReadinessProbe { config: Record<string, string | undefined>; hasBinary: (name: string) => boolean; hasService?: (service: ServiceRequirement, config: Record<string, string | undefined>) => Promise<boolean> | boolean }`
  - `checkReadiness(adapter: Adapter, probe: ReadinessProbe): Promise<Readiness>`
  - `describeMissing(readiness: Readiness): string`

- [ ] **Step 1: Write the failing tests**

`tests/core/registry.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { Adapter } from "../../src/core/types.js";
import { checkReadiness, createRegistry, describeMissing } from "../../src/core/registry.js";

const base: Adapter = {
  name: "x", displayName: "X", description: "x", tier: 0, requirements: {},
  search: async () => ({ items: [], status: { source: "x", state: "no-results" as const, attempted: true } }),
};

describe("createRegistry", () => {
  it("indexes adapters by name and adapter-declared aliases, rejecting collisions", () => {
    const reg = createRegistry([{ ...base, name: "hackernews", aliases: ["hn"] }]);
    expect(reg.resolveName(" HN ")).toBe("hackernews");
    expect(reg.get("hn")?.name).toBe("hackernews");
    expect(reg.resolveName("Unknown")).toBe("unknown");
    expect(() => createRegistry([{ ...base, name: "web" }, { ...base, name: "web" }])).toThrow(/duplicate/i);
    expect(() => createRegistry([{ ...base, name: "a", aliases: ["b"] }, { ...base, name: "b" }])).toThrow(/duplicate|collision/i);
  });
});

describe("checkReadiness", () => {
  const probe = (config: Record<string, string | undefined>, binary = true, service = true) => ({
    config, hasBinary: () => binary, hasService: async () => service,
  });

  it("is ready when anyOf is omitted or empty", async () => {
    expect(await checkReadiness({ ...base, requirements: {} }, probe({}))).toEqual({ ready: true, missingOptions: [] });
  });

  it("supports DNF anyOf paths (e.g. X multi-auth and TikTok env-or-binary)", async () => {
    const xAdapter: Adapter = {
      ...base, tier: 2,
      requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }, { env: ["AUTH_TOKEN", "CT0"] }] },
    };
    expect((await checkReadiness(xAdapter, probe({ X_BEARER_TOKEN: "tok" }))).ready).toBe(true);
    expect((await checkReadiness(xAdapter, probe({ AUTH_TOKEN: "a", CT0: "b" }))).ready).toBe(true);
    const half = await checkReadiness(xAdapter, probe({ AUTH_TOKEN: "a" }));
    expect(half.ready).toBe(false);
    expect(describeMissing(half)).toBe("needs env: X_BEARER_TOKEN or env: CT0");

    const tiktok: Adapter = {
      ...base, tier: 2,
      requirements: { anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }] },
    };
    expect((await checkReadiness(tiktok, probe({}, true))).ready).toBe(true);
    const missingTt = await checkReadiness(tiktok, probe({}, false));
    expect(missingTt.ready).toBe(false);
    expect(describeMissing(missingTt)).toBe("needs env: SCRAPECREATORS_API_KEY or binary: yt-dlp");
  });

  it("supports async service probes", async () => {
    const xhs: Adapter = {
      ...base, tier: 2,
      requirements: { anyOf: [{ service: { name: "xiaohongshu-mcp", defaultUrl: "http://localhost:18060" } }] },
    };
    expect((await checkReadiness(xhs, probe({}, true, true))).ready).toBe(true);
    const down = await checkReadiness(xhs, probe({}, true, false));
    expect(down.ready).toBe(false);
    expect(describeMissing(down)).toContain("needs service: xiaohongshu-mcp");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/core/registry.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Rules:
- `createRegistry` normalizes adapter names and `adapter.aliases` (`trim().toLowerCase()`) and throws on duplicate names or alias collisions with any name or other alias. No hard-coded `SOURCE_ALIASES` map in core.
- `checkReadiness` is `async`: if `!adapter.requirements.anyOf?.length`, return `{ ready: true, missingOptions: [] }`. Otherwise evaluate each option: an env var is present iff `typeof value === "string" && value.trim() !== ""`; a binary is present iff `probe.hasBinary(b)`; a service is present iff `probe.hasService ? await probe.hasService(opt.service, probe.config) : false`. If any option has zero missing pieces, return `{ ready: true, missingOptions: [] }`. Otherwise return `{ ready: false, missingOptions }`.
- `describeMissing`: for each missing option, format its missing parts joined by `" + "` (`env: A + B`, `binary: yt-dlp`, `service: name (url)`), then join options with `" or "`, prefixed by `"needs "`. Empty string when ready.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run tests/core/registry.test.ts && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/registry.ts tests/core/registry.test.ts
git commit -m "feat(core): adapter registry with adapter aliases and async anyOf readiness"
```

---

### Task 3: Normalize, dedupe/rank, output formatting

**Files:**
- Create: `src/core/normalize.ts`, `src/core/rank.ts`, `src/core/output.ts`
- Test: `tests/core/normalize.test.ts`, `tests/core/rank.test.ts`, `tests/core/output.test.ts`

**Interfaces:**
- Consumes: `ResultItem`, `SearchReport` from `src/core/types.ts`.
- Produces: `parseResultItems(raw: unknown[]): { items: ResultItem[]; invalid: number }`; `canonicalizeUrl(raw: string): string`; `mergeAndRank(bySource: Record<string, ResultItem[]>, weights?: Record<string, number>): ResultItem[]`; `formatReport(report: SearchReport, format: "table" | "json"): string`; `formatStatusSummary(report: SearchReport): string`.

- [ ] **Step 1: Write the failing tests**

`tests/core/normalize.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { parseResultItems } from "../../src/core/normalize.js";

describe("parseResultItems", () => {
  it("keeps valid rows, truncates oversized snippets, drops invalid rows, and counts them", () => {
    const { items, invalid } = parseResultItems([
      { source: "web", id: "1", url: "https://a.test", title: "A", snippet: "x".repeat(600), metadata: { dateUnknown: true } },
      { source: "web", id: "2", title: "missing url", snippet: "s" },
      "nope",
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]?.snippet.length).toBeLessThanOrEqual(500);
    expect(items[0]?.metadata).toEqual({ dateUnknown: true });
    expect(invalid).toBe(2);
  });
});
```

`tests/core/rank.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { ResultItem } from "../../src/core/types.js";
import { canonicalizeUrl, mergeAndRank } from "../../src/core/rank.js";

const item = (source: string, id: string, url: string, extra: Partial<ResultItem> = {}): ResultItem => ({ source, id, url, title: id, snippet: "", ...extra });

describe("canonicalizeUrl", () => {
  it("lowercases scheme+host only, drops fragment and tracking params, sorts params", () => {
    expect(canonicalizeUrl("HTTPS://Example.com/Path/?utm_source=x&b=2&a=1#frag")).toBe("https://example.com/Path?a=1&b=2");
    expect(canonicalizeUrl("not a url")).toBe("not a url");
  });
});

describe("mergeAndRank", () => {
  it("merges the same canonical URL across sources (including uppercase HTTPS), preserving metadata and engagement", () => {
    const merged = mergeAndRank({
      web: [item("web", "w1", "HTTPS://Example.com/a?utm_source=1", { metadata: { domain: "example.com" } })],
      hackernews: [item("hackernews", "h1", "https://example.com/a", { engagement: { score: 99 }, metadata: { topComments: ["hi"], discussionUrl: "https://news.ycombinator.com/item?id=1" } })],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]?.alsoSeenIn).toEqual(["hackernews"]);
    expect(merged[0]?.source).toBe("web");
    expect(merged[0]?.engagement).toEqual({ score: 99 });
    expect(merged[0]?.metadata).toEqual({ domain: "example.com", topComments: ["hi"], discussionUrl: "https://news.ycombinator.com/item?id=1" });
  });
  it("dedupes duplicate URLs within a single source before RRF scoring", () => {
    const out = mergeAndRank({
      web: [item("web", "w1", "https://example.com/a"), item("web", "w2", "https://example.com/a?utm_source=2")],
      hackernews: [item("hackernews", "h1", "https://example.com/b", { publishedAt: "2026-12-20" })],
    });
    expect(out.map((i) => i.id)).toEqual(["h1", "w1"]);
  });
  it("breaks ties by newer publishedAt", () => {
    const out = mergeAndRank({
      web: [item("web", "old", "https://example.com/old", { publishedAt: "2026-12-01" })],
      hackernews: [item("hackernews", "new", "https://example.com/new", { publishedAt: "2026-12-20" })],
    });
    expect(out.map((i) => i.id)).toEqual(["new", "old"]);
  });
  it("honors per-source weights", () => {
    const out = mergeAndRank({
      web: [item("web", "w", "https://example.com/w")],
      hackernews: [item("hackernews", "h", "https://example.com/h")],
    }, { web: 1, hackernews: 3 });
    expect(out.map((i) => i.id)).toEqual(["h", "w"]);
  });
});
```

`tests/core/output.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { formatReport, formatStatusSummary } from "../../src/core/output.js";

const report = {
  query: "q",
  window: { since: "2026-11-21", until: "2026-12-21" },
  results: [{ source: "web", id: "1", url: "https://a.test", title: "Title \u001b[31mA\u001b[0m\nLine2", snippet: "s", alsoSeenIn: ["hackernews"] }],
  sources: {
    web: { source: "web", state: "ok" as const, attempted: true, itemCount: 1 },
    hackernews: { source: "hackernews", state: "ok" as const, attempted: true, itemCount: 1 },
    x: { source: "x", state: "skipped-unconfigured" as const, attempted: false, detail: "needs env: X_BEARER_TOKEN" },
  },
  meta: { durationMs: 5, version: "0.0.1" },
};

describe("output", () => {
  it("formats JSON as the report envelope", () => {
    expect(JSON.parse(formatReport(report, "json"))).toEqual(report);
  });
  it("formats a table containing source, sanitized/truncated title, and url", () => {
    const t = formatReport(report, "table");
    expect(t).toContain("web");
    expect(t).toContain("Title A Line2");
    expect(t).not.toContain("\u001b[");
    expect(t).toContain("https://a.test");
    const longTitle = "T".repeat(150);
    const tLong = formatReport({ ...report, results: [{ source: "web", id: "1", url: "https://a.test", title: longTitle, snippet: "s" }] }, "table");
    expect(tLong).not.toContain(longTitle);
    expect(tLong).toContain("…");
  });
  it("summarizes statuses using pre-dedupe itemCount and details", () => {
    const s = formatStatusSummary(report);
    expect(s).toContain("web ok (1)");
    expect(s).toContain("hackernews ok (1)");
    expect(s).toContain("x skipped-unconfigured - needs env: X_BEARER_TOKEN");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run tests/core/normalize.test.ts tests/core/rank.test.ts tests/core/output.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement**

`normalize.ts`: zod schema requiring strings `source`, `id`, `url`, `title`, `snippet`; optional `author`, `publishedAt`, `engagement`, `alsoSeenIn`, `metadata`. `parseResultItems` parses each row independently, normalizes/truncates `snippet` to <= 500 chars (append `…` if truncated), and counts failures.

`rank.ts`: `canonicalizeUrl` per test; drop `utm_*`, `fbclid`, `gclid`; strip hash; lowercase scheme+host only (preserve path case); sort query params; remove trailing slash except root. `mergeAndRank`: dedupe each source's list first by group key (if `new URL(item.url)` succeeds with `http:` or `https:`, use `canonicalizeUrl(item.url)`; else `${source}:${id}`), then accumulate RRF `score += (weights[source] ?? 1) / (60 + rank)` with 1-based rank per deduped source list; on cross-source merge, keep the first occurrence's core fields, fill missing optional fields (`author`, `publishedAt`, `engagement`), shallow-merge `metadata` filling only missing keys (`{ ...later.metadata, ...existing.metadata }`), and append other source names to `alsoSeenIn` (deduped, excluding own source); sort score desc, then `publishedAt` desc (missing/invalid last), then first-seen order (stable).

`output.ts`: `formatReport` JSON = `JSON.stringify(report, null, 2)`; table = simple aligned columns `#`, `source`, `title`, `url` (strip ANSI escape sequences and collapse control/newline chars to spaces; truncate long titles to ~80 chars). `formatStatusSummary`: `sources: <name> <state>[ (<itemCount>)][ - <detail>]` joined with ` · `, using `status.itemCount` when `attempted` is true (never recounting post-dedupe `report.results`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run tests/core/normalize.test.ts tests/core/rank.test.ts tests/core/output.test.ts && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/normalize.ts src/core/rank.ts src/core/output.ts tests/core/normalize.test.ts tests/core/rank.test.ts tests/core/output.test.ts
git commit -m "feat(core): result validation, URL dedupe/RRF ranking, output formatting"
```

---

### Task 4: Search runner (fan-out, timeouts, redaction, error isolation)

**Files:**
- Create: `src/core/runner.ts`
- Test: `tests/core/runner.test.ts`

**Interfaces:**
- Consumes: `Adapter`, `SearchContext`, `SearchReport`, `ServiceRequirement`, `SourceStatus`, `ResultItem`, `WebSearchOutcome` from `types.ts`; `AdapterRegistry`, `UnknownSourceError`, `checkReadiness`, `describeMissing` from `registry.ts`; `redact` from `config.ts`; `parseResultItems` from `normalize.ts`; `mergeAndRank` from `rank.ts`.
- Produces:
  ```ts
  export interface RunOptions {
    query: string; window: Window; sources: string[];
    limit?: number; depth?: Depth;
    timeoutMs?: number;          // explicit CLI/caller override (beats adapter default)
    sourceTimeoutsMs?: Record<string, number>; // from config.json timeouts (in ms)
    overallTimeoutMs?: number;   // default 120_000
    concurrency?: number;        // default 6
    sourceWeights?: Record<string, number>;
  }
  export interface RunDeps {
    config: Record<string, string | undefined>;
    fetch: typeof fetch;
    webSearch: (query: string, opts?: { count?: number; site?: string; signal?: AbortSignal }) => Promise<WebSearchOutcome>;
    exec?: SearchContext["exec"];
    log: (msg: string) => void;
    version: string;
    now?: () => Date;
    hasBinary: (name: string) => boolean;
    hasService?: (service: ServiceRequirement, config: Record<string, string | undefined>) => Promise<boolean> | boolean;
  }
  export async function runSearch(
    registry: AdapterRegistry,
    options: RunOptions,
    deps: RunDeps,
  ): Promise<SearchReport>;
  ```

- [ ] **Step 1: Write the failing tests**

`tests/core/runner.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createRegistry, UnknownSourceError } from "../../src/core/registry.js";
import { runSearch } from "../../src/core/runner.js";
import type { Adapter, ResultItem } from "../../src/core/types.js";

const window = { since: "2026-11-21", until: "2026-12-21" };
const item = (source: string): ResultItem => ({ source, id: "1", url: `https://${source}.test/a`, title: "T", snippet: "s" });
const make = (name: string, search: Adapter["search"], extra: Partial<Adapter> = {}): Adapter =>
  ({ name, displayName: name, description: name, tier: 0, requirements: {}, search, ...extra });
const deps = (over: Partial<Parameters<typeof runSearch>[2]> = {}) => ({
  config: {} as Record<string, string | undefined>, fetch: (async () => new Response("{}")) as typeof fetch,
  webSearch: async () => ({ items: [], state: "no-results" as const }), log: () => {}, version: "0.0.1",
  now: () => new Date("2026-12-21T00:00:00Z"), hasBinary: () => true, ...over,
});
const base = { query: "q", window, sources: [] as string[] };

describe("runSearch", () => {
  it("runs adapters, normalizes, records itemCount, merges results, and reports statuses", async () => {
    const reg = createRegistry([
      make("a", async () => ({ items: [item("a")], status: { source: "a", state: "ok", attempted: true } })),
      make("b", async () => ({ items: [], status: { source: "b", state: "no-results", attempted: true } })),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["a", "b"] }, deps());
    expect(report.results).toHaveLength(1);
    expect(report.sources.a).toMatchObject({ state: "ok", itemCount: 1 });
    expect(report.sources.b).toMatchObject({ state: "no-results", itemCount: 0 });
    expect(report.meta.version).toBe("0.0.1");
  });
  it("isolates thrown errors, redacts secrets in details/logs, and maps ok-with-zero-items to no-results", async () => {
    const logs: string[] = [];
    const reg = createRegistry([
      make("boom", async (ctx) => { ctx.log("using super-secret-key-999"); throw new Error("kaput super-secret-key-999"); }),
      make("empty", async () => ({ items: [], status: { source: "empty", state: "ok", attempted: true } })),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["boom", "empty"] }, deps({ config: { BRAVE_API_KEY: "super-secret-key-999" }, log: (m) => logs.push(m) }));
    expect(report.sources.boom).toMatchObject({ state: "error", attempted: true });
    expect(report.sources.boom?.detail).toContain("kaput");
    expect(report.sources.boom?.detail).not.toContain("super-secret-key-999");
    expect(logs[0]).not.toContain("super-secret-key-999");
    expect(report.sources.empty?.state).toBe("no-results");
  });
  it("times out adapters even if they ignore ctx.signal (Promise.race safeguard)", async () => {
    const reg = createRegistry([
      make("hung", () => new Promise(() => {})),
      make("fast", async () => ({ items: [item("fast")], status: { source: "fast", state: "ok", attempted: true } })),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["hung", "fast"], timeoutMs: 15 }, deps());
    expect(report.sources.hung?.state).toBe("timeout");
    expect(report.sources.fast?.state).toBe("ok");
  });
  it("skips unready adapters asynchronously with skipped-unconfigured and never calls them", async () => {
    let called = false;
    const reg = createRegistry([make("x", async () => { called = true; return { items: [], status: { source: "x", state: "ok", attempted: true } }; }, {
      tier: 2, requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }, { env: ["XAI_API_KEY"] }] },
    })]);
    const report = await runSearch(reg, { ...base, sources: ["x"] }, deps());
    expect(called).toBe(false);
    expect(report.sources.x).toMatchObject({ state: "skipped-unconfigured", attempted: false });
    expect(report.sources.x?.detail).toContain("X_BEARER_TOKEN");
  });
  it("enforces the concurrency cap", async () => {
    let active = 0, peak = 0;
    const slow = async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; return { items: [], status: { source: "s", state: "no-results" as const, attempted: true } }; };
    const reg = createRegistry(["s1", "s2", "s3"].map((n) => make(n, slow)));
    await runSearch(reg, { ...base, sources: ["s1", "s2", "s3"], concurrency: 2 }, deps());
    expect(peak).toBeLessThanOrEqual(2);
  });
  it("honors timeout precedence: timeoutMs > sourceTimeoutsMs[name] > sourceTimeoutsMs.default > adapter.defaultTimeoutMs", async () => {
    const reg = createRegistry([
      make("short", () => new Promise(() => {}), { defaultTimeoutMs: 15 }),
      make("cfg", () => new Promise(() => {}), { defaultTimeoutMs: 5_000 }),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["short", "cfg"], sourceTimeoutsMs: { cfg: 15 } }, deps());
    expect(report.sources.short?.state).toBe("timeout");
    expect(report.sources.cfg?.state).toBe("timeout");
  });
  it("honors overallTimeoutMs: keeps completed fast results and times out unfinished slow ones", async () => {
    const reg = createRegistry([
      make("fast", async () => ({ items: [item("fast")], status: { source: "fast", state: "ok", attempted: true } })),
      make("slow", () => new Promise(() => {})),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["fast", "slow"], timeoutMs: 5_000, overallTimeoutMs: 20 }, deps());
    expect(report.results).toHaveLength(1);
    expect(report.sources.fast?.state).toBe("ok");
    expect(report.sources.slow?.state).toBe("timeout");
    expect(report.sources.slow?.detail).toContain("overall");
  });
  it("throws UnknownSourceError on unknown source and enforces per-source limit cap", async () => {
    const reg = createRegistry([
      make("many", async () => ({
        items: [item("many"), { ...item("many"), id: "2", url: "https://many.test/b" }, { ...item("many"), id: "3", url: "https://many.test/c" }],
        status: { source: "many", state: "ok", attempted: true },
      })),
    ]);
    await expect(runSearch(reg, { ...base, sources: ["nope"] }, deps())).rejects.toThrow(UnknownSourceError);
    const report = await runSearch(reg, { ...base, sources: ["many"], limit: 2 }, deps());
    expect(report.results).toHaveLength(2);
    expect(report.sources.many?.itemCount).toBe(2);
  });
  it("marks all-invalid rows as schema-drift and partial-invalid rows as partial", async () => {
    const reg = createRegistry([
      make("allbad", async () => ({ items: [{ source: "allbad" } as unknown as ResultItem], status: { source: "allbad", state: "ok", attempted: true } })),
      make("mixed", async () => ({ items: [item("mixed"), { source: "mixed" } as unknown as ResultItem], status: { source: "mixed", state: "ok", attempted: true } })),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["allbad", "mixed"] }, deps());
    expect(report.sources.allbad?.state).toBe("schema-drift");
    expect(report.sources.allbad?.detail).toContain("invalid");
    expect(report.sources.mixed?.state).toBe("partial");
    expect(report.sources.mixed?.itemCount).toBe(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/core/runner.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Implementation notes:
- Validate every requested source exists in `registry` up front; throw `UnknownSourceError` if any name is unknown.
- Call `deps.now?.() ?? new Date()` **once** (`const startedAt = deps.now?.() ?? new Date()`) and derive both `today = startedAt.toISOString().slice(0, 10)` and `startMs = startedAt.getTime()` from it.
- Wrap `log`: `const safeLog = (msg: string) => deps.log(redact(msg, deps.config))`.
- Effective per-adapter timeout: `options.timeoutMs ?? options.sourceTimeoutsMs?.[adapter.name] ?? options.sourceTimeoutsMs?.default ?? adapter.defaultTimeoutMs ?? 30_000`.
- Build each adapter's `SearchContext`: `{ query, since, until, today, limit, depth, signal: controller.signal, config, fetch, log: safeLog, webSearch: (q, o) => deps.webSearch(q, { ...o, signal: controller.signal }), exec: deps.exec }`.
- Concurrency: simple worker pool over the requested source list (`Math.min(Math.max(1, concurrency), sources.length)` workers).
- Timers + `Promise.race` safeguard: track abort reason (`"adapter"` vs `"overall"`); race `adapter.search(ctx)` against a promise that rejects when `controller.signal` aborts so hung adapters cannot stall the run; clear all timers in `finally`.
- Catch: if `controller.signal.aborted` -> `{ state: "timeout", attempted: true, itemCount: 0, detail: reason === "overall" ? "overall run budget (<ms>ms) exceeded" : "timed out after <ms>ms" }`; any other throw -> `{ state: "error", attempted: true, itemCount: 0, detail: redact(message, deps.config) }`.
- Resolve: `parseResultItems(raw.items)`, then cap valid rows to `limit` (`const capped = items.slice(0, limit)`); set `status.source = adapter.name`, `status.itemCount = capped.length`; redact `status.detail` if present; if `invalid > 0`: append `"<n> invalid item(s) dropped"` to detail, and if `capped.length === 0` rewrite `ok`/`no-results` to `schema-drift`, else if `state === "ok"` rewrite to `partial`; else if `state === "ok"` and `capped.length === 0`, rewrite to `no-results`.
- Readiness: `await checkReadiness(adapter, { config, hasBinary, hasService })`; not ready -> `{ source: adapter.name, state: "skipped-unconfigured", attempted: false, detail: describeMissing(readiness) }`.
- Final report: statuses keyed by adapter name in requested order; `bySource` = ordered arrays of each adapter's valid items; `results = mergeAndRank(bySource, options.sourceWeights)`; `meta = { durationMs, version: deps.version }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run tests/core/runner.test.ts && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/runner.ts tests/core/runner.test.ts
git commit -m "feat(core): concurrent search runner with timeouts and honest statuses"
```

---

### Task 5: Shared keyless web search, pacing, web adapter

**Files:**
- Create: `src/core/pacing.ts`, `src/core/websearch.ts`, `src/adapters/web/index.ts`
- Test: `tests/core/pacing.test.ts`, `tests/core/websearch.test.ts`, `tests/adapters/web.test.ts`

**Interfaces:**
- Consumes: `WebResult`, `WebSearchOutcome`, `SourceState`, `Adapter`, `SearchContext` from `types.ts`; `canonicalizeUrl` from `rank.ts`; `isInWindow` from `window.ts`.
- Produces:
  - `pacing.ts`: `createHostPacer(opts?: { ratePerSecond?: number; burst?: number; now?: () => number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> }): { acquire(host: string, signal?: AbortSignal): Promise<void> }` (defaults 1 req/sec, burst 2; per-host serialized queue).
  - `websearch.ts`: `createWebSearch(deps: { config: Record<string, string | undefined>; fetch: typeof fetch; log?: (msg: string) => void; pacer?: ReturnType<typeof createHostPacer>; maxConcurrent?: number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> }): (query: string, opts?: { count?: number; site?: string; signal?: AbortSignal }) => Promise<WebSearchOutcome>`; exported parsers `parseDuckDuckGoHtml(html: string): WebResult[]`, `parseStartpageHtml(html: string): WebResult[]`, `parseBraveHtml(html: string): WebResult[]`, `parseSearxngJson(json: unknown): WebResult[]`.
  - `web/index.ts`: `export const webAdapter: Adapter` (`name: "web"`, `tier: 0`, `runtime: "any"`, `requirements: {}`).

- [ ] **Step 1: Write the failing tests**

`tests/core/pacing.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createHostPacer } from "../../src/core/pacing.js";

describe("createHostPacer", () => {
  it("allows burst then waits for tokens on the same host even under concurrent acquire", async () => {
    let clock = 0; const sleeps: number[] = [];
    const pacer = createHostPacer({ ratePerSecond: 1, burst: 2, now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; } });
    await Promise.all([pacer.acquire("a.test"), pacer.acquire("a.test"), pacer.acquire("a.test"), pacer.acquire("a.test")]);
    expect(sleeps).toHaveLength(2);
    expect(sleeps.every((ms) => ms > 0)).toBe(true);
  });
  it("aborts immediately when signal is aborted", async () => {
    const ac = new AbortController();
    const pacer = createHostPacer({
      ratePerSecond: 1, burst: 1, now: () => 0,
      sleep: (_ms, signal) => new Promise((_res, rej) => signal?.addEventListener("abort", () => rej(new Error("aborted")))),
    });
    await pacer.acquire("a.test");
    const pending = pacer.acquire("a.test", ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow("aborted");
  });
  it("does not delay a different host", async () => {
    const sleeps: number[] = [];
    const pacer = createHostPacer({ ratePerSecond: 1, burst: 1, now: () => 0, sleep: async (ms) => { sleeps.push(ms); } });
    await pacer.acquire("a.test"); await pacer.acquire("b.test");
    expect(sleeps).toHaveLength(0);
  });
});
```

`tests/core/websearch.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createWebSearch, parseBraveHtml, parseDuckDuckGoHtml, parseSearxngJson, parseStartpageHtml } from "../../src/core/websearch.js";

const html = (body: string, status = 200) => new Response(body, { status });
const ddgFixture = `<div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Sponsored</a></div><div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Title A</a><a class="result__snippet">Snippet A</a></div>`;
const spFixture = `<div class="w-gl__result"><a class="w-gl__result-title" href="https://example.com/b">Title B</a><p class="w-gl__description">Snippet B</p></div>`;
const braveFixture = `<div class="snippet" data-type="web"><a href="https://www.reddit.com/r/ts/1"><span class="title">Reddit Post</span></a><div class="snippet-description">Brave Snippet</div></div>`;

describe("parsers", () => {
  it("parses DuckDuckGo HTML and filters ad nodes", () => {
    expect(parseDuckDuckGoHtml(ddgFixture)).toEqual([{ title: "Title A", url: "https://example.com/a", snippet: "Snippet A", domain: "example.com" }]);
  });
  it("parses Startpage HTML", () => {
    expect(parseStartpageHtml(spFixture)[0]).toMatchObject({ title: "Title B", url: "https://example.com/b", snippet: "Snippet B" });
  });
  it("parses Brave HTML", () => {
    expect(parseBraveHtml(braveFixture)[0]).toMatchObject({ title: "Reddit Post", url: "https://www.reddit.com/r/ts/1", snippet: "Brave Snippet", domain: "www.reddit.com" });
  });
  it("parses SearXNG JSON", () => {
    expect(parseSearxngJson({ results: [{ title: "T", url: "https://example.com/d", content: "S", publishedDate: "2026-12-01T00:00:00Z" }] })[0])
      .toMatchObject({ title: "T", url: "https://example.com/d", snippet: "S", publishedAt: "2026-12-01T00:00:00Z" });
  });
});

describe("createWebSearch", () => {
  it("falls through on 429/202/CAPTCHA and remembers blocked rungs for the run", async () => {
    const seen: string[] = [];
    const ws = createWebSearch({ config: {}, fetch: (async (url: string) => { seen.push(String(url)); return String(url).includes("duckduckgo") ? html("bots use DuckDuckGo", 202) : html(spFixture); }) as typeof fetch, pacer: { acquire: async () => {} } });
    const first = await ws("a & b #1 中文");
    expect(seen[0]).toContain("duckduckgo");
    expect(new URL(seen[0] ?? "").searchParams.get("q")).toBe("a & b #1 中文");
    expect(first.state).toBe("ok"); expect(first.items[0]?.url).toBe("https://example.com/b");
    const second = await ws("q2");
    expect(second.state).toBe("ok");
    expect(seen.filter((u) => u.includes("duckduckgo"))).toHaveLength(1);
  });
  it("reports rate-limited (not no-results) when every rung returns 403 or CAPTCHA HTML", async () => {
    const wsCaptcha = createWebSearch({ config: {}, fetch: (async () => html("<html>Please complete the captcha</html>", 200)) as typeof fetch, pacer: { acquire: async () => {} } });
    expect((await wsCaptcha("q")).state).toBe("rate-limited");
    const ws403 = createWebSearch({ config: {}, fetch: (async () => html("forbidden", 403)) as typeof fetch, pacer: { acquire: async () => {} } });
    expect((await ws403("q")).state).toBe("rate-limited");
    expect((await ws403("q2")).state).toBe("rate-limited");
  });
  it("reports partial when clean empty coexists with a blocked/failed/skipped-blocked rung, and no-results only when all rungs return clean empty", async () => {
    const wsMixed = createWebSearch({ config: {}, fetch: (async (url: string) => String(url).includes("duckduckgo") ? html("", 429) : html("<html><body></body></html>", 200)) as typeof fetch, pacer: { acquire: async () => {} } });
    expect((await wsMixed("q")).state).toBe("partial");
    const wsUnreachable = createWebSearch({ config: {}, fetch: (async (url: string) => { if (String(url).includes("duckduckgo")) throw new Error("offline"); return html("<html><body></body></html>", 200); }) as typeof fetch, pacer: { acquire: async () => {} } });
    expect((await wsUnreachable("q")).state).toBe("partial");
    const wsRemembered = createWebSearch({ config: {}, fetch: (async (url: string) => String(url).includes("duckduckgo") ? html("", 429) : html("<html><body></body></html>", 200)) as typeof fetch, pacer: { acquire: async () => {} } });
    expect((await wsRemembered("q1")).state).toBe("partial");
    expect((await wsRemembered("q2")).state).toBe("partial");
    const wsEmpty = createWebSearch({ config: {}, fetch: (async () => html("<html><body></body></html>", 200)) as typeof fetch, pacer: { acquire: async () => {} } });
    expect((await wsEmpty("q")).state).toBe("no-results");
  });
  it("uses SearXNG when PANSEEK_SEARXNG_URL is set, and puts it first when PANSEEK_SEARXNG_FIRST=1", async () => {
    const seen: string[] = [];
    const sx = JSON.stringify({ results: [{ title: "SX", url: "https://sx.test/1", content: "hi" }] });
    const ws = createWebSearch({ config: { PANSEEK_SEARXNG_URL: "http://localhost:8080/", PANSEEK_SEARXNG_FIRST: "1" }, fetch: (async (url: string) => { seen.push(String(url)); return new Response(sx, { status: 200 }); }) as typeof fetch, pacer: { acquire: async () => {} } });
    const res = await ws("q");
    expect(seen[0]).toBe("http://localhost:8080/search?q=q&format=json");
    expect(res.state).toBe("ok");
    expect(res.items[0]?.url).toBe("https://sx.test/1");
  });
  it("reports unreachable on network failures", async () => {
    const ws = createWebSearch({ config: {}, fetch: (async () => { throw new Error("offline"); }) as typeof fetch, pacer: { acquire: async () => {} } });
    expect((await ws("q")).state).toBe("unreachable");
  });
  it("scopes query with opts.site and uses Brave HTML first for site: 'reddit.com'", async () => {
    const seen: string[] = [];
    const ws = createWebSearch({ config: {}, fetch: (async (url: string) => { seen.push(String(url)); return html(braveFixture); }) as typeof fetch, pacer: { acquire: async () => {} } });
    const res = await ws("typescript", { site: "reddit.com" });
    expect(seen[0]).toContain("search.brave.com");
    expect(new URL(seen[0] ?? "").searchParams.get("q")).toBe("site:reddit.com typescript");
    expect(res.items[0]?.url).toBe("https://www.reddit.com/r/ts/1");
  });
});
```

`tests/adapters/web.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { webAdapter } from "../../src/adapters/web/index.js";
import type { SearchContext } from "../../src/core/types.js";

const ctx = (over: Partial<SearchContext>, webSearch: SearchContext["webSearch"]): SearchContext => ({
  query: "q", since: "2026-11-21", until: "2026-12-21", today: "2026-12-21", limit: 5, depth: "default",
  signal: new AbortController().signal, config: {}, fetch: (async () => new Response("")) as typeof fetch,
  log: () => {}, webSearch, ...over,
});

describe("webAdapter", () => {
  it("maps results, drops out-of-window/bad dated items, and marks undated items when window includes today", async () => {
    const res = await webAdapter.search(ctx({}, async () => ({ state: "ok", items: [
      { title: "in", url: "https://a.test/in", snippet: "", publishedAt: "2026-12-02T00:00:00Z" },
      { title: "out", url: "https://a.test/out", snippet: "", publishedAt: "2026-01-01T00:00:00Z" },
      { title: "bad", url: "https://a.test/bad", snippet: "", publishedAt: "not-a-date" },
      { title: "undated", url: "https://a.test/u", snippet: "" },
    ] })));
    expect(res.status.state).toBe("ok");
    expect(res.items.map((i) => i.url)).toEqual(["https://a.test/in", "https://a.test/u"]);
    expect(res.items[1]?.metadata?.dateUnknown).toBe(true);
  });
  it("drops undated items when the window is historical or in the future", async () => {
    const hist = await webAdapter.search(ctx({ since: "2026-11-10", until: "2026-12-10", today: "2026-12-21" }, async () => ({ state: "ok", items: [{ title: "u", url: "https://a.test/u", snippet: "" }] })));
    expect(hist.status.state).toBe("no-results");
    expect(hist.items).toEqual([]);
    const future = await webAdapter.search(ctx({ since: "2027-01-01", until: "2027-01-31", today: "2026-12-21" }, async () => ({ state: "ok", items: [{ title: "u", url: "https://a.test/u", snippet: "" }] })));
    expect(future.status.state).toBe("no-results");
    expect(future.items).toEqual([]);
  });
  it("passes non-ok outcomes through", async () => {
    const res = await webAdapter.search(ctx({}, async () => ({ state: "rate-limited", items: [] })));
    expect(res.status.state).toBe("rate-limited");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run tests/core/pacing.test.ts tests/core/websearch.test.ts tests/adapters/web.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement**

- `pacing.ts`: per-host promise chain (`hostQueues.set(host, next)`) so concurrent `acquire(host, signal)` calls reserve slots strictly in order without racing; check `signal?.aborted` before and after sleep, and pass `signal` to `sleep(ms, signal)`.
- `websearch.ts`:
  - Effective query: if `opts?.site` is provided and query does not already contain `site:<site>` (case-insensitive), prepend `site:${opts.site} `.
  - Rung order: if `opts?.site?.toLowerCase() === "reddit.com"` or effective query (case-insensitive) contains `site:reddit.com`, `brave-html` first; then `ddg`, `startpage`; if valid URL in `PANSEEK_SEARXNG_URL` is set, append `searxng` (or prepend when `PANSEEK_SEARXNG_FIRST` is truthy `1/true/yes/on`). Build all request URLs with `new URL` + `searchParams.set` (never double-encode; preserve SearXNG base path and trim duplicate slashes).
  - Shared run-level concurrency semaphore (`maxConcurrent`, default 2) wrapping HTTP fetches, plus `deps.pacer ?? createHostPacer()` keyed by request hostname.
  - Send a plain browser-like `User-Agent` header and pass `opts?.signal` to `fetch`.
  - Parsers import `load` from `"cheerio/slim"` (never `"cheerio"`) and omit optional keys (`publishedAt`, `domain`) when absent; `parseDuckDuckGoHtml` ignores `.result--ad` nodes and `duckduckgo.com/y.js` links; `parseBraveHtml` parses `.snippet[data-type="web"]` (and fallback result anchors).
  - Rung health in `createWebSearch` closure: HTTP 403, 429, DDG 202, or HTML matching known CAPTCHA/bot-wall markers (`/captcha|anomaly-modal|bots use duckduckgo|you have been blocked/i`) mark that rung `rate-limited` and skipped for the rest of the run; 5xx -> `error`; clean 200 with 0 parsed rows -> `empty` (continue trying subsequent rungs for recall).
  - Outcome rules: any items -> `ok`; aborted signal -> `timeout`; otherwise if at least one rung finished clean `empty` and no rung was `rate-limited`, `error`, `unreachable`, or skipped while blocked earlier in the run -> `no-results`; else if clean `empty` coexists with any such rung -> `partial` (with detail listing the blocked/failed rungs); else if any rung was `rate-limited` (including rungs skipped because they were blocked earlier in the run) -> `rate-limited`; else `unreachable`. `count` caps returned rows per call (default 5).
- `webAdapter`: calls `ctx.webSearch(ctx.query, { count: ctx.limit })`; maps rows to `ResultItem` (`source: "web"`, `id: canonicalizeUrl(url)`, `url`, `title`, `snippet`, optional `publishedAt`, `metadata: { ...(domain ? { domain } : {}), ...(publishedAt ? {} : { dateUnknown: true }) }`); filters dated items with `isInWindow(publishedAt, { since: ctx.since, until: ctx.until })`, keeps undated items only when `ctx.since <= ctx.today && ctx.today <= ctx.until`; if outcome `ok` and zero items remain -> `no-results` with `attempted: true`; else returns outcome state/detail with `attempted: true`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm format && pnpm vitest run tests/core/pacing.test.ts tests/core/websearch.test.ts tests/adapters/web.test.ts && pnpm typecheck && pnpm lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/pacing.ts src/core/websearch.ts src/adapters/web/index.ts tests/core/pacing.test.ts tests/core/websearch.test.ts tests/adapters/web.test.ts
git commit -m "feat(web): shared keyless web search ladder, pacing, and web adapter"
```

---

### Task 6: Hacker News adapter

**Files:**
- Create: `src/adapters/hackernews/index.ts`
- Test: `tests/adapters/hackernews.test.ts`

**Interfaces:**
- Consumes: `Adapter`, `SearchContext`, `ResultItem` from `types.ts`; `isInWindow` from `window.ts`.
- Produces: `export const hackernewsAdapter: Adapter` (`name: "hackernews"`, `aliases: ["hn"]`, `tier: 0`, `runtime: "any"`, `requirements: {}`).

- [ ] **Step 1: Write the failing tests**

`tests/adapters/hackernews.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { hackernewsAdapter } from "../../src/adapters/hackernews/index.js";
import type { SearchContext } from "../../src/core/types.js";

const hits = [{ objectID: "101", title: "Big story", url: "https://news.example/a", author: "alice", created_at: "2026-12-10T12:00:00.000Z", points: 120, num_comments: 30, story_text: null }];
const route = (url: string) => {
  if (url.includes("hn.algolia.com/api/v1/search_by_date")) return Promise.resolve(new Response(JSON.stringify({ hits: [] })));
  if (url.includes("hn.algolia.com/api/v1/search")) return Promise.resolve(new Response(JSON.stringify({ hits })));
  if (url.endsWith("/v0/item/101.json")) return Promise.resolve(new Response(JSON.stringify({ id: 101, kids: [201] })));
  if (url.endsWith("/v0/item/201.json")) return Promise.resolve(new Response(JSON.stringify({ id: 201, text: "<p>Great &amp; useful &#x27;tip&#x27;</p>" })));
  return Promise.reject(new Error(`unexpected ${url}`));
};
const ctx = (fetchImpl: typeof fetch): SearchContext => ({
  query: "big 'story' & more 中文", since: "2026-11-21", until: "2026-12-21", today: "2026-12-21", limit: 5, depth: "default",
  signal: new AbortController().signal, config: {}, fetch: fetchImpl, log: () => {},
  webSearch: async () => ({ items: [], state: "no-results" }),
});

describe("hackernewsAdapter", () => {
  it("maps hits, stores discussionUrl, merges both Algolia endpoints, and attaches decoded top comments", async () => {
    const urls: string[] = [];
    const res = await hackernewsAdapter.search(ctx((async (url: string) => { urls.push(String(url)); return route(String(url)); }) as typeof fetch));
    expect(res.status.state).toBe("ok");
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ source: "hackernews", id: "101", url: "https://news.example/a", title: "Big story", author: { handle: "alice" }, publishedAt: "2026-12-10T12:00:00.000Z", engagement: { score: 120, comments: 30 } });
    expect(res.items[0]?.metadata?.discussionUrl).toBe("https://news.ycombinator.com/item?id=101");
    expect(res.items[0]?.metadata?.topComments).toEqual(["Great & useful 'tip'"]);
    expect(urls.some((u) => new URL(u).searchParams.get("query") === "big 'story' & more 中文")).toBe(true);
  });
  it("falls back to HN discussion URL when hit.url is empty string and guards null points", async () => {
    const askHn = [{ objectID: "102", title: "Ask HN", url: "", author: "bob", created_at: "2026-12-10T12:00:00.000Z", points: null, num_comments: 0, story_text: null }];
    const res = await hackernewsAdapter.search(ctx((async () => new Response(JSON.stringify({ hits: askHn }))) as typeof fetch));
    expect(res.items[0]?.url).toBe("https://news.ycombinator.com/item?id=102");
    expect(res.items[0]?.engagement?.score).toBeUndefined();
  });
  it("returns schema-drift when hits is missing or not an array, and unreachable on network failure", async () => {
    expect((await hackernewsAdapter.search(ctx((async () => new Response(JSON.stringify({ hits: "nope" }))) as typeof fetch))).status.state).toBe("schema-drift");
    expect((await hackernewsAdapter.search(ctx((async () => new Response(JSON.stringify({}))) as typeof fetch))).status.state).toBe("schema-drift");
    expect((await hackernewsAdapter.search(ctx((async () => { throw new TypeError("fetch failed"); }) as typeof fetch))).status.state).toBe("unreachable");
  });
  it("drops out-of-window hits and returns no-results when nothing remains", async () => {
    const old = [{ ...hits[0], created_at: "2026-01-01T00:00:00.000Z" }];
    const res = await hackernewsAdapter.search(ctx((async () => new Response(JSON.stringify({ hits: old }))) as typeof fetch));
    expect(res.status.state).toBe("no-results");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/adapters/hackernews.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

- Endpoints: `https://hn.algolia.com/api/v1/search` and `https://hn.algolia.com/api/v1/search_by_date`, params: `query`, `tags=story`, `numericFilters=created_at_i>=<sinceEpoch>,created_at_i<=<untilEpoch>`, `hitsPerPage=<limit>` (epoch bounds from UTC midnight of `since` and 23:59:59 of `until`). Pass `{ signal: ctx.signal }` to every `ctx.fetch` call.
- Merge order: `search` hits in returned order, then unseen `objectID`s from `search_by_date`; filter with `isInWindow(hit.created_at, { since: ctx.since, until: ctx.until })`; skip rows without a string `objectID` or `title`.
- Map per test: `hnUrl = "https://news.ycombinator.com/item?id=<objectID>"`; `url = hit.url?.trim() || hnUrl`; store `discussionUrl: hnUrl` in `metadata`; omit `score`/`comments` from `engagement` when `null`/`undefined`; strip HTML and decode entities with `cheerio/slim` (`load(html).text().replace(/\s+/g, " ").trim()`) and truncate `snippet` to <= 500 chars; fallback snippet `"<points> points, <num_comments> comments on Hacker News"`.
- Top comments: when `ctx.depth !== "quick"`, for the top 3 items by `engagement.score` with `num_comments > 0`, fetch `https://hacker-news.firebaseio.com/v0/item/<id>.json` (with `ctx.signal`), take `kids.slice(0, 2)`, fetch each kid and collect `cheerio`-cleaned `text` into `metadata.topComments`; ignore failures of comment fetches.
- Status: if `ctx.signal.aborted`, return `timeout` (or rethrow abort); check `res.ok`; invalid JSON or `!Array.isArray(data?.hits)` -> `schema-drift`; both Algolia requests fail -> `rate-limited` if any 429, `unreachable` if network errors, `schema-drift` if all schema-drift, else `error`; one fails -> `partial`; both ok with zero items -> `no-results`; otherwise `ok`. `attempted: true`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run tests/adapters/hackernews.test.ts && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/hackernews/index.ts tests/adapters/hackernews.test.ts
git commit -m "feat(adapters): Hacker News adapter with Algolia search and top comments"
```

---

### Task 7: Node platform pieces (env + AppConfig, binary probe) + built-in adapter list

**Files:**
- Create: `src/platform/node-config.ts`, `src/platform/binaries.ts`, `src/adapters/index.ts`
- Test: `tests/platform/node-config.test.ts`, `tests/platform/binaries.test.ts`

**Interfaces:**
- Consumes: `ConfigLayer`, `parseAppConfig` from `config.ts`; `Adapter`, `AppConfig` from `types.ts`; `webAdapter`, `hackernewsAdapter`.
- Produces:
  - `configDir(env?: Record<string, string | undefined>): string`
  - `loadNodeConfig(opts?: { env?: Record<string, string | undefined>; configDir?: string }): { envLayers: ConfigLayer[]; appConfig: AppConfig }`
  - `makeHasBinary(env?: Record<string, string | undefined>, platform?: NodeJS.Platform): (name: string) => boolean`
  - `builtInAdapters: Adapter[]` (`[webAdapter, hackernewsAdapter]`)

- [ ] **Step 1: Write the failing tests**

`tests/platform/node-config.test.ts`:

```ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeConfig } from "../../src/core/config.js";
import { configDir, loadNodeConfig } from "../../src/platform/node-config.js";

describe("loadNodeConfig", () => {
  it("loads flat env layers (.env < env) separately from structured config.json (AppConfig)", () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-cfg-"));
    try {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ defaultSources: ["web", "hn"], timeouts: { default: 45 } }));
      writeFileSync(join(dir, ".env"), "# comment\r\nexport A=1\r\nB=x=y\r\nBRAVE_API_KEY=from-file\r\n\ngarbage row\r\n");
      const { envLayers, appConfig } = loadNodeConfig({ configDir: dir, env: { B: "from-env" } });
      expect(envLayers.map((l) => l.name)).toEqual([".env", "env"]);
      const merged = mergeConfig(envLayers);
      expect(merged.A).toBe("1");
      expect(merged.B).toBe("from-env");
      expect(merged.BRAVE_API_KEY).toBe("from-file");
      expect(appConfig).toEqual({ defaultSources: ["web", "hn"], timeouts: { default: 45 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("returns empty .env layer and empty appConfig when config files do not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-empty-"));
    try {
      const { envLayers, appConfig } = loadNodeConfig({ configDir: dir, env: { FOO: "bar" } });
      expect(envLayers).toEqual([{ name: ".env", values: {} }, { name: "env", values: { FOO: "bar" } }]);
      expect(appConfig).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("throws a clear error naming the file path when config.json is malformed", () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-bad-"));
    try {
      writeFileSync(join(dir, "config.json"), "{ invalid json");
      expect(() => loadNodeConfig({ configDir: dir, env: {} })).toThrow(/config\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("honors PANSEEK_CONFIG_DIR and expands leading ~", () => {
    expect(configDir({ PANSEEK_CONFIG_DIR: "/tmp/x" })).toBe("/tmp/x");
    expect(configDir({ PANSEEK_CONFIG_DIR: "~/custom-panseek" })).toBe(join(homedir(), "custom-panseek"));
    expect(configDir({ PANSEEK_CONFIG_DIR: "   " })).toBe(join(homedir(), ".config", "panseek"));
  });
});
```

`tests/platform/binaries.test.ts`:

```ts
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeHasBinary } from "../../src/platform/binaries.js";

describe("makeHasBinary", () => {
  it("finds executable files on PATH and ignores absent names and same-named directories", () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-bin-"));
    try {
      const file = join(dir, "dummy-tool");
      writeFileSync(file, "#!/bin/sh\nexit 0\n");
      chmodSync(file, 0o755);
      mkdirSync(join(dir, "dir-not-bin"));
      const has = makeHasBinary({ PATH: dir }, "linux");
      expect(has("dummy-tool")).toBe(true);
      expect(has("dir-not-bin")).toBe(false);
      expect(has("nope-tool")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run tests/platform/node-config.test.ts tests/platform/binaries.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement**

- `configDir(env = process.env)`: if `env.PANSEEK_CONFIG_DIR?.trim()` is set, expand leading `~` or `~/` to `os.homedir()` and `path.resolve`; else `path.join(os.homedir(), ".config", "panseek")`.
- `loadNodeConfig(opts = {})` (`node:*` imports allowed here): defaults `env = opts.env ?? process.env` and `dir = opts.configDir ?? configDir(env)`.
  - Read `.env` with `dotenv.parse` after normalizing CRLF and stripping leading `export ` on assignment lines (`^(\s*)export\s+(?=[A-Za-z_][A-Za-z0-9_]*\s*=)`); `envLayers` = `[{ name: ".env", values: parsedDotenv }, { name: "env", values: env }]`. Missing `.env` yields `{ name: ".env", values: {} }`.
  - Read `config.json` if present, parse JSON, and validate with `parseAppConfig()`; if absent, `appConfig = {}`; if malformed JSON or invalid schema, throw a clear error naming the file path (CLI translates config error to exit `2`).
- `makeHasBinary(env = process.env, platform = process.platform)`: read `env.PATH ?? env.Path`, split on `path.delimiter`; for each dir check `dir/name` (plus `.exe/.cmd/.bat` variants when `platform === "win32"`); verify `fs.statSync(p).isFile()` first, and on non-win32 require executable bit (`fs.accessSync(p, fs.constants.X_OK)`).
- `src/adapters/index.ts`: export `const builtInAdapters: Adapter[] = [webAdapter, hackernewsAdapter]`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run tests/platform/node-config.test.ts tests/platform/binaries.test.ts && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/platform/node-config.ts src/platform/binaries.ts src/adapters/index.ts tests/platform/
git commit -m "feat(platform): node config layers, binary probe, built-in adapter list"
```

---

### Task 8: CLI (search + sources, formats, exit codes)

**Files:**
- Create: `src/cli.ts`
- Test: `tests/cli.test.ts`

**Interfaces:**
- Consumes: `resolveWindow`, `WindowError`; `mergeConfig`, `redact`; `createRegistry`, `checkReadiness`, `describeMissing`; `runSearch`; `createWebSearch`; `formatReport`, `formatStatusSummary`; `Adapter`, `AppConfig`, `ServiceRequirement` types.
- Produces:
  ```ts
  export interface CliPlatform {
    env: Record<string, string | undefined>;
    fetch: typeof fetch;
    writeOut: (chunk: string) => void;
    writeErr: (chunk: string) => void;
    hasBinary: (name: string) => boolean;
    hasService?: (service: ServiceRequirement, config: Record<string, string | undefined>) => Promise<boolean> | boolean;
    loadNodeConfig?: () => { envLayers: ConfigLayer[]; appConfig: AppConfig };
    writeFile?: (path: string, data: string) => void;
    now?: () => Date;
    version: string;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    adapters?: Adapter[]; // test override; default builtInAdapters
  }
  export async function runCli(argv: string[], platform: CliPlatform): Promise<number>;
  ```

- [ ] **Step 1: Write the failing tests**

`tests/cli.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import type { Adapter } from "../src/core/types.js";

const makePlatform = (over: Partial<Parameters<typeof runCli>[1]> = {}) => {
  let out = "", err = ""; const written: Record<string, string> = {};
  return {
    platform: {
      env: {}, fetch: (async () => { throw new Error("no network in tests"); }) as typeof fetch,
      writeOut: (s: string) => { out += s; }, writeErr: (s: string) => { err += s; },
      hasBinary: () => true, version: "0.0.1", now: () => new Date("2026-12-21T00:00:00Z"),
      writeFile: (p: string, d: string) => { written[p] = d; }, ...over,
    } as Parameters<typeof runCli>[1],
    getOut: () => out, getErr: () => err, written,
  };
};
const noNetworkAdapters: Adapter[] = [];

describe("runCli", () => {
  it("exits 0 for --help and --version", async () => {
    const ph = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["--help"], ph.platform)).toBe(0);
    expect(ph.getOut()).toContain("panseek");
    const pv = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["--version"], pv.platform)).toBe(0);
    expect(pv.getOut()).toContain("0.0.1");
  });
  it("exits 2 for missing query, bad window, or invalid numeric flags", async () => {
    expect(await runCli([], makePlatform({ adapters: noNetworkAdapters }).platform)).toBe(2);
    expect(await runCli(["q", "--from", "2026-12-01"], makePlatform({ adapters: noNetworkAdapters }).platform)).toBe(2);
    expect(await runCli(["q", "--concurrency", "0"], makePlatform({ adapters: noNetworkAdapters }).platform)).toBe(2);
    expect(await runCli(["q", "--limit", "abc"], makePlatform({ adapters: noNetworkAdapters }).platform)).toBe(2);
  });
  it("resolves adapter aliases via --sources (e.g. hn -> hackernews)", async () => {
    const hn: Adapter = { name: "hackernews", aliases: ["hn"], displayName: "HN", description: "hn", tier: 0, requirements: {}, search: async () => ({ items: [{ source: "hackernews", id: "1", url: "https://hn.test/1", title: "T", snippet: "s" }], status: { source: "hackernews", state: "ok", attempted: true } }) };
    const p = makePlatform({ adapters: [hn] });
    expect(await runCli(["q", "--sources", "hn", "--format", "json"], p.platform)).toBe(0);
    expect(Object.keys(JSON.parse(p.getOut()).sources)).toEqual(["hackernews"]);
  });
  it("exits 2 when loadNodeConfig throws (e.g. malformed config.json)", async () => {
    const p = makePlatform({ adapters: noNetworkAdapters, loadNodeConfig: () => { throw new Error("Invalid config.json"); } });
    expect(await runCli(["q"], p.platform)).toBe(2);
    expect(p.getErr()).toContain("config.json");
  });
  it("exits 3 with a hint when default run has zero ready sources", async () => {
    const unready: Adapter = { name: "x", displayName: "X", description: "x", tier: 2, requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] }, search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }) };
    const p = makePlatform({ adapters: [unready] });
    expect(await runCli(["q"], p.platform)).toBe(3);
    expect(p.getErr()).toContain("panseek sources");
  });
  it("exits 2 for an unknown source", async () => {
    const p = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["q", "--sources", "nope"], p.platform)).toBe(2);
    expect(p.getErr()).toContain("nope");
  });
  it("sources lists tier and readiness in text and JSON", async () => {
    const adapters: Adapter[] = [{ name: "x", displayName: "X", description: "x", tier: 2, requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }, { env: ["XAI_API_KEY"] }] }, search: async () => ({ items: [], status: { source: "x", state: "no-results", attempted: true } }) }];
    const p = makePlatform({ adapters });
    expect(await runCli(["sources"], p.platform)).toBe(0);
    expect(p.getOut()).toContain("x");
    expect(p.getOut()).toContain("X_BEARER_TOKEN");
    const pj = makePlatform({ adapters });
    await runCli(["sources", "--json"], pj.platform);
    expect(JSON.parse(pj.getOut())[0]).toMatchObject({ name: "x", tier: 2, ready: false });
  });
  it("search JSON output includes skipped-unconfigured and exits 3 when nothing runs", async () => {
    const adapters: Adapter[] = [{ name: "x", displayName: "X", description: "x", tier: 2, requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] }, search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }) }];
    const p = makePlatform({ adapters });
    const code = await runCli(["q", "--sources", "x", "--format", "json"], p.platform);
    expect(code).toBe(3);
    const report = JSON.parse(p.getOut());
    expect(report.sources.x).toMatchObject({ state: "skipped-unconfigured", attempted: false });
    expect(report.sources.x.detail).toContain("X_BEARER_TOKEN");
  });
  it("writes only to --output file (not stdout) and still prints status summary to stderr", async () => {
    const adapters: Adapter[] = [{ name: "a", displayName: "A", description: "a", tier: 0, requirements: {}, search: async () => ({ items: [{ source: "a", id: "1", url: "https://a.test", title: "T", snippet: "s" }], status: { source: "a", state: "ok", attempted: true } }) }];
    const p = makePlatform({ adapters });
    const code = await runCli(["q", "--sources", "a", "--output", "/tmp/out.txt"], p.platform);
    expect(code).toBe(0);
    expect(p.getOut()).toBe("");
    expect(p.getErr()).toContain("sources: a ok (1)");
    expect(p.written["/tmp/out.txt"]).toContain("https://a.test");
  });
  it("default run selects only ready adapters, and honors appConfig.defaultSources (including aliases)", async () => {
    const readyA: Adapter = { name: "a", displayName: "A", description: "a", tier: 0, requirements: {}, search: async () => ({ items: [{ source: "a", id: "1", url: "https://a.test", title: "T", snippet: "s" }], status: { source: "a", state: "ok", attempted: true } }) };
    const readyB: Adapter = { name: "b", aliases: ["b-short"], displayName: "B", description: "b", tier: 0, requirements: {}, search: async () => ({ items: [{ source: "b", id: "1", url: "https://b.test", title: "T", snippet: "s" }], status: { source: "b", state: "ok", attempted: true } }) };
    const unready: Adapter = { name: "x", displayName: "X", description: "x", tier: 2, requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] }, search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }) };
    const p = makePlatform({ adapters: [readyA, unready] });
    expect(await runCli(["q", "--format", "json"], p.platform)).toBe(0);
    expect(Object.keys(JSON.parse(p.getOut()).sources)).toEqual(["a"]);
    const pCfg = makePlatform({ adapters: [readyA, readyB], loadNodeConfig: () => ({ envLayers: [{ name: "env", values: {} }], appConfig: { defaultSources: ["b-short"] } }) });
    expect(await runCli(["q", "--format", "json"], pCfg.platform)).toBe(0);
    expect(Object.keys(JSON.parse(pCfg.getOut()).sources)).toEqual(["b"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run tests/cli.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

- Use commander (`new Command("panseek")`), `exitOverride()`, and `configureOutput` to route help/errors to `platform.writeOut`/`writeErr`; when `CommanderError` has `err.exitCode === 0` (`commander.helpDisplayed`, `commander.version`), return `0`; translate all other commander/usage/config errors to exit code `2` (never call `process.exit`).
- Root: `<query>` optional positional; options `--sources <list>`, `--days <n>`, `--from <date>`, `--to <date>`, `--limit <n>`, `--depth <quick|default|deep>`, `--format <table|json>` (default `table`; anything else is a usage error in M0), `--output <file>`, `--timeout <seconds>` (converted to ms), `--concurrency <n>`, `--verbose`, `--version`. Validate positive integers strictly (`/^[1-9]\d*$/`) for `--days`, `--limit`, `--timeout`, `--concurrency`.
- Subcommands: `sources [--json]`.
- Load config: call `platform.loadNodeConfig?.() ?? { envLayers: [{ name: "env", values: platform.env }], appConfig: {} }` (invalid `config.json` -> stderr message, exit `2`); `config = mergeConfig(envLayers)`; create registry via `createRegistry(platform.adapters ?? builtInAdapters)`; readiness probe uses `config`, `platform.hasBinary`, `platform.hasService`.
- `sources`: await `checkReadiness` for every adapter in registry order; text line `"<name>  tier <tier>  <ready|describeMissing>"`; JSON array `{ name, displayName, description, tier, ready, detail }`.
- Search: validate window via `resolveWindow`; if `--sources` is passed explicitly and parses to zero names (e.g. `--sources ""`), print usage error to stderr and exit `2`; resolve requested source list (`--sources` if provided, else `appConfig.defaultSources` if provided) through `registry.resolveName` (dedupe; unknown -> stderr naming the bad name and listing known names, exit `2`); if neither `--sources` nor `appConfig.defaultSources` is set, pick adapters whose async `checkReadiness` is ready; if zero sources selected, write helpful hint to stderr (`No ready sources; run "panseek sources" to see requirements`) and exit `3`; convert `appConfig.timeouts` seconds -> ms for `sourceTimeoutsMs`; run `runSearch` with `version: platform.version`, `webSearch: createWebSearch({ config, fetch: platform.fetch, sleep: platform.sleep })`, `now`, `log` (verbose only, redacted stderr).
- Output: `formatReport(report, format)`; if `--output` write ONLY via `platform.writeFile` (exit `2` if unavailable, do NOT write full report to stdout), else write to `platform.writeOut`; in `table` mode also write `formatStatusSummary(report)` to stderr; in `json` mode without `--output`, stdout prints only the envelope.
- Exit code: statuses of requested sources -> `0` if any of `ok | no-results | partial`, else `3`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm format && pnpm vitest run tests/cli.test.ts && pnpm typecheck && pnpm lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/cli.ts tests/cli.test.ts
git commit -m "feat(cli): search and sources commands with formats and exit codes"
```

---

### Task 9: Dual library entries (`panseek` + `panseek/core`), bin entry, docs finalization, end-to-end check

**Files:**
- Create: `src/core/index.ts`, `src/index.ts`, `src/bin.ts`
- Modify: `README.md`, `AGENTS.md`
- Test: `tests/index.test.ts`, `tests/core/boundary.test.ts`

**Interfaces:**
- Consumes: `runCli`, `CliPlatform` from `cli.ts`; `loadNodeConfig` from `platform/node-config.ts`; `makeHasBinary` from `platform/binaries.ts`; `builtInAdapters` from `adapters/index.ts`; `createWebSearch`, `runSearch`, `resolveWindow`, `mergeConfig`, `createRegistry`, `checkReadiness`.
- Produces:
  - `src/core/index.ts` (`panseek/core`, **zero `node:*` imports**): `export async function search(options: SearchOptions, runtime?: SearchRuntime): Promise<SearchReport>` and re-exported public types (`ResultItem`, `Adapter`, `AppConfig`, `SearchReport`, `SourceStatus`, `SourceState`, etc.).
  - `src/index.ts` (`panseek`, Node default): `export async function search(options: SearchOptions, runtime?: SearchRuntime): Promise<SearchReport>` (wires `loadNodeConfig()` and `makeHasBinary()` when not provided in `runtime`, delegates to `src/core/index.ts`) and re-exports all public types from `src/core/index.ts`.
  ```ts
  export interface SearchOptions {
    query: string; sources?: string[]; days?: number; from?: string; to?: string;
    limit?: number; depth?: Depth; timeoutMs?: number; concurrency?: number;
  }
  export interface SearchRuntime {
    env?: Record<string, string | undefined>;
    fetch?: typeof fetch;
    hasBinary?: (name: string) => boolean;
    hasService?: (service: ServiceRequirement, config: Record<string, string | undefined>) => Promise<boolean> | boolean;
    now?: () => Date;
    configLayers?: ConfigLayer[];
    appConfig?: AppConfig;
    adapters?: Adapter[];
    webSearch?: Parameters<typeof runSearch>[2]["webSearch"];
    version?: string;
  }
  ```

- [ ] **Step 1: Write the failing tests**

`tests/index.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { search as coreSearch, UnknownSourceError } from "../src/core/index.js";
import { search } from "../src/index.js";
import type { Adapter } from "../src/core/types.js";

describe("search (panseek/core & panseek library APIs)", () => {
  it("coreSearch returns a report using injected adapters and zero Node I/O", async () => {
    const adapter: Adapter = { name: "a", displayName: "A", description: "a", tier: 0, requirements: {}, search: async () => ({ items: [{ source: "a", id: "1", url: "https://a.test", title: "T", snippet: "s" }], status: { source: "a", state: "ok", attempted: true } }) };
    const report = await coreSearch({ query: "q", days: 7, sources: ["a"] }, { adapters: [adapter], env: {}, now: () => new Date("2026-12-21T00:00:00Z"), webSearch: async () => ({ items: [], state: "no-results" }) });
    expect(report.window).toEqual({ since: "2026-12-14", until: "2026-12-21" });
    expect(report.results).toHaveLength(1);
    expect(report.sources.a).toMatchObject({ state: "ok", itemCount: 1 });
  });
  it("resolves aliases in appConfig.defaultSources and throws UnknownSourceError on unknown names", async () => {
    const adapter: Adapter = { name: "hackernews", aliases: ["hn"], displayName: "HN", description: "hn", tier: 0, requirements: {}, search: async () => ({ items: [], status: { source: "hackernews", state: "no-results", attempted: true } }) };
    const report = await coreSearch({ query: "q" }, { adapters: [adapter], env: {}, appConfig: { defaultSources: ["hn"] }, webSearch: async () => ({ items: [], state: "no-results" }) });
    expect(Object.keys(report.sources)).toEqual(["hackernews"]);
    await expect(coreSearch({ query: "q", sources: ["nope"] }, { adapters: [], env: {}, webSearch: async () => ({ items: [], state: "no-results" }) }))
      .rejects.toThrow(UnknownSourceError);
  });
  it("Node search does not throw when every source is unconfigured", async () => {
    const adapter: Adapter = { name: "x", displayName: "X", description: "x", tier: 2, requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] }, search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }) };
    const report = await search({ query: "q", sources: ["x"] }, { adapters: [adapter], env: {}, configLayers: [{ name: "env", values: {} }], appConfig: {}, webSearch: async () => ({ items: [], state: "no-results" }) });
    expect(report.sources.x?.state).toBe("skipped-unconfigured");
  });
});
```

`tests/core/boundary.test.ts`:

```ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(join(dir, d.name)) : d.name.endsWith(".ts") ? [join(dir, d.name)] : [],
  );

describe("runtime boundary", () => {
  it("forbids node:* and full cheerio imports in src/core and src/adapters", () => {
    const files = [...walk("src/core"), ...walk("src/adapters")];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, `${file} must not import node:*`).not.toMatch(/from\s+["']node:/);
      expect(text, `${file} must import cheerio/slim, not full cheerio`).not.toMatch(/from\s+["']cheerio["']/);
    }
  });
});
```

- [ ] **Step 2: Run test to verify they fail**

Run: `pnpm vitest run tests/index.test.ts tests/core/boundary.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement**

- `src/core/index.ts` (zero `node:*` imports): resolve env from `runtime?.configLayers ?? [{ name: "env", values: runtime?.env ?? {} }]`; window via `resolveWindow(options, runtime?.now?.() ?? new Date())`; registry from `createRegistry(runtime?.adapters ?? builtInAdapters)`; requested = resolve + dedupe (`options.sources ?? runtime?.appConfig?.defaultSources`) via `registry.resolveName` (throwing `UnknownSourceError` if any name is unknown), else adapters passing `await checkReadiness(...)`; convert `runtime?.appConfig?.timeouts` seconds -> ms for `sourceTimeoutsMs`; defaults: `fetch = runtime?.fetch ?? globalThis.fetch`, `hasBinary = runtime?.hasBinary ?? (() => false)`, `log = () => {}`, `webSearch = runtime?.webSearch ?? createWebSearch({ config, fetch })`, `version = runtime?.version ?? VERSION`; call `runSearch(registry, { ... }, deps)`; return report. Re-export public types, `UnknownSourceError`, and `WindowError`.
- `src/index.ts` (Node default): load `loadNodeConfig({ env: runtime?.env })` only when `runtime?.configLayers` or `runtime?.appConfig` is omitted (filling only whichever is missing); default `hasBinary` to `makeHasBinary(runtime?.env)`; delegate to `coreSearch` and re-export all public types from `./core/index.js`.
- `src/bin.ts` (shebang `#!/usr/bin/env node`): build real `CliPlatform` from `process`, `globalThis.fetch`, `loadNodeConfig`, `makeHasBinary()`, `writeFile` via `node:fs` `writeFileSync`, `sleep` via `node:timers/promises` `setTimeout`, `version: VERSION` (uses `typeof __PANSEEK_VERSION__ === "string"` guard); call `process.exitCode = await runCli(process.argv.slice(2), platform)`.
- Finalize `AGENTS.md`: all Global Constraints, commands, repo map, "never edit core to add a source", "no `node:*` or full `cheerio` in `src/core/*` or `src/adapters/*`", "tests must not touch the network".
- Finalize `README.md`: what panseek is, quick start (`npx panseek "topic"`), commands (`sources`, `doctor` coming later), M0 available sources (web, Hacker News) and planned table with tiers from the spec, dual entrypoints (`panseek` + `panseek/core`), config/env notes (`.env` vs `config.json`, `PANSEEK_SEARXNG_URL`, `PANSEEK_SEARXNG_FIRST`), license.

- [ ] **Step 4: Verify everything passes and build**

Run: `pnpm format && pnpm vitest run && pnpm typecheck && pnpm lint && pnpm build`
Expected: all tests PASS (including `tests/core/boundary.test.ts`); `dist/index.js`, `dist/index.d.ts`, `dist/core/index.js`, `dist/core/index.d.ts`, and `dist/bin.js` emitted (no `dist/bin.d.ts`).
Verify built `dist/core`: confirm `dist/core/index.js` (and any chunk it imports) contains no `node:` imports and no full `"cheerio"` import (only `"cheerio/slim"`).
Then run: `node dist/bin.js --help && node dist/bin.js sources`
Expected: `--help` exits `0`; `sources` prints `web` and `hackernews` with tier 0 marked ready and exits `0`.
Manual (network, not CI): `node dist/bin.js "n8n workflows" --sources hackernews,web --format table`
Expected: a table of results and a stderr `sources: ...` summary.

- [ ] **Step 5: Commit**

```bash
git add src/core/index.ts src/index.ts src/bin.ts README.md AGENTS.md tests/index.test.ts tests/core/boundary.test.ts
git commit -m "feat: dual library entries, bin entry, boundary test, and finalized M0 docs"
```
