import { describe, expect, it, vi } from "vitest";
import { xAdapter } from "../../src/adapters/x/index.js";
import type { SearchContext } from "../../src/core/types.js";

const SECRET_BEARER = "x-bearer-super-secret-token-9999";
const SECRET_XAI = "xai-super-secret-api-key-8888";
const SECRET_AUTH_TOKEN = "x-auth-token-secret-7777";
const SECRET_CT0 = "x-ct0-secret-6666";
const BROWSER_AUTH_TOKEN = "browser-auth-token-5555";
const BROWSER_CT0 = "browser-ct0-secret-4444";

const makeCtx = (fetchImpl: typeof fetch, overrides: Partial<SearchContext> = {}): SearchContext => ({
  query: "typescript agents",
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

const sampleV2Response = {
  data: [
    {
      id: "1001",
      text: "First line headline\nMore details about TypeScript agents.",
      author_id: "u1",
      created_at: "2026-12-10T12:00:00.000Z",
      public_metrics: {
        like_count: 55,
        retweet_count: 12,
        reply_count: 4,
        impression_count: 1200,
      },
    },
    {
      id: "1002",
      text: `${"A".repeat(140)}\n${"B".repeat(500)}`,
      author_id: "u_missing",
      created_at: "2026-12-15T09:00:00.000Z",
    },
    {
      id: "1003",
      text: "Out of window tweet",
      author_id: "u1",
      created_at: "2026-01-01T00:00:00.000Z",
    },
  ],
  includes: {
    users: [{ id: "u1", username: "alice", name: "Alice Dev" }],
  },
  meta: { result_count: 3 },
};

const sampleAdaptiveResponse = {
  globalObjects: {
    tweets: {
      "2001": {
        id_str: "2001",
        full_text: "Cookie search headline\nSecond line details",
        created_at: "Mon Dec 21 12:00:00 +0000 2026",
        user_id_str: "3001",
        favorite_count: 19,
        retweet_count: 5,
        reply_count: 2,
      },
      "2002": {
        id_str: "2002",
        text: "Fallback text field without user",
        created_at: "Fri Dec 11 08:00:00 +0000 2026",
        user_id_str: "9999",
      },
      "2003": {
        id_str: "2003",
        full_text: "Stale tweet outside window",
        created_at: "Mon Jan 05 12:00:00 +0000 2026",
        user_id_str: "3001",
      },
    },
    users: {
      "3001": {
        id_str: "3001",
        screen_name: "carol_dev",
        name: "Carol",
      },
    },
  },
};

describe("xAdapter", () => {
  it("exposes expected adapter metadata and consent-guarded requirements", () => {
    expect(xAdapter.name).toBe("x");
    expect(xAdapter.displayName).toBe("X");
    expect(xAdapter.description).toBe("X (Twitter) posts via X API v2, xAI search, or explicit cookie jar");
    expect(xAdapter.aliases).toEqual(["twitter"]);
    expect(xAdapter.tier).toBe(2);
    expect(xAdapter.runtime).toBe("any");
    expect(xAdapter.requirements).toEqual({
      anyOf: [
        { env: ["X_BEARER_TOKEN"] },
        { env: ["XAI_API_KEY"] },
        { env: ["AUTH_TOKEN", "CT0"] },
        { env: ["PANSEEK_FROM_BROWSER"], envEquals: { PANSEEK_BROWSER_CONSENT: "true" } },
      ],
    });
  });

  it("returns skipped-unconfigured when no backend is configured", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const readBrowserCookies = vi.fn<NonNullable<SearchContext["readBrowserCookies"]>>();

    const res = await xAdapter.search(makeCtx(fetchMock, { config: {}, readBrowserCookies }));
    expect(res.status.state).toBe("skipped-unconfigured");
    expect(res.status.attempted).toBe(false);
    expect(res.status.detail).toContain("X_BEARER_TOKEN");
    expect(res.status.detail).toContain("XAI_API_KEY");
    expect(res.status.detail).toContain("AUTH_TOKEN");
    expect(res.status.detail).toContain("CT0");
    expect(res.status.detail).toContain("PANSEEK_BROWSER_CONSENT=true");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readBrowserCookies).not.toHaveBeenCalled();
  });

  it("never calls readBrowserCookies when PANSEEK_BROWSER_CONSENT is false or unset", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const readBrowserCookies = vi.fn<NonNullable<SearchContext["readBrowserCookies"]>>();

    for (const consent of [undefined, "false", "0", "no"]) {
      const res = await xAdapter.search(
        makeCtx(fetchMock, {
          config: {
            PANSEEK_FROM_BROWSER: "firefox",
            ...(consent !== undefined ? { PANSEEK_BROWSER_CONSENT: consent } : {}),
          },
          readBrowserCookies,
        }),
      );
      expect(res.status.state).toBe("skipped-unconfigured");
      expect(readBrowserCookies).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  describe("X_BEARER_TOKEN backend (X API v2)", () => {
    it("queries recent search, maps expanded users and metrics, and filters window", async () => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      const res = await xAdapter.search(
        makeCtx(
          (async (input: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(input), init });
            return new Response(JSON.stringify(sampleV2Response), { status: 200 });
          }) as typeof fetch,
          { config: { X_BEARER_TOKEN: SECRET_BEARER } },
        ),
      );

      expect(calls).toHaveLength(1);
      const url = new URL(calls[0]?.url ?? "");
      expect(url.origin + url.pathname).toBe("https://api.x.com/2/tweets/search/recent");
      expect(url.searchParams.get("query")).toBe("typescript agents");
      expect(url.searchParams.get("max_results")).toBe("10");
      expect(url.searchParams.get("start_time")).toBe("2026-11-21T00:00:00Z");
      expect(url.searchParams.get("end_time")).toBe("2026-12-21T23:59:59Z");
      expect(url.searchParams.get("tweet.fields")).toBe("created_at,public_metrics,author_id");
      expect(url.searchParams.get("expansions")).toBe("author_id");
      expect(url.searchParams.get("user.fields")).toBe("username,name");
      const headers = new Headers(calls[0]?.init?.headers);
      expect(headers.get("Authorization")).toBe(`Bearer ${SECRET_BEARER}`);
      expect(headers.get("Accept")).toBe("application/json");

      expect(res.status).toEqual({ source: "x", state: "ok", attempted: true, itemCount: 2 });
      expect(res.items[0]).toEqual({
        source: "x",
        id: "1001",
        url: "https://x.com/alice/status/1001",
        title: "First line headline",
        snippet: "First line headline More details about TypeScript agents.",
        author: { handle: "alice", displayName: "Alice Dev" },
        publishedAt: "2026-12-10T12:00:00.000Z",
        engagement: { likes: 55, reposts: 12, comments: 4, views: 1200 },
        metadata: { id: "1001", authorId: "u1" },
      });
      expect(res.items[1]?.url).toBe("https://x.com/i/web/status/1002");
      expect(res.items[1]?.title.length).toBeLessThanOrEqual(120);
      expect(res.items[1]?.snippet.length).toBeLessThanOrEqual(500);
      expect(res.items[1]?.author).toBeUndefined();
    });

    it("returns no-results for empty data with valid meta, and schema-drift for invalid payload", async () => {
      const empty = await xAdapter.search(
        makeCtx(
          (async () =>
            new Response(JSON.stringify({ meta: { result_count: 0 } }), { status: 200 })) as typeof fetch,
          { config: { X_BEARER_TOKEN: SECRET_BEARER } },
        ),
      );
      expect(empty.status.state).toBe("no-results");
      expect(empty.items).toEqual([]);

      const badJson = await xAdapter.search(
        makeCtx((async () => new Response("not-json", { status: 200 })) as typeof fetch, {
          config: { X_BEARER_TOKEN: SECRET_BEARER },
        }),
      );
      expect(badJson.status.state).toBe("schema-drift");

      const badShape = await xAdapter.search(
        makeCtx((async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch, {
          config: { X_BEARER_TOKEN: SECRET_BEARER },
        }),
      );
      expect(badShape.status.state).toBe("schema-drift");
    });

    it("handles 401/403, 429, network error without leaking bearer token", async () => {
      for (const status of [401, 403]) {
        const res = await xAdapter.search(
          makeCtx((async () => new Response(`denied ${SECRET_BEARER}`, { status })) as typeof fetch, {
            config: { X_BEARER_TOKEN: SECRET_BEARER },
          }),
        );
        expect(res.status.state).toBe("auth-failed");
        expect(res.status.detail).not.toContain(SECRET_BEARER);
      }

      const rateLimited = await xAdapter.search(
        makeCtx((async () => new Response("", { status: 429 })) as typeof fetch, {
          config: { X_BEARER_TOKEN: SECRET_BEARER },
        }),
      );
      expect(rateLimited.status.state).toBe("rate-limited");

      const netErr = await xAdapter.search(
        makeCtx(
          (async () => {
            throw new TypeError(`network fail Bearer ${SECRET_BEARER}`);
          }) as typeof fetch,
          { config: { X_BEARER_TOKEN: SECRET_BEARER } },
        ),
      );
      expect(netErr.status.state).toBe("unreachable");
      expect(netErr.status.detail).not.toContain(SECRET_BEARER);
    });
  });

  describe("XAI_API_KEY backend (xAI Responses API)", () => {
    it("posts x_search tool request, parses fenced JSON output_text, and filters window", async () => {
      let seenBody: unknown;
      let seenHeaders: Headers | undefined;
      let seenUrl = "";

      const fencedPosts = [
        "```json",
        JSON.stringify([
          {
            id: "501",
            url: "https://x.com/bob/status/501",
            text: "xAI post headline\nBody text",
            author_handle: "bob",
            author_name: "Bob",
            created_at: "2026-12-18T10:00:00Z",
            likes: 11,
            reposts: 3,
            replies: 1,
          },
          {
            id: "502",
            url: "https://x.com/bob/status/502",
            text: "Too old",
            author_handle: "bob",
            created_at: "2025-01-01T00:00:00Z",
          },
        ]),
        "```",
      ].join("\n");

      const res = await xAdapter.search(
        makeCtx(
          (async (input: string | URL | Request, init?: RequestInit) => {
            seenUrl = String(input);
            seenHeaders = new Headers(init?.headers);
            seenBody = JSON.parse(String(init?.body));
            return new Response(JSON.stringify({ output_text: fencedPosts }), { status: 200 });
          }) as typeof fetch,
          { config: { XAI_API_KEY: SECRET_XAI } },
        ),
      );

      expect(seenUrl).toBe("https://api.x.ai/v1/responses");
      expect(seenHeaders?.get("Authorization")).toBe(`Bearer ${SECRET_XAI}`);
      expect(seenHeaders?.get("Content-Type")).toBe("application/json");
      expect(seenBody).toMatchObject({
        model: "grok-3-mini",
        tools: [{ type: "x_search", from_date: "2026-11-21", to_date: "2026-12-21" }],
      });

      expect(res.status).toEqual({ source: "x", state: "ok", attempted: true, itemCount: 1 });
      expect(res.items[0]).toEqual({
        source: "x",
        id: "501",
        url: "https://x.com/bob/status/501",
        title: "xAI post headline",
        snippet: "xAI post headline Body text",
        author: { handle: "bob", displayName: "Bob" },
        publishedAt: "2026-12-18T10:00:00Z",
        engagement: { likes: 11, reposts: 3, comments: 1 },
        metadata: { id: "501" },
      });
    });

    it("parses output[].content[].text and top-level posts array", async () => {
      const viaOutput = await xAdapter.search(
        makeCtx(
          (async () =>
            new Response(
              JSON.stringify({
                output: [
                  {
                    content: [
                      {
                        type: "output_text",
                        text: JSON.stringify({
                          posts: [
                            {
                              id: "601",
                              url: "https://x.com/eve/status/601",
                              text: "Nested content post",
                              author_handle: "eve",
                              created_at: "2026-12-19T12:00:00Z",
                            },
                          ],
                        }),
                      },
                    ],
                  },
                ],
              }),
              { status: 200 },
            )) as typeof fetch,
          { config: { XAI_API_KEY: SECRET_XAI } },
        ),
      );
      expect(viaOutput.status.state).toBe("ok");
      expect(viaOutput.items).toHaveLength(1);
      expect(viaOutput.items[0]?.id).toBe("601");
    });

    it("returns auth-failed on 401/403, rate-limited on 429, and schema-drift on malformed response", async () => {
      const authFail = await xAdapter.search(
        makeCtx((async () => new Response(`bad key ${SECRET_XAI}`, { status: 401 })) as typeof fetch, {
          config: { XAI_API_KEY: SECRET_XAI },
        }),
      );
      expect(authFail.status.state).toBe("auth-failed");
      expect(authFail.status.detail).not.toContain(SECRET_XAI);

      const rateLimit = await xAdapter.search(
        makeCtx((async () => new Response("", { status: 429 })) as typeof fetch, {
          config: { XAI_API_KEY: SECRET_XAI },
        }),
      );
      expect(rateLimit.status.state).toBe("rate-limited");

      const drift = await xAdapter.search(
        makeCtx(
          (async () =>
            new Response(JSON.stringify({ output_text: "not json array" }), { status: 200 })) as typeof fetch,
          { config: { XAI_API_KEY: SECRET_XAI } },
        ),
      );
      expect(drift.status.state).toBe("schema-drift");
    });
  });

  describe("cookie jar backend", () => {
    it("uses explicit AUTH_TOKEN + CT0, sends CSRF headers, parses globalObjects, and converts Twitter dates", async () => {
      let seenUrl = "";
      let seenHeaders: Headers | undefined;
      const readBrowserCookies = vi.fn<NonNullable<SearchContext["readBrowserCookies"]>>();

      const res = await xAdapter.search(
        makeCtx(
          (async (input: string | URL | Request, init?: RequestInit) => {
            seenUrl = String(input);
            seenHeaders = new Headers(init?.headers);
            return new Response(JSON.stringify(sampleAdaptiveResponse), { status: 200 });
          }) as typeof fetch,
          {
            config: {
              AUTH_TOKEN: SECRET_AUTH_TOKEN,
              CT0: SECRET_CT0,
              PANSEEK_BROWSER_CONSENT: "true",
              PANSEEK_FROM_BROWSER: "firefox",
            },
            readBrowserCookies,
          },
        ),
      );

      expect(readBrowserCookies).not.toHaveBeenCalled();
      const url = new URL(seenUrl);
      expect(url.origin + url.pathname).toBe("https://x.com/i/api/2/search/adaptive.json");
      expect(url.searchParams.get("q")).toBe("typescript agents");
      expect(url.searchParams.get("count")).toBe("5");
      expect(url.searchParams.get("tweet_mode")).toBe("extended");
      expect(url.searchParams.get("query_source")).toBe("typed_query");
      expect(seenHeaders?.get("Cookie")).toBe(`auth_token=${SECRET_AUTH_TOKEN}; ct0=${SECRET_CT0}`);
      expect(seenHeaders?.get("x-csrf-token")).toBe(SECRET_CT0);
      expect(seenHeaders?.get("x-twitter-auth-type")).toBe("OAuth2Session");
      expect(seenHeaders?.get("x-twitter-active-user")).toBe("yes");

      expect(res.status).toEqual({ source: "x", state: "ok", attempted: true, itemCount: 2 });
      expect(res.items.find((i) => i.id === "2001")).toEqual({
        source: "x",
        id: "2001",
        url: "https://x.com/carol_dev/status/2001",
        title: "Cookie search headline",
        snippet: "Cookie search headline Second line details",
        author: { handle: "carol_dev", displayName: "Carol" },
        publishedAt: "2026-12-21T12:00:00.000Z",
        engagement: { likes: 19, reposts: 5, comments: 2 },
        metadata: { id: "2001", authorId: "3001" },
      });
      expect(res.items.find((i) => i.id === "2002")?.url).toBe("https://x.com/i/web/status/2002");
    });

    it("never leaks AUTH_TOKEN or CT0 on auth-failed or network error", async () => {
      const authFail = await xAdapter.search(
        makeCtx(
          (async () =>
            new Response(`invalid ${SECRET_AUTH_TOKEN} ${SECRET_CT0}`, { status: 403 })) as typeof fetch,
          { config: { AUTH_TOKEN: SECRET_AUTH_TOKEN, CT0: SECRET_CT0 } },
        ),
      );
      expect(authFail.status.state).toBe("auth-failed");
      expect(authFail.status.detail).not.toContain(SECRET_AUTH_TOKEN);
      expect(authFail.status.detail).not.toContain(SECRET_CT0);

      const netErr = await xAdapter.search(
        makeCtx(
          (async () => {
            throw new Error(`Cookie: auth_token=${SECRET_AUTH_TOKEN}; ct0=${SECRET_CT0}`);
          }) as typeof fetch,
          { config: { AUTH_TOKEN: SECRET_AUTH_TOKEN, CT0: SECRET_CT0 } },
        ),
      );
      expect(netErr.status.state).toBe("unreachable");
      expect(netErr.status.detail).not.toContain(SECRET_AUTH_TOKEN);
      expect(netErr.status.detail).not.toContain(SECRET_CT0);
    });

    it("reads browser cookies only when PANSEEK_BROWSER_CONSENT=true and PANSEEK_FROM_BROWSER is set", async () => {
      const readBrowserCookies = vi.fn<NonNullable<SearchContext["readBrowserCookies"]>>(async () => ({
        auth_token: BROWSER_AUTH_TOKEN,
        ct0: BROWSER_CT0,
      }));
      let seenCookie = "";

      const res = await xAdapter.search(
        makeCtx(
          (async (_input: string | URL | Request, init?: RequestInit) => {
            seenCookie = new Headers(init?.headers).get("Cookie") ?? "";
            return new Response(JSON.stringify(sampleAdaptiveResponse), { status: 200 });
          }) as typeof fetch,
          {
            config: {
              PANSEEK_BROWSER_CONSENT: "true",
              PANSEEK_FROM_BROWSER: "firefox, chrome",
            },
            readBrowserCookies,
          },
        ),
      );

      expect(readBrowserCookies).toHaveBeenCalledWith("x.com", ["firefox", "chrome"]);
      expect(seenCookie).toBe(`auth_token=${BROWSER_AUTH_TOKEN}; ct0=${BROWSER_CT0}`);
      expect(res.status.state).toBe("ok");
    });

    it("returns auth-failed when browser consent is enabled but cookies cannot be read, and redacts in-memory cookies", async () => {
      const missingReader = await xAdapter.search(
        makeCtx(vi.fn<typeof fetch>(), {
          config: { PANSEEK_BROWSER_CONSENT: "true", PANSEEK_FROM_BROWSER: "firefox" },
        }),
      );
      expect(missingReader.status).toEqual({
        source: "x",
        state: "auth-failed",
        attempted: true,
        itemCount: 0,
        detail: "x: could not read x.com session cookies from browser",
      });

      const incompleteCookies = await xAdapter.search(
        makeCtx(vi.fn<typeof fetch>(), {
          config: { PANSEEK_BROWSER_CONSENT: "true", PANSEEK_FROM_BROWSER: "firefox" },
          readBrowserCookies: async () => ({ auth_token: BROWSER_AUTH_TOKEN }),
        }),
      );
      expect(incompleteCookies.status.state).toBe("auth-failed");
      expect(incompleteCookies.status.detail).toBe("x: could not read x.com session cookies from browser");

      const netErr = await xAdapter.search(
        makeCtx(
          (async () => {
            throw new Error(`failed with ${BROWSER_AUTH_TOKEN} and ${BROWSER_CT0}`);
          }) as typeof fetch,
          {
            config: { PANSEEK_BROWSER_CONSENT: "true", PANSEEK_FROM_BROWSER: "firefox" },
            readBrowserCookies: async () => ({ auth_token: BROWSER_AUTH_TOKEN, ct0: BROWSER_CT0 }),
          },
        ),
      );
      expect(netErr.status.state).toBe("unreachable");
      expect(netErr.status.detail).not.toContain(BROWSER_AUTH_TOKEN);
      expect(netErr.status.detail).not.toContain(BROWSER_CT0);
    });

    it("returns schema-drift when globalObjects.tweets is missing", async () => {
      const res = await xAdapter.search(
        makeCtx(
          (async () => new Response(JSON.stringify({ globalObjects: {} }), { status: 200 })) as typeof fetch,
          {
            config: { AUTH_TOKEN: SECRET_AUTH_TOKEN, CT0: SECRET_CT0 },
          },
        ),
      );
      expect(res.status.state).toBe("schema-drift");
    });
  });

  describe("backend priority", () => {
    it("prefers X_BEARER_TOKEN over XAI_API_KEY and cookies", async () => {
      const urls: string[] = [];
      const readBrowserCookies = vi.fn<NonNullable<SearchContext["readBrowserCookies"]>>();

      const res = await xAdapter.search(
        makeCtx(
          (async (input: string | URL | Request) => {
            urls.push(String(input));
            return new Response(JSON.stringify(sampleV2Response), { status: 200 });
          }) as typeof fetch,
          {
            config: {
              X_BEARER_TOKEN: SECRET_BEARER,
              XAI_API_KEY: SECRET_XAI,
              AUTH_TOKEN: SECRET_AUTH_TOKEN,
              CT0: SECRET_CT0,
              PANSEEK_BROWSER_CONSENT: "true",
              PANSEEK_FROM_BROWSER: "firefox",
            },
            readBrowserCookies,
          },
        ),
      );

      expect(res.status.state).toBe("ok");
      expect(urls).toHaveLength(1);
      expect(urls[0]?.startsWith("https://api.x.com/2/tweets/search/recent")).toBe(true);
      expect(readBrowserCookies).not.toHaveBeenCalled();
    });

    it("prefers XAI_API_KEY over cookies", async () => {
      const urls: string[] = [];
      const res = await xAdapter.search(
        makeCtx(
          (async (input: string | URL | Request) => {
            urls.push(String(input));
            return new Response(
              JSON.stringify({
                output_text: JSON.stringify([
                  {
                    id: "701",
                    url: "https://x.com/zoe/status/701",
                    text: "xAI wins over cookies",
                    author_handle: "zoe",
                    created_at: "2026-12-20T00:00:00Z",
                  },
                ]),
              }),
              { status: 200 },
            );
          }) as typeof fetch,
          {
            config: {
              XAI_API_KEY: SECRET_XAI,
              AUTH_TOKEN: SECRET_AUTH_TOKEN,
              CT0: SECRET_CT0,
            },
          },
        ),
      );

      expect(res.status.state).toBe("ok");
      expect(urls).toEqual(["https://api.x.ai/v1/responses"]);
    });
  });
});
