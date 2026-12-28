import { describe, expect, it } from "vitest";
import { newsRssAdapter } from "../../src/adapters/news_rss/index.js";
import { DEFAULT_MAX_BODY_BYTES } from "../../src/core/http.js";
import type { SearchContext } from "../../src/core/types.js";

const GOOGLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Google News</title>
  <item>
    <title>How Trump’s Crypto Company Funneled $366M to Him and His Sons - ProPublica</title>
    <link>https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU?oc=5</link>
    <guid isPermaLink="false">CBMijAFBVV95cUxNMzd2MGJU</guid>
    <pubDate>Mon, 21 Dec 2026 21:55:00 GMT</pubDate>
    <description><![CDATA[<a href="https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU">How Trump’s Crypto Company Funneled $366M to Him and His Sons</a>&nbsp;&nbsp;<font color="#6f6f6f">ProPublica</font>]]></description>
    <source url="https://www.propublica.org">ProPublica</source>
  </item>
  <item><title>Old Story - ProPublica</title><link>https://news.google.com/rss/articles/old</link><guid>old</guid><pubDate>Wed, 15 Jan 2025 12:00:00 GMT</pubDate><description>Old</description><source url="https://www.propublica.org">ProPublica</source></item>
  <item><title>Bad Date - ProPublica</title><link>https://news.google.com/rss/articles/bad</link><guid>bad</guid><pubDate>not-a-date</pubDate><description>Bad</description><source url="https://www.propublica.org">ProPublica</source></item>
  <item><title>Missing Date - ProPublica</title><link>https://news.google.com/rss/articles/nodate</link><guid>nodate</guid><description>Missing date</description><source url="https://www.propublica.org">ProPublica</source></item>
</channel></rss>`;

const BING_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:News="https://www.bing.com/news"><channel><title>Bing News</title>
  <item>
    <title>国会两院通过加强限制向中国出售先进芯片的法案</title>
    <link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fwww.voachinese.com%2fa%2fcongress-chips-20261221%2f8238575.html&amp;c=14&amp;mkt=ja-jp</link>
    <description>美国众议院星期一傍晚通过了《出口管制现代化法案》。</description>
    <pubDate>Mon, 21 Dec 2026 14:51:00 GMT</pubDate>
    <News:Source>美国之音中文网</News:Source>
  </item>
</channel></rss>`;

const EMPTY_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Empty</title></channel></rss>`;

const route = (handlers: {
  google?: () => Promise<Response> | Response;
  bing?: () => Promise<Response> | Response;
}) =>
  (async (input: string | URL) => {
    const u = String(input);
    if (u.includes("news.google.com/rss/search")) {
      return handlers.google ? handlers.google() : new Response(EMPTY_RSS, { status: 200 });
    }
    if (u.includes("www.bing.com/news/search")) {
      return handlers.bing ? handlers.bing() : new Response(EMPTY_RSS, { status: 200 });
    }
    throw new Error(`unexpected URL ${u}`);
  }) as typeof fetch;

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

  it("fetches Google and Bing concurrently, cleans Google title/snippet, unwraps Bing redirect, and reads News:Source", async () => {
    const urls: string[] = [];
    const baseRouter = route({
      google: () => new Response(GOOGLE_RSS, { status: 200 }),
      bing: () => new Response(BING_RSS, { status: 200 }),
    });
    const res = await newsRssAdapter.search(
      ctx((async (input: string | URL, init?: RequestInit) => {
        urls.push(String(input));
        return baseRouter(input, init);
      }) as typeof fetch),
    );

    expect(urls).toHaveLength(2);
    const googleUrl = new URL(urls.find((u) => u.includes("news.google.com")) ?? "");
    expect(googleUrl.origin + googleUrl.pathname).toBe("https://news.google.com/rss/search");
    expect(googleUrl.searchParams.get("q")).toBe("ai release & news");
    expect(googleUrl.searchParams.get("hl")).toBe("en-US");
    expect(googleUrl.searchParams.get("gl")).toBe("US");
    expect(googleUrl.searchParams.get("ceid")).toBe("US:en");

    const bingUrl = new URL(urls.find((u) => u.includes("www.bing.com/news/search")) ?? "");
    expect(bingUrl.searchParams.get("q")).toBe("ai release & news");
    expect(bingUrl.searchParams.get("format")).toBe("rss");
    expect(bingUrl.searchParams.get("mkt")).toBe("en-US");
    expect(bingUrl.searchParams.get("setlang")).toBe("en");

    expect(res.status).toMatchObject({ source: "news_rss", state: "ok", attempted: true, itemCount: 2 });
    expect(res.items).toHaveLength(2);

    expect(res.items[0]).toEqual({
      source: "news_rss",
      id: "CBMijAFBVV95cUxNMzd2MGJU",
      url: "https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU?oc=5",
      title: "How Trump’s Crypto Company Funneled $366M to Him and His Sons",
      snippet: "",
      author: { displayName: "ProPublica" },
      publishedAt: "2026-12-21T21:55:00.000Z",
      metadata: {
        feed: "google",
        publisher: "ProPublica",
        publisherDomain: "propublica.org",
        aggregatorRedirect: true,
      },
    });

    expect(res.items[1]).toEqual({
      source: "news_rss",
      id: "https://www.voachinese.com/a/congress-chips-20261221/8238575.html",
      url: "https://www.voachinese.com/a/congress-chips-20261221/8238575.html",
      title: "国会两院通过加强限制向中国出售先进芯片的法案",
      snippet: "美国众议院星期一傍晚通过了《出口管制现代化法案》。",
      author: { displayName: "美国之音中文网" },
      publishedAt: "2026-12-21T14:51:00.000Z",
      metadata: {
        feed: "bing",
        publisher: "美国之音中文网",
        publisherDomain: "voachinese.com",
      },
    });
  });

  it("merges a duplicate Google/Bing story preferring the direct URL and Bing summary (without downgrading Google's publisher)", async () => {
    const GOOGLE_MERGE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Google News</title>
  <item>
    <title>How Trump’s Crypto Company Funneled $366M to Him and His Sons - ProPublica</title>
    <link>https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU?oc=5</link>
    <guid isPermaLink="false">CBMijAFBVV95cUxNMzd2MGJU</guid>
    <pubDate>Mon, 21 Dec 2026 21:55:00 GMT</pubDate>
    <description><![CDATA[<a href="https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU">How Trump’s Crypto Company Funneled $366M to Him and His Sons</a>&nbsp;&nbsp;<font color="#6f6f6f">ProPublica</font>]]></description>
    <source url="https://www.propublica.org">ProPublica</source>
  </item>
  <item>
    <title>Google Only Story - Example News</title>
    <link>https://news.google.com/rss/articles/CBMiZ29vZ2xl</link>
    <guid>CBMiZ29vZ2xl</guid>
    <pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate>
    <description><![CDATA[<a href="https://news.google.com/rss/articles/CBMiZ29vZ2xl">Google Only Story</a>&nbsp;&nbsp;<font color="#6f6f6f">Example News</font>]]></description>
    <source url="https://www.example.com">Example News</source>
  </item>
</channel></rss>`;

    const BING_MERGE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:News="https://www.bing.com/news"><channel><title>Bing News</title>
  <item>
    <title>How Trump’s Crypto Company Funneled $366M to Him and His Sons</title>
    <link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fwww.propublica.org%2farticle%2ftrump-crypto&amp;c=14</link>
    <description>Bing summary of the crypto story.</description>
    <pubDate>Mon, 21 Dec 2026 21:55:00 GMT</pubDate>
  </item>
  <item>
    <title>Bing Only Story</title>
    <link>https://example.org/news/bing-only</link>
    <description>Bing only summary.</description>
    <pubDate>Mon, 21 Dec 2026 11:00:00 GMT</pubDate>
  </item>
</channel></rss>`;

    const res = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(GOOGLE_MERGE_RSS, { status: 200 }),
          bing: () => new Response(BING_MERGE_RSS, { status: 200 }),
        }),
      ),
    );

    expect(res.status).toMatchObject({ source: "news_rss", state: "ok", attempted: true, itemCount: 3 });
    expect(res.items.map((item) => item.title)).toEqual([
      "How Trump’s Crypto Company Funneled $366M to Him and His Sons",
      "Google Only Story",
      "Bing Only Story",
    ]);
    expect(res.items[0]).toEqual({
      source: "news_rss",
      id: "https://www.propublica.org/article/trump-crypto",
      url: "https://www.propublica.org/article/trump-crypto",
      title: "How Trump’s Crypto Company Funneled $366M to Him and His Sons",
      snippet: "Bing summary of the crypto story.",
      author: { displayName: "ProPublica" },
      publishedAt: "2026-12-21T21:55:00.000Z",
      metadata: {
        feed: "google+bing",
        publisher: "ProPublica",
        publisherDomain: "propublica.org",
      },
    });
    expect(res.items[0]?.metadata).not.toHaveProperty("aggregatorRedirect");
  });

  it("returns partial when one feed fails and the other returns items", async () => {
    const res1 = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "0" } }),
          bing: () => new Response(BING_RSS, { status: 200 }),
        }),
      ),
    );
    expect(res1.status.state).toBe("partial");
    expect(res1.status.detail?.toLowerCase()).toContain("google");
    expect(res1.status.detail?.toLowerCase()).not.toContain("google: google:");
    expect(res1.items).toHaveLength(1);

    const res2 = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(GOOGLE_RSS, { status: 200 }),
          bing: async () => {
            throw new TypeError("fetch failed");
          },
        }),
      ),
    );
    expect(res2.status.state).toBe("partial");
    expect(res2.status.detail?.toLowerCase()).toContain("bing");
    expect(res2.items).toHaveLength(1);
  });

  it("returns partial when one feed fails and the other succeeds empty", async () => {
    const res1 = await newsRssAdapter.search(
      ctx(
        route({
          google: async () => {
            throw new TypeError("network down");
          },
          bing: () => new Response(EMPTY_RSS, { status: 200 }),
        }),
      ),
    );
    expect(res1.items).toEqual([]);
    expect(res1.status.state).toBe("partial");
    expect(res1.status.detail?.toLowerCase()).toContain("google");

    const res2 = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(EMPTY_RSS, { status: 200 }),
          bing: () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "0" } }),
        }),
      ),
    );
    expect(res2.items).toEqual([]);
    expect(res2.status.state).toBe("partial");
    expect(res2.status.detail?.toLowerCase()).toContain("bing");
  });

  it("returns no-results when both feeds succeed with zero in-window items", async () => {
    const res = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(EMPTY_RSS, { status: 200 }),
          bing: () => new Response(EMPTY_RSS, { status: 200 }),
        }),
      ),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("no-results");
  });

  it("preserves both-failure states", async () => {
    const drift = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response("<html><body>Not RSS</body></html>", { status: 200 }),
          bing: () => new Response("<html><body>Not RSS</body></html>", { status: 200 }),
        }),
      ),
    );
    expect(drift.items).toEqual([]);
    expect(drift.status.state).toBe("schema-drift");

    const unreach = await newsRssAdapter.search(
      ctx(
        route({
          google: async () => {
            throw new TypeError("fetch failed");
          },
          bing: async () => {
            throw new TypeError("fetch failed");
          },
        }),
      ),
    );
    expect(unreach.items).toEqual([]);
    expect(unreach.status.state).toBe("unreachable");

    const limited = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "0" } }),
          bing: () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "0" } }),
        }),
      ),
    );
    expect(limited.items).toEqual([]);
    expect(limited.status.state).toBe("rate-limited");
  });

  it("falls back to the unwrapped link's domain as publisher when Bing has no source element", async () => {
    const BING_NO_SOURCE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Bing News</title>
  <item>
    <title>Story Without Source</title>
    <link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fwww.voachinese.com%2fa%2fstory.html</link>
    <description>Some summary.</description>
    <pubDate>Mon, 21 Dec 2026 14:51:00 GMT</pubDate>
  </item>
</channel></rss>`;

    const res = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(EMPTY_RSS, { status: 200 }),
          bing: () => new Response(BING_NO_SOURCE, { status: 200 }),
        }),
      ),
    );
    expect(res.status.state).toBe("ok");
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      author: { displayName: "voachinese.com" },
      metadata: {
        feed: "bing",
        publisher: "voachinese.com",
        publisherDomain: "voachinese.com",
      },
    });
  });

  it("enforces ctx.limit across merged feeds and returns timeout when ctx.signal is aborted", async () => {
    const capped = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(GOOGLE_RSS, { status: 200 }),
          bing: () => new Response(BING_RSS, { status: 200 }),
        }),
        { limit: 1 },
      ),
    );
    expect(capped.status).toMatchObject({ state: "ok", itemCount: 1 });
    expect(capped.items).toHaveLength(1);

    const controller = new AbortController();
    controller.abort(new Error("timed out"));
    const timedOut = await newsRssAdapter.search(
      ctx(
        route({
          google: async () => {
            throw new DOMException("Aborted", "AbortError");
          },
          bing: async () => {
            throw new DOMException("Aborted", "AbortError");
          },
        }),
        { signal: controller.signal },
      ),
    );
    expect(timedOut.status.state).toBe("timeout");
    expect(timedOut.items).toEqual([]);
  });

  it("does not overwrite a Google redirect or clear aggregatorRedirect with an un-unwrapped Bing redirect", async () => {
    const BING_UNWRAPPABLE_DUP = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Bing News</title>
  <item>
    <title>How Trump’s Crypto Company Funneled $366M to Him and His Sons</title>
    <link>https://www.bing.com/news/apiclick.aspx?ref=FexRss</link>
    <description>Bing summary from un-unwrapped link.</description>
    <pubDate>Mon, 21 Dec 2026 21:55:00 GMT</pubDate>
  </item>
</channel></rss>`;

    const res = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(GOOGLE_RSS, { status: 200 }),
          bing: () => new Response(BING_UNWRAPPABLE_DUP, { status: 200 }),
        }),
      ),
    );

    expect(res.status).toMatchObject({ state: "ok", itemCount: 1 });
    expect(res.items[0]).toMatchObject({
      id: "CBMijAFBVV95cUxNMzd2MGJU",
      url: "https://news.google.com/rss/articles/CBMijAFBVV95cUxNMzd2MGJU?oc=5",
      snippet: "Bing summary from un-unwrapped link.",
      metadata: {
        feed: "google+bing",
        publisher: "ProPublica",
        publisherDomain: "propublica.org",
        aggregatorRedirect: true,
      },
    });
  });

  it("returns partial with surviving feed items when one feed fails while reading response body", async () => {
    const brokenBodyResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw new TypeError("terminated");
      },
    } as unknown as Response;

    const res = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(GOOGLE_RSS, { status: 200 }),
          bing: () => brokenBodyResponse,
        }),
      ),
    );

    expect(res.status.state).toBe("partial");
    expect(res.status.detail?.toLowerCase()).toContain("bing");
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.id).toBe("CBMijAFBVV95cUxNMzd2MGJU");
  });

  it("interleaves Google-only and Bing-only stories so Google does not starve Bing at ctx.limit", async () => {
    const GOOGLE_MANY = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Google News</title>
  <item><title>G1 - Pub</title><link>https://news.google.com/rss/articles/g1</link><guid>g1</guid><pubDate>Mon, 21 Dec 2026 12:00:00 GMT</pubDate><description>G1</description><source url="https://pub.test">Pub</source></item>
  <item><title>G2 - Pub</title><link>https://news.google.com/rss/articles/g2</link><guid>g2</guid><pubDate>Mon, 21 Dec 2026 11:00:00 GMT</pubDate><description>G2</description><source url="https://pub.test">Pub</source></item>
  <item><title>G3 - Pub</title><link>https://news.google.com/rss/articles/g3</link><guid>g3</guid><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><description>G3</description><source url="https://pub.test">Pub</source></item>
</channel></rss>`;

    const BING_MANY = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Bing News</title>
  <item><title>B1</title><link>https://example.org/b1</link><description>B1 summary</description><pubDate>Mon, 21 Dec 2026 12:00:00 GMT</pubDate></item>
  <item><title>B2</title><link>https://example.org/b2</link><description>B2 summary</description><pubDate>Mon, 21 Dec 2026 11:00:00 GMT</pubDate></item>
</channel></rss>`;

    const res = await newsRssAdapter.search(
      ctx(
        route({
          google: () => new Response(GOOGLE_MANY, { status: 200 }),
          bing: () => new Response(BING_MANY, { status: 200 }),
        }),
        { limit: 3 },
      ),
    );

    expect(res.status).toMatchObject({ state: "ok", itemCount: 3 });
    expect(res.items.map((item) => item.title)).toEqual(["G1", "B1", "G2"]);
  });

  it("maps an oversized feed response to an honest error status", async () => {
    const oversized = () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({ "Content-Length": String(DEFAULT_MAX_BODY_BYTES + 1) }),
        text: async () => "",
      }) as unknown as Response;

    const partial = await newsRssAdapter.search(
      ctx(
        route({
          google: oversized,
          bing: () => new Response(BING_RSS, { status: 200 }),
        }),
      ),
    );
    expect(partial.status.state).toBe("partial");
    expect(partial.status.detail?.toLowerCase()).toContain("google");
    expect(partial.status.detail).toContain("response too large");
    expect(partial.items).toHaveLength(1);

    const both = await newsRssAdapter.search(
      ctx(
        route({
          google: oversized,
          bing: oversized,
        }),
      ),
    );
    expect(both.status.state).toBe("error");
    expect(both.items).toEqual([]);
    expect(both.status.detail).toContain("response too large");
  });

  it("sets Bing News RSS locale params based on query script", async () => {
    const cases: Array<[string, string, string]> = [
      ["local llm", "en-US", "en"],
      ["本地大模型", "zh-CN", "zh-Hans"],
      ["ローカルLLM", "ja-JP", "ja"],
    ];

    for (const [query, expectedMkt, expectedLang] of cases) {
      const urls: string[] = [];
      const baseRouter = route({});
      await newsRssAdapter.search(
        ctx(
          (async (input: string | URL, init?: RequestInit) => {
            urls.push(String(input));
            return baseRouter(input, init);
          }) as typeof fetch,
          { query },
        ),
      );
      const bingUrl = new URL(urls.find((u) => u.includes("www.bing.com/news/search")) ?? "");
      expect(bingUrl.searchParams.get("mkt")).toBe(expectedMkt);
      expect(bingUrl.searchParams.get("setlang")).toBe(expectedLang);
    }
  });
});
