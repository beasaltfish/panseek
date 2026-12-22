import { describe, expect, it } from "vitest";
import { hackernewsAdapter } from "../../src/adapters/hackernews/index.js";
import type { SearchContext } from "../../src/core/types.js";

const hits = [
  {
    objectID: "101",
    title: "Big story",
    url: "https://news.example/a",
    author: "alice",
    created_at: "2026-12-10T12:00:00.000Z",
    points: 120,
    num_comments: 30,
    story_text: null,
  },
];
const route = (url: string) => {
  if (url.includes("hn.algolia.com/api/v1/search_by_date")) {
    return Promise.resolve(new Response(JSON.stringify({ hits: [] })));
  }
  if (url.includes("hn.algolia.com/api/v1/search")) {
    return Promise.resolve(new Response(JSON.stringify({ hits })));
  }
  if (url.endsWith("/v0/item/101.json")) {
    return Promise.resolve(new Response(JSON.stringify({ id: 101, kids: [201] })));
  }
  if (url.endsWith("/v0/item/201.json")) {
    return Promise.resolve(
      new Response(JSON.stringify({ id: 201, text: "<p>Great &amp; useful &#x27;tip&#x27;</p>" })),
    );
  }
  return Promise.reject(new Error(`unexpected ${url}`));
};
const ctx = (fetchImpl: typeof fetch): SearchContext => ({
  query: "big 'story' & more 中文",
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
});

describe("hackernewsAdapter", () => {
  it("maps hits, stores discussionUrl, merges both Algolia endpoints, and attaches decoded top comments", async () => {
    const urls: string[] = [];
    const res = await hackernewsAdapter.search(
      ctx((async (url: string) => {
        urls.push(String(url));
        return route(String(url));
      }) as typeof fetch),
    );
    expect(res.status.state).toBe("ok");
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      source: "hackernews",
      id: "101",
      url: "https://news.example/a",
      title: "Big story",
      author: { handle: "alice" },
      publishedAt: "2026-12-10T12:00:00.000Z",
      engagement: { score: 120, comments: 30 },
    });
    expect(res.items[0]?.metadata?.discussionUrl).toBe("https://news.ycombinator.com/item?id=101");
    expect(res.items[0]?.metadata?.topComments).toEqual(["Great & useful 'tip'"]);
    expect(urls.some((u) => new URL(u).searchParams.get("query") === "big 'story' & more 中文")).toBe(true);
  });
  it("falls back to HN discussion URL when hit.url is empty string and guards null points", async () => {
    const askHn = [
      {
        objectID: "102",
        title: "Ask HN",
        url: "",
        author: "bob",
        created_at: "2026-12-10T12:00:00.000Z",
        points: null,
        num_comments: 0,
        story_text: null,
      },
    ];
    const res = await hackernewsAdapter.search(
      ctx((async () => new Response(JSON.stringify({ hits: askHn }))) as typeof fetch),
    );
    expect(res.items[0]?.url).toBe("https://news.ycombinator.com/item?id=102");
    expect(res.items[0]?.engagement?.score).toBeUndefined();
  });
  it("returns schema-drift when hits is missing or not an array, and unreachable on network failure", async () => {
    expect(
      (
        await hackernewsAdapter.search(
          ctx((async () => new Response(JSON.stringify({ hits: "nope" }))) as typeof fetch),
        )
      ).status.state,
    ).toBe("schema-drift");
    expect(
      (await hackernewsAdapter.search(ctx((async () => new Response(JSON.stringify({}))) as typeof fetch)))
        .status.state,
    ).toBe("schema-drift");
    expect(
      (
        await hackernewsAdapter.search(
          ctx((async () => {
            throw new TypeError("fetch failed");
          }) as typeof fetch),
        )
      ).status.state,
    ).toBe("unreachable");
  });
  it("drops out-of-window hits and returns no-results when nothing remains", async () => {
    const old = [{ ...hits[0], created_at: "2026-01-01T00:00:00.000Z" }];
    const res = await hackernewsAdapter.search(
      ctx((async () => new Response(JSON.stringify({ hits: old }))) as typeof fetch),
    );
    expect(res.status.state).toBe("no-results");
  });
});
