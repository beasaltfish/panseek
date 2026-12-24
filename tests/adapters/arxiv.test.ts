import { describe, expect, it } from "vitest";
import { arxivAdapter } from "../../src/adapters/arxiv/index.js";
import { DEFAULT_MAX_BODY_BYTES } from "../../src/core/http.js";
import type { SearchContext } from "../../src/core/types.js";

const SAMPLE_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>ArXiv Query</title>
  <entry>
    <id>http://arxiv.org/abs/2612.01234v1</id>
    <updated>2026-12-10T18:00:00Z</updated>
    <published>2026-12-10T12:00:00Z</published>
    <title>  Scaling   Sparse\n  Transformers  </title>
    <summary>  We propose a\n  sparse attention method ${"x".repeat(520)}  </summary>
    <author><name>Alice Smith</name></author>
    <author><name>Bob Jones</name></author>
    <link href="http://arxiv.org/abs/2612.01234v1" rel="alternate" type="text/html"/>
    <link title="pdf" href="http://arxiv.org/pdf/2612.01234v1" rel="related" type="application/pdf"/>
    <category term="cs.LG"/>
    <category term="cs.CL"/>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2612.05678v2</id>
    <published>2026-12-11T09:00:00Z</published>
    <title>Second In-Window Paper</title>
    <summary>Short summary.</summary>
    <author><name>Carol Lee</name></author>
    <link href="https://arxiv.org/abs/2612.05678v2" rel="alternate" type="text/html"/>
    <category term="stat.ML"/>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2501.00001v1</id>
    <published>2025-01-15T00:00:00Z</published>
    <title>Old Out-Of-Window Paper</title>
    <summary>Too old to include.</summary>
    <author><name>Dave Old</name></author>
  </entry>
</feed>`;

const EMPTY_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>ArXiv Query</title>
</feed>`;

const ctx = (fetchImpl: typeof fetch, overrides?: Partial<SearchContext>): SearchContext => ({
  query: "sparse attention & transformers 中文",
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

describe("arxivAdapter", () => {
  it("exposes expected metadata", () => {
    expect(arxivAdapter.name).toBe("arxiv");
    expect(arxivAdapter.displayName).toBe("arXiv");
    expect(arxivAdapter.tier).toBe(0);
    expect(arxivAdapter.runtime).toBe("any");
    expect(arxivAdapter.defaultLookbackDays).toBe(365);
    expect(arxivAdapter.requirements).toEqual({});
  });

  it("queries export.arxiv.org with encoded params, parses Atom entries, filters window, and limits results", async () => {
    const requestedUrls: string[] = [];
    const requestedHeaders: Array<HeadersInit | undefined> = [];

    const res = await arxivAdapter.search(
      ctx(
        (async (input: string | URL, init?: RequestInit) => {
          requestedUrls.push(String(input));
          requestedHeaders.push(init?.headers);
          return new Response(SAMPLE_ATOM, {
            status: 200,
            headers: { "Content-Type": "application/atom+xml" },
          });
        }) as typeof fetch,
        { limit: 1 },
      ),
    );

    expect(requestedUrls).toHaveLength(1);
    const parsedUrl = new URL(requestedUrls[0] ?? "");
    expect(parsedUrl.origin + parsedUrl.pathname).toBe("https://export.arxiv.org/api/query");
    expect(parsedUrl.searchParams.get("search_query")).toBe(
      'all:"sparse attention & transformers 中文" AND submittedDate:[202611210000 TO 202612220000]',
    );
    expect(parsedUrl.searchParams.get("sortBy")).toBe("relevance");
    expect(parsedUrl.searchParams.get("sortOrder")).toBe("descending");
    expect(parsedUrl.searchParams.get("max_results")).toBe("20");
    expect(requestedHeaders[0]).toEqual({
      Accept: "application/atom+xml, application/xml",
      "User-Agent": "panseek",
    });

    expect(res.status).toMatchObject({ source: "arxiv", state: "ok", attempted: true, itemCount: 1 });
    expect(res.items).toHaveLength(1);

    const first = res.items[0];
    expect(first).toMatchObject({
      source: "arxiv",
      id: "2612.01234v1",
      url: "https://arxiv.org/abs/2612.01234v1",
      title: "Scaling Sparse Transformers",
      author: { displayName: "Alice Smith" },
      publishedAt: "2026-12-10T12:00:00Z",
    });
    expect(first?.snippet.length).toBeLessThanOrEqual(500);
    expect(first?.snippet.startsWith("We propose a sparse attention method")).toBe(true);
    expect(first?.metadata).toMatchObject({
      authors: ["Alice Smith", "Bob Jones"],
      categories: ["cs.LG", "cs.CL"],
      pdfUrl: "https://arxiv.org/pdf/2612.01234v1",
    });
  });

  it("over-fetches up to 50 and filters out-of-window papers", async () => {
    const requestedUrls: string[] = [];
    const res = await arxivAdapter.search(
      ctx(
        (async (input: string | URL) => {
          requestedUrls.push(String(input));
          return new Response(SAMPLE_ATOM, { status: 200 });
        }) as typeof fetch,
        { limit: 30 },
      ),
    );
    const parsedUrl = new URL(requestedUrls[0] ?? "");
    expect(parsedUrl.searchParams.get("max_results")).toBe("50");
    expect(parsedUrl.searchParams.get("sortBy")).toBe("relevance");
    expect(res.items.map((i) => i.id)).toEqual(["2612.01234v1", "2612.05678v2"]);
  });

  it("returns schema-drift when HTTP 200 body has no <feed> element", async () => {
    const res = await arxivAdapter.search(
      ctx(
        (async () => new Response("<html><body>Error page</body></html>", { status: 200 })) as typeof fetch,
      ),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("schema-drift");
  });

  it("returns rate-limited on HTTP 429", async () => {
    const res = await arxivAdapter.search(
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

  it("returns unreachable on network error", async () => {
    const res = await arxivAdapter.search(
      ctx((async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("unreachable");
  });

  it("returns timeout on abort", async () => {
    const controller = new AbortController();
    controller.abort(new Error("timed out"));
    const res = await arxivAdapter.search(
      ctx(
        (async () => {
          throw new DOMException("Aborted", "AbortError");
        }) as typeof fetch,
        { signal: controller.signal },
      ),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("timeout");
  });

  it("returns no-results when feed has 0 in-window entries", async () => {
    const res = await arxivAdapter.search(
      ctx((async () => new Response(EMPTY_ATOM, { status: 200 })) as typeof fetch),
    );
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("no-results");
  });

  it("falls back to quoted AND terms only when the phrase query returns zero entries", async () => {
    const urls: string[] = [];
    let call = 0;
    const res = await arxivAdapter.search(
      ctx(
        (async (input: string | URL) => {
          urls.push(String(input));
          call += 1;
          return new Response(call === 1 ? EMPTY_ATOM : SAMPLE_ATOM, { status: 200 });
        }) as typeof fetch,
        { query: "sparse attention" },
      ),
    );
    expect(urls).toHaveLength(2);
    expect(new URL(urls[0] ?? "").searchParams.get("search_query")).toBe(
      'all:"sparse attention" AND submittedDate:[202611210000 TO 202612220000]',
    );
    expect(new URL(urls[1] ?? "").searchParams.get("search_query")).toBe(
      'all:"sparse" AND all:"attention" AND submittedDate:[202611210000 TO 202612220000]',
    );
    expect(res.status).toMatchObject({ state: "ok", itemCount: 2 });
  });

  it("returns no-results after the fallback also returns zero entries, and does not retry a single-token or empty query", async () => {
    let emptyCalls = 0;
    const empty = await arxivAdapter.search(
      ctx(
        (async () => {
          emptyCalls += 1;
          return new Response(EMPTY_ATOM, { status: 200 });
        }) as typeof fetch,
        { query: '""' },
      ),
    );
    expect(emptyCalls).toBe(0);
    expect(empty.status).toMatchObject({ state: "no-results", attempted: true, itemCount: 0 });

    let singleCalls = 0;
    const single = await arxivAdapter.search(
      ctx(
        (async () => {
          singleCalls += 1;
          return new Response(EMPTY_ATOM, { status: 200 });
        }) as typeof fetch,
        { query: "sparse" },
      ),
    );
    expect(singleCalls).toBe(1);
    expect(single.status.state).toBe("no-results");

    let multiCalls = 0;
    const multi = await arxivAdapter.search(
      ctx(
        (async () => {
          multiCalls += 1;
          return new Response(EMPTY_ATOM, { status: 200 });
        }) as typeof fetch,
        { query: "sparse attention" },
      ),
    );
    expect(multiCalls).toBe(2);
    expect(multi.status.state).toBe("no-results");
  });

  it("does not trigger the AND fallback when the first request fails (429 or network error)", async () => {
    const limitedUrls: string[] = [];
    const limited = await arxivAdapter.search(
      ctx(
        (async (input: string | URL) => {
          limitedUrls.push(String(input));
          return new Response("Too Many Requests", {
            status: 429,
            headers: { "Retry-After": "0" },
          });
        }) as typeof fetch,
        { query: "sparse attention" },
      ),
    );
    // fetchWithRetry retries 429 once on the same phrase URL; never sends the AND fallback.
    expect(limitedUrls.length).toBeGreaterThanOrEqual(1);
    for (const u of limitedUrls) {
      expect(new URL(u).searchParams.get("search_query")).toBe(
        'all:"sparse attention" AND submittedDate:[202611210000 TO 202612220000]',
      );
    }
    expect(limited.status.state).toBe("rate-limited");

    let netCalls = 0;
    const netErr = await arxivAdapter.search(
      ctx(
        (async () => {
          netCalls += 1;
          throw new TypeError("fetch failed");
        }) as typeof fetch,
        { query: "sparse attention" },
      ),
    );
    expect(netCalls).toBe(1);
    expect(netErr.status.state).toBe("unreachable");
  });

  it("prefixes fallback failure details when the fallback request fails", async () => {
    let call = 0;
    const failed = await arxivAdapter.search(
      ctx(
        (async () => {
          call += 1;
          return call === 1
            ? new Response(EMPTY_ATOM, { status: 200 })
            : new Response("<html>error</html>", { status: 200 });
        }) as typeof fetch,
        { query: "sparse attention" },
      ),
    );
    expect(failed.status.state).toBe("schema-drift");
    expect(failed.status.detail).toContain("fallback query failed:");
  });

  it("returns unreachable when reading the response body fails mid-stream", async () => {
    const brokenBody = {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw new TypeError("stream closed");
      },
    } as unknown as Response;

    const res = await arxivAdapter.search(ctx((async () => brokenBody) as typeof fetch));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("unreachable");
    expect(res.status.detail).toContain("stream closed");
  });

  it("returns error when response exceeds the body size cap", async () => {
    const oversized = {
      ok: true,
      status: 200,
      headers: new Headers({ "Content-Length": String(DEFAULT_MAX_BODY_BYTES + 1) }),
      text: async () => "",
    } as unknown as Response;
    const res = await arxivAdapter.search(ctx((async () => oversized) as typeof fetch));
    expect(res.items).toEqual([]);
    expect(res.status.state).toBe("error");
    expect(res.status.detail).toContain("response too large");
  });
});
