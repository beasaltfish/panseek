import { describe, expect, it } from "vitest";
import {
  createWebSearch,
  parseBraveHtml,
  parseDuckDuckGoHtml,
  parseSearxngJson,
  parseStartpageHtml,
} from "../../src/core/websearch.js";

const html = (body: string, status = 200) => new Response(body, { status });
const ddgFixture = `<div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Sponsored</a></div><div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Title A</a><a class="result__snippet">Snippet A</a></div>`;
const spFixture = `<div class="w-gl__result"><a class="w-gl__result-title" href="https://example.com/b">Title B</a><p class="w-gl__description">Snippet B</p></div>`;
const braveFixture = `<div class="snippet" data-type="web"><a href="https://www.reddit.com/r/ts/1"><span class="title">Reddit Post</span></a><div class="snippet-description">Brave Snippet</div></div>`;

describe("parsers", () => {
  it("parses DuckDuckGo HTML and filters ad nodes", () => {
    expect(parseDuckDuckGoHtml(ddgFixture)).toEqual([
      { title: "Title A", url: "https://example.com/a", snippet: "Snippet A", domain: "example.com" },
    ]);
  });
  it("parses Startpage HTML", () => {
    expect(parseStartpageHtml(spFixture)[0]).toMatchObject({
      title: "Title B",
      url: "https://example.com/b",
      snippet: "Snippet B",
    });
  });
  it("parses Brave HTML", () => {
    expect(parseBraveHtml(braveFixture)[0]).toMatchObject({
      title: "Reddit Post",
      url: "https://www.reddit.com/r/ts/1",
      snippet: "Brave Snippet",
      domain: "www.reddit.com",
    });
  });
  it("parses SearXNG JSON", () => {
    expect(
      parseSearxngJson({
        results: [
          { title: "T", url: "https://example.com/d", content: "S", publishedDate: "2026-12-01T00:00:00Z" },
        ],
      })[0],
    ).toMatchObject({
      title: "T",
      url: "https://example.com/d",
      snippet: "S",
      publishedAt: "2026-12-01T00:00:00Z",
    });
  });
});

describe("createWebSearch", () => {
  it("falls through on 429/202/CAPTCHA and remembers blocked rungs for the run", async () => {
    const seen: string[] = [];
    const ws = createWebSearch({
      config: {},
      fetch: (async (url: string) => {
        seen.push(String(url));
        return String(url).includes("duckduckgo") ? html("bots use DuckDuckGo", 202) : html(spFixture);
      }) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    const first = await ws("a & b #1 中文");
    expect(seen[0]).toContain("duckduckgo");
    expect(new URL(seen[0] ?? "").searchParams.get("q")).toBe("a & b #1 中文");
    expect(first.state).toBe("ok");
    expect(first.items[0]?.url).toBe("https://example.com/b");
    const second = await ws("q2");
    expect(second.state).toBe("ok");
    expect(seen.filter((u) => u.includes("duckduckgo"))).toHaveLength(1);
  });
  it("reports rate-limited (not no-results) when every rung returns 403, CAPTCHA, or Anubis challenge HTML", async () => {
    const wsCaptcha = createWebSearch({
      config: {},
      fetch: (async () => html("<html>Please complete the captcha</html>", 200)) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await wsCaptcha("q")).state).toBe("rate-limited");
    const wsAnubis = createWebSearch({
      config: {},
      fetch: (async () =>
        html(
          '<!DOCTYPE html><script id="anubis_challenge" type="application/json">{}</script>',
          200,
        )) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await wsAnubis("q")).state).toBe("rate-limited");
    const ws403 = createWebSearch({
      config: {},
      fetch: (async () => html("forbidden", 403)) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await ws403("q")).state).toBe("rate-limited");
    expect((await ws403("q2")).state).toBe("rate-limited");
  });
  it("reports partial when clean empty coexists with a blocked/failed/skipped-blocked rung, and no-results only when all rungs return clean empty", async () => {
    const wsMixed = createWebSearch({
      config: {},
      fetch: (async (url: string) =>
        String(url).includes("duckduckgo")
          ? html("", 429)
          : html("<html><body></body></html>", 200)) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await wsMixed("q")).state).toBe("partial");
    const wsUnreachable = createWebSearch({
      config: {},
      fetch: (async (url: string) => {
        if (String(url).includes("duckduckgo")) throw new Error("offline");
        return html("<html><body></body></html>", 200);
      }) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await wsUnreachable("q")).state).toBe("partial");
    const wsRemembered = createWebSearch({
      config: {},
      fetch: (async (url: string) =>
        String(url).includes("duckduckgo")
          ? html("", 429)
          : html("<html><body></body></html>", 200)) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await wsRemembered("q1")).state).toBe("partial");
    expect((await wsRemembered("q2")).state).toBe("partial");
    const wsEmpty = createWebSearch({
      config: {},
      fetch: (async () => html("<html><body></body></html>", 200)) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await wsEmpty("q")).state).toBe("no-results");
  });
  it("uses SearXNG when PANSEEK_SEARXNG_URL is set, and puts it first when PANSEEK_SEARXNG_FIRST=1", async () => {
    const seen: string[] = [];
    const sx = JSON.stringify({ results: [{ title: "SX", url: "https://sx.test/1", content: "hi" }] });
    const ws = createWebSearch({
      config: { PANSEEK_SEARXNG_URL: "http://localhost:8080/", PANSEEK_SEARXNG_FIRST: "1" },
      fetch: (async (url: string) => {
        seen.push(String(url));
        return new Response(sx, { status: 200 });
      }) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    const res = await ws("q");
    expect(seen[0]).toBe("http://localhost:8080/search?q=q&format=json");
    expect(res.state).toBe("ok");
    expect(res.items[0]?.url).toBe("https://sx.test/1");
  });
  it("reports unreachable on network failures", async () => {
    const ws = createWebSearch({
      config: {},
      fetch: (async () => {
        throw new Error("offline");
      }) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await ws("q")).state).toBe("unreachable");
  });
  it("scopes query with opts.site and uses Brave HTML first for site: 'reddit.com'", async () => {
    const seen: string[] = [];
    const ws = createWebSearch({
      config: {},
      fetch: (async (url: string) => {
        seen.push(String(url));
        return html(braveFixture);
      }) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    const res = await ws("typescript", { site: "reddit.com" });
    expect(seen[0]).toContain("search.brave.com");
    expect(new URL(seen[0] ?? "").searchParams.get("q")).toBe("site:reddit.com typescript");
    expect(res.items[0]?.url).toBe("https://www.reddit.com/r/ts/1");
  });
  it("does not treat valid results mentioning captcha as a bot wall or block the rung", async () => {
    const seen: string[] = [];
    const captchaResultFixture = `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fhcaptcha">How hCaptcha works</a><a class="result__snippet">Comparing captcha alternatives for web forms.</a></div>`;
    const ws = createWebSearch({
      config: {},
      fetch: (async (url: string) => {
        seen.push(String(url));
        return html(captchaResultFixture);
      }) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    const first = await ws("captcha");
    expect(first.state).toBe("ok");
    expect(first.items[0]?.url).toBe("https://example.com/hcaptcha");
    const second = await ws("hcaptcha");
    expect(second.state).toBe("ok");
    expect(seen.filter((u) => u.includes("duckduckgo"))).toHaveLength(2);
  });
  it("never exceeds maxConcurrent across racing calls", async () => {
    let active = 0;
    let peak = 0;
    const ws = createWebSearch({
      config: {},
      maxConcurrent: 2,
      fetch: (async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        return html(ddgFixture);
      }) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    const results = await Promise.all([ws("q1"), ws("q2"), ws("q3"), ws("q4"), ws("q5"), ws("q6")]);
    expect(results.every((r) => r.state === "ok")).toBe(true);
    expect(peak).toBeLessThanOrEqual(2);
    expect(active).toBe(0);
  });
});
