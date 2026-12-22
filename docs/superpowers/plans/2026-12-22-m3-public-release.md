# panseek M3 (Public Release) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prepare `panseek` for public open-source release on GitHub and npm: contributor guide (`CONTRIBUTING.md`), changelog (`CHANGELOG.md`), GitHub Actions CI & npm Trusted Publishing release workflows, polished `README.md` with real output/plugin examples, `package.json` publish metadata + automated Edge bundle guard script, and tarball/pack verification.

**Spec:** [docs/design.md](../../design.md) — covers **M3 (public release)**.

## Global Constraints

- Runtime: Node >= 20, ESM, TypeScript strict. Package manager: **pnpm only** (no Bun).
- `src/core/*` and `src/adapters/*` must remain 100% free of `node:*` imports and full `"cheerio"` imports.
- Published npm package (`package.json` `files`) must contain ONLY `dist/` (plus npm's default `package.json`, `README.md`, `LICENSE`) — never tests, fixtures, `.env`, or internal plan docs.
- Do NOT create `CLAUDE.md`; `AGENTS.md` remains the single agent guide.
- Avoid `!` non-null assertions (`style/noNonNullAssertion` in Biome).
- Sandbox tool execution tip: invoke `./node_modules/.bin/{vitest,tsc,biome,tsup}` directly when `pnpm <script>` hits `spawn EPERM` inside macOS sandbox.

---

### Task 1: Contributor Guide (`CONTRIBUTING.md`) and Changelog (`CHANGELOG.md`)

**Files:**
- Create: `CONTRIBUTING.md`, `CHANGELOG.md`

- [ ] Write `CONTRIBUTING.md` covering:
  - Development setup (`pnpm install`, `pnpm test`, `pnpm test:live`, `pnpm typecheck`, `pnpm lint`, `pnpm build`)
  - "Add an adapter in 30 minutes" walkthrough using `panseek adapter new <name>`, registering in `src/adapters/index.ts`, recording offline fixtures (no live network in CI), and running contract tests
  - Architecture invariants (zero `node:*` in `src/core/*` & `src/adapters/*`, `cheerio/slim` only, `runtime: "node"` declaration, UTC time window & undated rules, honest status vocabulary, `redact()` for secrets, `skipped-unconfigured` for missing Tier 1/2 creds)
  - PR & code review checklist
- [ ] Write `CHANGELOG.md` in Keep a Changelog format with `## [Unreleased]` summarizing all M0–M2 capabilities cleanly (14 built-in adapters across Tiers 0–2, dual `panseek` + `panseek/core` entrypoints, paid web backends, plugin loader, `doctor`/`setup`/`auth`/`adapter new` CLI).
- [ ] Verify `biome check .` stays clean and commit: `docs(m3): add CONTRIBUTING.md and CHANGELOG.md`.

---

### Task 2: Automated Edge bundle guard script + GitHub Actions CI & Release workflows

**Files:**
- Create: `scripts/check-edge.mjs`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`
- Modify: `package.json` (add `keywords`, `check:edge`, `prepublishOnly` scripts; keep existing version untouched)

- [ ] Create `scripts/check-edge.mjs`:
  - Verifies `dist/core/index.js` exists, walks its relative ESM import closure inside `dist/` recursively, and exits non-zero if any reachable file imports `node:*` or full `"cheerio"` (allowing `"cheerio/slim"`).
- [ ] Update `package.json`:
  - Add npm `keywords` (`["search", "cli", "aggregator", "typescript", "multi-platform", "edge", "hackernews", "reddit", "github", "arxiv", "bluesky", "youtube"]`).
  - Add `"check:edge": "node scripts/check-edge.mjs"`.
  - Add `"prepublishOnly": "pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm check:edge"`.
- [ ] Create `.github/workflows/ci.yml`:
  - Triggers on `push` (`main`) and `pull_request`.
  - Matrix across Node `20` and `22` on `ubuntu-latest`.
  - Uses `actions/checkout@v4`, `pnpm/action-setup@v4`, `actions/setup-node@v4` with `cache: pnpm`.
  - Runs `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm check:edge`, and offline CLI smoke checks (`node dist/bin.js --help`, `sources`, `doctor`, `setup < /dev/null`).
- [ ] Create `.github/workflows/release.yml`:
  - Triggers on `push` tags matching `v*.*.*`.
  - Uses npm Trusted Publishing (`permissions: { id-token: write, contents: read }`).
  - Verifies tag `v<version>` matches `package.json` `version` before building/testing/publishing.
  - Runs `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm check:edge`, and `npm publish --provenance --access public`.
- [ ] Verify `node scripts/check-edge.mjs`, `vitest run`, `tsc --noEmit`, `biome check .`, and commit: `ci(m3): add Edge bundle check script and GitHub Actions CI/release workflows`.

---

### Task 3: Polish `README.md` with real output examples & external plugin guide

**Files:**
- Modify: `README.md`

- [ ] Refine `README.md` so a new user understands panseek in 30 seconds:
  - Concise value proposition + real terminal example (`npx panseek "NVIDIA/garak" --sources github,news_rss,hackernews --format md --limit 5` + sample honest status footer).
  - Clean `CLI commands`, `Output formats` (`table`, `md`, `json`, `ndjson`), `Sources` (Tier 0 / 1 / 2 table), `Library API` (`panseek` + `panseek/core`), `Writing a plugin` (minimal `.mjs` adapter + `config.json` snippet), `Configuration`, `Development`, and `Contributing` (linking to `CONTRIBUTING.md`) sections.
- [ ] Verify `biome check .` and commit: `docs(m3): polish README with output examples, plugin guide, and contributing link`.

---

### Task 4: Final M3 Release Readiness Verification & Plan Commit

**Files:**
- Commit: `docs/superpowers/plans/2026-12-22-m3-public-release.md` (and `AGENTS.md` if `check:edge` should be noted under Commands)

- [ ] Update `AGENTS.md` `Commands` section with `pnpm check:edge` and repo layout note for `CONTRIBUTING.md` / `CHANGELOG.md` / `scripts/check-edge.mjs` / `.github/workflows/`.
- [ ] Run full verification:
  - `./node_modules/.bin/biome format --write .`
  - `./node_modules/.bin/vitest run`
  - `./node_modules/.bin/tsc --noEmit`
  - `./node_modules/.bin/biome check .`
  - `./node_modules/.bin/tsup`
  - `node scripts/check-edge.mjs`
  - `npm pack --dry-run` (verify tarball contains `dist/bin.js`, `dist/index.js`, `dist/index.d.ts`, `dist/core/index.js`, `dist/core/index.d.ts`, `package.json`, `README.md`, `LICENSE` and NO tests/fixtures/secrets/docs)
  - Offline CLI smoke checks (`--help`, `--version`, `sources`, `doctor`, `setup < /dev/null`).
- [ ] Commit final M3 docs & plan: `chore(m3): finalize release readiness docs and M3 plan`.
