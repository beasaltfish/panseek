import { describe, expect, it } from "vitest";
import { juejinAdapter } from "../../src/adapters/juejin/index.js";
import { DEFAULT_MAX_BODY_BYTES } from "../../src/core/http.js";
import type { SearchContext } from "../../src/core/types.js";

const IN_WINDOW = Date.parse("2026-12-20T00:00:00Z") / 1000;
const OLD = Date.parse("2026-11-01T00:00:00Z") / 1000;

const ctx = (fetchImpl: typeof fetch, overrides?: Partial<SearchContext>): SearchContext => ({
  query: '掘金 "AI"',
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

const articleModel = (overrides: {
  id: string;
  title?: string;
  brief?: string;
  ctime?: number;
  likes?: number;
  comments?: number;
  views?: number;
  saves?: number;
}) => ({
  article_id: overrides.id,
  article_info: {
    article_id: overrides.id,
    title: overrides.title ?? `Article ${overrides.id}`,
    brief_content: overrides.brief ?? "brief",
    ctime: overrides.ctime ?? IN_WINDOW,
    digg_count: overrides.likes ?? 0,
    comment_count: overrides.comments ?? 0,
    view_count: overrides.views ?? 0,
    collect_count: overrides.saves ?? 0,
  },
  author_user_info: { user_id: 99, user_name: "作者" },
  tags: [{ tag_name: "AI" }],
});

const searchPage = (
  models: Record<string, unknown>[],
  extra: { has_more?: boolean; cursor?: string } = {},
) => ({
  err_no: 0,
  data: models.map((result_model) => ({ result_model })),
  has_more: extra.has_more ?? false,
  cursor: extra.cursor,
});

describe("juejinAdapter", () => {
  it("exposes expected metadata", () => {
    expect(juejinAdapter.name).toBe("juejin");
    expect(juejinAdapter.displayName).toBe("Juejin");
    expect(juejinAdapter.aliases).toEqual(["jj"]);
    expect(juejinAdapter.tier).toBe(0);
    expect(juejinAdapter.runtime).toBe("any");
    expect(juejinAdapter.requirements).toEqual({});
  });

  it("posts a cleaned query to the search endpoint and maps articles", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const res = await juejinAdapter.search(
      ctx(
        (async (input: string | URL, init?: RequestInit) => {
          requests.push({ url: String(input), init });
          return jsonResponse(
            searchPage([
              articleModel({
                id: "123",
                title: " <b>文章</b> &amp; 测试 ",
                brief: " 一段简介\n第二行 ",
                likes: 10,
                comments: 3,
                views: 100,
                saves: 5,
              }),
              articleModel({ id: "old", ctime: OLD }),
            ]),
          );
        }) as typeof fetch,
        { depth: "quick" },
      ),
    );

    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(new URL(request?.url ?? "").pathname).toBe("/search_api/v1/search");
    expect(new URL(request?.url ?? "").searchParams.get("aid")).toBe("2608");
    expect(request?.init?.method).toBe("POST");
    const body = JSON.parse(String(request?.init?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      key_word: "掘金 AI",
      id_type: 2,
      cursor: "0",
      limit: 20,
      search_type: 0,
      sort_type: 1,
      version: 1,
    });

    expect(res.status).toMatchObject({ source: "juejin", state: "ok", attempted: true, itemCount: 1 });
    expect(res.items[0]).toEqual({
      source: "juejin",
      id: "123",
      url: "https://juejin.cn/post/123",
      title: "文章 & 测试",
      snippet: "一段简介 第二行",
      author: { handle: "99", displayName: "作者" },
      publishedAt: new Date(IN_WINDOW * 1000).toISOString(),
      engagement: { likes: 10, comments: 3, views: 100, raw: { saves: 5 } },
      metadata: { articleId: "123", tags: ["AI"], briefContent: "一段简介 第二行", authorId: "99" },
    });
  });

  it("blends relevance with engagement mix, paginates, and reports partial on later-page failure", async () => {
    const cursors: string[] = [];
    const res = await juejinAdapter.search(
      ctx(
        (async (input: string | URL, init?: RequestInit) => {
          cursors.push(String((JSON.parse(String(init?.body)) as { cursor: string }).cursor));
          if (cursors.length === 1) {
            return jsonResponse(
              searchPage(
                [
                  articleModel({ id: "a", likes: 10, views: 0 }),
                  articleModel({ id: "b", likes: 0, views: 1000 }),
                ],
                { has_more: true, cursor: "next" },
              ),
            );
          }
          return jsonResponse(searchPage([articleModel({ id: "c", likes: 1, views: 10 })]));
        }) as typeof fetch,
        { depth: "default" },
      ),
    );
    expect(cursors).toEqual(["0", "next"]);
    expect(res.items.map((item) => item.id)).toEqual(["a", "b", "c"]);

    let calls = 0;
    const partial = await juejinAdapter.search(
      ctx(
        (async () => {
          calls += 1;
          if (calls === 1) {
            return jsonResponse(
              searchPage([articleModel({ id: "a", comments: 2 })], { has_more: true, cursor: "next" }),
            );
          }
          return new Response("down", { status: 500 });
        }) as typeof fetch,
        { depth: "default" },
      ),
    );
    expect(partial.status.state).toBe("partial");
    expect(partial.status.itemCount).toBe(1);
    expect(partial.items[0]?.id).toBe("a");
  });

  it("enriches top articles with filtered, like-sorted comments outside quick depth", async () => {
    const commentBodies: unknown[] = [];
    const res = await juejinAdapter.search(
      ctx((async (input: string | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.includes("/interact_api/v1/comment/list")) {
          commentBodies.push(JSON.parse(String(init?.body)));
          return jsonResponse({
            err_no: 0,
            data: [
              {
                comment_info: { comment_content: "Own comment", user_id: 99, digg_count: 99, bot_id: 0 },
                user_info: { user_id: 99, user_name: "作者" },
              },
              {
                comment_info: { comment_content: "Bot comment", user_id: 5, digg_count: 50, bot_id: 1 },
                user_info: { user_id: 5, user_name: "bot" },
              },
              {
                comment_info: { comment_content: "Top comment", user_id: 7, digg_count: 10, bot_id: 0 },
                user_info: { user_id: 7, user_name: "carol" },
              },
              {
                comment_info: { comment_content: "Second comment", user_id: 8, digg_count: 2, bot_id: 0 },
                user_info: { user_id: 8, user_name: "dave" },
              },
            ],
          });
        }
        return jsonResponse(searchPage([articleModel({ id: "123", comments: 3 })]));
      }) as typeof fetch),
    );

    expect(commentBodies).toEqual([
      { client_type: 2608, cursor: "0", item_id: "123", item_type: 2, limit: 20 },
    ]);
    expect(res.items[0]?.metadata?.topComments).toEqual(["Top comment", "Second comment"]);

    const quickCalls: string[] = [];
    await juejinAdapter.search(
      ctx(
        (async (input: string | URL) => {
          const u = String(input);
          quickCalls.push(u);
          return jsonResponse(searchPage([articleModel({ id: "123", comments: 3 })]));
        }) as typeof fetch,
        { depth: "quick" },
      ),
    );
    expect(quickCalls.some((u) => u.includes("comment/list"))).toBe(false);
  });

  it("preserves 19-digit Snowflake string IDs verbatim without Number precision loss", async () => {
    const articleId = "7718754917672108347";
    const authorId = "1234567890123456789";
    const commentBodies: unknown[] = [];
    const res = await juejinAdapter.search(
      ctx((async (input: string | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.includes("/interact_api/v1/comment/list")) {
          commentBodies.push(JSON.parse(String(init?.body)));
          return jsonResponse({
            err_no: 0,
            data: [
              {
                comment_info: {
                  comment_content: "Self comment with 19-digit ID",
                  user_id: authorId,
                  digg_count: 99,
                  bot_id: 0,
                },
                user_info: { user_id: authorId, user_name: "作者" },
              },
              {
                comment_info: {
                  comment_content: "Other user comment",
                  user_id: "1234567890123456788",
                  digg_count: 10,
                  bot_id: 0,
                },
                user_info: { user_id: "1234567890123456788", user_name: "reader" },
              },
            ],
          });
        }
        return jsonResponse(
          searchPage([
            {
              article_id: articleId,
              article_info: {
                article_id: articleId,
                title: "Snowflake ID test",
                brief_content: "brief",
                ctime: IN_WINDOW,
                digg_count: 5,
                comment_count: 2,
                view_count: 50,
                collect_count: 1,
              },
              author_user_info: { user_id: authorId, user_name: "作者" },
              tags: [{ tag_name: "AI" }],
            },
          ]),
        );
      }) as typeof fetch),
    );

    expect(res.items[0]?.id).toBe(articleId);
    expect(res.items[0]?.url).toBe(`https://juejin.cn/post/${articleId}`);
    expect(res.items[0]?.metadata?.articleId).toBe(articleId);
    expect(res.items[0]?.author?.handle).toBe(authorId);
    expect(res.items[0]?.metadata?.authorId).toBe(authorId);
    expect(commentBodies).toEqual([
      { client_type: 2608, cursor: "0", item_id: articleId, item_type: 2, limit: 20 },
    ]);
    expect(res.items[0]?.metadata?.topComments).toEqual(["Other user comment"]);
  });

  it("blends relevance rank with engagement so nearby items boost but far-down viral items do not jump to #1", async () => {
    const models = [
      articleModel({ id: "rel-1", likes: 0, views: 0 }),
      articleModel({ id: "rel-2", likes: 100, views: 10000 }),
      articleModel({ id: "rel-3", likes: 10, views: 100 }),
      ...Array.from({ length: 26 }, (_, i) => articleModel({ id: `rel-${i + 4}`, likes: 1, views: 10 })),
      articleModel({ id: "rel-30", likes: 5000, views: 500000 }),
    ];
    const res = await juejinAdapter.search(
      ctx((async () => jsonResponse(searchPage(models))) as typeof fetch, { depth: "quick", limit: 35 }),
    );
    const ids = res.items.map((item) => item.id);
    // rel-2 (rel=2, eng=2) gets boosted by high engagement over rel-1 (rel=1, eng=30)
    expect(ids.indexOf("rel-2")).toBeLessThan(ids.indexOf("rel-1"));
    // rel-30 (rel=30, eng=1) must NOT jump ahead of rel-1 (rel=1, eng=30)
    expect(ids.indexOf("rel-1")).toBeLessThan(ids.indexOf("rel-30"));
  });

  it("returns no-results for an empty query without fetching", async () => {
    let calls = 0;
    const res = await juejinAdapter.search(
      ctx(
        (async () => {
          calls += 1;
          return jsonResponse(searchPage([]));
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
      [async () => jsonResponse({ err_no: 1, err_msg: "bad query" }), "error"],
      [async () => jsonResponse({ err_no: 0, data: "not-array" }), "schema-drift"],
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
      const res = await juejinAdapter.search(ctx(handler as unknown as typeof fetch, { depth: "quick" }));
      expect(res.status.state).toBe(expected);
    }

    const unreachable = await juejinAdapter.search(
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
    const timeout = await juejinAdapter.search(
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
