import { describe, expect, it } from "vitest";
import { polymarketAdapter } from "../../src/adapters/polymarket/index.js";
import type { SearchContext } from "../../src/core/types.js";

const ctx = (fetchImpl: typeof fetch, overrides: Partial<SearchContext> = {}): SearchContext => ({
  query: "ai agents",
  since: "2026-11-21",
  until: "2026-12-21",
  today: "2026-12-21",
  limit: 5,
  depth: "default",
  signal: new AbortController().signal,
  config: {},
  fetch: fetchImpl,
  log: () => {},
  webSearch: async () => ({ items: [], state: "no-results" }),
  ...overrides,
});

const sampleEvents = [
  {
    id: 42,
    slug: "will-ai-agents-ship-2026",
    title: "Will AI agents ship in 2026?",
    updatedAt: "2026-12-15T10:00:00Z",
    createdAt: "2026-11-01T00:00:00Z",
    volume: 120000,
    liquidity: 45000,
    markets: [
      {
        outcomes: '["Yes","No"]',
        outcomePrices: '["0.62","0.38"]',
      },
    ],
  },
  {
    id: "99",
    slug: "array-encoded-market",
    title: "Array encoded market",
    createdAt: "2026-12-10T08:00:00Z",
    volume: 1500000,
    liquidity: 300000,
    markets: [
      {
        outcomes: ["Alpha", "Beta"],
        outcomePrices: ["0.75", "0.25"],
      },
    ],
  },
];

describe("polymarketAdapter", () => {
  it("exposes expected adapter metadata", () => {
    expect(polymarketAdapter.name).toBe("polymarket");
    expect(polymarketAdapter.displayName).toBe("Polymarket");
    expect(polymarketAdapter.aliases).toEqual(["pm"]);
    expect(polymarketAdapter.tier).toBe(0);
    expect(polymarketAdapter.runtime).toBe("any");
    expect(polymarketAdapter.requirements).toEqual({});
  });

  it("queries Gamma public-search, parses JSON-string and array outcomes, formats odds & volume, and URL-encodes once", async () => {
    const urls: string[] = [];
    const res = await polymarketAdapter.search(
      ctx(
        (async (input: string | URL | Request) => {
          urls.push(String(input));
          return new Response(JSON.stringify({ events: sampleEvents }));
        }) as typeof fetch,
        { query: "AI & agents %20 test", limit: 2 },
      ),
    );

    expect(urls).toHaveLength(1);
    const parsedUrl = new URL(urls[0] ?? "");
    expect(parsedUrl.origin + parsedUrl.pathname).toBe("https://gamma-api.polymarket.com/public-search");
    expect(parsedUrl.searchParams.get("q")).toBe("AI & agents %20 test");
    expect(parsedUrl.searchParams.get("limit_per_type")).toBe("2");

    expect(res.status.state).toBe("ok");
    expect(res.status.itemCount).toBe(2);
    expect(res.items).toHaveLength(2);

    expect(res.items[0]).toMatchObject({
      source: "polymarket",
      id: "42",
      url: "https://polymarket.com/event/will-ai-agents-ship-2026",
      title: "Will AI agents ship in 2026?",
      publishedAt: "2026-12-15T10:00:00Z",
      engagement: {
        score: 120000,
        raw: { volume: 120000, liquidity: 45000 },
      },
    });
    expect(res.items[0]?.snippet).toContain("Yes: 62%, No: 38%");
    expect(res.items[0]?.snippet).toContain("$120k");
    expect(res.items[0]?.metadata?.outcomes).toEqual([
      { outcome: "Yes", price: 0.62 },
      { outcome: "No", price: 0.38 },
    ]);

    expect(res.items[1]).toMatchObject({
      source: "polymarket",
      id: "99",
      url: "https://polymarket.com/event/array-encoded-market",
      publishedAt: "2026-12-10T08:00:00Z",
      engagement: {
        score: 1500000,
        raw: { volume: 1500000, liquidity: 300000 },
      },
    });
    expect(res.items[1]?.snippet).toContain("Alpha: 75%, Beta: 25%");
    expect(res.items[1]?.snippet).toContain("$1.5M");
    expect(res.items[1]?.metadata?.outcomes).toEqual([
      { outcome: "Alpha", price: 0.75 },
      { outcome: "Beta", price: 0.25 },
    ]);
  });

  it("slices results to ctx.limit and truncates long snippets to <= 500 chars", async () => {
    const events = [
      {
        id: 1,
        slug: "first",
        title: "First",
        updatedAt: "2026-12-12T00:00:00Z",
        volume: 500,
        markets: [
          {
            outcomes: Array.from({ length: 60 }, (_, i) => `Very Long Outcome Label Number ${i}`),
            outcomePrices: Array.from({ length: 60 }, () => "0.02"),
          },
        ],
      },
      {
        id: 2,
        slug: "second",
        title: "Second",
        updatedAt: "2026-12-12T00:00:00Z",
      },
    ];

    const res = await polymarketAdapter.search(
      ctx((async () => new Response(JSON.stringify({ events }))) as typeof fetch, { limit: 1 }),
    );
    expect(res.items).toHaveLength(1);
    expect((res.items[0]?.snippet ?? "").length).toBeLessThanOrEqual(500);
    expect(res.items[0]?.engagement?.score).toBe(500);
  });

  it("returns no-results when all events are out of window", async () => {
    const oldEvents = [
      {
        id: 1,
        slug: "old-event",
        title: "Old event",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    const res = await polymarketAdapter.search(
      ctx((async () => new Response(JSON.stringify({ events: oldEvents }))) as typeof fetch),
    );
    expect(res.status.state).toBe("no-results");
    expect(res.items).toEqual([]);
  });

  it("returns schema-drift on missing/non-array events or invalid JSON", async () => {
    expect(
      (await polymarketAdapter.search(ctx((async () => new Response(JSON.stringify({}))) as typeof fetch)))
        .status.state,
    ).toBe("schema-drift");
    expect(
      (
        await polymarketAdapter.search(
          ctx((async () => new Response(JSON.stringify({ events: "nope" }))) as typeof fetch),
        )
      ).status.state,
    ).toBe("schema-drift");
    expect(
      (await polymarketAdapter.search(ctx((async () => new Response("not-json")) as typeof fetch))).status
        .state,
    ).toBe("schema-drift");
  });

  it("returns rate-limited on HTTP 429, unreachable on network failure, and timeout on abort", async () => {
    const rateLimited = await polymarketAdapter.search(
      ctx((async () => new Response("", { status: 429 })) as typeof fetch),
    );
    expect(rateLimited.status.state).toBe("rate-limited");

    const unreachable = await polymarketAdapter.search(
      ctx((async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch),
    );
    expect(unreachable.status.state).toBe("unreachable");

    const controller = new AbortController();
    const timeout = await polymarketAdapter.search(
      ctx(
        (async () => {
          controller.abort();
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }) as typeof fetch,
        { signal: controller.signal },
      ),
    );
    expect(timeout.status.state).toBe("timeout");
  });
});
