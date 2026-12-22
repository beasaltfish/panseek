import { describe, expect, it, vi } from "vitest";
import { xiaohongshuAdapter } from "../../src/adapters/xiaohongshu/index.js";
import type { SearchContext } from "../../src/core/types.js";

function makeCtx(overrides: Partial<SearchContext> = {}): SearchContext {
  return {
    query: "typescript",
    since: "2026-11-22",
    until: "2026-12-22",
    today: "2026-12-22",
    limit: 5,
    depth: "default",
    signal: new AbortController().signal,
    config: {},
    fetch: (async () => new Response(JSON.stringify({ data: { feeds: [] } }))) as typeof fetch,
    log: () => {},
    webSearch: async () => ({ items: [], state: "no-results" }),
    ...overrides,
  };
}

const DEC_10_MS = Date.parse("2026-12-10T08:00:00.000Z");
const DEC_15_SEC = Math.floor(Date.parse("2026-12-15T09:00:00.000Z") / 1000);
const OLD_MS = Date.parse("2026-01-01T00:00:00.000Z");

describe("xiaohongshuAdapter", () => {
  it("exposes expected adapter metadata", () => {
    expect(xiaohongshuAdapter.name).toBe("xiaohongshu");
    expect(xiaohongshuAdapter.displayName).toBe("Xiaohongshu");
    expect(xiaohongshuAdapter.description).toBe("Xiaohongshu notes via local xiaohongshu-mcp service");
    expect(xiaohongshuAdapter.aliases).toEqual(["xhs"]);
    expect(xiaohongshuAdapter.tier).toBe(2);
    expect(xiaohongshuAdapter.runtime).toBe("any");
    expect(xiaohongshuAdapter.requirements).toEqual({
      anyOf: [
        {
          service: {
            name: "xiaohongshu-mcp",
            defaultUrl: "http://localhost:18060",
            envUrlVar: "XIAOHONGSHU_API_BASE",
          },
        },
      ],
      optionalEnv: ["XIAOHONGSHU_API_BASE"],
    });
  });

  it("posts keyword search to default base URL and maps noteCard nested and flat items with engagement parsing", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe("http://localhost:18060/api/v1/feeds/search");
      expect(init?.method).toBe("POST");
      const headers = new Headers(init?.headers);
      expect(headers.get("Content-Type")).toBe("application/json");
      expect(headers.get("Accept")).toBe("application/json");
      expect(JSON.parse(String(init?.body))).toEqual({ keyword: "typescript" });

      return new Response(
        JSON.stringify({
          success: true,
          data: {
            feeds: [
              {
                id: "note_1",
                noteCard: {
                  noteId: "note_1",
                  displayTitle: "TypeScript 工程化实践",
                  desc: "Sharing tips on strict tsconfig and biome",
                  user: {
                    nickname: "前端小王",
                    userId: "u_123",
                  },
                  interactInfo: {
                    likedCount: "1.2k",
                    commentCount: "128",
                    collectedCount: "1.2万",
                  },
                  time: DEC_10_MS,
                },
              },
              {
                id: "note_2",
                title: "Flat Feed Note",
                desc: "Uses epoch seconds and snake_case counts",
                user: { nickName: "Flat Author" },
                interactInfo: {
                  liked_count: 42,
                  comment_count: "7",
                  collected_count: "50",
                },
                lastUpdateTime: DEC_15_SEC,
              },
              {
                id: "note_undated",
                noteCard: {
                  displayTitle: "Undated Note",
                  user: { nickname: "Mystery" },
                },
              },
              {
                id: "note_old",
                noteCard: {
                  displayTitle: "Old Note",
                  time: OLD_MS,
                },
              },
            ],
          },
        }),
      );
    });

    const res = await xiaohongshuAdapter.search(makeCtx({ fetch: fetchMock }));

    expect(res.status).toEqual({
      source: "xiaohongshu",
      state: "ok",
      attempted: true,
      itemCount: 3,
    });
    expect(res.items[0]).toEqual({
      source: "xiaohongshu",
      id: "note_1",
      url: "https://www.xiaohongshu.com/explore/note_1",
      title: "TypeScript 工程化实践",
      snippet: "Sharing tips on strict tsconfig and biome",
      author: { displayName: "前端小王", handle: "u_123" },
      publishedAt: "2026-12-10T08:00:00.000Z",
      engagement: {
        likes: 1200,
        comments: 128,
        raw: { collects: 12000 },
      },
    });
    expect(res.items[1]).toEqual({
      source: "xiaohongshu",
      id: "note_2",
      url: "https://www.xiaohongshu.com/explore/note_2",
      title: "Flat Feed Note",
      snippet: "Uses epoch seconds and snake_case counts",
      author: { displayName: "Flat Author" },
      publishedAt: "2026-12-15T09:00:00.000Z",
      engagement: {
        likes: 42,
        comments: 7,
        raw: { collects: 50 },
      },
    });
    expect(res.items[2]).toMatchObject({
      source: "xiaohongshu",
      id: "note_undated",
      title: "Undated Note",
      metadata: { dateUnknown: true },
    });
    expect(res.items[2]?.publishedAt).toBeUndefined();
  });

  it("drops undated notes when window does not include today", async () => {
    const res = await xiaohongshuAdapter.search(
      makeCtx({
        since: "2026-01-01",
        until: "2026-01-31",
        today: "2026-12-22",
        fetch: async () =>
          new Response(
            JSON.stringify({
              feeds: [
                {
                  id: "undated",
                  noteCard: { displayTitle: "No timestamp" },
                },
              ],
            }),
          ),
      }),
    );

    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("no-results");
    expect(res.status.itemCount).toBe(0);
  });

  it("honors custom XIAOHONGSHU_API_BASE with trailing slashes and rejects invalid URL", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      expect(String(input)).toBe("http://127.0.0.1:28080/api/v1/feeds/search");
      return new Response(JSON.stringify({ data: [] }));
    });
    const okRes = await xiaohongshuAdapter.search(
      makeCtx({
        config: { XIAOHONGSHU_API_BASE: "http://127.0.0.1:28080///" },
        fetch: fetchMock,
      }),
    );
    expect(okRes.status.state).toBe("no-results");

    const badRes = await xiaohongshuAdapter.search(
      makeCtx({
        config: { XIAOHONGSHU_API_BASE: "ftp://invalid.local" },
      }),
    );
    expect(badRes.items).toEqual([]);
    expect(badRes.status).toEqual({
      source: "xiaohongshu",
      state: "error",
      attempted: false,
      itemCount: 0,
      detail: "invalid XIAOHONGSHU_API_BASE URL",
    });
  });

  it("classifies auth-failed, logged-out payload, rate-limited, unreachable, timeout, and schema-drift honestly", async () => {
    const r401 = await xiaohongshuAdapter.search(
      makeCtx({ fetch: async () => new Response("unauthorized", { status: 401 }) }),
    );
    expect(r401.status.state).toBe("auth-failed");

    const rLoggedOut = await xiaohongshuAdapter.search(
      makeCtx({
        fetch: async () =>
          new Response(JSON.stringify({ success: false, error: "User is not logged in; please scan QR" })),
      }),
    );
    expect(rLoggedOut.status.state).toBe("auth-failed");

    const rOtherErr = await xiaohongshuAdapter.search(
      makeCtx({
        fetch: async () => new Response(JSON.stringify({ success: false, message: "internal failure" })),
      }),
    );
    expect(rOtherErr.status.state).toBe("error");

    const r429 = await xiaohongshuAdapter.search(
      makeCtx({ fetch: async () => new Response("rate limited", { status: 429 }) }),
    );
    expect(r429.status.state).toBe("rate-limited");

    const r500 = await xiaohongshuAdapter.search(
      makeCtx({ fetch: async () => new Response("boom", { status: 502 }) }),
    );
    expect(r500.status.state).toBe("unreachable");

    const rNet = await xiaohongshuAdapter.search(
      makeCtx({
        fetch: async () => {
          throw new TypeError("ECONNREFUSED");
        },
      }),
    );
    expect(rNet.status.state).toBe("unreachable");

    const controller = new AbortController();
    const rAbort = await xiaohongshuAdapter.search(
      makeCtx({
        signal: controller.signal,
        fetch: async () => {
          controller.abort();
          const err = new Error("aborted");
          err.name = "AbortError";
          throw err;
        },
      }),
    );
    expect(rAbort.status.state).toBe("timeout");

    const rBadJson = await xiaohongshuAdapter.search(
      makeCtx({ fetch: async () => new Response("not-json") }),
    );
    expect(rBadJson.status.state).toBe("schema-drift");

    const rNoArray = await xiaohongshuAdapter.search(
      makeCtx({ fetch: async () => new Response(JSON.stringify({ data: { foo: "bar" } })) }),
    );
    expect(rNoArray.status.state).toBe("schema-drift");
  });
});
