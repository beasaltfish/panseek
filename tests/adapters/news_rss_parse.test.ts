import { describe, expect, it } from "vitest";
import {
  cleanPublisherTitle,
  googleDescriptionSnippet,
  isBingHost,
  isGoogleNewsRedirect,
  normalizeDomain,
  normalizeTitleKey,
  truncateSnippet,
  unwrapBingUrl,
} from "../../src/adapters/news_rss/parse.js";

describe("news_rss parse helpers", () => {
  it("unwraps Bing apiclick links, preserves valid percent-encoding, decodes double-encoded targets, and rejects unsafe/missing targets", () => {
    expect(
      unwrapBingUrl(
        "http://www.bing.com/news/apiclick.aspx?ref=FexRss&url=https%3a%2f%2fwww.voachinese.com%2fa%2fcongress-20261221%2f8238575.html&c=14",
      ),
    ).toBe("https://www.voachinese.com/a/congress-20261221/8238575.html");
    expect(
      unwrapBingUrl(
        "https://www.bing.com/news/apiclick.aspx?url=https%3A%2F%2Fexample.com%2Fsearch%3Fq%3Da%2526b",
      ),
    ).toBe("https://example.com/search?q=a%26b");
    expect(
      unwrapBingUrl("https://www.bing.com/news/apiclick.aspx?url=https%253A%252F%252Fexample.com%252Fstory"),
    ).toBe("https://example.com/story");
    expect(unwrapBingUrl("https://example.com/story")).toBe("https://example.com/story");
    expect(unwrapBingUrl("not a url")).toBe("not a url");
    expect(unwrapBingUrl("https://www.bing.com/news/apiclick.aspx?url=javascript%3Aalert(1)")).toContain(
      "bing.com/news/apiclick.aspx",
    );
    expect(unwrapBingUrl("https://www.bing.com/news/apiclick.aspx?ref=FexRss")).toContain(
      "bing.com/news/apiclick.aspx",
    );
  });

  it("strips Google's trailing publisher suffix only when it matches", () => {
    expect(
      cleanPublisherTitle(
        "How Trump’s Crypto Company Funneled $366M to Him and His Sons - ProPublica",
        "ProPublica",
      ),
    ).toBe("How Trump’s Crypto Company Funneled $366M to Him and His Sons");
    expect(cleanPublisherTitle("Story - propublica", "ProPublica")).toBe("Story");
    expect(cleanPublisherTitle("Story - Other Site", "ProPublica")).toBe("Story - Other Site");
    expect(cleanPublisherTitle("Story — ProPublica", "ProPublica")).toBe("Story — ProPublica");
    expect(cleanPublisherTitle(" - ProPublica", "ProPublica")).toBe("- ProPublica");
    expect(cleanPublisherTitle("ProPublica - ProPublica", "ProPublica")).toBe("ProPublica");
  });

  it("truncates snippets over 500 chars with a trailing ellipsis", () => {
    const long = "a".repeat(520);
    const out = truncateSnippet(long);
    expect(out).toHaveLength(500);
    expect(out.endsWith("…")).toBe(true);
  });

  it("normalizes domains and title keys", () => {
    expect(normalizeDomain("https://www.propublica.org/politics/")).toBe("propublica.org");
    expect(normalizeDomain("http://m.example.com/")).toBe("example.com");
    expect(normalizeDomain(undefined)).toBeUndefined();
    expect(normalizeTitleKey("Trump’s Deal: $25M!")).toBe(normalizeTitleKey("trumps deal 25m"));
    expect(normalizeTitleKey("国会 两院通过！")).toBe("国会 两院通过");
    expect(isGoogleNewsRedirect("https://news.google.com/rss/articles/CBMiabc?oc=5")).toBe(true);
    expect(isGoogleNewsRedirect("https://example.com/story")).toBe(false);
    expect(isGoogleNewsRedirect("not-a-url")).toBe(false);
    expect(isGoogleNewsRedirect("news.google.com/rss/articles/CBMiabc")).toBe(false);
    expect(isBingHost("https://www.bing.com/news/apiclick.aspx?url=x")).toBe(true);
    expect(isBingHost("https://bing.com/news")).toBe(true);
    expect(isBingHost("not-a-url")).toBe(false);
    expect(isBingHost("https://example.com/story")).toBe(false);
  });

  it("drops Google's title+publisher description duplicate and keeps real text", () => {
    const html =
      '<a href="https://news.google.com/rss/articles/CBMiabc">Trump Deal</a>&nbsp;&nbsp;<font color="#6f6f6f">ProPublica</font>';
    expect(googleDescriptionSnippet(html, "Trump Deal - ProPublica", "Trump Deal", "ProPublica")).toBe("");
    expect(
      googleDescriptionSnippet(
        "<p>Extra context about the deal.</p>",
        "Trump Deal",
        "Trump Deal",
        "ProPublica",
      ),
    ).toBe("Extra context about the deal.");
  });
});
