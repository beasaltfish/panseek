import { describe, expect, it } from "vitest";
import {
  canonicalizeForGroup,
  canonicalizeUrl,
  mergeAndRank,
  rankByRelevanceAndEngagement,
} from "../../src/core/rank.js";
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

describe("canonicalizeForGroup", () => {
  it("unifies YouTube video URL variants and leaves non-video URLs alone", () => {
    const expected = "https://www.youtube.com/watch?v=abc123";
    expect(canonicalizeForGroup("https://youtu.be/abc123")).toBe(expected);
    expect(canonicalizeForGroup("https://www.youtube.com/watch?v=abc123&t=30")).toBe(expected);
    expect(canonicalizeForGroup("https://www.youtube.com/shorts/abc123")).toBe(expected);
    expect(canonicalizeForGroup("https://www.youtube.com/live/abc123?si=x")).toBe(expected);
    expect(canonicalizeForGroup("https://www.youtube.com/embed/abc123")).toBe(expected);
    expect(canonicalizeForGroup("https://www.youtube.com/@channel")).toBe("https://www.youtube.com/@channel");
  });

  it("normalizes GitHub owner/repo case and drops UI query params", () => {
    expect(canonicalizeForGroup("https://github.com/Facebook/React?tab=readme-ov-file")).toBe(
      "https://github.com/facebook/react",
    );
    expect(canonicalizeForGroup("https://github.com/Facebook/React/issues/123?tab=comments")).toBe(
      "https://github.com/facebook/react/issues/123",
    );
    expect(canonicalizeForGroup("http://www.github.com/Facebook/React")).toBe(
      "https://github.com/facebook/react",
    );
    expect(canonicalizeForGroup("https://github.com/Facebook/React/issues?q=is%3Aopen&tab=x")).toBe(
      "https://github.com/facebook/react/issues?q=is%3Aopen",
    );
    expect(canonicalizeForGroup("https://github.com/Facebook/React/commits?page=2")).toBe(
      "https://github.com/facebook/react/commits?page=2",
    );
    expect(canonicalizeForGroup("https://github.com/orgs/Acme")).toBe("https://github.com/orgs/Acme");
    expect(canonicalizeForGroup("not a url")).toBe("not a url");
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
  it("merges platform-equivalent URLs while keeping the original item URL", () => {
    const out = mergeAndRank({
      web: [item("web", "w1", "https://youtu.be/abc123")],
      youtube: [item("youtube", "yt1", "https://www.youtube.com/watch?v=abc123")],
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.url).toBe("https://youtu.be/abc123");
    expect(out[0]?.alsoSeenIn).toEqual(["youtube"]);
  });
});

describe("rankByRelevanceAndEngagement", () => {
  it("handles empty arrays", () => {
    expect(
      rankByRelevanceAndEngagement(
        [] as Array<{ id: string; score: number }>,
        (r) => r.score,
        (r) => r.id,
      ),
    ).toEqual([]);
  });

  it("preserves relevance order when engagement is tied", () => {
    const rows = [
      { id: "c", score: 5 },
      { id: "a", score: 5 },
      { id: "b", score: 5 },
    ];
    const ranked = rankByRelevanceAndEngagement(
      rows,
      (r) => r.score,
      (r) => r.id,
    );
    expect(ranked.map((r) => r.id)).toEqual(["c", "a", "b"]);
  });

  it("boosts a closely-ranked high-engagement item ahead of a low-engagement #1", () => {
    const rows = [
      { id: "rel-1", score: 0 },
      { id: "rel-2", score: 100 },
      { id: "rel-3", score: 10 },
    ];
    const ranked = rankByRelevanceAndEngagement(
      rows,
      (r) => r.score,
      (r) => r.id,
    );
    expect(ranked.map((r) => r.id)).toEqual(["rel-2", "rel-1", "rel-3"]);
  });

  it("prevents a far-down viral item from jumping ahead of the #1 relevance item", () => {
    const rows = [
      { id: "rel-1", score: 0 },
      ...Array.from({ length: 28 }, (_, i) => ({ id: `rel-${i + 2}`, score: 1 })),
      { id: "rel-30", score: 100000 },
    ];
    const ranked = rankByRelevanceAndEngagement(
      rows,
      (r) => r.score,
      (r) => r.id,
    );
    const ids = ranked.map((r) => r.id);
    expect(ids.indexOf("rel-1")).toBeLessThan(ids.indexOf("rel-30"));
  });
});
