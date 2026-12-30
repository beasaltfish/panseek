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

describe("paid web backends and webBackend selection", () => {
  const jsonRes = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  it("queries Brave Search API when BRAVE_API_KEY is set", async () => {
    let seenUrl = "";
    let seenHeaders: Headers | undefined;
    const ws = createWebSearch({
      config: { BRAVE_API_KEY: "brave-secret-123" },
      fetch: (async (url: string | URL, init?: RequestInit) => {
        seenUrl = String(url);
        seenHeaders = new Headers(init?.headers);
        return jsonRes({
          web: {
            results: [
              {
                title: "Brave Result",
                url: "https://example.com/brave",
                description: "Brave snippet",
                page_age: "2026-12-10T00:00:00Z",
              },
            ],
          },
        });
      }) as typeof fetch,
      sleep: async () => {},
    });

    const res = await ws("panseek", { count: 7, site: "example.com" });
    expect(res.state).toBe("ok");
    const parsed = new URL(seenUrl);
    expect(parsed.origin + parsed.pathname).toBe("https://api.search.brave.com/res/v1/web/search");
    expect(parsed.searchParams.get("q")).toBe("site:example.com panseek");
    expect(parsed.searchParams.get("count")).toBe("7");
    expect(seenHeaders?.get("X-Subscription-Token")).toBe("brave-secret-123");
    expect(res.items).toEqual([
      {
        title: "Brave Result",
        url: "https://example.com/brave",
        snippet: "Brave snippet",
        publishedAt: "2026-12-10T00:00:00Z",
        domain: "example.com",
      },
    ]);
  });

  it("queries Exa API with includeDomains when opts.site is set", async () => {
    let seenUrl = "";
    let seenMethod = "";
    let seenHeaders: Headers | undefined;
    let seenBody: Record<string, unknown> = {};
    const ws = createWebSearch({
      config: { EXA_API_KEY: "exa-secret-456" },
      fetch: (async (url: string | URL, init?: RequestInit) => {
        seenUrl = String(url);
        seenMethod = init?.method ?? "GET";
        seenHeaders = new Headers(init?.headers);
        seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonRes({
          results: [
            {
              title: "Exa Result",
              url: "https://docs.example.com/guide",
              text: "Exa text snippet",
              publishedDate: "2026-12-15T12:00:00Z",
            },
          ],
        });
      }) as typeof fetch,
      sleep: async () => {},
    });

    const res = await ws("panseek", { count: 4, site: "docs.example.com" });
    expect(res.state).toBe("ok");
    expect(seenUrl).toBe("https://api.exa.ai/search");
    expect(seenMethod).toBe("POST");
    expect(seenHeaders?.get("x-api-key")).toBe("exa-secret-456");
    expect(seenBody).toEqual({
      query: "panseek",
      numResults: 4,
      includeDomains: ["docs.example.com"],
    });
    expect(res.items[0]).toMatchObject({
      title: "Exa Result",
      url: "https://docs.example.com/guide",
      snippet: "Exa text snippet",
      publishedAt: "2026-12-15T12:00:00Z",
    });
  });

  it("queries Serper API and parses organic results", async () => {
    let seenUrl = "";
    let seenHeaders: Headers | undefined;
    let seenBody: Record<string, unknown> = {};
    const ws = createWebSearch({
      config: { SERPER_API_KEY: "serper-secret-789" },
      fetch: (async (url: string | URL, init?: RequestInit) => {
        seenUrl = String(url);
        seenHeaders = new Headers(init?.headers);
        seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonRes({
          organic: [
            {
              title: "Serper Result",
              link: "https://serper.example/post",
              snippet: "Serper snippet",
              date: "2026-12-11",
            },
          ],
        });
      }) as typeof fetch,
      sleep: async () => {},
    });

    const res = await ws("panseek", { count: 3, site: "serper.example" });
    expect(res.state).toBe("ok");
    expect(seenUrl).toBe("https://google.serper.dev/search");
    expect(seenHeaders?.get("X-API-KEY")).toBe("serper-secret-789");
    expect(seenBody).toEqual({ q: "site:serper.example panseek", num: 3 });
    expect(res.items[0]).toMatchObject({
      title: "Serper Result",
      url: "https://serper.example/post",
      snippet: "Serper snippet",
      publishedAt: "2026-12-11",
    });
  });

  it("clamps Serper num parameter between 1 and 10", async () => {
    const seenNums: unknown[] = [];
    const ws = createWebSearch({
      config: { SERPER_API_KEY: "serper-secret-789" },
      fetch: (async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        seenNums.push(body.num);
        return jsonRes({
          organic: [{ title: "R", link: "https://serper.example/1", snippet: "s" }],
        });
      }) as typeof fetch,
      sleep: async () => {},
    });

    await ws("panseek", { count: 20 });
    await ws("panseek", { count: 0 });
    expect(seenNums).toEqual([10, 1]);
  });

  it("queries Parallel API and parses excerpts", async () => {
    let seenUrl = "";
    let seenHeaders: Headers | undefined;
    let seenBody: Record<string, unknown> = {};
    const ws = createWebSearch({
      config: { PARALLEL_API_KEY: "parallel-secret-000" },
      fetch: (async (url: string | URL, init?: RequestInit) => {
        seenUrl = String(url);
        seenHeaders = new Headers(init?.headers);
        seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonRes({
          results: [
            {
              title: "Parallel Result",
              url: "https://parallel.example/doc",
              excerpts: ["Excerpt one", "Excerpt two"],
              publish_date: "2026-12-12",
            },
          ],
        });
      }) as typeof fetch,
      sleep: async () => {},
    });

    const res = await ws("panseek", { count: 6 });
    expect(res.state).toBe("ok");
    expect(seenUrl).toBe("https://api.parallel.ai/v1beta/search");
    expect(seenHeaders?.get("x-api-key")).toBe("parallel-secret-000");
    expect(seenBody).toEqual({ objective: "panseek", max_results: 6 });
    expect(res.items[0]).toMatchObject({
      title: "Parallel Result",
      url: "https://parallel.example/doc",
      snippet: "Excerpt one ... Excerpt two",
      publishedAt: "2026-12-12",
    });
  });

  it("prefers Brave over Exa, Serper, and Parallel in auto mode", async () => {
    const seen: string[] = [];
    const ws = createWebSearch({
      config: {
        BRAVE_API_KEY: "b-key",
        EXA_API_KEY: "e-key",
        SERPER_API_KEY: "s-key",
        PARALLEL_API_KEY: "p-key",
      },
      fetch: (async (url: string | URL) => {
        seen.push(String(url));
        return jsonRes({ web: { results: [{ title: "B", url: "https://b.test/1", description: "d" }] } });
      }) as typeof fetch,
      sleep: async () => {},
    });

    const res = await ws("q");
    expect(res.state).toBe("ok");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("api.search.brave.com");
  });

  it("respects explicit webBackend values: exa, keyless, searxng, missing key, and unknown", async () => {
    const exaSeen: string[] = [];
    const wsExa = createWebSearch({
      config: { BRAVE_API_KEY: "b-key", EXA_API_KEY: "e-key" },
      webBackend: "exa",
      fetch: (async (url: string | URL) => {
        exaSeen.push(String(url));
        return jsonRes({ results: [{ title: "E", url: "https://e.test/1", text: "hi" }] });
      }) as typeof fetch,
      sleep: async () => {},
    });
    expect((await wsExa("q")).state).toBe("ok");
    expect(exaSeen[0]).toBe("https://api.exa.ai/search");

    const keylessSeen: string[] = [];
    const wsKeyless = createWebSearch({
      config: {
        BRAVE_API_KEY: "b-key",
        PANSEEK_SEARXNG_URL: "http://localhost:8080",
        PANSEEK_SEARXNG_FIRST: "1",
      },
      webBackend: "keyless",
      fetch: (async (url: string | URL) => {
        keylessSeen.push(String(url));
        return html(ddgFixture);
      }) as typeof fetch,
      pacer: { acquire: async () => {} },
    });
    expect((await wsKeyless("q")).state).toBe("ok");
    expect(keylessSeen[0]).toContain("duckduckgo.com");

    const wsMissingExa = createWebSearch({
      config: { BRAVE_API_KEY: "b-key" },
      webBackend: "exa",
      fetch: (async () => {
        throw new Error("should not fetch");
      }) as typeof fetch,
    });
    const missingExa = await wsMissingExa("q");
    expect(missingExa.state).toBe("skipped-unconfigured");
    expect(missingExa.detail).toContain("EXA_API_KEY");

    const wsMissingSx = createWebSearch({
      config: {},
      webBackend: "searxng",
      fetch: (async () => {
        throw new Error("should not fetch");
      }) as typeof fetch,
    });
    const missingSx = await wsMissingSx("q");
    expect(missingSx.state).toBe("skipped-unconfigured");
    expect(missingSx.detail).toContain("PANSEEK_SEARXNG_URL");

    const wsUnknown = createWebSearch({
      config: {},
      webBackend: "bogus",
      fetch: (async () => {
        throw new Error("should not fetch");
      }) as typeof fetch,
    });
    expect((await wsUnknown("q")).state).toBe("error");
  });

  it("classifies paid backend 401/403 as auth-failed without falling through or leaking API key", async () => {
    const secret = "brave-super-secret-token";
    const seen: string[] = [];
    const ws = createWebSearch({
      config: { BRAVE_API_KEY: secret },
      fetch: (async (url: string | URL) => {
        seen.push(String(url));
        return new Response(`unauthorized ${secret}`, { status: 401 });
      }) as typeof fetch,
      sleep: async () => {},
    });

    const res = await ws("q");
    expect(res.state).toBe("auth-failed");
    expect(res.items).toEqual([]);
    expect(res.detail).not.toContain(secret);
    expect(seen).toHaveLength(1);
  });

  it("classifies paid backend 429, schema-drift, empty no-results, unreachable, and timeout", async () => {
    const ws429 = createWebSearch({
      config: { EXA_API_KEY: "e-key" },
      fetch: (async () => new Response("slow down", { status: 429 })) as typeof fetch,
      sleep: async () => {},
    });
    expect((await ws429("q")).state).toBe("rate-limited");

    const wsBadJson = createWebSearch({
      config: { EXA_API_KEY: "e-key" },
      fetch: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
      sleep: async () => {},
    });
    expect((await wsBadJson("q")).state).toBe("schema-drift");

    const wsMissingArray = createWebSearch({
      config: { BRAVE_API_KEY: "b-key" },
      fetch: (async () => jsonRes({ web: {} })) as typeof fetch,
      sleep: async () => {},
    });
    expect((await wsMissingArray("q")).state).toBe("schema-drift");

    const wsEmpty = createWebSearch({
      config: { SERPER_API_KEY: "s-key" },
      fetch: (async () => jsonRes({ organic: [] })) as typeof fetch,
      sleep: async () => {},
    });
    expect((await wsEmpty("q")).state).toBe("no-results");

    const wsNet = createWebSearch({
      config: { PARALLEL_API_KEY: "p-key-secret" },
      fetch: (async () => {
        throw new Error("connection refused p-key-secret");
      }) as typeof fetch,
      sleep: async () => {},
    });
    const netRes = await wsNet("q");
    expect(netRes.state).toBe("unreachable");
    expect(netRes.detail).not.toContain("p-key-secret");

    const controller = new AbortController();
    controller.abort();
    const wsAbort = createWebSearch({
      config: { BRAVE_API_KEY: "b-key" },
      fetch: (async () => {
        throw new Error("should not call fetch");
      }) as typeof fetch,
      sleep: async () => {},
    });
    expect((await wsAbort("q", { signal: controller.signal })).state).toBe("timeout");
  });
});
