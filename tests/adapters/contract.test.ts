import { describe, expect, it } from "vitest";
import { builtInAdapters } from "../../src/adapters/index.js";
import { createRegistry } from "../../src/core/registry.js";
import type { SearchContext } from "../../src/core/types.js";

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
];

function makeBaseContext(): Omit<SearchContext, "fetch" | "webSearch" | "exec"> {
  return {
    query: "typescript",
    since: "2026-11-22",
    until: "2026-12-22",
    today: "2026-12-22",
    limit: 5,
    depth: "quick",
    signal: new AbortController().signal,
    config: {},
    log: () => {},
  };
}

describe("built-in adapter contract", () => {
  it("registers exactly the 10 M1 Tier-0 adapters", () => {
    expect(builtInAdapters.map((adapter) => adapter.name)).toEqual(EXPECTED_ADAPTERS);
    expect(builtInAdapters).toHaveLength(10);
  });

  it("registers without duplicate names or alias collisions", () => {
    expect(() => createRegistry(builtInAdapters)).not.toThrow();
    const registry = createRegistry(builtInAdapters);
    expect(registry.list()).toHaveLength(10);
  });

  for (const adapter of builtInAdapters) {
    describe(adapter.name, () => {
      it("exposes valid M1 metadata", () => {
        expect(typeof adapter.name).toBe("string");
        expect(adapter.name.trim().length).toBeGreaterThan(0);
        expect(typeof adapter.displayName).toBe("string");
        expect(adapter.displayName.trim().length).toBeGreaterThan(0);
        expect(typeof adapter.description).toBe("string");
        expect(adapter.description.trim().length).toBeGreaterThan(0);
        expect(adapter.tier).toBe(0);
        expect(["any", "node"]).toContain(adapter.runtime);
      });

      it("handles failing transport without throwing", async () => {
        const failingCtx: SearchContext = {
          ...makeBaseContext(),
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
        expect(result.status.state).not.toBe("ok");
        expect(result.status.state).not.toBe("no-results");
      });

      it("handles malformed responses without throwing", async () => {
        const malformedCtx: SearchContext = {
          ...makeBaseContext(),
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
      });
    });
  }
});
