import { describe, expect, it } from "vitest";
import { isFinancialTopic, stockTwitsAdapter } from "../../src/adapters/stocktwits/index.js";
import { DEFAULT_MAX_BODY_BYTES } from "../../src/core/http.js";
import type { SearchContext } from "../../src/core/types.js";

const ctx = (fetchImpl: typeof fetch, overrides?: Partial<SearchContext>): SearchContext => ({
  query: "$AAPL stock",
  since: "2026-12-01",
  until: "2026-12-22",
  today: "2026-12-22",
  limit: 20,
  depth: "default",
  signal: new AbortController().signal,
  config: {},
  fetch: fetchImpl,
  log: () => {},
  webSearch: async () => ({ items: [], state: "no-results" }),
  ...overrides,
});

const message = (id: number, overrides: Record<string, unknown> = {}) => ({
  id,
  body: `AAPL message ${id}`,
  created_at: "2026-12-20T12:00:00Z",
  user: { username: "trader", followers: 1200 },
  likes: { total: 7 },
  reshares: { reshared_count: 2 },
  entities: { sentiment: { basic: "Bullish" } },
  ...overrides,
});

const jsonResponse = (value: unknown) =>
  new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

describe("stockTwitsAdapter", () => {
  it("exposes expected metadata and financial gate", () => {
    expect(stockTwitsAdapter.name).toBe("stocktwits");
    expect(stockTwitsAdapter.displayName).toBe("StockTwits");
    expect(stockTwitsAdapter.aliases).toEqual(["st"]);
    expect(stockTwitsAdapter.tier).toBe(0);
    expect(stockTwitsAdapter.runtime).toBe("any");
    expect(stockTwitsAdapter.requirements).toEqual({});
    expect(isFinancialTopic("$AAPL")).toBe(true);
    expect(isFinancialTopic("bitcoin price")).toBe(true);
    expect(isFinancialTopic("typescript")).toBe(false);
  });

  it("skips non-financial topics without fetching", async () => {
    let calls = 0;
    const res = await stockTwitsAdapter.search(
      ctx(
        (async () => {
          calls += 1;
          return jsonResponse({ messages: [] });
        }) as typeof fetch,
        { query: "typescript" },
      ),
    );
    expect(calls).toBe(0);
    expect(res.items).toEqual([]);
    expect(res.status).toMatchObject({
      source: "stocktwits",
      state: "no-results",
      attempted: false,
      detail: "skipped: non-financial topic",
    });
  });

  it("maps cashtag stream messages, filters window, dedupes, and aggregates sentiment", async () => {
    const urls: string[] = [];
    const res = await stockTwitsAdapter.search(
      ctx((async (input: string | URL) => {
        urls.push(String(input));
        return jsonResponse({
          symbol: { watchlist_count: 42 },
          messages: [
            message(1),
            message(1),
            message(2, {
              body: "First line\nsecond line",
              entities: { sentiment: { basic: "Bearish" } },
              likes: undefined,
              reshares: undefined,
              user: { username: "no_counts" },
            }),
            message(3, { created_at: "2026-11-01T12:00:00Z" }),
            message(4, { created_at: undefined }),
            message(5, { body: "Untagged", entities: undefined }),
          ],
          cursor: { more: false },
        });
      }) as typeof fetch),
    );

    expect(urls).toHaveLength(1);
    expect(new URL(urls[0] ?? "").pathname).toBe("/api/2/streams/symbol/AAPL.json");
    expect(res.status).toMatchObject({ source: "stocktwits", state: "ok", attempted: true, itemCount: 3 });
    expect(res.items).toHaveLength(3);

    expect(res.items[0]).toMatchObject({
      source: "stocktwits",
      id: "1",
      url: "https://stocktwits.com/trader/message/1",
      title: "AAPL message 1",
      snippet: "AAPL message 1",
      author: { handle: "trader" },
      publishedAt: "2026-12-20T12:00:00.000Z",
      engagement: { likes: 7, raw: { reshares: 2, followers: 1200 } },
      metadata: {
        symbol: "AAPL",
        sentiment: "Bullish",
        watchlist: 42,
        sentimentAggregate: {
          bullish: 1,
          bearish: 1,
          untagged: 1,
          pctBullish: 50,
          sample: 3,
        },
      },
    });
    expect(res.items[1]).toMatchObject({
      id: "2",
      title: "First line",
      snippet: "First line second line",
      author: { handle: "no_counts" },
    });
    expect(res.items[1]?.engagement).toBeUndefined();
    expect(res.items[2]?.metadata).toMatchObject({ sentiment: null });
  });

  it("resolves crypto aliases and company names, falling back to the second symbol on no-results", async () => {
    const urls: string[] = [];
    const crypto = await stockTwitsAdapter.search(
      ctx(
        (async (input: string | URL) => {
          urls.push(String(input));
          return jsonResponse({ messages: [message(10)], cursor: { more: false } });
        }) as typeof fetch,
        { query: "bitcoin price" },
      ),
    );
    expect(urls[0]).toContain("/streams/symbol/BTC.X.json");
    expect(crypto.items[0]?.metadata).toMatchObject({ symbol: "BTC.X" });

    const companyUrls: string[] = [];
    const company = await stockTwitsAdapter.search(
      ctx(
        (async (input: string | URL) => {
          const u = String(input);
          companyUrls.push(u);
          if (u.includes("/search/symbols.json")) {
            return jsonResponse({ results: [{ symbol: "AAA" }, { symbol: "BBB" }] });
          }
          if (u.includes("/streams/symbol/AAA.json")) {
            return jsonResponse({ messages: [], cursor: { more: false } });
          }
          return jsonResponse({ messages: [message(20)], cursor: { more: false } });
        }) as typeof fetch,
        { query: "Acme stock" },
      ),
    );
    expect(new URL(companyUrls[0] ?? "").searchParams.get("q")).toBe("Acme");
    expect(companyUrls.filter((u) => u.includes("/streams/"))).toHaveLength(2);
    expect(company.status.state).toBe("ok");
    expect(company.items[0]?.metadata).toMatchObject({ symbol: "BBB" });
  });

  it("paginates by cursor, stops on repeated cursors, and reports partial on later-page failure", async () => {
    const pages: string[] = [];
    const paginated = await stockTwitsAdapter.search(
      ctx((async (input: string | URL) => {
        const u = String(input);
        pages.push(u);
        if (u.includes("max=100")) {
          return jsonResponse({ messages: [message(2)], cursor: { more: false } });
        }
        return jsonResponse({ messages: [message(1)], cursor: { more: true, max: 100 } });
      }) as typeof fetch),
    );
    expect(pages).toHaveLength(2);
    expect(paginated.items.map((item) => item.id)).toEqual(["1", "2"]);

    const repeatedUrls: string[] = [];
    const repeated = await stockTwitsAdapter.search(
      ctx((async (input: string | URL) => {
        const u = String(input);
        repeatedUrls.push(u);
        return jsonResponse({ messages: [message(1)], cursor: { more: true, max: 100 } });
      }) as typeof fetch),
    );
    expect(repeatedUrls).toHaveLength(2);
    expect(repeated.status.state).toBe("ok");

    let failPage = 0;
    const partial = await stockTwitsAdapter.search(
      ctx((async () => {
        failPage += 1;
        if (failPage === 1) {
          return jsonResponse({ messages: [message(1)], cursor: { more: true, max: 200 } });
        }
        throw new TypeError("fetch failed");
      }) as typeof fetch),
    );
    expect(partial.status.state).toBe("partial");
    expect(partial.items).toHaveLength(1);
    expect(partial.status.itemCount).toBe(1);
  });

  it("maps failure statuses honestly", async () => {
    const cases: Array<[() => Promise<Response>, string, string?]> = [
      [async () => new Response("{}", { status: 429, headers: { "Retry-After": "0" } }), "rate-limited"],
      [async () => new Response("{}", { status: 401 }), "auth-failed"],
      [async () => new Response("bad", { status: 500 }), "error"],
      [async () => new Response("not json", { status: 200 }), "schema-drift"],
      [async () => jsonResponse({ nope: [] }), "schema-drift"],
      [
        async () =>
          ({
            ok: true,
            status: 200,
            headers: new Headers({ "Content-Length": String(DEFAULT_MAX_BODY_BYTES + 1) }),
            text: async () => "",
          }) as unknown as Response,
        "error",
        "response too large",
      ],
    ];

    for (const [handler, expected, detail] of cases) {
      const res = await stockTwitsAdapter.search(ctx(handler as unknown as typeof fetch));
      expect(res.status.state).toBe(expected);
      if (detail) {
        expect(res.status.detail).toContain(detail);
      }
    }

    const unreachable = await stockTwitsAdapter.search(
      ctx((async () => {
        throw new TypeError("offline");
      }) as typeof fetch),
    );
    expect(unreachable.status.state).toBe("unreachable");

    const controller = new AbortController();
    controller.abort(new Error("timed out"));
    const timeout = await stockTwitsAdapter.search(
      ctx(
        (async () => {
          throw new DOMException("Aborted", "AbortError");
        }) as typeof fetch,
        { signal: controller.signal },
      ),
    );
    expect(timeout.status.state).toBe("timeout");
  });
});
