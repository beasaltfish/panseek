import { describe, expect, it } from "vitest";
import { bilibiliAdapter } from "../../src/adapters/bilibili/index.js";
import { DEFAULT_MAX_BODY_BYTES } from "../../src/core/http.js";
import type { SearchContext } from "../../src/core/types.js";

const IN_WINDOW = Date.parse("2026-12-20T00:00:00Z") / 1000;
const OLD = Date.parse("2026-11-01T00:00:00Z") / 1000;

const ctx = (fetchImpl: typeof fetch, overrides?: Partial<SearchContext>): SearchContext => ({
  query: 'AI "video"',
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

const jsonResponse = (value: unknown) =>
  new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

const video = (overrides: Record<string, unknown> = {}) => ({
  bvid: "BV1abcDEF",
  aid: 12345,
  title: '<em class="keyword">AI</em> &amp; 视频',
  description: "视频简介",
  author: "UP主",
  mid: 88,
  pubdate: IN_WINDOW,
  like: 10,
  reply: 3,
  play: 100,
  favorite: 5,
  video_review: 7,
  duration: "03:20",
  tid: 17,
  ...overrides,
});

const searchResponse = (rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
  code: 0,
  data: { result: rows, has_more: false, numPages: 1, ...extra },
});

describe("bilibiliAdapter", () => {
  it("exposes expected metadata", () => {
    expect(bilibiliAdapter.name).toBe("bilibili");
    expect(bilibiliAdapter.displayName).toBe("Bilibili");
    expect(bilibiliAdapter.aliases).toEqual(["bili"]);
    expect(bilibiliAdapter.tier).toBe(0);
    expect(bilibiliAdapter.runtime).toBe("any");
    expect(bilibiliAdapter.requirements).toEqual({});
  });

  it("searches with epoch window bounds, cleans titles, maps fields, and blends relevance with engagement", async () => {
    const urls: string[] = [];
    const res = await bilibiliAdapter.search(
      ctx(
        (async (input: string | URL) => {
          urls.push(String(input));
          return jsonResponse(
            searchResponse([
              video(),
              video({
                bvid: "BV1highVIEWS",
                aid: 2,
                title: "Low likes but high views",
                like: 0,
                reply: 0,
                play: 1000000,
                favorite: 0,
              }),
              video({ bvid: "bad-id", aid: 3 }),
              video({ bvid: "BV1old", aid: 4, pubdate: OLD }),
              video({ bvid: "BV1nodate", aid: 5, pubdate: undefined }),
            ]),
          );
        }) as typeof fetch,
        { depth: "quick" },
      ),
    );

    expect(urls).toHaveLength(1);
    const searchUrl = new URL(urls[0] ?? "");
    expect(searchUrl.origin + searchUrl.pathname).toBe(
      "https://api.bilibili.com/x/web-interface/search/type",
    );
    expect(searchUrl.searchParams.get("keyword")).toBe("AI video");
    expect(searchUrl.searchParams.get("page_size")).toBe("20");
    expect(searchUrl.searchParams.get("search_type")).toBe("video");
    expect(searchUrl.searchParams.get("order")).toBe("totalrank");
    expect(searchUrl.searchParams.get("pubdate_begin")).toBe(
      String(Date.parse("2026-12-01T00:00:00Z") / 1000),
    );
    expect(searchUrl.searchParams.get("pubdate_end")).toBe(String(Date.parse("2026-12-22T23:59:59Z") / 1000));

    expect(res.status).toMatchObject({ source: "bilibili", state: "ok", attempted: true, itemCount: 2 });
    expect(res.items.map((item) => item.id)).toEqual(["BV1abcDEF", "BV1highVIEWS"]);
    expect(res.items[0]).toEqual({
      source: "bilibili",
      id: "BV1abcDEF",
      url: "https://www.bilibili.com/video/BV1abcDEF",
      title: "AI & 视频",
      snippet: "视频简介",
      author: { handle: "88", displayName: "UP主" },
      publishedAt: new Date(IN_WINDOW * 1000).toISOString(),
      engagement: { likes: 10, comments: 3, views: 100, raw: { favorites: 5, danmaku: 7 } },
      metadata: { bvid: "BV1abcDEF", aid: "12345", duration: "03:20", tid: "17", authorId: "88" },
    });
  });

  it("blends relevance rank with engagement so nearby items boost but far-down viral items do not jump to #1", async () => {
    const rows = [
      video({ bvid: "BV1rel1", aid: 1, like: 0, reply: 0, play: 0, favorite: 0 }),
      video({ bvid: "BV1rel2", aid: 2, like: 100, reply: 20, play: 10000, favorite: 50 }),
      video({ bvid: "BV1rel3", aid: 3, like: 10, reply: 2, play: 100, favorite: 5 }),
      ...Array.from({ length: 26 }, (_, i) =>
        video({ bvid: `BV1mid${i + 4}`, aid: i + 4, like: 1, reply: 0, play: 10, favorite: 0 }),
      ),
      video({ bvid: "BV1rel30", aid: 30, like: 5000, reply: 500, play: 1000000, favorite: 1000 }),
    ];
    const res = await bilibiliAdapter.search(
      ctx((async () => jsonResponse(searchResponse(rows))) as typeof fetch, { depth: "quick", limit: 35 }),
    );
    const ids = res.items.map((item) => item.id);
    expect(ids.indexOf("BV1rel2")).toBeLessThan(ids.indexOf("BV1rel1"));
    expect(ids.indexOf("BV1rel1")).toBeLessThan(ids.indexOf("BV1rel30"));
  });

  it("paginates, stops at numPages, and reports partial on later-page failure", async () => {
    let searchCalls = 0;
    const partial = await bilibiliAdapter.search(
      ctx(
        (async (input: string | URL) => {
          const u = String(input);
          if (u.includes("/x/v2/reply/main")) {
            return jsonResponse({ code: 0, data: { replies: [] } });
          }
          searchCalls += 1;
          if (searchCalls === 1) {
            return jsonResponse(
              searchResponse([video({ bvid: "BV1page1", aid: 1 })], { has_more: true, numPages: 2 }),
            );
          }
          return jsonResponse({ code: -412, message: "risk control" });
        }) as typeof fetch,
        { depth: "default" },
      ),
    );
    expect(searchCalls).toBe(2);
    expect(partial.status.state).toBe("partial");
    expect(partial.status.detail).toContain("-412");
    expect(partial.items).toHaveLength(1);

    let stoppedCalls = 0;
    const stopped = await bilibiliAdapter.search(
      ctx(
        (async (input: string | URL) => {
          if (String(input).includes("/x/v2/reply/main")) {
            return jsonResponse({ code: 0, data: { replies: [] } });
          }
          stoppedCalls += 1;
          return jsonResponse(
            searchResponse([video({ bvid: "BV1one", aid: 1 })], { has_more: false, numPages: 1 }),
          );
        }) as typeof fetch,
        { depth: "deep" },
      ),
    );
    expect(stoppedCalls).toBe(1);
    expect(stopped.status.state).toBe("ok");
  });

  it("enriches top videos with like-sorted comments excluding the uploader, but not in quick depth", async () => {
    const replyUrls: string[] = [];
    const res = await bilibiliAdapter.search(
      ctx((async (input: string | URL) => {
        const u = String(input);
        if (u.includes("/x/v2/reply/main")) {
          replyUrls.push(u);
          return jsonResponse({
            code: 0,
            data: {
              replies: [
                { member: { mid: 88, uname: "UP主" }, content: { message: "Own comment" }, like: 100 },
                { member: { mid: 7, uname: "carol" }, content: { message: "Top comment" }, like: 9 },
                { member: { mid: 8, uname: "dave" }, content: { message: "Second comment" }, like: 2 },
              ],
            },
          });
        }
        return jsonResponse(searchResponse([video()]));
      }) as typeof fetch),
    );

    expect(replyUrls).toHaveLength(1);
    const replyUrl = new URL(replyUrls[0] ?? "");
    expect(replyUrl.searchParams.get("type")).toBe("1");
    expect(replyUrl.searchParams.get("oid")).toBe("12345");
    expect(res.items[0]?.metadata?.topComments).toEqual(["Top comment", "Second comment"]);

    const quickUrls: string[] = [];
    await bilibiliAdapter.search(
      ctx(
        (async (input: string | URL) => {
          const u = String(input);
          quickUrls.push(u);
          return jsonResponse(searchResponse([video()]));
        }) as typeof fetch,
        { depth: "quick" },
      ),
    );
    expect(quickUrls.some((u) => u.includes("/x/v2/reply/main"))).toBe(false);
  });

  it("returns no-results for an empty query without fetching", async () => {
    let calls = 0;
    const res = await bilibiliAdapter.search(
      ctx(
        (async () => {
          calls += 1;
          return jsonResponse(searchResponse([]));
        }) as typeof fetch,
        { query: ' "" ' },
      ),
    );
    expect(calls).toBe(0);
    expect(res.status).toMatchObject({ state: "no-results", attempted: true, itemCount: 0 });
  });

  it("maps failure statuses honestly", async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [async () => new Response("{}", { status: 429, headers: { "Retry-After": "0" } }), "rate-limited"],
      [async () => new Response("{}", { status: 403 }), "auth-failed"],
      [async () => jsonResponse({ code: -412, message: "risk control" }), "rate-limited"],
      [async () => jsonResponse({ code: 1, message: "bad" }), "error"],
      [async () => jsonResponse({ code: 0, data: { result: "not-array" } }), "schema-drift"],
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
      const res = await bilibiliAdapter.search(ctx(handler as unknown as typeof fetch, { depth: "quick" }));
      expect(res.status.state).toBe(expected);
    }

    const unreachable = await bilibiliAdapter.search(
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
    const timeout = await bilibiliAdapter.search(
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
