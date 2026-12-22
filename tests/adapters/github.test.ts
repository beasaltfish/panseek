import { describe, expect, it, vi } from "vitest";
import { githubAdapter } from "../../src/adapters/github/index.js";
import type { SearchContext } from "../../src/core/types.js";

const repoItem = {
  id: 101,
  full_name: "NVIDIA/garak",
  html_url: "https://github.com/NVIDIA/garak",
  description: "LLM vulnerability scanner",
  owner: { login: "NVIDIA" },
  pushed_at: "2026-12-15T10:00:00Z",
  updated_at: "2026-12-14T10:00:00Z",
  created_at: "2023-01-01T00:00:00Z",
  stargazers_count: 4200,
  forks_count: 350,
  open_issues_count: 42,
  language: "Python",
  topics: ["llm", "security"],
};

const issueItem = {
  id: 202,
  html_url: "https://github.com/NVIDIA/garak/issues/88",
  title: "Add new probe",
  body: "Detailed issue body about adding a new probe.",
  user: { login: "alice" },
  created_at: "2026-12-12T08:00:00Z",
  updated_at: "2026-12-13T08:00:00Z",
  comments: 7,
  state: "open",
  repository_url: "https://api.github.com/repos/NVIDIA/garak",
};

const prItem = {
  id: 303,
  html_url: "https://github.com/NVIDIA/garak/pull/99",
  title: "Fix probe timeout",
  body: null,
  user: { login: "bob" },
  created_at: "2026-12-16T08:00:00Z",
  updated_at: "2026-12-16T09:00:00Z",
  comments: 2,
  state: "closed",
  repository_url: "https://api.github.com/repos/NVIDIA/garak",
  pull_request: { url: "https://api.github.com/repos/NVIDIA/garak/pulls/99" },
};

function makeCtx(fetchImpl: typeof fetch, overrides: Partial<SearchContext> = {}): SearchContext {
  return {
    query: "NVIDIA/garak & 'test'",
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
  };
}

function defaultRoute(url: string): Promise<Response> {
  if (url.includes("/search/repositories")) {
    return Promise.resolve(new Response(JSON.stringify({ items: [repoItem] })));
  }
  if (url.includes("/search/issues")) {
    return Promise.resolve(new Response(JSON.stringify({ items: [issueItem, prItem] })));
  }
  return Promise.reject(new Error(`unexpected ${url}`));
}

describe("githubAdapter", () => {
  it("exposes expected metadata", () => {
    expect(githubAdapter).toMatchObject({
      name: "github",
      displayName: "GitHub",
      description: "GitHub repositories, issues, and pull requests",
      aliases: ["gh"],
      tier: 0,
      runtime: "any",
      requirements: { optionalEnv: ["GITHUB_TOKEN"] },
    });
  });

  it("searches repositories and issues concurrently, maps fields, enforces window, and encodes query once", async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const oldRepo = {
      ...repoItem,
      id: 999,
      pushed_at: "2025-01-01T00:00:00Z",
      updated_at: "2025-01-01T00:00:00Z",
      created_at: "2024-01-01T00:00:00Z",
    };

    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, headers: new Headers(init?.headers) });
      if (url.includes("/search/repositories")) {
        return new Response(JSON.stringify({ items: [repoItem, oldRepo] }));
      }
      if (url.includes("/search/issues")) {
        return new Response(JSON.stringify({ items: [issueItem, prItem] }));
      }
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;

    const res = await githubAdapter.search(makeCtx(fetchImpl));
    expect(res.status.state).toBe("ok");
    expect(res.status.attempted).toBe(true);
    expect(res.status.itemCount).toBe(3);
    expect(res.items).toHaveLength(3);

    expect(calls).toHaveLength(2);
    const repoCall = calls.find((c) => c.url.includes("/search/repositories"));
    const issueCall = calls.find((c) => c.url.includes("/search/issues"));
    expect(repoCall).toBeDefined();
    expect(issueCall).toBeDefined();

    if (repoCall) {
      const parsed = new URL(repoCall.url);
      expect(parsed.searchParams.get("q")).toBe("NVIDIA/garak & 'test' pushed:>=2026-11-21");
      expect(parsed.searchParams.get("sort")).toBe("stars");
      expect(parsed.searchParams.get("order")).toBe("desc");
      expect(parsed.searchParams.get("per_page")).toBe("5");
      expect(repoCall.headers.get("accept")).toBe("application/vnd.github+json");
      expect(repoCall.headers.get("user-agent")).toBe("panseek");
      expect(repoCall.headers.get("x-github-api-version")).toBe("2022-11-28");
      expect(repoCall.headers.get("authorization")).toBeNull();
    }

    if (issueCall) {
      const parsed = new URL(issueCall.url);
      expect(parsed.searchParams.get("q")).toBe("NVIDIA/garak & 'test' created:>=2026-11-21");
      expect(parsed.searchParams.get("sort")).toBe("comments");
      expect(parsed.searchParams.get("order")).toBe("desc");
      expect(parsed.searchParams.get("per_page")).toBe("5");
    }

    const mappedRepo = res.items.find((i) => i.id === "repo:101");
    expect(mappedRepo).toMatchObject({
      source: "github",
      id: "repo:101",
      url: "https://github.com/NVIDIA/garak",
      title: "NVIDIA/garak",
      snippet: "LLM vulnerability scanner",
      author: { handle: "NVIDIA" },
      publishedAt: "2026-12-15T10:00:00Z",
      engagement: {
        score: 4200,
        raw: { stars: 4200, forks: 350, openIssues: 42 },
      },
      metadata: {
        type: "repository",
        fullName: "NVIDIA/garak",
        language: "Python",
        topics: ["llm", "security"],
      },
    });

    const mappedIssue = res.items.find((i) => i.id === "issue:202");
    expect(mappedIssue).toMatchObject({
      source: "github",
      id: "issue:202",
      url: "https://github.com/NVIDIA/garak/issues/88",
      title: "Add new probe",
      snippet: "Detailed issue body about adding a new probe.",
      author: { handle: "alice" },
      publishedAt: "2026-12-12T08:00:00Z",
      engagement: { comments: 7 },
      metadata: {
        type: "issue",
        state: "open",
        repository: "NVIDIA/garak",
      },
    });

    const mappedPr = res.items.find((i) => i.id === "issue:303");
    expect(mappedPr).toMatchObject({
      source: "github",
      id: "issue:303",
      url: "https://github.com/NVIDIA/garak/pull/99",
      title: "Fix probe timeout",
      author: { handle: "bob" },
      publishedAt: "2026-12-16T08:00:00Z",
      engagement: { comments: 2 },
      metadata: {
        type: "pr",
        state: "closed",
        repository: "NVIDIA/garak",
      },
    });
    expect(mappedPr?.snippet.length).toBeGreaterThan(0);
  });

  it("uses GITHUB_TOKEN from config and does not call ctx.exec", async () => {
    const authHeaders: Array<string | null> = [];
    const execMock = vi.fn(async () => ({ stdout: "gh-secret-token\n", stderr: "", code: 0 }));

    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get("authorization"));
      return defaultRoute(String(input));
    }) as typeof fetch;

    const res = await githubAdapter.search(
      makeCtx(fetchImpl, {
        config: { GITHUB_TOKEN: "  env-secret-token  " },
        exec: execMock,
      }),
    );

    expect(res.status.state).toBe("ok");
    expect(execMock).not.toHaveBeenCalled();
    expect(authHeaders).toEqual(["Bearer env-secret-token", "Bearer env-secret-token"]);
  });

  it("falls back to gh auth token and never leaks the token on HTTP failures or thrown errors", async () => {
    const secret = "ghp_super_secret_token_123456";
    const logs: string[] = [];
    const authHeaders: Array<string | null> = [];
    const execMock = vi.fn(async () => ({ stdout: `${secret}\n`, stderr: "", code: 0 }));

    const fetchImpl401 = (async (_input: string | URL, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get("authorization"));
      return new Response(JSON.stringify({ message: `Bad credentials ${secret}` }), { status: 401 });
    }) as typeof fetch;

    const res401 = await githubAdapter.search(
      makeCtx(fetchImpl401, {
        exec: execMock,
        log: (m) => logs.push(m),
      }),
    );

    expect(execMock).toHaveBeenCalledWith("gh", ["auth", "token"], { timeoutMs: 2_000 });
    expect(authHeaders).toEqual([`Bearer ${secret}`, `Bearer ${secret}`]);
    expect(res401.status.state).toBe("auth-failed");
    expect(res401.status.detail ?? "").not.toContain(secret);
    expect(logs.join("\n")).not.toContain(secret);

    const fetchImplErr = (async () => {
      throw new Error(`request failed with token ${secret}`);
    }) as typeof fetch;

    const resErr = await githubAdapter.search(
      makeCtx(fetchImplErr, {
        exec: execMock,
        log: (m) => logs.push(m),
      }),
    );

    expect(resErr.status.state).toBe("unreachable");
    expect(resErr.status.detail ?? "").not.toContain(secret);
    expect(logs.join("\n")).not.toContain(secret);
  });

  it("ignores gh failures cleanly and proceeds unauthenticated", async () => {
    const authHeaders: Array<string | null> = [];
    const execMock = vi.fn(async () => {
      throw new Error("gh not found");
    });

    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get("authorization"));
      return defaultRoute(String(input));
    }) as typeof fetch;

    const res = await githubAdapter.search(makeCtx(fetchImpl, { exec: execMock }));
    expect(res.status.state).toBe("ok");
    expect(authHeaders).toEqual([null, null]);

    const execNonZero = vi.fn(async () => ({ stdout: "ignored-token", stderr: "not logged in", code: 1 }));
    const authHeaders2: Array<string | null> = [];
    const res2 = await githubAdapter.search(
      makeCtx(
        (async (input: string | URL, init?: RequestInit) => {
          authHeaders2.push(new Headers(init?.headers).get("authorization"));
          return defaultRoute(String(input));
        }) as typeof fetch,
        { exec: execNonZero },
      ),
    );
    expect(res2.status.state).toBe("ok");
    expect(authHeaders2).toEqual([null, null]);
  });

  it("classifies 403 with X-RateLimit-Remaining: 0 or rate limit body as rate-limited", async () => {
    const resHeader = await githubAdapter.search(
      makeCtx((async () => {
        return new Response(JSON.stringify({ message: "Forbidden" }), {
          status: 403,
          headers: { "X-RateLimit-Remaining": "0" },
        });
      }) as typeof fetch),
    );
    expect(resHeader.status.state).toBe("rate-limited");

    const resBody = await githubAdapter.search(
      makeCtx((async () => {
        return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
        });
      }) as typeof fetch),
    );
    expect(resBody.status.state).toBe("rate-limited");
  });

  it("classifies 429 as rate-limited after retrying", async () => {
    let calls = 0;
    const res = await githubAdapter.search(
      makeCtx((async () => {
        calls += 1;
        return new Response("too many requests", {
          status: 429,
          headers: { "Retry-After": "0" },
        });
      }) as typeof fetch),
    );
    expect(res.status.state).toBe("rate-limited");
    expect(calls).toBe(4);
  });

  it("classifies 401 as auth-failed", async () => {
    const res = await githubAdapter.search(
      makeCtx(
        (async () =>
          new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })) as typeof fetch,
      ),
    );
    expect(res.status.state).toBe("auth-failed");
  });

  it("classifies invalid JSON or missing/non-array items as schema-drift", async () => {
    const resInvalidJson = await githubAdapter.search(
      makeCtx((async () => new Response("not-json")) as typeof fetch),
    );
    expect(resInvalidJson.status.state).toBe("schema-drift");

    const resMissingItems = await githubAdapter.search(
      makeCtx((async () => new Response(JSON.stringify({}))) as typeof fetch),
    );
    expect(resMissingItems.status.state).toBe("schema-drift");

    const resNonArray = await githubAdapter.search(
      makeCtx((async () => new Response(JSON.stringify({ items: "nope" }))) as typeof fetch),
    );
    expect(resNonArray.status.state).toBe("schema-drift");
  });

  it("returns partial when one endpoint succeeds and the other fails", async () => {
    const res = await githubAdapter.search(
      makeCtx((async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/search/repositories")) {
          return new Response(JSON.stringify({ items: [repoItem] }));
        }
        return new Response(JSON.stringify({ message: "boom" }), { status: 500 });
      }) as typeof fetch),
    );
    expect(res.status.state).toBe("partial");
    expect(res.status.attempted).toBe(true);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.id).toBe("repo:101");
  });

  it("returns unreachable on network error on both endpoints", async () => {
    const res = await githubAdapter.search(
      makeCtx((async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch),
    );
    expect(res.status.state).toBe("unreachable");
  });

  it("returns no-results when all returned items are out of window", async () => {
    const oldRepo = {
      ...repoItem,
      pushed_at: "2020-01-01T00:00:00Z",
      updated_at: "2020-01-01T00:00:00Z",
      created_at: "2019-01-01T00:00:00Z",
    };
    const oldIssue = {
      ...issueItem,
      created_at: "2020-01-01T00:00:00Z",
      updated_at: "2020-01-01T00:00:00Z",
    };
    const res = await githubAdapter.search(
      makeCtx((async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/search/repositories")) {
          return new Response(JSON.stringify({ items: [oldRepo] }));
        }
        return new Response(JSON.stringify({ items: [oldIssue] }));
      }) as typeof fetch),
    );
    expect(res.status.state).toBe("no-results");
    expect(res.items).toEqual([]);
  });
});
