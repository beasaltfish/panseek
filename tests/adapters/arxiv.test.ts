import { describe, expect, it } from "vitest";
import { arxivAdapter } from "../../src/adapters/arxiv/index.js";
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
    expect(parsedUrl.searchParams.get("search_query")).toBe("all:sparse attention & transformers 中文");
    expect(parsedUrl.searchParams.get("sortBy")).toBe("submittedDate");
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
});
