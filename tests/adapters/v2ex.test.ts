import { describe, expect, it } from "vitest";
import { v2exAdapter } from "../../src/adapters/v2ex/index.js";
import { DEFAULT_MAX_BODY_BYTES } from "../../src/core/http.js";
import type { SearchContext } from "../../src/core/types.js";

const ctx = (fetchImpl: typeof fetch, overrides?: Partial<SearchContext>): SearchContext => ({
  query: 'hello "v2ex"',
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

const HITS = {
  hits: [
    {
      _source: {
        id: 101,
        title: " V2EX <b>标题</b> &amp; test ",
        content: " 第一行\n第二行 ",
        created: "2026-12-20T10:00:00Z",
        member: "alice",
        node: "tech",
        replies: 1,
      },
    },
    {
      _source: {
        id: 102,
        title: "Old topic",
        content: "too old",
        created: "2026-11-01T10:00:00Z",
        member: "old",
        replies: 99,
      },
    },
    {
      _source: {
        id: 103,
        title: "No date",
        content: "missing date",
        member: "nodate",
        replies: 50,
      },
    },
    {
      _source: {
        id: 104,
        title: "",
        content: "Only content topic",
        created: "2026-12-21T10:00:00Z",
        member: "bob",
        replies: 2,
      },
    },
  ],
};

describe("v2exAdapter", () => {
  it("exposes expected metadata", () => {
    expect(v2exAdapter.name).toBe("v2ex");
    expect(v2exAdapter.displayName).toBe("V2EX");
    expect(v2exAdapter.aliases).toEqual(["v2"]);
    expect(v2exAdapter.tier).toBe(0);
    expect(v2exAdapter.runtime).toBe("any");
    expect(v2exAdapter.requirements).toEqual({});
  });

  it("searches SOV2EX with window params, maps hits, filters window, and blends relevance with replies", async () => {
    const urls: string[] = [];
    const res = await v2exAdapter.search(
      ctx(
        (async (input: string | URL) => {
          const u = String(input);
          urls.push(u);
          if (u.includes("/api/replies/show.json")) {
            return jsonResponse([]);
          }
          return jsonResponse(HITS);
        }) as typeof fetch,
        { depth: "quick" },
      ),
    );

    expect(urls).toHaveLength(1);
    const searchUrl = new URL(urls[0] ?? "");
    expect(searchUrl.origin + searchUrl.pathname).toBe("https://www.sov2ex.com/api/search");
    expect(searchUrl.searchParams.get("q")).toBe("hello v2ex");
    expect(searchUrl.searchParams.get("operator")).toBe("and");
    expect(searchUrl.searchParams.get("sort")).toBe("sumup");
    expect(searchUrl.searchParams.get("size")).toBe("40");
    expect(searchUrl.searchParams.get("gte")).toBe(String(Date.parse("2026-12-01T00:00:00Z") / 1000));
    expect(searchUrl.searchParams.get("lte")).toBe(String(Date.parse("2026-12-22T23:59:59Z") / 1000));

    expect(res.status).toMatchObject({ source: "v2ex", state: "ok", attempted: true, itemCount: 2 });
    expect(res.items.map((item) => item.id)).toEqual(["101", "104"]);
    expect(res.items[0]).toMatchObject({
      source: "v2ex",
      id: "101",
      url: "https://www.v2ex.com/t/101",
      title: "V2EX 标题 & test",
      snippet: "第一行 第二行",
      author: { handle: "alice" },
      publishedAt: "2026-12-20T10:00:00.000Z",
      engagement: { comments: 1 },
      metadata: { node: "tech" },
    });
    expect(res.items[1]).toMatchObject({
      id: "104",
      title: "Only content topic",
      author: { handle: "bob" },
      engagement: { comments: 2 },
    });
  });

  it("blends relevance rank with reply count so nearby topics boost but far-down viral topics do not jump to #1", async () => {
    const hits = [
      {
        _source: {
          id: 1,
          title: "Rel 1",
          content: "c",
          created: "2026-12-20T10:00:00Z",
          member: "u1",
          replies: 0,
        },
      },
      {
        _source: {
          id: 2,
          title: "Rel 2",
          content: "c",
          created: "2026-12-20T10:00:00Z",
          member: "u2",
          replies: 50,
        },
      },
      {
        _source: {
          id: 3,
          title: "Rel 3",
          content: "c",
          created: "2026-12-20T10:00:00Z",
          member: "u3",
          replies: 10,
        },
      },
      ...Array.from({ length: 26 }, (_, i) => ({
        _source: {
          id: i + 4,
          title: `Rel ${i + 4}`,
          content: "c",
          created: "2026-12-20T10:00:00Z",
          member: `u${i + 4}`,
          replies: 1,
        },
      })),
      {
        _source: {
          id: 30,
          title: "Rel 30",
          content: "c",
          created: "2026-12-20T10:00:00Z",
          member: "u30",
          replies: 500,
        },
      },
    ];
    const res = await v2exAdapter.search(
      ctx((async () => jsonResponse({ hits })) as typeof fetch, { depth: "quick", limit: 35 }),
    );
    const ids = res.items.map((item) => item.id);
    expect(ids.indexOf("2")).toBeLessThan(ids.indexOf("1"));
    expect(ids.indexOf("1")).toBeLessThan(ids.indexOf("30"));
  });

  it("respects ctx.limit after blended sorting and enriches top topics with replies", async () => {
    const urls: string[] = [];
    const res = await v2exAdapter.search(
      ctx((async (input: string | URL) => {
        const u = String(input);
        urls.push(u);
        if (u.includes("topic_id=101")) {
          return jsonResponse([
            { content: "<b>Great</b> topic", member: { username: "carol" } },
            { content: "own reply", member: { username: "alice" } },
            { content: "@carol reply text", member: { username: "dave" } },
            { content: "   ", member: { username: "empty" } },
          ]);
        }
        if (u.includes("topic_id=104")) {
          return jsonResponse([{ content: "Nice", member: { username: "erin" } }]);
        }
        return jsonResponse(HITS);
      }) as typeof fetch),
    );

    expect(urls.filter((u) => u.includes("show.json"))).toHaveLength(2);
    expect(res.items[0]?.metadata?.topComments).toEqual(["Great topic", "reply text"]);
    expect(res.items[0]?.engagement).toEqual({ comments: 4 });
    expect(res.items[1]?.metadata?.topComments).toEqual(["Nice"]);
    expect(res.items[1]?.engagement).toEqual({ comments: 2 });

    const limited = await v2exAdapter.search(
      ctx(
        (async (input: string | URL) => {
          if (String(input).includes("show.json")) {
            return jsonResponse([]);
          }
          return jsonResponse(HITS);
        }) as typeof fetch,
        { limit: 1, depth: "quick" },
      ),
    );
    expect(limited.items.map((item) => item.id)).toEqual(["101"]);
  });

  it("does not enrich replies in quick depth or when search fails", async () => {
    const urls: string[] = [];
    const res = await v2exAdapter.search(
      ctx(
        (async (input: string | URL) => {
          urls.push(String(input));
          return jsonResponse(HITS);
        }) as typeof fetch,
        { depth: "quick" },
      ),
    );
    expect(urls.some((u) => u.includes("show.json"))).toBe(false);
    expect(res.items[0]?.metadata?.topComments).toBeUndefined();
  });

  it("maps search failure statuses honestly", async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [async () => new Response("{}", { status: 429, headers: { "Retry-After": "0" } }), "rate-limited"],
      [async () => new Response("{}", { status: 401 }), "auth-failed"],
      [async () => new Response("bad", { status: 500 }), "error"],
      [async () => new Response("not json", { status: 200 }), "schema-drift"],
      [async () => jsonResponse({ message: "rejected" }), "error"],
      [async () => jsonResponse({ hits: "not-array" }), "schema-drift"],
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
      const res = await v2exAdapter.search(ctx(handler as unknown as typeof fetch));
      expect(res.status.state).toBe(expected);
    }

    const unreachable = await v2exAdapter.search(
      ctx((async () => {
        throw new TypeError("offline");
      }) as typeof fetch),
    );
    expect(unreachable.status.state).toBe("unreachable");

    const controller = new AbortController();
    controller.abort(new Error("timed out"));
    const timeout = await v2exAdapter.search(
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
