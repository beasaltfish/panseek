import { describe, expect, it } from "vitest";
import { threadsAdapter } from "../../src/adapters/threads/index.js";
import { DEFAULT_MAX_BODY_BYTES } from "../../src/core/http.js";
import type { SearchContext } from "../../src/core/types.js";

const ctx = (fetchImpl: typeof fetch, overrides?: Partial<SearchContext>): SearchContext => ({
  query: "AI OR agents review",
  since: "2026-12-01",
  until: "2026-12-22",
  today: "2026-12-22",
  limit: 20,
  depth: "default",
  signal: new AbortController().signal,
  config: { SCRAPECREATORS_API_KEY: "dummy-sc-key" },
  fetch: fetchImpl,
  log: () => {},
  webSearch: async () => ({ items: [], state: "no-results" }),
  ...overrides,
});

const jsonResponse = (value: unknown) =>
  new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

const SC_ITEMS = {
  items: [
    {
      id: "sc-1",
      code: "CODE1",
      text: "AI agents are changing work",
      user: { username: "alice", full_name: "Alice" },
      url: "https://www.threads.com/@alice/post/CODE1",
      taken_at: "2026-12-20T12:00:00Z",
      like_count: 10,
      reply_count: 2,
      repost_count: 1,
      quote_count: 0,
    },
    {
      id: "sc-2",
      code: "CODE2",
      text: "Old post",
      user: { username: "old" },
      url: "https://www.threads.com/@old/post/CODE2",
      taken_at: "2026-11-01T12:00:00Z",
      like_count: 100,
    },
  ],
};

const API_RESPONSE = {
  data: [
    {
      id: "api-1",
      shortcode: "CODE3",
      text: "API post",
      media_type: "TEXT_POST",
      permalink: "https://www.threads.com/@bob/post/CODE3",
      timestamp: "2026-12-21T12:00:00+0000",
      username: "bob",
      is_quote_post: false,
      is_reply: false,
    },
  ],
};

describe("threadsAdapter", () => {
  it("exposes expected metadata", () => {
    expect(threadsAdapter.name).toBe("threads");
    expect(threadsAdapter.displayName).toBe("Threads");
    expect(threadsAdapter.aliases).toEqual(["th"]);
    expect(threadsAdapter.tier).toBe(2);
    expect(threadsAdapter.runtime).toBe("any");
    expect(threadsAdapter.requirements).toEqual({
      anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { env: ["THREADS_ACCESS_TOKEN"] }],
    });
  });

  it("returns skipped-unconfigured when neither credential is set", async () => {
    let calls = 0;
    const res = await threadsAdapter.search(
      ctx(
        (async () => {
          calls += 1;
          return jsonResponse({ items: [] });
        }) as typeof fetch,
        { config: {} },
      ),
    );
    expect(calls).toBe(0);
    expect(res.status).toMatchObject({ state: "skipped-unconfigured", attempted: false });
  });

  it("uses ScrapeCreators, cleans queries, maps posts, filters window, and sorts by likes", async () => {
    const urls: string[] = [];
    const res = await threadsAdapter.search(
      ctx((async (input: string | URL, init?: RequestInit) => {
        const u = String(input);
        urls.push(u);
        expect(new Headers(init?.headers).get("x-api-key")).toBe("dummy-sc-key");
        return jsonResponse(SC_ITEMS);
      }) as typeof fetch),
    );
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0] ?? "");
    expect(url.origin + url.pathname).toBe("https://api.scrapecreators.com/v1/threads/search");
    expect(url.searchParams.get("query")).toBe("AI agents");
    expect(res.status).toMatchObject({ source: "threads", state: "ok", itemCount: 1 });
    expect(res.items[0]).toMatchObject({
      source: "threads",
      id: "sc-1",
      url: "https://www.threads.com/@alice/post/CODE1",
      title: "AI agents are changing work",
      snippet: "AI agents are changing work",
      author: { handle: "alice", displayName: "Alice" },
      publishedAt: "2026-12-20T12:00:00.000Z",
      engagement: { likes: 10, comments: 2, reposts: 1, raw: { quotes: 0 } },
      metadata: { shortcode: "CODE1" },
    });
  });

  it("tries shorter query prefixes when ScrapeCreators returns no items", async () => {
    const queries: string[] = [];
    const res = await threadsAdapter.search(
      ctx(
        (async (input: string | URL) => {
          const q = new URL(String(input)).searchParams.get("query") ?? "";
          queries.push(q);
          if (queries.length === 1) {
            return jsonResponse({ items: [] });
          }
          return jsonResponse({ items: [SC_ITEMS.items[0]] });
        }) as typeof fetch,
        { query: "AI agent framework" },
      ),
    );
    expect(queries).toEqual(["AI agent framework", "AI agent"]);
    expect(res.status.state).toBe("ok");
  });

  it("falls back to the official Graph API with Bearer auth and no invented engagement counts", async () => {
    const urls: string[] = [];
    const res = await threadsAdapter.search(
      ctx(
        (async (input: string | URL, init?: RequestInit) => {
          const u = String(input);
          urls.push(u);
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer dummy-threads-token");
          return jsonResponse(API_RESPONSE);
        }) as typeof fetch,
        { config: { THREADS_ACCESS_TOKEN: "dummy-threads-token" }, depth: "quick" },
      ),
    );
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0] ?? "");
    expect(url.origin + url.pathname).toBe("https://graph.threads.net/v1.0/keyword_search");
    expect(url.searchParams.get("q")).toBe("AI agents");
    expect(url.searchParams.get("search_type")).toBe("RECENT");
    expect(url.searchParams.get("fields")).toContain("shortcode");
    expect(url.searchParams.get("since")).toBe(String(Date.parse("2026-12-01T00:00:00Z") / 1000));
    expect(url.searchParams.get("until")).toBe(
      String(Math.min(Date.parse("2026-12-22T00:00:00Z") / 1000 + 86_400, Math.floor(Date.now() / 1000))),
    );
    expect(res.status).toMatchObject({ state: "ok", itemCount: 1 });
    expect(res.items[0]).toMatchObject({
      id: "api-1",
      url: "https://www.threads.com/@bob/post/CODE3",
      title: "API post",
      author: { handle: "bob" },
      metadata: { shortcode: "CODE3", mediaType: "TEXT_POST", isQuotePost: false, isReply: false },
    });
    expect(res.items[0]?.engagement).toBeUndefined();
  });

  it("merges duplicate posts across both paths, preferring counts, and reports partial when one path fails", async () => {
    const duplicateSc = {
      items: [{ ...SC_ITEMS.items[0], code: "CODE3", url: "https://www.threads.com/@bob/post/CODE3" }],
    };
    const merged = await threadsAdapter.search(
      ctx(
        (async (input: string | URL) => {
          if (String(input).includes("scrapecreators.com")) {
            return jsonResponse(duplicateSc);
          }
          return jsonResponse(API_RESPONSE);
        }) as typeof fetch,
        {
          config: { SCRAPECREATORS_API_KEY: "dummy-sc-key", THREADS_ACCESS_TOKEN: "dummy-threads-token" },
          depth: "quick",
        },
      ),
    );
    expect(merged.status.state).toBe("ok");
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0]?.engagement?.likes).toBe(10);

    const partial = await threadsAdapter.search(
      ctx(
        (async (input: string | URL) => {
          if (String(input).includes("scrapecreators.com")) {
            return jsonResponse({ items: [] });
          }
          return jsonResponse(API_RESPONSE);
        }) as typeof fetch,
        {
          config: { SCRAPECREATORS_API_KEY: "dummy-sc-key", THREADS_ACCESS_TOKEN: "dummy-threads-token" },
          depth: "quick",
        },
      ),
    );
    expect(partial.status.state).toBe("ok");
    expect(partial.items).toHaveLength(1);

    const oneFailed = await threadsAdapter.search(
      ctx(
        (async (input: string | URL) => {
          if (String(input).includes("scrapecreators.com")) {
            return new Response("{}", { status: 429, headers: { "Retry-After": "0" } });
          }
          return jsonResponse(API_RESPONSE);
        }) as typeof fetch,
        {
          config: { SCRAPECREATORS_API_KEY: "dummy-sc-key", THREADS_ACCESS_TOKEN: "dummy-threads-token" },
          depth: "quick",
        },
      ),
    );
    expect(oneFailed.status.state).toBe("partial");
    expect(oneFailed.status.detail?.toLowerCase()).toContain("429");
    expect(oneFailed.items).toHaveLength(1);
  });

  it("maps failure statuses honestly", async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [async () => new Response("{}", { status: 429, headers: { "Retry-After": "0" } }), "rate-limited"],
      [async () => new Response("{}", { status: 401 }), "auth-failed"],
      [async () => new Response("bad", { status: 500 }), "error"],
      [async () => jsonResponse({ nope: [] }), "schema-drift"],
      [async () => new Response("not json", { status: 200 }), "schema-drift"],
      [
        async () =>
          ({
            ok: true,
            status: 200,
            headers: new Headers({ "Content-Length": String(DEFAULT_MAX_BODY_BYTES + 1) }),
            text: async () => "",
          }) as unknown as Response,
        "error",
      ],
    ];

    for (const [handler, expected] of cases) {
      const res = await threadsAdapter.search(ctx(handler as unknown as typeof fetch, { depth: "quick" }));
      expect(res.status.state).toBe(expected);
    }

    const unreachable = await threadsAdapter.search(
      ctx(
        (async () => {
          throw new TypeError("offline");
        }) as typeof fetch,
        { depth: "quick" },
      ),
    );
    expect(unreachable.status.state).toBe("unreachable");

    const controller = new AbortController();
    controller.abort(new Error("timed out"));
    const timeout = await threadsAdapter.search(
      ctx(
        (async () => {
          throw new DOMException("Aborted", "AbortError");
        }) as typeof fetch,
        { signal: controller.signal, depth: "quick" },
      ),
    );
    expect(timeout.status.state).toBe("timeout");
  });
});
