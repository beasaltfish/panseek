import { describe, expect, it } from "vitest";
import { webAdapter } from "../../src/adapters/web/index.js";
import type { SearchContext } from "../../src/core/types.js";

const ctx = (over: Partial<SearchContext>, webSearch: SearchContext["webSearch"]): SearchContext => ({
  query: "q",
  since: "2026-11-21",
  until: "2026-12-21",
  today: "2026-12-21",
  limit: 5,
  depth: "default",
  signal: new AbortController().signal,
  config: {},
  fetch: (async () => new Response("")) as typeof fetch,
  log: () => {},
  webSearch,
  ...over,
});

describe("webAdapter", () => {
  it("maps results, drops out-of-window/bad dated items, and marks undated items when window includes today", async () => {
    const res = await webAdapter.search(
      ctx({}, async () => ({
        state: "ok",
        items: [
          { title: "in", url: "https://a.test/in", snippet: "", publishedAt: "2026-12-02T00:00:00Z" },
          { title: "out", url: "https://a.test/out", snippet: "", publishedAt: "2026-01-01T00:00:00Z" },
          { title: "bad", url: "https://a.test/bad", snippet: "", publishedAt: "not-a-date" },
          { title: "undated", url: "https://a.test/u", snippet: "" },
        ],
      })),
    );
    expect(res.status.state).toBe("ok");
    expect(res.items.map((i) => i.url)).toEqual(["https://a.test/in", "https://a.test/u"]);
    expect(res.items[1]?.metadata?.dateUnknown).toBe(true);
  });
  it("drops undated items when the window is historical or in the future", async () => {
    const hist = await webAdapter.search(
      ctx({ since: "2026-11-10", until: "2026-12-10", today: "2026-12-21" }, async () => ({
        state: "ok",
        items: [{ title: "u", url: "https://a.test/u", snippet: "" }],
      })),
    );
    expect(hist.status.state).toBe("no-results");
    expect(hist.items).toEqual([]);
    const future = await webAdapter.search(
      ctx({ since: "2027-01-01", until: "2027-01-31", today: "2026-12-21" }, async () => ({
        state: "ok",
        items: [{ title: "u", url: "https://a.test/u", snippet: "" }],
      })),
    );
    expect(future.status.state).toBe("no-results");
    expect(future.items).toEqual([]);
  });
  it("passes non-ok outcomes through", async () => {
    const res = await webAdapter.search(ctx({}, async () => ({ state: "rate-limited", items: [] })));
    expect(res.status.state).toBe("rate-limited");
  });
});
