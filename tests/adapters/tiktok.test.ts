import { describe, expect, it, vi } from "vitest";
import { tiktokAdapter } from "../../src/adapters/tiktok/index.js";
import type { SearchContext, WebResult, WebSearchOutcome } from "../../src/core/types.js";

function makeCtx(overrides: Partial<SearchContext> = {}): SearchContext {
  return {
    query: "typescript tips",
    since: "2026-11-22",
    until: "2026-12-22",
    today: "2026-12-22",
    limit: 5,
    depth: "default",
    signal: new AbortController().signal,
    config: {},
    fetch: (async () => new Response(JSON.stringify({ search_item_list: [] }))) as typeof fetch,
    log: () => {},
    webSearch: async () => ({ items: [], state: "no-results" }),
    ...overrides,
  };
}

const DEC_10_EPOCH = Math.floor(Date.parse("2026-12-10T15:30:00.000Z") / 1000);
const OLD_EPOCH = Math.floor(Date.parse("2026-01-01T00:00:00.000Z") / 1000);

function webRow(overrides: Partial<WebResult>): WebResult {
  return {
    title: "TikTok web video",
    url: "https://www.tiktok.com/@alice/video/7400000000000000001",
    snippet: "Discovered TikTok snippet",
    ...overrides,
  };
}

describe("tiktokAdapter", () => {
  it("exposes expected adapter metadata", () => {
    expect(tiktokAdapter.name).toBe("tiktok");
    expect(tiktokAdapter.displayName).toBe("TikTok");
    expect(tiktokAdapter.description).toBe(
      "TikTok videos via ScrapeCreators API or keyless web discovery + yt-dlp",
    );
    expect(tiktokAdapter.aliases).toEqual(["tt"]);
    expect(tiktokAdapter.tier).toBe(2);
    expect(tiktokAdapter.runtime).toBe("any");
    expect(tiktokAdapter.defaultTimeoutMs).toBe(120_000);
    expect(tiktokAdapter.requirements).toEqual({
      anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }],
    });
  });

  describe("ScrapeCreators API mode", () => {
    it("queries ScrapeCreators with x-api-key, maps aweme_info & flat video objects, and filters window", async () => {
      const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        expect(url).toBe("https://api.scrapecreators.com/v1/tiktok/search/keyword?query=typescript%20tips");
        const headers = new Headers(init?.headers);
        expect(headers.get("x-api-key")).toBe("sc_secret_key_12345");
        expect(headers.get("Accept")).toBe("application/json");
        expect(init?.signal).toBeInstanceOf(AbortSignal);

        return new Response(
          JSON.stringify({
            search_item_list: [
              {
                aweme_info: {
                  aweme_id: "74001",
                  desc: "TypeScript 5.8 trick\nSecond line with extra   spaces",
                  share_url: "https://www.tiktok.com/@tsdev/video/74001?is_from_webapp=1",
                  create_time: DEC_10_EPOCH,
                  author: {
                    unique_id: "tsdev",
                    nickname: "TS Dev",
                  },
                  statistics: {
                    play_count: 15000,
                    digg_count: 1200,
                    comment_count: 45,
                    share_count: 89,
                  },
                },
              },
              {
                id: "74002",
                desc: "x".repeat(600),
                create_time: "2026-12-15T10:00:00.000Z",
                author: {
                  unique_id: "coder",
                  nickname: "Coder",
                },
                statistics: {
                  play_count: 500,
                  digg_count: 30,
                },
              },
              {
                aweme_info: {
                  aweme_id: "74003",
                  desc: "Old video out of window",
                  create_time: OLD_EPOCH,
                  author: { unique_id: "olduser" },
                  statistics: { play_count: 999 },
                },
              },
              {
                aweme_info: {
                  aweme_id: "74004",
                  desc: "Undated video dropped in API mode",
                  author: { unique_id: "nodate" },
                },
              },
            ],
          }),
        );
      });

      const res = await tiktokAdapter.search(
        makeCtx({
          config: { SCRAPECREATORS_API_KEY: "sc_secret_key_12345" },
          fetch: fetchMock,
        }),
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(res.status).toEqual({
        source: "tiktok",
        state: "ok",
        attempted: true,
        itemCount: 2,
      });
      expect(res.items).toHaveLength(2);
      expect(res.items[0]).toEqual({
        source: "tiktok",
        id: "74001",
        url: "https://www.tiktok.com/@tsdev/video/74001?is_from_webapp=1",
        title: "TypeScript 5.8 trick",
        snippet: "TypeScript 5.8 trick Second line with extra spaces",
        author: { handle: "tsdev", displayName: "TS Dev" },
        publishedAt: "2026-12-10T15:30:00.000Z",
        engagement: {
          views: 15000,
          likes: 1200,
          comments: 45,
          reposts: 89,
        },
      });
      expect(res.items[1]?.id).toBe("74002");
      expect(res.items[1]?.url).toBe("https://www.tiktok.com/@coder/video/74002");
      expect(res.items[1]?.title.length).toBeLessThanOrEqual(120);
      expect(res.items[1]?.snippet.length).toBeLessThanOrEqual(500);
      expect(res.items[1]?.engagement).toEqual({ views: 500, likes: 30 });
    });

    it("supports data and videos payload arrays and respects limit", async () => {
      const fetchData: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "1", desc: "One", create_time: DEC_10_EPOCH, author: { unique_id: "u1" } },
              { id: "2", desc: "Two", create_time: DEC_10_EPOCH, author: { unique_id: "u2" } },
            ],
          }),
        );
      const resData = await tiktokAdapter.search(
        makeCtx({ limit: 1, config: { SCRAPECREATORS_API_KEY: "key123456" }, fetch: fetchData }),
      );
      expect(resData.status.state).toBe("ok");
      expect(resData.items).toHaveLength(1);
      expect(resData.items[0]?.id).toBe("1");

      const fetchVideos: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            videos: [{ id: "v1", desc: "Vid", create_time: DEC_10_EPOCH, author: { unique_id: "u3" } }],
          }),
        );
      const resVideos = await tiktokAdapter.search(
        makeCtx({ config: { SCRAPECREATORS_API_KEY: "key123456" }, fetch: fetchVideos }),
      );
      expect(resVideos.status.state).toBe("ok");
      expect(resVideos.items.map((i) => i.id)).toEqual(["v1"]);
    });

    it("returns auth-failed on 401/403 without leaking SCRAPECREATORS_API_KEY", async () => {
      const secret = "sc_super_secret_token_xyz";
      for (const status of [401, 403]) {
        const res = await tiktokAdapter.search(
          makeCtx({
            config: { SCRAPECREATORS_API_KEY: secret },
            fetch: async () => new Response(`bad key ${secret}`, { status }),
          }),
        );
        expect(res.items).toEqual([]);
        expect(res.status.state).toBe("auth-failed");
        expect(res.status.attempted).toBe(true);
        expect(res.status.detail ?? "").not.toContain(secret);
      }
    });

    it("returns rate-limited on 429, unreachable on 5xx/network error, timeout on abort, schema-drift on bad payload, and no-results when none match", async () => {
      const secret = "sc_secret_for_errors";
      const cfg = { SCRAPECREATORS_API_KEY: secret };

      const r429 = await tiktokAdapter.search(
        makeCtx({ config: cfg, fetch: async () => new Response("slow down", { status: 429 }) }),
      );
      expect(r429.status.state).toBe("rate-limited");

      const r500 = await tiktokAdapter.search(
        makeCtx({ config: cfg, fetch: async () => new Response("boom", { status: 503 }) }),
      );
      expect(r500.status.state).toBe("unreachable");

      const rNet = await tiktokAdapter.search(
        makeCtx({
          config: cfg,
          fetch: async () => {
            throw new TypeError(`connection failed for ${secret}`);
          },
        }),
      );
      expect(rNet.status.state).toBe("unreachable");
      expect(rNet.status.detail ?? "").not.toContain(secret);

      const controller = new AbortController();
      const rAbort = await tiktokAdapter.search(
        makeCtx({
          config: cfg,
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

      const rBadJson = await tiktokAdapter.search(
        makeCtx({ config: cfg, fetch: async () => new Response("not-json") }),
      );
      expect(rBadJson.status.state).toBe("schema-drift");

      const rBadShape = await tiktokAdapter.search(
        makeCtx({ config: cfg, fetch: async () => new Response(JSON.stringify({ unexpected: true })) }),
      );
      expect(rBadShape.status.state).toBe("schema-drift");

      const rEmpty = await tiktokAdapter.search(
        makeCtx({
          config: cfg,
          fetch: async () =>
            new Response(
              JSON.stringify({
                search_item_list: [{ aweme_info: { aweme_id: "old", desc: "old", create_time: OLD_EPOCH } }],
              }),
            ),
        }),
      );
      expect(rEmpty.status.state).toBe("no-results");
      expect(rEmpty.status.itemCount).toBe(0);
      expect(rEmpty.items).toEqual([]);
    });

    it("rejects non-http share_url and falls back to canonical tiktok URL", async () => {
      const res = await tiktokAdapter.search(
        makeCtx({
          config: { SCRAPECREATORS_API_KEY: "key123456" },
          fetch: async () =>
            new Response(
              JSON.stringify({
                data: [
                  {
                    id: "999",
                    desc: "Safe URL test",
                    share_url: "javascript:alert(1)",
                    create_time: DEC_10_EPOCH,
                    author: { unique_id: "safeuser" },
                  },
                ],
              }),
            ),
        }),
      );
      expect(res.items[0]?.url).toBe("https://www.tiktok.com/@safeuser/video/999");
    });
  });

  describe("keyless fallback mode", () => {
    it("returns skipped-unconfigured when SCRAPECREATORS_API_KEY and ctx.exec are both absent", async () => {
      const res = await tiktokAdapter.search(makeCtx({ config: {}, exec: undefined }));
      expect(res.items).toEqual([]);
      expect(res.status.state).toBe("skipped-unconfigured");
      expect(res.status.attempted).toBe(false);
      expect(res.status.detail).toContain("SCRAPECREATORS_API_KEY");
      expect(res.status.detail).toContain("yt-dlp");
    });

    it("discovers tiktok video URLs via webSearch, deduplicates, enriches with yt-dlp, and filters window", async () => {
      const webSearch = vi.fn<SearchContext["webSearch"]>(async () => ({
        state: "ok",
        items: [
          webRow({ url: "https://www.tiktok.com/@alice/video/111?lang=en", title: "Alice web" }),
          webRow({ url: "https://m.tiktok.com/@alice/video/111", title: "Dup mobile" }),
          webRow({ url: "https://www.tiktok.com/@alice", title: "Profile page skipped" }),
          webRow({ url: "https://www.tiktok.com/@bob/video/222", title: "Bob web" }),
          webRow({ url: "https://www.tiktok.com/@old/video/333", title: "Old web" }),
        ],
      }));

      const execMock = vi.fn<NonNullable<SearchContext["exec"]>>(async (_cmd, args) => {
        const url = args[0] ?? "";
        if (url.includes("/111")) {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              id: "111",
              title: "Alice Enriched",
              description: "Great TS tip",
              uploader_id: "alice",
              uploader: "Alice Smith",
              timestamp: DEC_10_EPOCH,
              view_count: 4200,
              like_count: 300,
              comment_count: 15,
              repost_count: 9,
            }),
          };
        }
        if (url.includes("/222")) {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              id: "222",
              description: "Bob uses upload_date",
              uploader: "Bob",
              upload_date: "20261218",
              view_count: 100,
            }),
          };
        }
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            id: "333",
            title: "Too old",
            upload_date: "20250101",
          }),
        };
      });

      const res = await tiktokAdapter.search(makeCtx({ limit: 5, webSearch, exec: execMock }));

      expect(webSearch).toHaveBeenCalledWith("typescript tips", {
        count: 10,
        site: "tiktok.com",
      });
      expect(execMock).toHaveBeenCalledTimes(3);
      expect(execMock).toHaveBeenNthCalledWith(
        1,
        "yt-dlp",
        ["https://www.tiktok.com/@alice/video/111", "--dump-json", "--skip-download", "--no-warnings"],
        { signal: expect.any(AbortSignal) },
      );

      expect(res.status).toEqual({
        source: "tiktok",
        state: "ok",
        attempted: true,
        itemCount: 2,
      });
      expect(res.items[0]).toEqual({
        source: "tiktok",
        id: "111",
        url: "https://www.tiktok.com/@alice/video/111",
        title: "Alice Enriched",
        snippet: "Great TS tip",
        author: { handle: "alice", displayName: "Alice Smith" },
        publishedAt: "2026-12-10T15:30:00.000Z",
        engagement: { views: 4200, likes: 300, comments: 15, reposts: 9 },
        metadata: { enriched: true },
      });
      expect(res.items[1]?.id).toBe("222");
      expect(res.items[1]?.publishedAt).toBe("2026-12-18T00:00:00.000Z");
      expect(res.items[1]?.engagement).toEqual({ views: 100 });
    });

    it("keeps discovered web row with dateUnknown and returns partial when yt-dlp fails and window includes today", async () => {
      const execMock = vi.fn<NonNullable<SearchContext["exec"]>>(async (_cmd, args) => {
        if ((args[0] ?? "").includes("/111")) {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              id: "111",
              title: "Enriched ok",
              timestamp: DEC_10_EPOCH,
              uploader_id: "alice",
            }),
          };
        }
        return { code: 1, stderr: "blocked by tiktok", stdout: "" };
      });

      const res = await tiktokAdapter.search(
        makeCtx({
          since: "2026-11-22",
          until: "2026-12-22",
          today: "2026-12-22",
          exec: execMock,
          webSearch: async () => ({
            state: "ok",
            items: [
              webRow({ url: "https://www.tiktok.com/@alice/video/111", title: "Alice" }),
              webRow({
                url: "https://www.tiktok.com/@bob/video/222",
                title: "Bob web title",
                snippet: "Bob snippet",
              }),
            ],
          }),
        }),
      );

      expect(res.status.state).toBe("partial");
      expect(res.status.itemCount).toBe(2);
      expect(res.items[0]?.metadata).toEqual({ enriched: true });
      expect(res.items[1]).toMatchObject({
        source: "tiktok",
        id: "222",
        url: "https://www.tiktok.com/@bob/video/222",
        title: "Bob web title",
        snippet: "Bob snippet",
        author: { handle: "bob" },
        metadata: { dateUnknown: true, enriched: false },
      });
    });

    it("returns honest error (not no-results) when all yt-dlp calls fail on a historical window", async () => {
      const execMock = vi.fn<NonNullable<SearchContext["exec"]>>(async () => ({
        code: 1,
        stderr: "network error",
        stdout: "",
      }));

      const res = await tiktokAdapter.search(
        makeCtx({
          since: "2026-01-01",
          until: "2026-01-31",
          today: "2026-12-22",
          exec: execMock,
          webSearch: async () => ({
            state: "ok",
            items: [webRow({ url: "https://www.tiktok.com/@bob/video/222", title: "Bob web" })],
          }),
        }),
      );

      expect(res.items).toEqual([]);
      expect(res.status.state).toBe("error");
      expect(res.status.detail).toContain("network error");
    });

    it("passes through webSearch failure states when 0 items are returned", async () => {
      const states: Array<WebSearchOutcome["state"]> = [
        "rate-limited",
        "unreachable",
        "timeout",
        "auth-failed",
        "error",
        "schema-drift",
        "skipped-unconfigured",
      ];
      for (const state of states) {
        const execMock = vi.fn<NonNullable<SearchContext["exec"]>>();
        const res = await tiktokAdapter.search(
          makeCtx({
            exec: execMock,
            webSearch: async () => ({ items: [], state, detail: `web ${state}` }),
          }),
        );
        expect(execMock).not.toHaveBeenCalled();
        expect(res.status.state).toBe(state);
        expect(res.status.detail).toBe(`web ${state}`);
      }
    });

    it("returns no-results or partial when webSearch yields 0 matching video URLs", async () => {
      const execMock = vi.fn<NonNullable<SearchContext["exec"]>>();
      const rOk = await tiktokAdapter.search(
        makeCtx({
          exec: execMock,
          webSearch: async () => ({
            state: "ok",
            items: [webRow({ url: "https://www.tiktok.com/@alice" })],
          }),
        }),
      );
      expect(rOk.status.state).toBe("no-results");
      expect(execMock).not.toHaveBeenCalled();

      const rPartial = await tiktokAdapter.search(
        makeCtx({
          exec: execMock,
          webSearch: async () => ({
            state: "partial",
            detail: "truncated",
            items: [webRow({ url: "https://www.tiktok.com/@alice" })],
          }),
        }),
      );
      expect(rPartial.status.state).toBe("partial");
      expect(rPartial.status.detail).toBe("truncated");
    });

    it("returns timeout when signal aborts during yt-dlp enrichment", async () => {
      const controller = new AbortController();
      const execMock = vi.fn<NonNullable<SearchContext["exec"]>>(async () => {
        controller.abort();
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      });
      const res = await tiktokAdapter.search(
        makeCtx({
          signal: controller.signal,
          exec: execMock,
          webSearch: async () => ({ state: "ok", items: [webRow({})] }),
        }),
      );
      expect(res.status.state).toBe("timeout");
      expect(res.items).toEqual([]);
    });
  });
});
