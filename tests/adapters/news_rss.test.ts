import { describe, expect, it } from "vitest";
import { newsRssAdapter } from "../../src/adapters/news_rss/index.js";
import type { SearchContext } from "../../src/core/types.js";

const GOOGLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Google News</title>
    <item>
      <title>Major AI Release - Example News</title>
      <link>https://example.com/ai-release</link>
      <guid>google-guid-1</guid>
      <pubDate>Thu, 10 Dec 2026 12:00:00 GMT</pubDate>
      <description>&lt;a href="https://example.com/ai-release"&gt;Read more&lt;/a&gt; about the &lt;b&gt;release&lt;/b&gt; ${"y".repeat(520)}</description>
      <source url="https://example.com">Example News</source>
    </item>
    <item>
      <title>Old Story</title>
      <link>https://example.com/old</link>
      <guid>google-guid-old</guid>
      <pubDate>Wed, 15 Jan 2025 12:00:00 GMT</pubDate>
      <description>Out of window.</description>
    </item>
    <item>
      <title>Bad Date Story</title>
      <link>https://example.com/bad-date</link>
      <guid>google-guid-bad</guid>
      <pubDate>not-a-date</pubDate>
      <description>Should be dropped.</description>
    </item>
    <item>
      <title>Missing Date Story</title>
      <link>https://example.com/no-date</link>
      <guid>google-guid-missing</guid>
      <description>Should also be dropped.</description>
    </item>
  </channel>
</rss>`;

const BING_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Bing News</title>
    <item>
      <title>Bing Backup Story</title>
      <link>https://bing.example/story</link>
      <pubDate>Fri, 11 Dec 2026 08:30:00 GMT</pubDate>
      <description>&lt;p&gt;Summary from &lt;em&gt;Bing&lt;/em&gt;.&lt;/p&gt;</description>
      <source>Bing Source</source>
    </item>
  </channel>
</rss>`;

const EMPTY_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Empty Feed</title>
  </channel>
</rss>`;

const ctx = (fetchImpl: typeof fetch, overrides?: Partial<SearchContext>): SearchContext => ({
  query: "ai release & news",
  since: "2026-11-21",
  until: "2026-12-21",
  today: "2026-12-21",
  limit: 20,
  depth: "default",
  signal: new AbortController().signal,
  config: {},
  fetch: fetchImpl,
  log: () => {},
  webSearch: async () => ({ items: [], state: "no-results" }),
  ...overrides,
});

describe("newsRssAdapter", () => {
  it("exposes expected metadata", () => {
    expect(newsRssAdapter.name).toBe("news_rss");
    expect(newsRssAdapter.displayName).toBe("News RSS");
    expect(newsRssAdapter.aliases).toEqual(["news", "rss"]);
    expect(newsRssAdapter.tier).toBe(0);
    expect(newsRssAdapter.runtime).toBe("any");
    expect(newsRssAdapter.requirements).toEqual({});
  });

  it("queries Google News RSS primary, strips HTML, converts pubDate to ISO UTC, and filters window", async () => {
    const urls: string[] = [];
    const res = await newsRssAdapter.search(
      ctx((async (input: string | URL) => {
        urls.push(String(input));
        return new Response(GOOGLE_RSS, { status: 200 });
      }) as typeof fetch),
    );

    expect(urls).toHaveLength(1);
    const parsedUrl = new URL(urls[0] ?? "");
    expect(parsedUrl.origin + parsedUrl.pathname).toBe("https://news.google.com/rss/search");
    expect(parsedUrl.searchParams.get("q")).toBe("ai release & news");
    expect(parsedUrl.searchParams.get("hl")).toBe("en-US");
    expect(parsedUrl.searchParams.get("gl")).toBe("US");
    expect(parsedUrl.searchParams.get("ceid")).toBe("US:en");

    expect(res.status).toMatchObject({ source: "news_rss", state: "ok", attempted: true, itemCount: 1 });
    expect(res.items).toHaveLength(1);
    const item = res.items[0];
    expect(item).toMatchObject({
      source: "news_rss",
      id: "google-guid-1",
      url: "https://example.com/ai-release",
      title: "Major AI Release - Example News",
      author: { displayName: "Example News" },
      publishedAt: "2026-12-10T12:00:00.000Z",
      metadata: { publisher: "Example News", feed: "google" },
    });
    expect(item?.snippet).not.toContain("<a ");
    expect(item?.snippet).not.toContain("<b>");
    expect(item?.snippet.startsWith("Read more about the release")).toBe(true);
    expect(item?.snippet.length).toBeLessThanOrEqual(500);
  });

  it("fails over to Bing News RSS when Google returns 429 and returns ok with feed bing", async () => {
    const urls: string[] = [];
    const res = await newsRssAdapter.search(
      ctx((async (input: string | URL) => {
        const u = String(input);
        urls.push(u);
        if (u.includes("news.google.com")) {
          return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "0" } });
        }
        return new Response(BING_RSS, { status: 200 });
      }) as typeof fetch),
    );

    expect(urls.some((u) => u.includes("news.google.com"))).toBe(true);
    expect(urls.some((u) => u.includes("www.bing.com/news/search"))).toBe(true);
    expect(res.status.state).toBe("ok");
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      source: "news_rss",
      id: "https://bing.example/story",
      url: "https://bing.example/story",
      title: "Bing Backup Story",
      snippet: "Summary from Bing.",
      author: { displayName: "Bing Source" },
      publishedAt: "2026-12-11T08:30:00.000Z",
      metadata: { publisher: "Bing Source", feed: "bing" },
    });
  });

  it("returns partial (not no-results) when Google fails and Bing returns valid empty RSS", async () => {
    const res = await newsRssAdapter.search(
      ctx((async (input: string | URL) => {
        if (String(input).includes("news.google.com")) {
          throw new TypeError("network down");
        }
        return new Response(EMPTY_RSS, { status: 200 });
      }) as typeof fetch),
    );

    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("partial");
    expect(res.status.detail?.toLowerCase()).toContain("google");
  });

  it("returns no-results when Google and Bing both succeed with 0 in-window items", async () => {
    const res = await newsRssAdapter.search(
      ctx((async () => new Response(EMPTY_RSS, { status: 200 })) as typeof fetch),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("no-results");
  });

  it("returns schema-drift when both feeds return non-RSS HTML", async () => {
    const res = await newsRssAdapter.search(
      ctx((async () => new Response("<html><body>Not RSS</body></html>", { status: 200 })) as typeof fetch),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("schema-drift");
  });

  it("returns unreachable when both feeds fail with network errors", async () => {
    const res = await newsRssAdapter.search(
      ctx((async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("unreachable");
  });

  it("returns rate-limited when both feeds return HTTP 429", async () => {
    const res = await newsRssAdapter.search(
      ctx(
        (async () =>
          new Response("Too Many Requests", {
            status: 429,
            headers: { "Retry-After": "0" },
          })) as typeof fetch,
      ),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("rate-limited");
  });
});
