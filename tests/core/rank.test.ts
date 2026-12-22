import { describe, expect, it } from "vitest";
import { canonicalizeUrl, mergeAndRank } from "../../src/core/rank.js";
import type { ResultItem } from "../../src/core/types.js";

const item = (source: string, id: string, url: string, extra: Partial<ResultItem> = {}): ResultItem => ({
  source,
  id,
  url,
  title: id,
  snippet: "",
  ...extra,
});

describe("canonicalizeUrl", () => {
  it("lowercases scheme+host only, drops fragment and tracking params, sorts params", () => {
    expect(canonicalizeUrl("HTTPS://Example.com/Path/?utm_source=x&b=2&a=1#frag")).toBe(
      "https://example.com/Path?a=1&b=2",
    );
    expect(canonicalizeUrl("not a url")).toBe("not a url");
  });
});

describe("mergeAndRank", () => {
  it("merges the same canonical URL across sources (including uppercase HTTPS), preserving metadata and engagement", () => {
    const merged = mergeAndRank({
      web: [item("web", "w1", "HTTPS://Example.com/a?utm_source=1", { metadata: { domain: "example.com" } })],
      hackernews: [
        item("hackernews", "h1", "https://example.com/a", {
          engagement: { score: 99 },
          metadata: { topComments: ["hi"], discussionUrl: "https://news.ycombinator.com/item?id=1" },
        }),
      ],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]?.alsoSeenIn).toEqual(["hackernews"]);
    expect(merged[0]?.source).toBe("web");
    expect(merged[0]?.engagement).toEqual({ score: 99 });
    expect(merged[0]?.metadata).toEqual({
      domain: "example.com",
      topComments: ["hi"],
      discussionUrl: "https://news.ycombinator.com/item?id=1",
    });
  });
  it("dedupes duplicate URLs within a single source before RRF scoring", () => {
    const out = mergeAndRank({
      web: [
        item("web", "w1", "https://example.com/a"),
        item("web", "w2", "https://example.com/a?utm_source=2"),
      ],
      hackernews: [item("hackernews", "h1", "https://example.com/b", { publishedAt: "2026-12-20" })],
    });
    expect(out.map((i) => i.id)).toEqual(["h1", "w1"]);
  });
  it("breaks ties by newer publishedAt", () => {
    const out = mergeAndRank({
      web: [item("web", "old", "https://example.com/old", { publishedAt: "2026-12-01" })],
      hackernews: [item("hackernews", "new", "https://example.com/new", { publishedAt: "2026-12-20" })],
    });
    expect(out.map((i) => i.id)).toEqual(["new", "old"]);
  });
  it("honors per-source weights", () => {
    const out = mergeAndRank(
      {
        web: [item("web", "w", "https://example.com/w")],
        hackernews: [item("hackernews", "h", "https://example.com/h")],
      },
      { web: 1, hackernews: 3 },
    );
    expect(out.map((i) => i.id)).toEqual(["h", "w"]);
  });
});
