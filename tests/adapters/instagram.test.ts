import { describe, expect, it } from "vitest";
import { instagramAdapter } from "../../src/adapters/instagram/index.js";
import { DEFAULT_MAX_BODY_BYTES } from "../../src/core/http.js";
import type { SearchContext } from "../../src/core/types.js";

const ctx = (fetchImpl: typeof fetch, overrides?: Partial<SearchContext>): SearchContext => ({
  query: "AI agent review",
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

const jsonResponse = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

const REELS = {
  reels: [
    {
      id: "ig-1",
      shortcode: "ABC123",
      caption: { text: "AI agents demo\n#AI #agents" },
      owner: { username: "creator" },
      url: "https://www.instagram.com/reel/ABC123/",
      taken_at: "2026-12-20T12:00:00Z",
      video_play_count: 1000,
      like_count: 50,
      comment_count: 5,
      video_duration: 30,
    },
    {
      id: "ig-2",
      shortcode: "DEF456",
      caption: "Old reel",
      owner: { username: "old" },
      url: "https://www.instagram.com/reel/DEF456/",
      taken_at: "2026-11-01T12:00:00Z",
      video_play_count: 99999,
    },
  ],
};

describe("instagramAdapter", () => {
  it("exposes expected metadata", () => {
    expect(instagramAdapter.name).toBe("instagram");
    expect(instagramAdapter.displayName).toBe("Instagram");
    expect(instagramAdapter.aliases).toEqual(["ig", "reels"]);
    expect(instagramAdapter.tier).toBe(2);
    expect(instagramAdapter.runtime).toBe("any");
    expect(instagramAdapter.requirements).toEqual({
      anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }],
    });
  });

  it("searches ScrapeCreators reels, cleans the query, maps fields, and filters window", async () => {
    const urls: string[] = [];
    const res = await instagramAdapter.search(
      ctx((async (input: string | URL, init?: RequestInit) => {
        urls.push(String(input));
        expect(new Headers(init?.headers).get("x-api-key")).toBe("dummy-sc-key");
        return jsonResponse(REELS);
      }) as typeof fetch),
    );

    expect(urls).toHaveLength(1);
    const url = new URL(urls[0] ?? "");
    expect(url.origin + url.pathname).toBe("https://api.scrapecreators.com/v2/instagram/reels/search");
    expect(url.searchParams.get("query")).toBe("AI agent");
    expect(res.status).toMatchObject({ source: "instagram", state: "ok", attempted: true, itemCount: 1 });
    expect(res.items[0]).toEqual({
      source: "instagram",
      id: "ig-1",
      url: "https://www.instagram.com/reel/ABC123/",
      title: "AI agents demo",
      snippet: "AI agents demo #AI #agents",
      author: { handle: "creator" },
      publishedAt: "2026-12-20T12:00:00.000Z",
      engagement: { views: 1000, likes: 50, comments: 5 },
      metadata: {
        shortcode: "ABC123",
        duration: "30",
        hashtags: ["AI", "agents"],
        source: "scrapecreators",
      },
    });
  });

  it("retries with a hashtag query after a multi-word 500 and treats documented 404 as no-results", async () => {
    const queries: string[] = [];
    const retried = await instagramAdapter.search(
      ctx((async (input: string | URL) => {
        const q = new URL(String(input)).searchParams.get("query") ?? "";
        queries.push(q);
        if (q.includes(" ")) {
          return new Response("boom", { status: 500 });
        }
        return jsonResponse({ items: [REELS.reels[0]] });
      }) as typeof fetch),
    );
    expect(queries.some((q) => q === "aiagent")).toBe(true);
    expect(retried.status.state).toBe("ok");

    const noReels = await instagramAdapter.search(
      ctx((async () =>
        jsonResponse(
          { error: "not_found", message: "No reels found for that query" },
          404,
        )) as unknown as typeof fetch),
    );
    expect(noReels.status).toMatchObject({ state: "no-results", attempted: true, itemCount: 0 });

    const other404 = await instagramAdapter.search(
      ctx((async () => jsonResponse({ error: "other" }, 404)) as unknown as typeof fetch, {
        query: "ai",
      }),
    );
    expect(other404.status.state).toBe("error");
  });

  it("returns no-results on an empty ScrapeCreators response without using the fallback", async () => {
    let execCalls = 0;
    const res = await instagramAdapter.search(
      ctx((async () => jsonResponse({ reels: [] })) as typeof fetch, {
        query: "ai",
        exec: async () => {
          execCalls += 1;
          return { stdout: "{}", stderr: "", code: 0 };
        },
      }),
    );
    expect(res.status.state).toBe("no-results");
    expect(execCalls).toBe(0);
  });

  it("falls back to web discovery + yt-dlp when no key is set or ScrapeCreators returns 402", async () => {
    const webQueries: string[] = [];
    const execArgs: string[][] = [];
    const fallbackCtx = {
      config: {},
      webSearch: async (query: string) => {
        webQueries.push(query);
        return {
          items: [
            { title: "Reel 1", url: "https://www.instagram.com/reel/ABC123/", snippet: "s" },
            { title: "Reel 1 dup", url: "https://www.instagram.com/reel/ABC123/", snippet: "s" },
            { title: "Bad", url: "https://example.com/reel/ABC", snippet: "s" },
          ],
          state: "ok" as const,
        };
      },
      exec: async (_cmd: string, args: string[]) => {
        execArgs.push(args);
        return {
          stdout: JSON.stringify({
            id: "ABC123",
            title: "Yt dlp reel",
            description: "Desc #AI",
            webpage_url: "https://www.instagram.com/reel/ABC123/",
            uploader: "creator",
            timestamp: 1797768000,
            view_count: 2000,
            like_count: 100,
            comment_count: 4,
            duration: 12,
          }),
          stderr: "",
          code: 0,
        };
      },
    };
    const keyless = await instagramAdapter.search(
      ctx(
        (async () => {
          throw new Error("fetch should not be called");
        }) as typeof fetch,
        fallbackCtx,
      ),
    );
    expect(webQueries).toHaveLength(2);
    expect(webQueries[0]).toContain("site:instagram.com/reel");
    expect(webQueries[1]).toContain("site:instagram.com/p");
    expect(execArgs).toHaveLength(1);
    expect(execArgs[0]).toEqual([
      "-J",
      "--skip-download",
      "--no-warnings",
      "https://www.instagram.com/reel/ABC123/",
    ]);
    expect(keyless.status).toMatchObject({ state: "ok", attempted: true, itemCount: 1 });
    expect(keyless.items[0]).toMatchObject({
      id: "ABC123",
      title: "Desc #AI",
      author: { handle: "creator" },
      publishedAt: new Date(1797768000 * 1000).toISOString(),
      engagement: { views: 2000, likes: 100, comments: 4 },
      metadata: { shortcode: "ABC123", duration: "0:12", hashtags: ["AI"], source: "yt-dlp" },
    });

    const creditsExhausted = await instagramAdapter.search(
      ctx((async () => jsonResponse({ error: "payment" }, 402)) as typeof fetch, fallbackCtx),
    );
    expect(creditsExhausted.status.state).toBe("ok");
    expect(creditsExhausted.items[0]?.metadata).toMatchObject({ source: "yt-dlp" });
  });

  it("reports failure when fallback yt-dlp fails or all candidates are filtered", async () => {
    const webSearch = async () => ({
      items: [{ title: "Reel", url: "https://www.instagram.com/reel/ABC123/", snippet: "s" }],
      state: "ok" as const,
    });
    const badExec = await instagramAdapter.search(
      ctx((async () => new Response("{}", { status: 500 })) as typeof fetch, {
        config: {},
        webSearch,
        exec: async () => ({ stdout: "", stderr: "no", code: 1 }),
      }),
    );
    expect(badExec.status.state).toBe("unreachable");

    const filteredExec = await instagramAdapter.search(
      ctx((async () => new Response("{}", { status: 500 })) as typeof fetch, {
        config: {},
        webSearch,
        exec: async () => ({
          stdout: JSON.stringify({ id: "ABC123", timestamp: 1761955200 }),
          stderr: "",
          code: 0,
        }),
      }),
    );
    expect(filteredExec.status.state).toBe("no-results");
  });

  it("maps failure statuses honestly", async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [async () => new Response("{}", { status: 429, headers: { "Retry-After": "0" } }), "rate-limited"],
      [async () => new Response("{}", { status: 401 }), "auth-failed"],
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
      ],
    ];

    for (const [handler, expected] of cases) {
      const res = await instagramAdapter.search(ctx(handler as unknown as typeof fetch, { query: "ai" }));
      expect(res.status.state).toBe(expected);
    }

    const unreachable = await instagramAdapter.search(
      ctx(
        (async () => {
          throw new TypeError("offline");
        }) as typeof fetch,
        {
          query: "ai",
          config: {},
          webSearch: async () => ({ items: [], state: "unreachable", detail: "offline" }),
          exec: async () => ({ stdout: "", stderr: "", code: 1 }),
        },
      ),
    );
    expect(unreachable.status.state).toBe("unreachable");

    const controller = new AbortController();
    controller.abort(new Error("timed out"));
    const timeout = await instagramAdapter.search(
      ctx(
        (async () => {
          throw new DOMException("Aborted", "AbortError");
        }) as typeof fetch,
        { query: "ai", signal: controller.signal },
      ),
    );
    expect(timeout.status.state).toBe("timeout");
  });
});
