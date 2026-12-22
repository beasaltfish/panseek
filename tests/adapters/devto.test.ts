import { describe, expect, it } from "vitest";
import { devtoAdapter } from "../../src/adapters/devto/index.js";
import type { SearchContext } from "../../src/core/types.js";

const ctx = (fetchImpl: typeof fetch, overrides: Partial<SearchContext> = {}): SearchContext => ({
  query: "typescript testing",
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
  ...overrides,
});

const sampleArticles = [
  {
    id: 101,
    url: "https://dev.to/alice/ts-testing",
    title: "Modern TypeScript Testing",
    description: "Practical guide to Vitest",
    published_at: "2026-12-10T12:00:00Z",
    public_reactions_count: 85,
    comments_count: 12,
    tag_list: ["typescript", "vitest"],
    user: { username: "alice", name: "Alice Dev" },
  },
  {
    id: 102,
    url: "https://dev.to/bob/testing-in-ts",
    title: "Testing Patterns",
    description: "Fast unit tests",
    published_at: "2026-12-12T12:00:00Z",
    public_reactions_count: 40,
    comments_count: 4,
    tags: "typescript, testing, node",
    user: { username: "bob", name: "Bob Builder" },
  },
  {
    id: 103,
    url: "https://dev.to/carol/rust-guide",
    title: "Rust Ownership",
    description: "Borrow checker deep dive",
    published_at: "2026-12-15T12:00:00Z",
    public_reactions_count: 200,
    comments_count: 20,
    tag_list: ["rust"],
    user: { username: "carol", name: "Carol" },
  },
  {
    id: 104,
    url: "https://dev.to/dave/old-ts-testing",
    title: "Old TypeScript Testing",
    description: "Out of window article",
    published_at: "2026-01-15T12:00:00Z",
    public_reactions_count: 10,
    comments_count: 1,
    tag_list: ["typescript", "testing"],
    user: { username: "dave", name: "Dave" },
  },
];

describe("devtoAdapter", () => {
  it("exposes expected adapter metadata", () => {
    expect(devtoAdapter.name).toBe("devto");
    expect(devtoAdapter.displayName).toBe("Dev.to");
    expect(devtoAdapter.aliases).toEqual(["dev"]);
    expect(devtoAdapter.tier).toBe(0);
    expect(devtoAdapter.runtime).toBe("any");
    expect(devtoAdapter.requirements).toEqual({});
  });

  it("queries Forem API with overfetch and top windowDays, filters by query tokens and window, maps fields, and attaches top comments", async () => {
    const urls: string[] = [];
    const res = await devtoAdapter.search(
      ctx((async (input: string | URL | Request) => {
        const u = String(input);
        urls.push(u);
        if (u.startsWith("https://dev.to/api/articles")) {
          return new Response(JSON.stringify(sampleArticles));
        }
        if (u === "https://dev.to/api/comments?a_id=101") {
          return new Response(
            JSON.stringify([
              { body_html: "<p>Great &amp; clear &#x27;article&#x27;!</p>" },
              { body_html: `<div>${"x".repeat(600)}</div>` },
              { body_html: "<p>Third comment should be ignored</p>" },
            ]),
          );
        }
        if (u === "https://dev.to/api/comments?a_id=102") {
          return new Response("", { status: 500 });
        }
        return Promise.reject(new Error(`unexpected ${u}`));
      }) as typeof fetch),
    );

    const articleUrl = new URL(urls[0] ?? "");
    expect(articleUrl.origin + articleUrl.pathname).toBe("https://dev.to/api/articles");
    expect(articleUrl.searchParams.get("per_page")).toBe("30");
    expect(articleUrl.searchParams.get("top")).toBe("31");

    expect(res.status.state).toBe("ok");
    expect(res.status.itemCount).toBe(2);
    expect(res.items).toHaveLength(2);

    expect(res.items[0]).toMatchObject({
      source: "devto",
      id: "101",
      url: "https://dev.to/alice/ts-testing",
      title: "Modern TypeScript Testing",
      snippet: "Practical guide to Vitest",
      author: { handle: "alice", displayName: "Alice Dev" },
      publishedAt: "2026-12-10T12:00:00Z",
      engagement: { likes: 85, comments: 12 },
    });
    expect(res.items[0]?.metadata?.tags).toEqual(["typescript", "vitest"]);
    const topComments = res.items[0]?.metadata?.topComments as string[];
    expect(topComments).toHaveLength(2);
    expect(topComments[0]).toBe("Great & clear 'article'!");
    expect((topComments[1] ?? "").length).toBeLessThanOrEqual(500);

    // Comment fetch error on article 102 is ignored cleanly
    expect(res.items[1]?.id).toBe("102");
    expect(res.items[1]?.metadata?.tags).toEqual(["typescript", "testing", "node"]);
    expect(res.items[1]?.metadata?.topComments).toBeUndefined();
  });

  it("skips comment fetches when depth is quick", async () => {
    const urls: string[] = [];
    const res = await devtoAdapter.search(
      ctx(
        (async (input: string | URL | Request) => {
          urls.push(String(input));
          return new Response(JSON.stringify(sampleArticles));
        }) as typeof fetch,
        { depth: "quick" },
      ),
    );
    expect(res.status.state).toBe("ok");
    expect(urls.some((u) => u.includes("/api/comments"))).toBe(false);
  });

  it("returns no-results when nothing matches query or window", async () => {
    const res = await devtoAdapter.search(
      ctx((async () => new Response(JSON.stringify(sampleArticles))) as typeof fetch, {
        query: "kubernetes",
      }),
    );
    expect(res.status.state).toBe("no-results");
    expect(res.items).toEqual([]);
  });

  it("returns schema-drift on non-array response or invalid JSON", async () => {
    expect(
      (await devtoAdapter.search(ctx((async () => new Response(JSON.stringify({}))) as typeof fetch))).status
        .state,
    ).toBe("schema-drift");
    expect(
      (await devtoAdapter.search(ctx((async () => new Response("not-json")) as typeof fetch))).status.state,
    ).toBe("schema-drift");
  });

  it("returns rate-limited on HTTP 429, unreachable on network error, and timeout on abort", async () => {
    const rateLimited = await devtoAdapter.search(
      ctx((async () => new Response("", { status: 429 })) as typeof fetch),
    );
    expect(rateLimited.status.state).toBe("rate-limited");

    const unreachable = await devtoAdapter.search(
      ctx((async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch),
    );
    expect(unreachable.status.state).toBe("unreachable");

    const controller = new AbortController();
    const timeout = await devtoAdapter.search(
      ctx(
        (async () => {
          controller.abort();
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }) as typeof fetch,
        { signal: controller.signal },
      ),
    );
    expect(timeout.status.state).toBe("timeout");
  });
});
