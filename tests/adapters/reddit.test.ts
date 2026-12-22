import { describe, expect, it, vi } from "vitest";
import { redditAdapter } from "../../src/adapters/reddit/index.js";
import type { SearchContext, WebResult, WebSearchOutcome } from "../../src/core/types.js";

function makeCtx(overrides: Partial<SearchContext> = {}): SearchContext {
  return {
    query: "typescript runtime",
    since: "2026-11-21",
    until: "2026-12-21",
    today: "2026-12-21",
    limit: 5,
    depth: "default",
    signal: new AbortController().signal,
    config: {},
    fetch: (async () => new Response(JSON.stringify({ data: [] }))) as typeof fetch,
    log: () => {},
    webSearch: async () => ({ items: [], state: "no-results" }),
    ...overrides,
  };
}

function webRow(overrides: Partial<WebResult>): WebResult {
  return {
    title: "Default title",
    url: "https://www.reddit.com/r/typescript/comments/abc123/some_thread/",
    snippet: "Discovered snippet",
    ...overrides,
  };
}

const DEC_10_EPOCH = Math.floor(Date.parse("2026-12-10T12:00:00.000Z") / 1000);
const OLD_EPOCH = Math.floor(Date.parse("2026-01-05T00:00:00.000Z") / 1000);

describe("redditAdapter", () => {
  it("exposes expected adapter metadata", () => {
    expect(redditAdapter.name).toBe("reddit");
    expect(redditAdapter.displayName).toBe("Reddit");
    expect(redditAdapter.description).toBe(
      "Reddit threads via keyless web discovery and Arctic Shift archive enrichment",
    );
    expect(redditAdapter.tier).toBe(0);
    expect(redditAdapter.runtime).toBe("any");
    expect(redditAdapter.requirements).toEqual({ optionalEnv: ["SCRAPECREATORS_API_KEY"] });
  });

  it("discovers Reddit threads across domains, deduplicates by lowercase id, enriches via Arctic Shift, filters by window, and attaches top comments", async () => {
    const webSearch = vi.fn<SearchContext["webSearch"]>(async () => ({
      state: "ok",
      items: [
        webRow({
          url: "https://www.reddit.com/r/typescript/comments/AbC123/first_post/",
          title: "Fallback title 1",
          snippet: "Fallback snippet 1",
        }),
        webRow({
          url: "https://old.reddit.com/r/typescript/comments/abc123/duplicate_post/",
          title: "Duplicate",
        }),
        webRow({
          url: "https://www.reddit.com/r/typescript/",
          title: "Bare subreddit homepage",
        }),
        webRow({
          url: "https://old.reddit.com/r/node/comments/def456/second_post/",
          title: "Fallback title 2",
        }),
        webRow({
          url: "https://reddit.com/r/javascript/comments/ghi789/third_post/",
          title: "Fallback title 3",
        }),
        webRow({
          url: "https://www.reddit.com/r/webdev/comments/jkl012/fourth_post/",
          title: "Fallback title 4",
        }),
        webRow({
          url: "https://www.reddit.com/r/programming/comments/old999/old_post/",
          title: "Too old",
        }),
      ],
    }));

    const fetchedUrls: string[] = [];
    const fetchedHeaders: Array<HeadersInit | undefined> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      fetchedUrls.push(url);
      fetchedHeaders.push(init?.headers);

      if (url.includes("/api/posts/ids?")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "abc123",
                subreddit: "typescript",
                title: "Enriched TS Thread",
                selftext: "Detailed   body\n\nwith spaces",
                author: "ts_dev",
                created_utc: DEC_10_EPOCH,
                score: 40,
                num_comments: 12,
                permalink: "/r/typescript/comments/abc123/enriched_ts_thread/",
              },
              {
                id: "def456",
                subreddit: "node",
                title: "High Score Node Thread",
                selftext: "",
                author: "[deleted]",
                created_utc: DEC_10_EPOCH,
                score: 250,
                num_comments: 80,
                permalink: "/r/node/comments/def456/high_score_node_thread/",
              },
              {
                id: "ghi789",
                subreddit: "javascript",
                title: "Medium Score JS Thread",
                selftext: "a".repeat(600),
                author: "[removed]",
                created_utc: DEC_10_EPOCH,
                score: 120,
                num_comments: 30,
                permalink: "/r/javascript/comments/ghi789/medium_score_js_thread/",
              },
              {
                id: "jkl012",
                subreddit: "webdev",
                title: "Top Score Webdev Thread",
                selftext: "Webdev notes",
                author: "webdev_user",
                created_utc: DEC_10_EPOCH,
                score: 500,
                num_comments: 110,
                permalink: "/r/webdev/comments/jkl012/top_score_webdev_thread/",
              },
              {
                id: "old999",
                subreddit: "programming",
                title: "Stale Thread",
                selftext: "Old news",
                author: "old_user",
                created_utc: OLD_EPOCH,
                score: 999,
                num_comments: 50,
                permalink: "/r/programming/comments/old999/stale_thread/",
              },
            ],
          }),
        );
      }

      if (url.includes("/api/comments/search?link_id=t3_jkl012")) {
        return new Response(
          JSON.stringify({
            data: [
              { body: "First great comment" },
              { body: "[deleted]" },
              { body: "[removed]" },
              { body: "b".repeat(550) },
            ],
          }),
        );
      }

      if (url.includes("/api/comments/search?link_id=t3_def456")) {
        // Return top-level array format and verify it parses cleanly
        return new Response(JSON.stringify([{ body: "Node comment 1" }]));
      }

      if (url.includes("/api/comments/search?link_id=t3_ghi789")) {
        // Simulate comment fetch error — should be ignored cleanly
        return new Response("boom", { status: 500 });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await redditAdapter.search(makeCtx({ webSearch, fetch: fetchMock, limit: 5 }));

    expect(webSearch).toHaveBeenCalledWith("typescript runtime", {
      count: 10,
      site: "reddit.com",
    });

    const postsCall = fetchedUrls.find((u) => u.includes("/api/posts/ids?"));
    expect(postsCall).toBe(
      "https://arctic-shift.photon-reddit.com/api/posts/ids?ids=abc123,def456,ghi789,jkl012,old999",
    );

    const headers = new Headers(fetchedHeaders[0]);
    expect(headers.get("Accept")).toBe("application/json");
    expect(headers.get("User-Agent")).toBe("panseek");

    expect(res.status).toEqual({
      source: "reddit",
      state: "ok",
      attempted: true,
      itemCount: 4,
    });

    // Out-of-window old999 dropped; remaining 4 preserved
    expect(res.items.map((item) => item.id)).toEqual(["abc123", "def456", "ghi789", "jkl012"]);

    expect(res.items[0]).toEqual({
      source: "reddit",
      id: "abc123",
      url: "https://www.reddit.com/r/typescript/comments/abc123/enriched_ts_thread/",
      title: "Enriched TS Thread",
      snippet: "Detailed body with spaces",
      author: { handle: "ts_dev" },
      publishedAt: "2026-12-10T12:00:00.000Z",
      engagement: { score: 40, comments: 12 },
      metadata: {
        subreddit: "typescript",
        permalink: "/r/typescript/comments/abc123/enriched_ts_thread/",
      },
    });

    // Empty selftext falls back to discovered snippet; [deleted] author omitted
    expect(res.items[1]?.author).toBeUndefined();
    expect(res.items[1]?.snippet).toBe("Discovered snippet");
    expect(res.items[1]?.metadata?.topComments).toEqual(["Node comment 1"]);

    // Long selftext truncated <= 500 chars; [removed] author omitted; failed comment fetch ignored
    expect(res.items[2]?.author).toBeUndefined();
    expect(res.items[2]?.snippet.length).toBeLessThanOrEqual(500);
    expect(res.items[2]?.metadata?.topComments).toBeUndefined();

    // Top-scored post gets comments, filtering [deleted]/[removed] and truncating <= 500 chars
    const topComments = res.items[3]?.metadata?.topComments as string[];
    expect(topComments).toHaveLength(2);
    expect(topComments[0]).toBe("First great comment");
    expect(topComments[1]?.length).toBeLessThanOrEqual(500);

    // Only top 3 by score (jkl012=500, def456=250, ghi789=120) fetched comments — not abc123=40
    // (ghi789 returned HTTP 500 so fetchWithRetry retries it once)
    const commentUrls = fetchedUrls.filter((u) => u.includes("/api/comments/search?"));
    expect(new Set(commentUrls).size).toBe(3);
    expect(commentUrls.filter((u) => u.includes("t3_ghi789"))).toHaveLength(2);
    expect(commentUrls.some((u) => u.includes("t3_abc123"))).toBe(false);
    expect(commentUrls.every((u) => u.includes("limit=3") && u.includes("sort=desc"))).toBe(true);
  });

  it("skips comment fetches when depth is quick and supports top-level array from posts endpoint", async () => {
    const fetchedUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      fetchedUrls.push(String(input));
      return new Response(
        JSON.stringify([
          {
            id: "abc123",
            subreddit: "typescript",
            title: "Quick Post",
            selftext: "",
            author: "alice",
            created_utc: DEC_10_EPOCH,
            score: 15,
            num_comments: 4,
            permalink: "/r/typescript/comments/abc123/quick_post/",
          },
        ]),
      );
    };

    const res = await redditAdapter.search(
      makeCtx({
        depth: "quick",
        fetch: fetchMock,
        webSearch: async () => ({
          state: "ok",
          items: [webRow({ snippet: "" })],
        }),
      }),
    );

    expect(res.status.state).toBe("ok");
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.snippet).toBe("r/typescript · 15 score, 4 comments");
    expect(fetchedUrls.filter((u) => u.includes("/api/comments/search"))).toHaveLength(0);
  });

  it("caps discovered IDs to limit * 2 before enrichment and slices final results to limit", async () => {
    const discovered = Array.from({ length: 8 }, (_, idx) =>
      webRow({
        url: `https://www.reddit.com/r/typescript/comments/post${idx}/title_${idx}/`,
        title: `Post ${idx}`,
      }),
    );

    let postsUrl = "";
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/api/posts/ids?")) {
        postsUrl = url;
        return new Response(
          JSON.stringify({
            data: discovered.slice(0, 4).map((_, idx) => ({
              id: `post${idx}`,
              subreddit: "typescript",
              title: `Enriched ${idx}`,
              created_utc: DEC_10_EPOCH,
              score: idx * 10,
              num_comments: 1,
              permalink: `/r/typescript/comments/post${idx}/enriched_${idx}/`,
            })),
          }),
        );
      }
      return new Response(JSON.stringify({ data: [] }));
    };

    const res = await redditAdapter.search(
      makeCtx({
        limit: 2,
        depth: "quick",
        fetch: fetchMock,
        webSearch: async () => ({ state: "ok", items: discovered }),
      }),
    );

    expect(postsUrl).toBe("https://arctic-shift.photon-reddit.com/api/posts/ids?ids=post0,post1,post2,post3");
    expect(res.items).toHaveLength(2);
    expect(res.status.itemCount).toBe(2);
  });

  it("falls back to undated web rows with dateUnknown and partial status when Arctic Shift fails on a window including today", async () => {
    const failures: Array<{ name: string; fn: typeof fetch }> = [
      {
        name: "network error",
        fn: async () => {
          throw new TypeError("fetch failed");
        },
      },
      {
        name: "HTTP 500",
        fn: async () => new Response("server error", { status: 500 }),
      },
      {
        name: "HTTP 429",
        fn: async () => new Response("rate limited", { status: 429 }),
      },
      {
        name: "invalid JSON",
        fn: async () => new Response("not json"),
      },
      {
        name: "invalid payload shape",
        fn: async () => new Response(JSON.stringify({ unexpected: true })),
      },
    ];

    for (const failure of failures) {
      const res = await redditAdapter.search(
        makeCtx({
          fetch: failure.fn,
          since: "2026-11-21",
          until: "2026-12-21",
          today: "2026-12-21",
          webSearch: async () => ({
            state: "ok",
            items: [
              webRow({
                url: "https://www.reddit.com/r/typescript/comments/abc123/test/",
                title: "Web Discovered Thread",
                snippet: "Some snippet",
              }),
              webRow({
                url: "https://www.reddit.com/r/node/comments/dated1/dated_post/",
                title: "Dated In-Window Thread",
                publishedAt: "2026-12-10T00:00:00Z",
              }),
              webRow({
                url: "https://www.reddit.com/r/node/comments/old001/old_post/",
                title: "Dated Out-of-Window Thread",
                publishedAt: "2026-01-01T00:00:00Z",
              }),
            ],
          }),
        }),
      );

      expect(res.status.state, failure.name).toBe("partial");
      expect(res.status.attempted, failure.name).toBe(true);
      expect(res.status.detail, failure.name).toMatch(/arctic shift/i);
      expect(
        res.items.map((i) => i.id),
        failure.name,
      ).toEqual(["abc123", "dated1"]);
      expect(res.items[0]?.metadata, failure.name).toEqual({
        subreddit: "typescript",
        dateUnknown: true,
      });
      expect(res.items[1]?.metadata, failure.name).toEqual({
        subreddit: "node",
      });
      expect(res.items[1]?.publishedAt, failure.name).toBe("2026-12-10T00:00:00Z");
    }
  });

  it("drops undated fallback rows on historical windows when Arctic Shift fails, while still returning partial", async () => {
    const res = await redditAdapter.search(
      makeCtx({
        since: "2026-01-01",
        until: "2026-01-31",
        today: "2026-12-21",
        fetch: async () => new Response("error", { status: 503 }),
        webSearch: async () => ({
          state: "ok",
          items: [
            webRow({
              url: "https://www.reddit.com/r/typescript/comments/abc123/test/",
              title: "Undated Thread",
            }),
          ],
        }),
      }),
    );

    expect(res.status.state).toBe("partial");
    expect(res.status.attempted).toBe(true);
    expect(res.status.itemCount).toBe(0);
    expect(res.status.detail).toMatch(/arctic shift/i);
    expect(res.items).toEqual([]);
  });

  it("passes through non-ok discovery states with zero items without calling Arctic Shift", async () => {
    const states: Array<WebSearchOutcome["state"]> = ["rate-limited", "unreachable", "timeout", "partial"];

    for (const state of states) {
      const fetchMock = vi.fn<typeof fetch>(async () => {
        throw new Error("should not be called");
      });

      const res = await redditAdapter.search(
        makeCtx({
          fetch: fetchMock,
          webSearch: async () => ({
            items: [],
            state,
            detail: `web ${state}`,
          }),
        }),
      );

      expect(fetchMock).not.toHaveBeenCalled();
      expect(res.items).toEqual([]);
      expect(res.status).toEqual({
        source: "reddit",
        state,
        attempted: true,
        detail: `web ${state}`,
      });
    }
  });

  it("returns no-results when webSearch returns no-results or only non-thread URLs with ok", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("should not be called");
    });

    const emptyRes = await redditAdapter.search(
      makeCtx({
        fetch: fetchMock,
        webSearch: async () => ({ items: [], state: "no-results" }),
      }),
    );
    expect(emptyRes.status.state).toBe("no-results");
    expect(emptyRes.status.attempted).toBe(true);
    expect(emptyRes.items).toEqual([]);

    const nonThreadRes = await redditAdapter.search(
      makeCtx({
        fetch: fetchMock,
        webSearch: async () => ({
          state: "ok",
          items: [
            webRow({ url: "https://www.reddit.com/r/typescript/" }),
            webRow({ url: "https://www.reddit.com/user/someone/" }),
          ],
        }),
      }),
    );
    expect(nonThreadRes.status.state).toBe("no-results");
    expect(nonThreadRes.items).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns timeout when signal aborts during enrichment", async () => {
    const controller = new AbortController();
    const fetchMock: typeof fetch = async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    };

    const res = await redditAdapter.search(
      makeCtx({
        signal: controller.signal,
        fetch: fetchMock,
        webSearch: async () => ({
          state: "ok",
          items: [webRow({})],
        }),
      }),
    );

    expect(res.status.state).toBe("timeout");
    expect(res.status.attempted).toBe(true);
    expect(res.items).toEqual([]);
  });
});
