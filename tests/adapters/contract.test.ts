import { describe, expect, it } from "vitest";
import { builtInAdapters } from "../../src/adapters/index.js";
import { createRegistry } from "../../src/core/registry.js";
import { runSearch } from "../../src/core/runner.js";
import type { Adapter, SearchContext } from "../../src/core/types.js";

const EXPECTED_ADAPTERS = [
  "web",
  "hackernews",
  "reddit",
  "github",
  "arxiv",
  "polymarket",
  "news_rss",
  "devto",
  "youtube",
  "podcasts",
  "bluesky",
  "x",
  "tiktok",
  "xiaohongshu",
  "stocktwits",
  "v2ex",
  "juejin",
  "bilibili",
  "threads",
  "instagram",
];

const EXPECTED_TIERS: Record<string, Adapter["tier"]> = {
  web: 0,
  hackernews: 0,
  reddit: 0,
  github: 0,
  arxiv: 0,
  polymarket: 0,
  news_rss: 0,
  devto: 0,
  youtube: 0,
  podcasts: 0,
  bluesky: 1,
  x: 2,
  tiktok: 2,
  xiaohongshu: 2,
  stocktwits: 0,
  v2ex: 0,
  juejin: 0,
  bilibili: 0,
  threads: 2,
  instagram: 2,
};

const QUERY_BY_ADAPTER: Record<string, string> = {
  stocktwits: "$AAPL stock",
};

const TIER_1_2_ADAPTERS = ["bluesky", "x", "tiktok", "xiaohongshu", "threads", "instagram"];

const DUMMY_CONFIG_BY_ADAPTER: Record<string, Record<string, string | undefined>> = {
  bluesky: {
    BSKY_HANDLE: "alice.bsky.social",
    BSKY_APP_PASSWORD: "xxxx-xxxx-xxxx-xxxx",
  },
  x: {
    X_BEARER_TOKEN: "dummy-bearer-token",
  },
  tiktok: {
    SCRAPECREATORS_API_KEY: "dummy-scrapecreators-key",
  },
  xiaohongshu: {},
  threads: {
    SCRAPECREATORS_API_KEY: "dummy-scrapecreators-key",
  },
  instagram: {
    SCRAPECREATORS_API_KEY: "dummy-scrapecreators-key",
  },
};

function makeBaseContext(adapterName: string): Omit<SearchContext, "fetch" | "webSearch" | "exec"> {
  return {
    query: QUERY_BY_ADAPTER[adapterName] ?? "typescript",
    since: "2026-11-22",
    until: "2026-12-22",
    today: "2026-12-22",
    limit: 5,
    depth: "quick",
    signal: new AbortController().signal,
    config: DUMMY_CONFIG_BY_ADAPTER[adapterName] ?? {},
    log: () => {},
  };
}

describe("built-in adapter contract", () => {
  it("registers all 20 built-in v1 adapters (14 Tier 0, 1 Tier 1, 5 Tier 2)", () => {
    expect(builtInAdapters.map((adapter) => adapter.name)).toEqual(EXPECTED_ADAPTERS);
    expect(builtInAdapters).toHaveLength(20);
    expect(builtInAdapters.filter((adapter) => adapter.tier === 0)).toHaveLength(14);
    expect(builtInAdapters.filter((adapter) => adapter.tier === 1).map((a) => a.name)).toEqual(["bluesky"]);
    expect(builtInAdapters.filter((adapter) => adapter.tier === 2).map((a) => a.name)).toEqual([
      "x",
      "tiktok",
      "xiaohongshu",
      "threads",
      "instagram",
    ]);
  });

  it("registers without duplicate names or alias collisions", () => {
    expect(() => createRegistry(builtInAdapters)).not.toThrow();
    const registry = createRegistry(builtInAdapters);
    expect(registry.list()).toHaveLength(20);
  });

  it("reports skipped-unconfigured (never no-results) for every Tier 1/2 adapter when unconfigured", async () => {
    const registry = createRegistry(builtInAdapters);
    const report = await runSearch(
      registry,
      {
        query: "typescript",
        window: { since: "2026-11-22", until: "2026-12-22" },
        sources: TIER_1_2_ADAPTERS,
        limit: 5,
        depth: "quick",
      },
      {
        config: {},
        fetch: async () => {
          throw new Error("should not fetch when unconfigured");
        },
        webSearch: async () => {
          throw new Error("should not webSearch when unconfigured");
        },
        log: () => {},
        version: "0.0.0-test",
        hasBinary: () => false,
        hasService: async () => false,
      },
    );

    for (const name of TIER_1_2_ADAPTERS) {
      expect(report.sources[name]?.state).toBe("skipped-unconfigured");
      expect(report.sources[name]?.attempted).toBe(false);
    }
  });

  for (const adapter of builtInAdapters) {
    describe(adapter.name, () => {
      it("exposes valid metadata", () => {
        expect(typeof adapter.name).toBe("string");
        expect(adapter.name.trim().length).toBeGreaterThan(0);
        expect(typeof adapter.displayName).toBe("string");
        expect(adapter.displayName.trim().length).toBeGreaterThan(0);
        expect(typeof adapter.description).toBe("string");
        expect(adapter.description.trim().length).toBeGreaterThan(0);
        expect(adapter.tier).toBe(EXPECTED_TIERS[adapter.name]);
        expect(typeof adapter.requirements).toBe("object");
        expect(adapter.requirements).not.toBeNull();
        expect(["any", "node"]).toContain(adapter.runtime);
      });

      it("handles failing transport without throwing", async () => {
        const failingCtx: SearchContext = {
          ...makeBaseContext(adapter.name),
          fetch: async () => {
            throw new TypeError("offline");
          },
          webSearch: async () => ({
            items: [],
            state: "unreachable",
            detail: "offline",
          }),
          exec: async () => {
            throw new Error("spawn ENOENT");
          },
        };

        const result = await adapter.search(failingCtx);

        expect(result.items).toEqual([]);
        expect(result.status.source).toBe(adapter.name);
        expect(result.status.attempted).toBe(true);
        expect(result.status.state).not.toBe("skipped-unconfigured");
        expect(result.status.state).not.toBe("ok");
        expect(result.status.state).not.toBe("no-results");
      });

      it("handles malformed responses without throwing", async () => {
        const malformedCtx: SearchContext = {
          ...makeBaseContext(adapter.name),
          fetch: async () => new Response("not-json-or-xml", { status: 200 }),
          webSearch: async () => ({
            items: [],
            state: "no-results",
          }),
          exec: async () => ({
            stdout: "not-json\n",
            stderr: "",
            code: 0,
          }),
        };

        const result = await adapter.search(malformedCtx);

        expect(Array.isArray(result.items)).toBe(true);
        expect(result.status.source).toBe(adapter.name);
        expect(result.status.attempted).toBe(true);
        expect(result.status.state).not.toBe("skipped-unconfigured");
      });
    });
  }
});
