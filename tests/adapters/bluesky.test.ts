import { describe, expect, it } from "vitest";
import { blueskyAdapter } from "../../src/adapters/bluesky/index.js";
import type { SearchContext } from "../../src/core/types.js";

const SECRET_PASSWORD = "super-secret-app-password-1234";
const SECRET_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret-jwt-payload.sig";

const makeCtx = (fetchImpl: typeof fetch, overrides: Partial<SearchContext> = {}): SearchContext => ({
  query: "atproto typescript",
  since: "2026-11-21",
  until: "2026-12-21",
  today: "2026-12-21",
  limit: 5,
  depth: "default",
  signal: new AbortController().signal,
  config: {
    BSKY_HANDLE: "alice.bsky.social",
    BSKY_APP_PASSWORD: SECRET_PASSWORD,
  },
  fetch: fetchImpl,
  log: () => {},
  webSearch: async () => ({ items: [], state: "no-results" }),
  ...overrides,
});

const sessionResponse = () =>
  new Response(JSON.stringify({ accessJwt: SECRET_JWT, did: "did:plc:alice" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

const samplePosts = [
  {
    uri: "at://did:plc:abc123/app.bsky.feed.post/post1",
    cid: "bafyreic1",
    author: { handle: "bob.bsky.social", displayName: "Bob Builder" },
    record: {
      text: "First line headline\nSecond line with more detail about ATProto.",
      createdAt: "2026-12-10T12:00:00.000Z",
    },
    likeCount: 42,
    repostCount: 7,
    replyCount: 3,
  },
  {
    uri: "at://did:plc:def456/app.bsky.feed.post/post2",
    author: { handle: "carol.example" },
    record: {
      text: `\n  ${"A".repeat(140)}  \n${"B".repeat(500)}`,
      createdAt: "2026-12-15T08:30:00.000Z",
    },
    likeCount: 10,
  },
  {
    uri: "at://did:plc:old/app.bsky.feed.post/oldpost",
    author: { handle: "dave.bsky.social" },
    record: {
      text: "Old post outside time window",
      createdAt: "2026-01-05T00:00:00.000Z",
    },
  },
  {
    uri: "at://did:plc:undated/app.bsky.feed.post/nodate",
    author: { handle: "eve.bsky.social" },
    record: {
      text: "Undated post should be dropped",
    },
  },
  {
    uri: "at://did:plc:nohandle/app.bsky.feed.post/missing",
    author: {},
    record: {
      text: "Missing handle should be skipped",
      createdAt: "2026-12-16T00:00:00.000Z",
    },
  },
  {
    uri: "invalid-uri",
    author: { handle: "frank.bsky.social" },
    record: {
      text: "Missing valid rkey should be skipped",
      createdAt: "2026-12-16T00:00:00.000Z",
    },
  },
];

describe("blueskyAdapter", () => {
  it("exposes expected adapter metadata", () => {
    expect(blueskyAdapter.name).toBe("bluesky");
    expect(blueskyAdapter.displayName).toBe("Bluesky");
    expect(blueskyAdapter.description).toBe("Bluesky posts via AT Protocol search");
    expect(blueskyAdapter.aliases).toEqual(["bsky"]);
    expect(blueskyAdapter.tier).toBe(1);
    expect(blueskyAdapter.runtime).toBe("any");
    expect(blueskyAdapter.requirements).toEqual({
      anyOf: [{ env: ["BSKY_HANDLE", "BSKY_APP_PASSWORD"] }],
      optionalEnv: ["BSKY_SERVICE"],
    });
  });

  it("returns skipped-unconfigured naming missing env vars when credentials are absent or blank", async () => {
    const fetchMock = (async () => {
      throw new Error("should not be called");
    }) as typeof fetch;

    const missingBoth = await blueskyAdapter.search(makeCtx(fetchMock, { config: {} }));
    expect(missingBoth.status.state).toBe("skipped-unconfigured");
    expect(missingBoth.status.attempted).toBe(false);
    expect(missingBoth.status.detail).toContain("BSKY_HANDLE");
    expect(missingBoth.status.detail).toContain("BSKY_APP_PASSWORD");

    const missingPassword = await blueskyAdapter.search(
      makeCtx(fetchMock, { config: { BSKY_HANDLE: "alice.bsky.social", BSKY_APP_PASSWORD: "   " } }),
    );
    expect(missingPassword.status.state).toBe("skipped-unconfigured");
    expect(missingPassword.status.detail).toContain("BSKY_APP_PASSWORD");
    expect(missingPassword.status.detail).not.toContain("BSKY_HANDLE");
  });

  it("validates BSKY_SERVICE URL and rejects invalid schemes", async () => {
    const fetchMock = (async () => {
      throw new Error("should not be called");
    }) as typeof fetch;

    const badUrl = await blueskyAdapter.search(
      makeCtx(fetchMock, {
        config: {
          BSKY_HANDLE: "alice.bsky.social",
          BSKY_APP_PASSWORD: SECRET_PASSWORD,
          BSKY_SERVICE: "not-a-url",
        },
      }),
    );
    expect(badUrl.status.state).toBe("error");
    expect(badUrl.status.detail).toBe("invalid BSKY_SERVICE URL");

    const badScheme = await blueskyAdapter.search(
      makeCtx(fetchMock, {
        config: {
          BSKY_HANDLE: "alice.bsky.social",
          BSKY_APP_PASSWORD: SECRET_PASSWORD,
          BSKY_SERVICE: "ftp://bsky.example",
        },
      }),
    );
    expect(badScheme.status.state).toBe("error");
    expect(badScheme.status.detail).toBe("invalid BSKY_SERVICE URL");
  });

  it("authenticates via createSession, searches posts, filters window, and maps fields accurately", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const res = await blueskyAdapter.search(
      makeCtx((async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url === "https://bsky.social/xrpc/com.atproto.server.createSession") {
          return sessionResponse();
        }
        if (url.startsWith("https://bsky.social/xrpc/app.bsky.feed.searchPosts")) {
          return new Response(JSON.stringify({ posts: samplePosts }), { status: 200 });
        }
        throw new Error(`unexpected URL: ${url}`);
      }) as typeof fetch),
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://bsky.social/xrpc/com.atproto.server.createSession");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      identifier: "alice.bsky.social",
      password: SECRET_PASSWORD,
    });
    const sessionHeaders = new Headers(calls[0]?.init?.headers);
    expect(sessionHeaders.get("Content-Type")).toBe("application/json");

    const searchUrl = new URL(calls[1]?.url ?? "");
    expect(searchUrl.origin + searchUrl.pathname).toBe("https://bsky.social/xrpc/app.bsky.feed.searchPosts");
    expect(searchUrl.searchParams.get("q")).toBe("atproto typescript");
    expect(searchUrl.searchParams.get("limit")).toBe("5");
    expect(searchUrl.searchParams.get("since")).toBe("2026-11-21T00:00:00.000Z");
    expect(searchUrl.searchParams.get("until")).toBe("2026-12-21T23:59:59.999Z");
    const searchHeaders = new Headers(calls[1]?.init?.headers);
    expect(searchHeaders.get("Authorization")).toBe(`Bearer ${SECRET_JWT}`);
    expect(searchHeaders.get("Accept")).toBe("application/json");

    expect(res.status).toEqual({
      source: "bluesky",
      state: "ok",
      attempted: true,
      itemCount: 2,
    });
    expect(res.items).toHaveLength(2);

    expect(res.items[0]).toEqual({
      source: "bluesky",
      id: "at://did:plc:abc123/app.bsky.feed.post/post1",
      url: "https://bsky.app/profile/bob.bsky.social/post/post1",
      title: "First line headline",
      snippet: "First line headline Second line with more detail about ATProto.",
      author: { handle: "bob.bsky.social", displayName: "Bob Builder" },
      publishedAt: "2026-12-10T12:00:00.000Z",
      engagement: { likes: 42, reposts: 7, comments: 3 },
      metadata: { uri: "at://did:plc:abc123/app.bsky.feed.post/post1", cid: "bafyreic1" },
    });

    const second = res.items[1];
    expect(second?.url).toBe("https://bsky.app/profile/carol.example/post/post2");
    expect(second?.title.length).toBeLessThanOrEqual(120);
    expect(second?.title.endsWith("…")).toBe(true);
    expect(second?.snippet.length).toBeLessThanOrEqual(500);
    expect(second?.snippet.endsWith("…")).toBe(true);
    expect(second?.author).toEqual({ handle: "carol.example" });
    expect(second?.engagement).toEqual({ likes: 10 });
    expect(second?.metadata).toEqual({ uri: "at://did:plc:def456/app.bsky.feed.post/post2" });
  });

  it("supports custom BSKY_SERVICE with trailing slashes stripped and clamps limit to 1..100", async () => {
    const urls: string[] = [];
    const res = await blueskyAdapter.search(
      makeCtx(
        (async (input: string | URL | Request) => {
          const url = String(input);
          urls.push(url);
          if (url.endsWith(".createSession")) {
            return sessionResponse();
          }
          return new Response(JSON.stringify({ posts: [] }), { status: 200 });
        }) as typeof fetch,
        {
          limit: 250,
          config: {
            BSKY_HANDLE: "alice.bsky.social",
            BSKY_APP_PASSWORD: SECRET_PASSWORD,
            BSKY_SERVICE: "https://pds.example.com///",
          },
        },
      ),
    );

    expect(urls[0]).toBe("https://pds.example.com/xrpc/com.atproto.server.createSession");
    const searchUrl = new URL(urls[1] ?? "");
    expect(searchUrl.origin + searchUrl.pathname).toBe(
      "https://pds.example.com/xrpc/app.bsky.feed.searchPosts",
    );
    expect(searchUrl.searchParams.get("limit")).toBe("100");
    expect(res.status.state).toBe("no-results");
    expect(res.items).toEqual([]);
  });

  it("returns auth-failed on createSession 400/401/403 without leaking password or response body", async () => {
    for (const status of [400, 401, 403]) {
      const res = await blueskyAdapter.search(
        makeCtx(
          (async () =>
            new Response(
              JSON.stringify({
                error: "AuthenticationRequired",
                message: `bad password ${SECRET_PASSWORD} token ${SECRET_JWT}`,
              }),
              { status },
            )) as typeof fetch,
        ),
      );
      expect(res.status.state).toBe("auth-failed");
      expect(res.status.detail).toBe(`bluesky: session authentication failed (HTTP ${status})`);
      expect(res.status.detail).not.toContain(SECRET_PASSWORD);
      expect(res.status.detail).not.toContain(SECRET_JWT);
    }
  });

  it("handles createSession 429, 5xx, 4xx, invalid JSON, and missing accessJwt", async () => {
    const rateLimited = await blueskyAdapter.search(
      makeCtx((async () => new Response("", { status: 429 })) as typeof fetch),
    );
    expect(rateLimited.status.state).toBe("rate-limited");

    const serverErr = await blueskyAdapter.search(
      makeCtx((async () => new Response("", { status: 503 })) as typeof fetch),
    );
    expect(serverErr.status.state).toBe("unreachable");

    const clientErr = await blueskyAdapter.search(
      makeCtx((async () => new Response("", { status: 418 })) as typeof fetch),
    );
    expect(clientErr.status.state).toBe("error");

    const badJson = await blueskyAdapter.search(
      makeCtx((async () => new Response("not json", { status: 200 })) as typeof fetch),
    );
    expect(badJson.status.state).toBe("schema-drift");

    const noJwt = await blueskyAdapter.search(
      makeCtx((async () => new Response(JSON.stringify({ accessJwt: "" }), { status: 200 })) as typeof fetch),
    );
    expect(noJwt.status.state).toBe("schema-drift");
  });

  it("returns auth-failed on searchPosts 401/403 without leaking accessJwt or password", async () => {
    for (const status of [401, 403]) {
      const res = await blueskyAdapter.search(
        makeCtx((async (input: string | URL | Request) => {
          if (String(input).endsWith(".createSession")) {
            return sessionResponse();
          }
          return new Response(`denied ${SECRET_JWT} ${SECRET_PASSWORD}`, { status });
        }) as typeof fetch),
      );
      expect(res.status.state).toBe("auth-failed");
      expect(res.status.detail).not.toContain(SECRET_JWT);
      expect(res.status.detail).not.toContain(SECRET_PASSWORD);
    }
  });

  it("handles searchPosts 429, invalid JSON, non-array posts, and out-of-window no-results", async () => {
    const withSession = (searchRes: () => Response) =>
      (async (input: string | URL | Request) => {
        if (String(input).endsWith(".createSession")) {
          return sessionResponse();
        }
        return searchRes();
      }) as typeof fetch;

    expect(
      (await blueskyAdapter.search(makeCtx(withSession(() => new Response("", { status: 429 }))))).status
        .state,
    ).toBe("rate-limited");

    expect(
      (await blueskyAdapter.search(makeCtx(withSession(() => new Response("oops", { status: 200 }))))).status
        .state,
    ).toBe("schema-drift");

    expect(
      (
        await blueskyAdapter.search(
          makeCtx(withSession(() => new Response(JSON.stringify({ posts: "nope" }), { status: 200 }))),
        )
      ).status.state,
    ).toBe("schema-drift");

    const allOutOfWindow = await blueskyAdapter.search(
      makeCtx(
        withSession(
          () =>
            new Response(
              JSON.stringify({
                posts: [
                  {
                    uri: "at://did:plc:old/app.bsky.feed.post/1",
                    author: { handle: "old.bsky.social" },
                    record: { text: "old", createdAt: "2020-01-01T00:00:00.000Z" },
                  },
                ],
              }),
              { status: 200 },
            ),
        ),
      ),
    );
    expect(allOutOfWindow.status.state).toBe("no-results");
    expect(allOutOfWindow.items).toEqual([]);
  });

  it("returns unreachable on network errors with secrets redacted, and timeout on abort", async () => {
    const netErr = await blueskyAdapter.search(
      makeCtx((async (input: string | URL | Request) => {
        if (String(input).endsWith(".createSession")) {
          return sessionResponse();
        }
        throw new TypeError(`fetch failed for Bearer ${SECRET_JWT} password=${SECRET_PASSWORD}`);
      }) as typeof fetch),
    );
    expect(netErr.status.state).toBe("unreachable");
    expect(netErr.status.detail).not.toContain(SECRET_JWT);
    expect(netErr.status.detail).not.toContain(SECRET_PASSWORD);

    const controller = new AbortController();
    const timeout = await blueskyAdapter.search(
      makeCtx(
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
